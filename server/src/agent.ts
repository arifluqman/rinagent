import { randomUUID } from "node:crypto";
import {
  getSessionInfo,
  getSessionMessages,
  listSessions,
  query,
  renameSession,
  type HookCallbackMatcher,
  type PermissionMode,
  type PermissionResult,
  type PermissionUpdate,
  type Query,
  type SDKMessage,
  type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { extraRoots, primaryRoot, type Workspace } from "./config.js";
import { editDiffHooks, type FileDiffEvent } from "./diffs.js";
import { findRecentPlan, planDirectories } from "./plans.js";
import { changedBetween, restore, snapshot, type ChangedFile } from "./snapshots.js";
import { headOf, markClaudeCommits } from "./commits.js";
import { graphifyInfo, isFileSearch, isMapLookup, mapForClaude, type MapForClaude } from "./codemap.js";
import { commitImpact, type CommitNote } from "./impact.js";
import { TurnTimer, setClaudeVersion } from "./perf.js";
import { isPersona, isVoiceLevel, personaPrompt, type PersonaId, type VoiceLevel } from "./persona.js";

/** Events sent from server → browser. Kept small and UI-friendly instead of forwarding raw SDK messages. */
export type AgentEvent =
  | { type: "session"; sessionId: string; model: string; cwd: string }
  | { type: "text"; text: string }
  | { type: "text_start"; text: string } // streaming: a new text block begins
  | { type: "text_delta"; text: string } // streaming: append to the live text block
  | { type: "text_end"; text: string } // streaming: final text of the oldest live block
  | { type: "tool"; id: string; name: string; input: unknown }
  | { type: "impact_note"; id: string; note: CommitNote }
  /** Before Claude's first output in a turn: noting the files for Undo, or starting Claude Code; null when it's under way. */
  | { type: "starting"; step: "snapshot" | "claude" | null } // before Claude commits: what in the other repos uses the changes
  | { type: "tool_result"; id: string; isError: boolean; content: string }
  | { type: "permission"; id: string; toolName: string; input: unknown; always?: AlwaysOption[] }
  | { type: "question"; id: string; questions: Question[] } // AskUserQuestion: Claude asks you to choose
  | { type: "busy"; busy: boolean }
  /** The permission mode in effect (`requested` = what the user asked for; `note` explains a difference). */
  | { type: "mode"; mode: PermissionMode; requested?: PermissionMode; note?: string }
  /**
   * costUsd: this turn's estimated cost (undefined when it can't be worked out, e.g. the first reply after resuming
   * a conversation from History). sessionCostUsd: the whole conversation so far. Both are Claude Code's estimates
   * at API prices, not a bill. tokens: this turn's main-agent token counts.
   */
  | { type: "done"; isError: boolean; result?: string; costUsd?: number; sessionCostUsd?: number; durationMs?: number; tokens?: TurnTokens }
  | { type: "error"; message: string }
  | { type: "user"; text: string; images?: PromptImage[] }
  | { type: "history"; sessionId: string; events: AgentEvent[] }
  /**
   * How big the conversation is: Claude Code sends all of it with every message. used/max in tokens (undefined:
   * not known yet, e.g. a new conversation). claudeAutoAt: where Claude Code's own auto-compact starts (it's near full).
   */
  | { type: "context"; used?: number; max?: number; claudeAutoAt?: number; autoCompactAt: number }
  /** Compacting (RinAgent's Compact button or auto-compact): started / finished. */
  | { type: "compact_start"; trigger: "manual" | "auto"; tokens?: number }
  | { type: "compact_done"; trigger: "manual" | "auto"; ok: boolean; before?: number; after?: number; costUsd?: number; sessionCostUsd?: number; error?: string }
  /** Claude Code compacted on its own during a turn (its built-in auto-compact, near the limit). */
  | { type: "compacted"; trigger: "manual" | "auto"; before?: number; after?: number }
  /** After a turn: the files it changed in each repo, so the page can offer "Undo this turn". */
  | { type: "turn_changes"; turn: string; files: TurnFile[] }
  | { type: "undo_result"; turn: string; redo: boolean; restored: TurnFile[]; skipped: TurnFile[]; failed: (TurnFile & { error: string })[] }
  | FileDiffEvent;

type Send = (e: AgentEvent) => void;

export interface Question {
  question: string;
  header: string;
  options: { label: string; description: string; preview?: string }[];
  multiSelect: boolean;
}

/** An "always allow" choice on an approval card (index into the suggestions kept for that card). */
export interface AlwaysOption {
  index: number;
  /** e.g. "Allow all edits" or "Always allow `npm test` commands" */
  label: string;
  /** e.g. "in this conversation", "in this project on this computer" */
  scope: string;
}

/** Default auto-compact point. Long before Claude Code's own (near the window's end, ~800k on 1M models), so a long
 * conversation doesn't make every message expensive. */
export const DEFAULT_AUTO_COMPACT = 200_000;

export interface TurnTokens { input: number; cacheWrite: number; cacheRead: number; output: number }

export interface TurnFile {
  alias: string;
  path: string;
  status: ChangedFile["status"];
}

/** Files changed during one turn, per repo, kept so the turn can be undone. */
interface TurnRecord {
  roots: { alias: string; path: string; files: ChangedFile[] }[];
  undone?: boolean;
}
const KEEP_TURNS = 50;

/** What the browser sends back for a question card: answers keyed by question text, or null when skipped. */
export interface QuestionReply {
  answers: Record<string, string> | null;
  notes?: Record<string, string>;
}

/** Modes the toggle and workspace settings may ask for. */
export const SETTABLE_MODES: PermissionMode[] = ["default", "acceptEdits", "plan", "auto"];

const IDLE_CLOSE_MS = 15 * 60 * 1000;

/** Feeds the user's messages into the open Claude Code session (streaming input). */
/** A pasted or dropped image sent with a message (base64, no data: prefix). */
export interface PromptImage { mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; data: string }
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const;

class Inbox implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = [];
  private waiting?: (r: IteratorResult<SDKUserMessage>) => void;
  private closed = false;

  push(text: string, images: PromptImage[] = []) {
    if (this.closed) return;
    // With images, the message is a list of blocks: the pictures first, then the text (as Anthropic recommends).
    const content = images.length
      ? [
          ...images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mediaType, data: i.data } })),
          ...(text ? [{ type: "text" as const, text }] : []),
        ]
      : text;
    const m: SDKUserMessage = { type: "user", message: { role: "user", content }, parent_tool_use_id: null };
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = undefined;
      w({ value: m, done: false });
    } else this.items.push(m);
  }

  close() {
    this.closed = true;
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = undefined;
      w({ value: undefined, done: true });
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        if (this.items.length) return Promise.resolve({ value: this.items.shift()!, done: false });
        if (this.closed) return Promise.resolve({ value: undefined, done: true });
        return new Promise((r) => (this.waiting = r));
      },
    };
  }
}

/**
 * One conversation with Claude for one workspace.
 *
 * Keeps a single Claude Code session open and feeds each message into it (the SDK's "streaming input"),
 * so the permission mode can be changed while Claude is working. A session idle for 15 minutes is closed
 * to free memory; the next message resumes the same conversation.
 */
export class AgentSession {
  private sessionId?: string;
  /**
   * Claude Code's total_cost_usd is a running total for the whole conversation (and after a resume it already
   * includes the earlier turns), so a turn's cost is the difference from the last total. Keyed by session id.
   */
  private costTotals = new Map<string, number>();
  /** The running total that this Claude Code process's results continue from (0 for a brand-new conversation). */
  private costBase?: number;
  /** Set while a /compact sent by RinAgent runs: its output is summarised as one line instead of shown as a reply. */
  private compacting?: { trigger: "manual" | "auto"; before?: number; after?: number; text?: string };
  /** Compact automatically once the conversation reaches this many tokens (0 = leave it to Claude Code). */
  private autoCompactAt = DEFAULT_AUTO_COMPACT;
  /** Conversation size after the last reply, in tokens, and the model's limits as Claude Code last reported them. */
  private contextUsed?: number;
  private contextLimits: { max?: number; claudeAutoAt?: number } = {};
  /** Auto-compact runs at most once between your messages (so a conversation that stays big can't loop). */
  private autoCompactedSinceMessage = false;
  private q?: Query;
  private inbox?: Inbox;
  private abort?: AbortController;
  /** The turn in progress (from sending a message until Claude Code reports the result). */
  private turn?: { resolve: () => void };
  private idleTimer?: ReturnType<typeof setTimeout>;
  /** The mode the user wants; `mode` is what Claude Code says is in effect. */
  private desiredMode: PermissionMode;
  private mode?: PermissionMode;
  private pending = new Map<string, (r: PermissionResult) => void>();
  /** "Always allow" choices offered on each open approval card. */
  private pendingAlways = new Map<string, PermissionUpdate[]>();
  private pendingQuestions = new Map<string, { input: Record<string, unknown>; resolve: (r: PermissionResult) => void }>();
  /** When this conversation's first prompt started: plan files older than that belong to other sessions. */
  private startedAt = 0;
  /** Set when the turn already reported its outcome (so a follow-up exception isn't shown as a second error). */
  private reported = false;
  /** "Claude's voice" (theme menu): which character's tone to chat in, if any. */
  private persona?: PersonaId;
  private voiceLevel: VoiceLevel = "normal";
  /** The voice changed while Claude was working: restart Claude Code (same conversation) once the turn ends. */
  private personaChanged = false;
  /** Snapshots taken as the current turn started (repo alias → tree), for "Undo this turn". */
  private before?: { turn: string; roots: { alias: string; path: string; tree: string; head: string | null }[] };
  private turns = new Map<string, TurnRecord>();
  /** Files put back by Undo/Redo since Claude last heard from us: mentioned with the next message so Claude re-reads them. */
  private undoNotes: string[] = [];
  /** Text blocks that were streamed but whose final assistant message hasn't arrived yet. */
  private liveTextBlocks = 0;

  constructor(
    private ws: Workspace,
    private send: Send,
    /** Where the Claude Code program is. Only needed when the SDK can't find its own (e.g. inside a packaged desktop app). */
    private claudeExecutable?: string,
  ) {
    this.desiredMode = ws.permissionMode ?? "default";
    // Count what goes to the page during a reply (for the performance log).
    const raw = send;
    this.send = (e) => { if (this.perf) this.perf.sent(JSON.stringify(e)); raw(e); };
  }

  /** Times the reply in progress (performance log); finished by finishPerf() once the page is up to date. */
  private perf?: TurnTimer;
  private perfWrap?: Promise<unknown>;
  async finishPerf() {
    const p = this.perf;
    if (!p) return;
    await this.perfWrap?.catch(() => {});
    this.perf = undefined;
    p.mark("wrapped");
    p.finish();
  }
  /** Wraps every hook so its time counts as RinAgent's (performance log). */
  private timed(hooks: ReturnType<typeof editDiffHooks>): ReturnType<typeof editDiffHooks> {
    const out: ReturnType<typeof editDiffHooks> = {};
    for (const [event, matchers] of Object.entries(hooks) as [keyof typeof hooks, HookCallbackMatcher[]][]) {
      out[event] = matchers.map((m) => ({ ...m, hooks: m.hooks.map((fn) => (async (...args: Parameters<typeof fn>) => {
        const p = this.perf;
        return p ? p.hook(() => fn(...args)) : fn(...args);
      }) as typeof fn) }));
    }
    return out;
  }

  get busy() {
    return !!this.turn;
  }

  /** Tells the page which mode applies (before a session is open, this is the one it will start in). */
  announceMode() {
    this.send({ type: "mode", mode: this.mode ?? this.desiredMode, requested: this.desiredMode });
  }

  /** Start a fresh conversation (the mode the user picked carries over). */
  reset() {
    this.closeSession();
    this.sessionId = undefined;
    this.startedAt = 0;
    this.clearContext();
  }

  /** Conversation size isn't known (new or just-switched conversation): the meter hides until the next reply. */
  private clearContext() {
    this.contextUsed = undefined;
    this.send({ type: "context", autoCompactAt: this.autoCompactAt });
  }

  /**
   * Turns "Claude's voice" on (a theme id) or off (anything else). Claude's instructions are fixed while Claude Code runs,
   * so the running process is closed; the next message resumes the same conversation with the new instructions.
   */
  setPersona(id: unknown, level?: unknown) {
    const next = isPersona(id) ? id : undefined;
    const nextLevel = isVoiceLevel(level) ? level : this.voiceLevel;
    if (next === this.persona && (nextLevel === this.voiceLevel || !next)) { this.voiceLevel = nextLevel; return; }
    this.persona = next;
    this.voiceLevel = nextLevel;
    if (this.turn) this.personaChanged = true;
    else this.closeSession();
  }

  /** A character was edited: if Claude speaks as one now, reopen (same conversation) so the next message has the new voice. */
  refreshVoice() {
    if (!this.persona || !this.q) return;
    if (this.turn) this.personaChanged = true;
    else this.closeSession();
  }

  /**
   * The code map was built, updated or turned on/off: if what Claude would be told changed, reopen the
   * conversation (same session, resumed) so the next message carries the new note, like a voice change does.
   */
  refreshMap(codeMap?: unknown) {
    if (typeof codeMap === "boolean") this.ws = { ...this.ws, codeMap };
    if (!this.q) return; // not open yet: it reads the map when it opens
    if ((mapForClaude(this.ws)?.note ?? "") === (this.map?.note ?? "")) return;
    if (this.turn) this.personaChanged = true;
    else this.closeSession();
  }

  /** Sets the auto-compact point (0 = off, Claude Code's own near-full auto-compact still applies). */
  setAutoCompact(tokens: number) {
    this.autoCompactAt = Number.isFinite(tokens) && tokens > 0 ? Math.max(20_000, Math.round(tokens)) : 0;
    this.send({ type: "context", used: this.contextUsed, ...this.contextLimits, autoCompactAt: this.autoCompactAt });
    this.maybeAutoCompact();
  }

  /**
   * Replaces the conversation so far with a summary written by Claude (Claude Code's /compact), so each later message
   * sends much less. Costs one request over the whole conversation, cheapest right after a reply while it's cached.
   */
  async compact(trigger: "manual" | "auto" = "manual") {
    if (this.turn) {
      if (trigger === "manual") this.send({ type: "error", message: "Wait for Claude to finish (or stop it) before compacting." });
      return;
    }
    if (!this.q && !this.sessionId) {
      if (trigger === "manual") this.send({ type: "error", message: "There's no conversation to compact yet." });
      return;
    }
    clearTimeout(this.idleTimer);
    this.reported = false;
    if (trigger === "auto") this.autoCompactedSinceMessage = true;
    const finished = new Promise<void>((resolve) => (this.turn = { resolve }));
    this.compacting = { trigger };
    this.send({ type: "busy", busy: true });
    this.send({ type: "compact_start", trigger, tokens: this.contextUsed });
    try {
      this.open();
      this.inbox!.push("/compact");
    } catch (err) {
      this.compacting = undefined;
      this.send({ type: "compact_done", trigger, ok: false, error: String(err) });
      this.endTurn();
    }
    await finished;
  }

  /** After a reply: compact if the conversation has grown past the auto-compact point (while it's still cached). */
  private maybeAutoCompact() {
    if (!this.autoCompactAt || this.turn || this.autoCompactedSinceMessage) return;
    if ((this.contextUsed ?? 0) < this.autoCompactAt) return;
    void this.compact("auto");
  }

  /** Asks Claude Code how big the conversation is now (a local estimate: no request to Claude, nothing to pay). */
  private async refreshContext(knownAfterCompact?: number) {
    const q = this.q;
    if (!q) return;
    try {
      const u = await Promise.race([
        q.getContextUsage({ detail: "summary" }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 10_000)),
      ]);
      if (q !== this.q) return;
      // Straight after a compaction the estimate can still reflect the last (pre-compaction) request.
      const used = knownAfterCompact !== undefined ? Math.min(knownAfterCompact, u.totalTokens) : u.totalTokens;
      this.contextUsed = used;
      this.contextLimits = { max: u.maxTokens, claudeAutoAt: u.isAutoCompactEnabled ? u.autoCompactThreshold : undefined };
      this.send({ type: "context", used, ...this.contextLimits, autoCompactAt: this.autoCompactAt });
    } catch {
      if (knownAfterCompact !== undefined) {
        this.contextUsed = knownAfterCompact;
        this.send({ type: "context", used: knownAfterCompact, ...this.contextLimits, autoCompactAt: this.autoCompactAt });
      }
      return;
    }
    this.maybeAutoCompact();
  }

  /** Close the Claude Code session, e.g. when the page goes away. */
  close() {
    clearTimeout(this.idleTimer);
    this.closeSession();
  }

  /** After a reconnect: the next prompt resumes this conversation (the page still shows it, so nothing is sent). */
  continueFrom(sessionId: string) {
    if (this.turn) return;
    this.closeSession();
    this.sessionId = sessionId;
  }

  /** Continue an earlier conversation: the next prompt resumes it, and its transcript is sent to the UI. */
  async resume(sessionId: string) {
    if (this.turn) return this.send({ type: "error", message: "Stop the current run before opening another session." });
    const dir = primaryRoot(this.ws).path;
    const messages = await getSessionMessages(sessionId, { dir }).catch(() => []);
    if (!messages.length) return this.send({ type: "error", message: "That session could not be loaded." });
    this.closeSession();
    this.sessionId = sessionId;
    this.startedAt = 0;
    this.clearContext();
    const events: AgentEvent[] = [];
    for (const m of messages) {
      if (m.parent_tool_use_id) continue;
      const content = (m.message as { content?: unknown })?.content;
      if (m.type === "assistant") events.push(...assistantEvents(content));
      else if (m.type === "user") events.push(...userEvents(content));
    }
    this.send({ type: "history", sessionId, events });
  }

  /** Sends a message to Claude; resolves when Claude has finished with it. */
  /** The code map Claude was told about when this session opened (null: none). */
  private map: MapForClaude | null = null;
  /** Whether Claude has had the "try the map first" nudge in the current reply. */
  private mapNudged = false;

  async prompt(text: string, images: PromptImage[] = [], prepareMs = 0) {
    const t0 = Date.now();
    this.mapNudged = false;
    if (this.ws.codeMap && !this.q) await graphifyInfo().catch(() => undefined); // finds graphify's path for the note
    if (this.turn) {
      this.send({ type: "error", message: "Claude is still working. Stop it first or wait." });
      return;
    }
    this.perf = new TurnTimer(this.ws.task?.name ?? this.ws.name, "message", prepareMs + (Date.now() - t0));
    clearTimeout(this.idleTimer);
    this.reported = false;
    this.autoCompactedSinceMessage = false;
    if (this.undoNotes.length) {
      text += `\n\n(Note from RinAgent, not typed by the user: the user used Undo/Redo on earlier changes, so these files changed outside your edits — read them again before editing: ${[...new Set(this.undoNotes)].join(", ")})`;
      this.undoNotes = [];
    }
    if (!this.sessionId || !this.startedAt) this.startedAt = Date.now();
    const finished = new Promise<void>((resolve) => (this.turn = { resolve }));
    this.send({ type: "busy", busy: true });
    this.starting = true;
    this.send({ type: "starting", step: "snapshot" });
    this.before = { turn: randomUUID(), roots: await this.snapshotAll() };
    this.perf?.mark("snapshotted");
    if (this.perf) this.perf.newProcess = !this.q;
    // Starting Claude Code takes a few seconds (a new process); an open session answers straight away.
    this.send({ type: "starting", step: this.q ? null : "claude" });
    if (this.q) this.starting = false;
    try {
      this.open();
      this.inbox!.push(text, images);
      this.perf?.mark("handed");
    } catch (err) {
      this.send({ type: "error", message: String(err) });
      this.endTurn();
    }
    await finished;
  }

  async interrupt() {
    if (!this.turn) return;
    const turn = this.turn;
    this.denyAllPending("Stopped by user");
    try {
      await this.q?.interrupt();
    } catch {
      this.closeSession();
    }
    // If Claude Code doesn't wrap the turn up promptly, close the session (the conversation can still be resumed).
    setTimeout(() => {
      if (this.turn === turn) this.closeSession();
    }, 5000);
  }

  /**
   * Switch the permission mode (e.g. the Auto toggle), also while Claude is working.
   * Claude Code may keep a different mode (auto isn't available everywhere): the page is told what's in effect.
   */
  async setMode(mode: PermissionMode) {
    if (!SETTABLE_MODES.includes(mode)) return;
    const previous = this.desiredMode;
    this.desiredMode = mode;
    if (!this.q) {
      // Applies when the session starts (next message); Claude Code confirms it then.
      this.send({ type: "mode", mode, requested: mode });
      return;
    }
    try {
      const r = await this.q.setPermissionMode(mode);
      const now = r?.mode ?? mode;
      this.mode = now;
      this.send({ type: "mode", mode: now, requested: mode, note: now !== mode ? refusedNote(mode, now) : undefined });
    } catch (err) {
      this.desiredMode = previous;
      this.send({
        type: "mode", mode: this.mode ?? previous, requested: mode,
        note: `Couldn't switch to ${modeName(mode)}: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  /** Between a message being sent and Claude Code's first output (see the "starting" event). */
  private starting = false;

  /** Opens the Claude Code session if it isn't open. */
  private open() {
    if (this.q) return;
    const primary = primaryRoot(this.ws);
    const extras = extraRoots(this.ws);
    const rootList = this.ws.roots.map((r) => `- ${r.label} (${r.alias}): ${r.path}`).join("\n");
    const taskNote = this.ws.task
      ? `\nTask "${this.ws.task.name}": each repo above is a git worktree on branch ${this.ws.task.branch}. ` +
        `Worktrees start without installed dependencies (node_modules, bin/obj); install or restore them before building or testing.`
      : "";

    this.map = mapForClaude(this.ws);
    const inbox = new Inbox();
    const abort = new AbortController();
    this.costBase = this.sessionId ? this.costTotals.get(this.sessionId) : 0;
    const q = query({
      prompt: inbox,
      options: {
        cwd: primary.path,
        additionalDirectories: extras.map((r) => r.path),
        resume: this.sessionId,
        abortController: abort,
        permissionMode: this.desiredMode,
        settingSources: ["user", "project", "local"], // loads CLAUDE.md from each repo
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append:
            `This task spans several repositories:\n${rootList}\nWhen a change touches an API contract, update both sides.${taskNote}` +
            // The approval card shows the `plan` argument; without it the card would have nothing to show.
            `\nWhen you call ExitPlanMode, always pass the whole plan, in Markdown, as the \`plan\` argument (even if you also wrote it to a plan file), so the user can read it on the approval card.` +
            (this.map?.note ?? "") +
            personaPrompt(this.persona, this.voiceLevel),
        },
        includePartialMessages: true, // stream text as it's written
        ...(this.claudeExecutable ? { pathToClaudeCodeExecutable: this.claudeExecutable } : {}),
        canUseTool: (toolName, input, opts) => this.askPermission(toolName, input, opts?.suggestions),
        hooks: this.timed(this.withMapNudge(editDiffHooks(this.ws, this.send))), // before/after snapshots → real diffs in the UI
      },
    });
    this.q = q;
    this.inbox = inbox;
    this.abort = abort;

    void (async () => {
      try {
        for await (const msg of q) {
          if (this.starting) { this.starting = false; this.send({ type: "starting", step: null }); }
          this.handle(msg);
        }
      } catch (err) {
        if (!abort.signal.aborted && this.turn && !this.reported) this.send({ type: "error", message: String(err) });
      } finally {
        if (this.q === q) {
          this.q = undefined;
          this.inbox = undefined;
        }
        this.mode = undefined;
        this.denyAllPending("Session ended");
        this.endTurn();
      }
    })();
  }

  private closeSession() {
    const q = this.q;
    if (!q) return;
    this.q = undefined;
    this.inbox?.close();
    this.inbox = undefined;
    this.abort?.abort();
  }

  /** Saves every repo's files (repos that aren't git repos are left out: their turns can't be undone). */
  private async snapshotAll() {
    const out: { alias: string; path: string; tree: string; head: string | null }[] = [];
    for (const r of this.ws.roots) {
      const tree = await snapshot(r.path).catch(() => null);
      if (tree) out.push({ alias: r.alias, path: r.path, tree, head: await headOf(r.path) });
    }
    return out;
  }

  /** After a turn: compare with the snapshots from its start and tell the page which files changed. */
  private async recordTurn(before: NonNullable<AgentSession["before"]>) {
    const record: TurnRecord = { roots: [] };
    for (const b of before.roots) {
      // Commits Claude made during the reply get a ✻ in the Commits list.
      await markClaudeCommits(b.path, b.head, await headOf(b.path)).catch(() => {});
      const after = await snapshot(b.path).catch(() => null);
      if (!after) continue;
      const files = await changedBetween(b.path, b.tree, after).catch(() => []);
      if (files.length) record.roots.push({ alias: b.alias, path: b.path, files });
    }
    if (!record.roots.length) return;
    this.turns.set(before.turn, record);
    while (this.turns.size > KEEP_TURNS) this.turns.delete(this.turns.keys().next().value!);
    this.send({
      type: "turn_changes",
      turn: before.turn,
      files: record.roots.flatMap((r) => r.files.map((f) => ({ alias: r.alias, path: f.path, status: f.status }))),
    });
  }

  /**
   * Puts back the files a turn changed, as they were before it (or with `redo`, as Claude left them).
   * Files that changed again since (by you or a later turn) are left alone and listed as skipped.
   */
  async undoTurn(turn: string, redo = false) {
    if (this.turn) return this.send({ type: "error", message: "Wait for Claude to finish (or stop it) before undoing a turn." });
    const record = this.turns.get(turn);
    if (!record) return this.send({ type: "error", message: "That turn can no longer be undone (RinAgent was restarted since)." });
    const result: Extract<AgentEvent, { type: "undo_result" }> = { type: "undo_result", turn, redo, restored: [], skipped: [], failed: [] };
    for (const r of record.roots) {
      // Redo is the same operation in the other direction: expect the "before" content, put back the "after".
      const files = redo ? r.files.map((f) => ({ ...f, before: f.after, after: f.before })) : r.files;
      const o = await restore(r.path, files);
      const status = (p: string) => r.files.find((f) => f.path === p)!.status;
      result.restored.push(...o.restored.map((p) => ({ alias: r.alias, path: p, status: status(p) })));
      result.skipped.push(...o.skipped.map((p) => ({ alias: r.alias, path: p, status: status(p) })));
      result.failed.push(...o.failed.map((f) => ({ alias: r.alias, path: f.path, status: status(f.path), error: f.error })));
      this.undoNotes.push(...o.restored.map((p) => `${r.alias}:${p}`));
    }
    if (result.restored.length) record.undone = !redo;
    this.send(result);
  }

  /** The current turn is over: tell the page, and start the idle countdown. */
  private endTurn() {
    if (!this.turn) return;
    if (this.starting) { this.starting = false; this.send({ type: "starting", step: null }); }
    const t = this.turn;
    this.turn = undefined;
    const before = this.before;
    this.before = undefined;
    if (this.personaChanged && !this.compacting) {
      this.personaChanged = false;
      queueMicrotask(() => { if (!this.turn) this.closeSession(); });
    }
    this.perf?.mark("result");
    if (before) this.perfWrap = this.recordTurn(before).catch(() => {});
    this.liveTextBlocks = 0;
    this.send({ type: "busy", busy: false });
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (!this.turn) this.closeSession();
    }, IDLE_CLOSE_MS);
    t.resolve();
  }

  /**
   * Answers an approval card. `always` picks one of the card's "always allow" choices: Claude Code then
   * stops asking for that kind of action (for the conversation, the project, or everywhere, as labelled).
   */
  answerPermission(id: string, allow: boolean, always?: number) {
    const resolve = this.pending.get(id);
    if (!resolve) return;
    const options = this.pendingAlways.get(id) ?? [];
    this.pending.delete(id);
    this.pendingAlways.delete(id);
    if (!allow) return resolve({ behavior: "deny", message: "The user declined this action.", decisionClassification: "user_reject" });
    const update = always !== undefined ? options[always] : undefined;
    if (!update) return resolve({ behavior: "allow", decisionClassification: "user_temporary" });
    // A mode switch chosen here (e.g. "allow all edits") is what the user now wants, not something to warn about.
    if (update.type === "setMode" && update.destination === "session") this.desiredMode = update.mode;
    resolve({ behavior: "allow", updatedPermissions: [update], decisionClassification: "user_permanent" });
  }

  /**
   * Answers an AskUserQuestion card. The SDK expects the answers in the tool's input
   * (`answers: { [question text]: "chosen label" }`), returned via `updatedInput`.
   */
  answerQuestion(id: string, reply: QuestionReply) {
    const q = this.pendingQuestions.get(id);
    if (!q) return;
    this.pendingQuestions.delete(id);
    if (!reply.answers) {
      q.resolve({ behavior: "deny", message: "The user skipped these questions. Continue with your best judgement, or ask in plain text." });
      return;
    }
    const annotations = reply.notes
      ? Object.fromEntries(Object.entries(reply.notes).filter(([, n]) => n.trim()).map(([k, n]) => [k, { notes: n.trim() }]))
      : undefined;
    q.resolve({
      behavior: "allow",
      updatedInput: { ...q.input, answers: reply.answers, ...(annotations && Object.keys(annotations).length ? { annotations } : {}) },
    });
  }

  /** With a code map: once per reply, when Claude goes to search files, a reminder that the map may answer it. */
  private withMapNudge(hooks: ReturnType<typeof editDiffHooks>): ReturnType<typeof editDiffHooks> {
    if (!this.map) return hooks;
    const nudge: HookCallbackMatcher = {
      matcher: "Grep|Glob|Bash|PowerShell",
      hooks: [async (input) => {
        if (input.hook_event_name !== "PreToolUse" || this.mapNudged || !this.map) return {};
        if (!isFileSearch(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>)) return {};
        this.mapNudged = true;
        return { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext:
          `A code map exists: ${this.map.exe} query "<question>" --graph "${this.map.graph}" (or def / callers / callees NAME) may answer this faster than searching files.` } };
      }],
    };
    // Before Claude commits: what in the workspace's other repos uses the committed changes. Claude is told (so it
    // can mention it) and so are you, in the conversation. Never blocks the commit.
    const commitNote: HookCallbackMatcher = {
      matcher: "Bash|PowerShell",
      hooks: [async (input) => {
        if (input.hook_event_name !== "PreToolUse" || !this.map || !this.ws.codeMap) return {};
        const command = String((input.tool_input as { command?: unknown } | undefined)?.command ?? "");
        if (!/\bgit\b[^\n]*\bcommit\b/.test(command)) return {};
        try {
          const hit = await commitImpact(this.ws, command, (input as { cwd?: string }).cwd || primaryRoot(this.ws).path);
          if (!hit) return {};
          this.send({ type: "impact_note", id: input.tool_use_id, note: hit.note });
          return { hookSpecificOutput: { hookEventName: "PreToolUse", additionalContext: hit.forClaude } };
        } catch { return {}; }
      }],
    };
    return { ...hooks, PreToolUse: [...(hooks.PreToolUse ?? []), nudge, commitNote] };
  }

  private askPermission(toolName: string, input: Record<string, unknown>, suggestions?: PermissionUpdate[]): Promise<PermissionResult> {
    // Read-only lookups in this workspace's code map don't need asking.
    if (this.map && toolName === "Bash" && isMapLookup(String(input.command ?? ""), this.map)) return Promise.resolve({ behavior: "allow", updatedInput: input });
    const id = randomUUID();
    const waitStart = Date.now();
    const waited = <T>(p: Promise<T>) => p.finally(() => { if (this.perf) this.perf.waiting += Date.now() - waitStart; });
    if (toolName === "AskUserQuestion" && Array.isArray(input.questions)) {
      this.send({ type: "question", id, questions: input.questions as Question[] });
      return waited(new Promise((resolve) => this.pendingQuestions.set(id, { input, resolve })));
    }
    const always = toolName === "ExitPlanMode" ? [] : alwaysChoices(toolName, input, suggestions);
    this.pendingAlways.set(id, always);
    this.send({
      type: "permission", id, toolName,
      input: toolName === "ExitPlanMode" ? this.withPlan(input) : input,
      always: always.map((u, index) => ({ index, ...describeUpdate(u) })),
    });
    return waited(new Promise((resolve) => this.pending.set(id, resolve)));
  }

  /**
   * ExitPlanMode may arrive without the plan text (Claude wrote it to a plan file instead).
   * For the card only, add the plan from the newest plan file written in this conversation.
   * The approval itself passes Claude's original input back, so Claude Code reads its own file as usual.
   */
  private withPlan(input: Record<string, unknown>): Record<string, unknown> {
    if (typeof input.plan === "string" && input.plan.trim()) return input;
    const cwd = primaryRoot(this.ws).path;
    const found = findRecentPlan(cwd, this.startedAt || Date.now() - 60 * 60 * 1000);
    if (found) return { ...input, plan: found.text, planFile: found.file };
    return { ...input, planMissing: true, planDirs: planDirectories(cwd) };
  }

  private denyAllPending(message: string) {
    for (const [, resolve] of this.pending) resolve({ behavior: "deny", message, interrupt: true });
    this.pending.clear();
    this.pendingAlways.clear();
    for (const [, q] of this.pendingQuestions) q.resolve({ behavior: "deny", message, interrupt: true });
    this.pendingQuestions.clear();
  }

  private handle(msg: SDKMessage) {
    switch (msg.type) {
      case "system":
        if (msg.subtype === "init") {
          this.perf?.mark("ready");
          setClaudeVersion((msg as { claude_code_version?: string }).claude_code_version);
          this.sessionId = msg.session_id;
          this.send({ type: "session", sessionId: msg.session_id, model: msg.model, cwd: msg.cwd });
          this.modeChanged(msg.permissionMode);
        } else if (msg.subtype === "status" && msg.permissionMode) {
          // e.g. approving a plan leaves plan mode
          this.modeChanged(msg.permissionMode);
        } else if (msg.subtype === "compact_boundary") {
          const m = msg.compact_metadata;
          if (this.compacting) Object.assign(this.compacting, { before: m.pre_tokens, after: m.post_tokens });
          else this.send({ type: "compacted", trigger: m.trigger, before: m.pre_tokens, after: m.post_tokens });
        }
        break;

      case "stream_event": {
        if (msg.parent_tool_use_id || this.compacting) break;
        this.perf?.mark("first");
        const ev = msg.event;
        if (ev.type === "content_block_start" && ev.content_block.type === "text") {
          this.liveTextBlocks++;
          this.send({ type: "text_start", text: ev.content_block.text ?? "" });
        } else if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
          this.send({ type: "text_delta", text: ev.delta.text });
        }
        break;
      }

      case "assistant":
        if (msg.parent_tool_use_id) break; // skip sub-agent chatter; show only the main thread
        if (this.compacting) {
          // /compact's own output (e.g. "Error: No messages to compact"): kept for the summary line
          const text = msg.message.content.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join("\n");
          if (text) this.compacting.text = text;
          break;
        }
        this.perf?.mark("first");
        for (const block of msg.message.content) {
          if (block.type === "text") {
            // Already streamed → just send the final text so the UI can settle the block.
            if (this.liveTextBlocks > 0) {
              this.liveTextBlocks--;
              this.send({ type: "text_end", text: block.text });
            } else {
              this.send({ type: "text", text: block.text });
            }
          }
          else if (block.type === "tool_use") { this.perf?.tool(block.name); this.send({ type: "tool", id: block.id, name: block.name, input: block.input }); }
        }
        break;

      case "user":
        if (msg.parent_tool_use_id || this.compacting) break;
        for (const e of userEvents(msg.message.content, false)) this.send(e);
        break;

      case "result": {
        this.sessionId = msg.session_id;
        this.reported = true;
        const total = msg.total_cost_usd;
        const base = this.costBase;
        const valid = typeof total === "number" && total > 0;
        if (valid) {
          this.costTotals.set(msg.session_id, total);
          this.costBase = total;
        }
        const turnCost = valid && base !== undefined && total >= base ? total - base : undefined;
        const c = this.compacting;
        if (c) {
          this.compacting = undefined;
          const ok = !msg.is_error && c.before !== undefined;
          this.send({
            type: "compact_done", trigger: c.trigger, ok, before: c.before, after: c.after,
            costUsd: turnCost, sessionCostUsd: valid ? total : undefined,
            error: ok ? undefined : (c.text ?? (msg.subtype === "success" ? msg.result : msg.subtype)) || "Claude Code didn't compact.",
          });
          this.endTurn();
          void this.refreshContext(ok ? c.after : undefined);
          break;
        }
        const u = msg.usage;
        if (this.perf) {
          this.perf.mark("result");
          this.perf.claudeReported = msg.duration_ms;
          this.perf.apiReported = (msg as { duration_api_ms?: number }).duration_api_ms;
          this.perf.error = !!msg.is_error;
        }
        this.send({
          type: "done",
          isError: msg.is_error,
          result: msg.subtype === "success" ? msg.result : msg.subtype,
          costUsd: turnCost,
          sessionCostUsd: valid ? total : undefined,
          durationMs: msg.duration_ms,
          tokens: u ? {
            input: u.input_tokens ?? 0,
            cacheWrite: u.cache_creation_input_tokens ?? 0,
            cacheRead: u.cache_read_input_tokens ?? 0,
            output: u.output_tokens ?? 0,
          } : undefined,
        });
        this.endTurn();
        void this.refreshContext();
        break;
      }
    }
  }

  /** Claude Code reported the mode in effect. */
  private modeChanged(mode: PermissionMode | undefined) {
    if (!mode || mode === this.mode) return;
    this.mode = mode;
    // Leaving plan mode by approving the plan is Claude Code's doing, not a refusal: follow it.
    if (this.desiredMode === "plan" && mode !== "plan") this.desiredMode = mode;
    const differs = mode !== this.desiredMode;
    this.send({ type: "mode", mode, requested: this.desiredMode, note: differs ? refusedNote(this.desiredMode, mode) : undefined });
  }
}

// ---------- turning stored/streamed messages into UI events ----------

type Block = { type: string; [k: string]: any };

function assistantEvents(content: unknown): AgentEvent[] {
  if (!Array.isArray(content)) return [];
  const out: AgentEvent[] = [];
  for (const b of content as Block[]) {
    if (b.type === "text" && b.text) out.push({ type: "text", text: b.text });
    else if (b.type === "tool_use") out.push({ type: "tool", id: b.id, name: b.name, input: b.input });
  }
  return out;
}

/** Tool results always; the user's own prompts only when replaying history (live prompts are echoed by the server). */
function userEvents(content: unknown, includePrompts = true): AgentEvent[] {
  const out: AgentEvent[] = [];
  if (typeof content === "string") {
    const text = cleanPrompt(content);
    if (includePrompts && text) out.push({ type: "user", text });
    return out;
  }
  if (!Array.isArray(content)) return out;
  // A message with pictures: show them with its text.
  const images: PromptImage[] = includePrompts
    ? (content as Block[]).flatMap((b) => {
        const s = b.type === "image" ? (b as { source?: { type?: string; media_type?: string; data?: string } }).source : undefined;
        return s?.type === "base64" && s.data && (IMAGE_TYPES as readonly string[]).includes(s.media_type ?? "")
          ? [{ mediaType: s.media_type as PromptImage["mediaType"], data: s.data }] : [];
      })
    : [];
  let imagesShown = false;
  for (const b of content as Block[]) {
    if (b.type === "tool_result") {
      const text =
        typeof b.content === "string"
          ? b.content
          : ((b.content ?? []) as Block[]).map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");
      out.push({ type: "tool_result", id: b.tool_use_id, isError: !!b.is_error, content: String(text).slice(0, 4000) });
    } else if (includePrompts && b.type === "text") {
      const text = cleanPrompt(b.text);
      if (text || (images.length && !imagesShown)) {
        out.push({ type: "user", text, ...(images.length && !imagesShown ? { images } : {}) });
        imagesShown = true;
      }
    }
  }
  if (images.length && !imagesShown) out.push({ type: "user", text: "", images });
  return out;
}

/** Drops the file list RinAgent appends to prompts, and internal notices that start with a tag. */
function cleanPrompt(text: string): string {
  const t = text
    .replace(/\n*\(Note from RinAgent, not typed by the user:[\s\S]*$/, "")
    .replace(/\n*<referenced_files>[\s\S]*$/, "")
    .trim();
  return t.startsWith("<") ? "" : t;
}

export interface SessionSummary {
  sessionId: string;
  title: string;
  lastModified: number;
  gitBranch?: string;
}

const sessionTitle = (s: { customTitle?: string; summary?: string; firstPrompt?: string }) =>
  cleanPrompt(s.customTitle || s.summary || s.firstPrompt || "") || "(untitled session)";

/** One conversation's title (custom: you named it). */
export async function sessionTitleOf(ws: Workspace, sessionId: string): Promise<{ sessionId: string; title: string; custom: boolean } | null> {
  const s = await getSessionInfo(sessionId, { dir: primaryRoot(ws).path }).catch(() => undefined);
  return s ? { sessionId, title: sessionTitle(s), custom: !!s.customTitle?.trim() } : null;
}

/** Names a conversation. The name is saved in its transcript, so History and Claude Code's own resume list show it too. */
export async function renameWorkspaceSession(ws: Workspace, sessionId: string, title: string) {
  const name = title.replace(/\s+/g, " ").trim().slice(0, 120);
  if (!name) throw new Error("Give the conversation a name.");
  await renameSession(sessionId, name, { dir: primaryRoot(ws).path });
  return { sessionId, title: name, custom: true };
}

/** Past conversations started in this workspace's primary folder, newest first. */
export async function workspaceSessions(ws: Workspace, limit = 30): Promise<SessionSummary[]> {
  const list = await listSessions({ dir: primaryRoot(ws).path, limit }).catch(() => []);
  return list
    .sort((a, b) => b.lastModified - a.lastModified)
    .map((s) => ({
      sessionId: s.sessionId,
      title: sessionTitle(s),
      lastModified: s.lastModified,
      gitBranch: s.gitBranch,
    }));
}

const MODE_NAMES: Record<string, string> = {
  default: "Ask first", acceptEdits: "Accept edits", plan: "Plan only", auto: "Auto", dontAsk: "Don't ask", bypassPermissions: "Bypass permissions",
};
export function modeName(m: string) {
  return MODE_NAMES[m] ?? m;
}
function refusedNote(asked: PermissionMode, got: PermissionMode) {
  return asked === "auto"
    ? `Auto mode isn't available here (it depends on your account and model), so Claude stays in "${modeName(got)}".`
    : `Claude Code kept "${modeName(got)}" instead of "${modeName(asked)}".`;
}

// ---------- "always allow" choices ----------

const EDIT_TOOLS = ["Edit", "Write", "MultiEdit", "NotebookEdit"];

/**
 * The "always allow" choices for an approval card: Claude Code's own suggestions when it sends any
 * (only ones that allow something), else a conservative default that lasts for this conversation only.
 */
function alwaysChoices(toolName: string, input: Record<string, unknown>, suggestions?: PermissionUpdate[]): PermissionUpdate[] {
  const useful = (suggestions ?? []).filter((u) =>
    (u.type === "addRules" && u.behavior === "allow" && u.rules.length > 0) ||
    (u.type === "setMode" && (u.mode === "acceptEdits" || u.mode === "default")) ||
    u.type === "addDirectories");
  if (useful.length) return useful.slice(0, 3);
  if (EDIT_TOOLS.includes(toolName)) return [{ type: "setMode", mode: "acceptEdits", destination: "session" }];
  if (toolName === "Bash" && typeof input.command === "string" && input.command.trim()) {
    return [{ type: "addRules", behavior: "allow", destination: "session", rules: [{ toolName: "Bash", ruleContent: input.command.trim() }] }];
  }
  if (toolName === "AskUserQuestion") return [];
  return [{ type: "addRules", behavior: "allow", destination: "session", rules: [{ toolName }] }];
}

const SCOPES: Record<string, string> = {
  session: "in this conversation",
  localSettings: "in this project, on this computer",
  projectSettings: "in this project, for everyone using it",
  userSettings: "in all your projects",
  cliArg: "for this session",
};

/** Plain-language label for a permission update, for the card's button. */
function describeUpdate(u: PermissionUpdate): { label: string; scope: string } {
  const scope = SCOPES[u.destination] ?? u.destination;
  if (u.type === "setMode") return { label: u.mode === "acceptEdits" ? "Allow all file edits" : `Switch to ${modeName(u.mode)}`, scope };
  if (u.type === "addDirectories") return { label: `Allow access to ${u.directories.join(", ")}`, scope };
  if (u.type === "addRules") {
    const parts = u.rules.map((r) => {
      if (!r.ruleContent) return EDIT_TOOLS.includes(r.toolName) ? "file edits" : r.toolName;
      if (r.toolName === "Bash") {
        const prefix = r.ruleContent.match(/^(.*?):\*$/)?.[1];
        return prefix ? `\`${prefix} …\` commands` : `\`${r.ruleContent}\``;
      }
      return `${r.toolName} on ${r.ruleContent}`;
    });
    return { label: `Always allow ${parts.join(", ")}`, scope };
  }
  return { label: "Always allow this", scope };
}
