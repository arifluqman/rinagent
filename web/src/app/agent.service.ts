import { Injectable, NgZone, computed, effect, inject, signal, untracked } from '@angular/core';
import { ThemeService } from './theme.service';
import type { PromptImage } from './images';
import { REACTIONS, ReactionKind, isTestCommand } from './nightcord';
import { ColorName, rootColor } from './colors';
import { HttpClient } from '@angular/common/http';
import { Observable } from 'rxjs';

export interface WorkspaceRoot { alias: string; label: string; path: string; color?: ColorName; }
export interface TaskInfo { name: string; branch: string; parentId: string; }
export interface Workspace { id: string; name: string; roots: WorkspaceRoot[]; primary: string; color?: ColorName; task?: TaskInfo; permissionMode?: PermissionMode; }
export interface RootStatus extends WorkspaceRoot { primary: boolean; branch: string | null; detached: boolean; dirty: number; }
export interface FileHit { alias: string; rel: string; mention: string; }
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto';
/** What each mode is called on screen. */
export const MODE_NAMES: Record<string, string> = {
  default: 'Ask first', acceptEdits: 'Accept edits', plan: 'Plan only', auto: 'Auto', dontAsk: "Don't ask", bypassPermissions: 'Bypass permissions',
};
export interface WorkspaceConfig { id?: string; name: string; roots: WorkspaceRoot[]; primary: string; permissionMode: PermissionMode; color?: ColorName; task?: TaskInfo; }
export interface FolderEntry { name: string; path: string; isGitRepo: boolean; }
export interface FolderListing { path: string | null; parent: string | null; isGitRepo: boolean; folders: FolderEntry[]; }
export interface FileDiff { path: string; patch: string; added: number; removed: number; created: boolean; }
export interface ChangedFile { path: string; status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'; added: number; removed: number; patch: string; }
export interface RootChanges { alias: string; label: string; path: string; error?: string; files: ChangedFile[]; }
export interface Question { question: string; header: string; options: { label: string; description: string; preview?: string }[]; multiSelect: boolean; }
/** An "always allow" choice on an approval card. */
export interface AlwaysOption { index: number; label: string; scope: string; }
export interface RootFileStatus { alias: string; label: string; count: number; error?: string; }
export interface FileStatus { total: number; roots: RootFileStatus[]; builtAt: number; buildMs: number; refreshing: boolean; }
/** A file a turn changed (alias = which repo). */
/** One turn's token counts (main agent). */
export interface TurnTokens { input: number; cacheWrite: number; cacheRead: number; output: number }
export interface TurnFile { alias: string; path: string; status: 'added' | 'modified' | 'deleted'; }
/** What happened when a turn was undone or redone. */
export interface UndoResult { redo: boolean; restored: TurnFile[]; skipped: TurnFile[]; failed: (TurnFile & { error: string })[]; }
export interface SessionSummary { sessionId: string; title: string; lastModified: number; gitBranch?: string; }

/** `quiet`: added by replaying History, so it appears without the entrance animation. */
export type Entry = { quiet?: boolean } & (
  | { kind: 'user'; text: string; images?: PromptImage[] }
  | { kind: 'text'; text: string; live?: boolean }
  | { kind: 'tool'; id: string; name: string; input: any; result?: string; isError?: boolean; open?: boolean; diff?: FileDiff }
  | { kind: 'permission'; id: string; toolName: string; input: any; answered?: 'allow' | 'deny'; always?: AlwaysOption[]; alwaysChosen?: AlwaysOption; shownAt?: number }
  | { kind: 'question'; id: string; questions: Question[]; answers?: Record<string, string> }
  | { kind: 'done'; isError: boolean; costUsd?: number; sessionCostUsd?: number; durationMs?: number; tokens?: TurnTokens }
  | { kind: 'error'; text: string }
  /** Files a turn changed, with Undo / Redo. `undone`: the turn's changes are currently undone. */
  | { kind: 'turn'; turn: string; files: TurnFile[]; undone?: boolean; working?: boolean; result?: UndoResult }
  /** A one-line reaction from the member whose voice is on (tests fixed, undo, compacted…). */
  | { kind: 'reaction'; text: string; emoji: string }
  /** Compaction. trigger 'claude': Claude Code did it on its own (near the limit). */
  | { kind: 'compact'; trigger: 'manual' | 'auto' | 'claude'; state: 'running' | 'done' | 'failed'; tokens?: number;
      before?: number; after?: number; costUsd?: number; error?: string }
);

/** How big the conversation is (tokens). used undefined = not known yet. */
export interface ContextSize { used?: number; max?: number; claudeAutoAt?: number; autoCompactAt: number }

@Injectable({ providedIn: 'root' })
export class AgentService {
  private http = inject(HttpClient);
  private zone = inject(NgZone);
  private theme = inject(ThemeService);

  constructor() {
    setInterval(() => this.now.set(Date.now()), 15_000);
    // Auto-compact setting → server (the 'open' message carries it too, for new connections).
    effect(() => {
      const tokens = this.theme.autoCompactTokens();
      untracked(() => this.send({ type: 'autocompact', tokens }));
    });
    // "Claude's voice" → server (takes effect from the next message).
    effect(() => {
      const persona = this.theme.persona();
      const voiceLevel = this.theme.voiceLevel();
      untracked(() => this.send({ type: 'persona', persona, voiceLevel }));
    });
  }

  private sock?: WebSocket;
  private workspaceId?: string;
  /** The open workspace's id (for requests made outside this service). */
  currentWorkspaceId() { return this.workspaceId; }

  readonly entries = signal<Entry[]>([]);
  readonly roots = signal<RootStatus[]>([]);
  readonly busy = signal(false);
  readonly connected = signal(false);
  readonly model = signal<string>('');
  readonly sessionId = signal<string>('');
  /** Permission mode in effect, as Claude Code reports it. */
  readonly mode = signal<string>('default');
  /** Set while a mode switch is on its way. */
  readonly modeSwitching = signal(false);
  /** Why the mode differs from what was asked for (e.g. auto isn't available). */
  readonly modeNote = signal('');
  /** The @-mention file list: counts per folder and when it was last refreshed. */
  readonly fileStatus = signal<FileStatus | null>(null);
  readonly context = signal<ContextSize | null>(null);
  /** For the "tests pass again" reaction: a test run failed earlier, and a passing one would be news. */
  private testsFailing = false;
  private pendingReaction?: ReactionKind;
  private replaying = false;

  /** Adds a reaction line if Claude's voice is on (never while replaying History). */
  private react(kind: ReactionKind) {
    const id = this.theme.flair();
    if (!id || this.replaying) return;
    this.push({ kind: 'reaction', text: REACTIONS[id as keyof typeof REACTIONS][kind], emoji: this.theme.current().emoji });
  }
  readonly refreshingFiles = signal(false);
  /** Ticks every 15 s so "updated 2m ago" stays current. */
  readonly now = signal(Date.now());
  private statusTimer?: ReturnType<typeof setTimeout>;
  /** Chip colour for each repo alias in the open workspace, e.g. { fe: 'var(--fe)', api: '#b495ea' }. */
  readonly aliasColors = computed<Record<string, string>>(() =>
    Object.fromEntries(this.roots().map((r, i) => [r.alias, rootColor(r, i)])));

  workspaces(): Observable<Workspace[]> {
    return this.http.get<Workspace[]>('/api/workspaces');
  }

  getWorkspace(id: string): Observable<WorkspaceConfig> {
    return this.http.get<WorkspaceConfig>(`/api/workspaces/${id}`);
  }

  saveWorkspace(ws: WorkspaceConfig): Observable<WorkspaceConfig> {
    return ws.id
      ? this.http.put<WorkspaceConfig>(`/api/workspaces/${ws.id}`, ws)
      : this.http.post<WorkspaceConfig>('/api/workspaces', ws);
  }

  deleteWorkspace(id: string, opts: { removeWorktrees?: boolean; force?: boolean } = {}): Observable<unknown> {
    const params: Record<string, string> = {};
    if (opts.removeWorktrees) params['removeWorktrees'] = '1';
    if (opts.force) params['force'] = '1';
    return this.http.delete(`/api/workspaces/${id}`, { params });
  }

  createTask(baseId: string, name: string, branchPrefix: string): Observable<Workspace> {
    return this.http.post<Workspace>(`/api/workspaces/${baseId}/tasks`, { name, branchPrefix });
  }

  folders(path?: string): Observable<FolderListing> {
    return this.http.get<FolderListing>('/api/folders', { params: path ? { path } : {} });
  }

  changes(): Observable<RootChanges[]> {
    return this.http.get<RootChanges[]>(`/api/workspaces/${this.workspaceId}/changes`);
  }

  sessions(): Observable<SessionSummary[]> {
    return this.http.get<SessionSummary[]>(`/api/workspaces/${this.workspaceId}/sessions`);
  }

  info(): Observable<{ app: string; version: number; pid: number; started: string }> {
    return this.http.get<{ app: string; version: number; pid: number; started: string }>('/api/info');
  }

  guide(): Observable<string> {
    return this.http.get('/api/guide', { responseType: 'text' });
  }

  /** Loads the file-list status; if a background refresh is running, checks again shortly. */
  loadFileStatus(attempt = 0) {
    if (!this.workspaceId) return;
    const id = this.workspaceId;
    clearTimeout(this.statusTimer);
    this.http.get<FileStatus>(`/api/workspaces/${id}/files/status`).subscribe({
      next: (s) => {
        if (id !== this.workspaceId) return;
        this.fileStatus.set(s);
        if ((s.refreshing || !s.builtAt) && attempt < 10) this.statusTimer = setTimeout(() => this.loadFileStatus(attempt + 1), 800);
      },
      error: () => this.fileStatus.set(null),
    });
  }

  /** Rebuilds the @-mention file list now. */
  refreshFiles(): Observable<FileStatus> {
    this.refreshingFiles.set(true);
    const r = this.http.post<FileStatus>(`/api/workspaces/${this.workspaceId}/files/refresh`, {});
    r.subscribe({
      next: (s) => { this.fileStatus.set(s); this.refreshingFiles.set(false); },
      error: () => this.refreshingFiles.set(false),
    });
    return r;
  }

  searchFiles(q: string): Observable<FileHit[]> {
    return this.http.get<FileHit[]>(`/api/workspaces/${this.workspaceId}/files`, { params: { q } });
  }

  open(workspaceId: string) {
    this.workspaceId = workspaceId;
    this.entries.set([]);
    this.fileStatus.set(null);
    this.context.set(null);
    // First search builds the list; ask for it right away so the status shows up.
    this.http.get(`/api/workspaces/${workspaceId}/files`, { params: { q: '' } }).subscribe({ complete: () => this.loadFileStatus() });
    this.sock?.close();
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const sock = new WebSocket(`${proto}://${location.host}/ws`);
    this.sock = sock;
    sock.onopen = () => this.zone.run(() => {
      this.connected.set(true);
      sock.send(JSON.stringify({ type: 'open', workspaceId, autoCompactAt: this.theme.autoCompactTokens(), persona: this.theme.persona(), voiceLevel: this.theme.voiceLevel() }));
    });
    sock.onclose = () => this.zone.run(() => {
      if (this.sock === sock) { this.connected.set(false); this.busy.set(false); }
    });
    sock.onmessage = (ev) => this.zone.run(() => this.onEvent(JSON.parse(ev.data)));
  }

  prompt(msg: { text: string; images?: PromptImage[] }) {
    // The voice goes with every message, so a change made just before sending always applies to it.
    this.send({ type: 'prompt', text: msg.text, persona: this.theme.persona(), voiceLevel: this.theme.voiceLevel(), ...(msg.images?.length ? { images: msg.images } : {}) });
  }
  /** Switch permission mode; works while Claude is working too. */
  setMode(mode: PermissionMode) {
    this.modeSwitching.set(true);
    this.modeNote.set('');
    this.send({ type: 'mode', mode });
  }
  interrupt() { this.send({ type: 'interrupt' }); }
  /** Replace the conversation so far with a summary, so later messages send less. */
  compact() { this.send({ type: 'compact' }); }
  newSession() { this.entries.set([]); this.sessionId.set(''); this.testsFailing = false; this.send({ type: 'new' }); }
  resume(sessionId: string) { this.send({ type: 'resume', sessionId }); }

  /** Allow or deny an approval card; `always` = one of its "always allow" choices. */
  answer(entry: Extract<Entry, { kind: 'permission' }>, allow: boolean, always?: AlwaysOption) {
    this.send({ type: 'permission', id: entry.id, allow, always: always?.index });
    this.patch((e) => e.kind === 'permission' && e.id === entry.id, { answered: allow ? 'allow' : 'deny', alwaysChosen: always });
  }

  answerQuestion(entry: Extract<Entry, { kind: 'question' }>, reply: { answers: Record<string, string> | null; notes?: Record<string, string> }) {
    this.send({ type: 'answer', id: entry.id, answers: reply.answers, notes: reply.notes });
    this.patch((e) => e.kind === 'question' && e.id === entry.id, { answers: reply.answers ?? {} });
  }

  /** Puts back the files a turn changed (or, with redo, re-applies them). */
  undoTurn(entry: Extract<Entry, { kind: 'turn' }>, redo = false) {
    if (entry.working) return;
    this.send({ type: 'undo', turn: entry.turn, redo });
    this.patch((e) => e.kind === 'turn' && e.turn === entry.turn, { working: true });
  }

  toggle(entry: Extract<Entry, { kind: 'tool' }>) {
    this.patch((e) => e.kind === 'tool' && e.id === entry.id, { open: !isOpen(entry) });
  }

  private send(msg: unknown) {
    if (this.sock?.readyState === WebSocket.OPEN) this.sock.send(JSON.stringify(msg));
  }

  private push(e: Entry) { this.entries.update((list) => [...list, e]); }

  private patch(match: (e: Entry) => boolean, changes: Partial<Entry>) {
    this.entries.update((list) => list.map((e) => (match(e) ? ({ ...e, ...changes } as Entry) : e)));
  }

  private onEvent(e: any) {
    switch (e.type) {
      case 'status': this.roots.set(e.roots); break;
      case 'mode':
        this.mode.set(e.mode);
        this.modeSwitching.set(false);
        this.modeNote.set(e.note ?? '');
        break;
      case 'busy':
        this.busy.set(e.busy);
        if (!e.busy) this.entries.update((l) => l.map((x) => (x.kind === 'text' && x.live ? { ...x, live: false } : x)));
        break;
      case 'session': this.model.set(e.model); this.sessionId.set(e.sessionId); break;
      case 'history':
        // replay a saved conversation
        this.entries.set([]);
        this.sessionId.set(e.sessionId);
        this.replaying = true;
        try { for (const ev of e.events) this.onEvent(ev); } finally { this.replaying = false; }
        this.testsFailing = false;
        this.entries.update((l) => l.map((x) => ({ ...x, quiet: true })));
        break;
      case 'file_diff':
        this.patch((x) => x.kind === 'tool' && x.id === e.id,
          { diff: { path: e.path, patch: e.patch, added: e.added, removed: e.removed, created: e.created } });
        break;
      case 'user': this.push({ kind: 'user', text: e.text, images: e.images }); break;
      case 'text': this.push({ kind: 'text', text: e.text }); break;
      case 'text_start': this.push({ kind: 'text', text: e.text, live: true }); break;
      case 'text_delta': {
        // append to the newest live block
        const list = this.entries();
        for (let i = list.length - 1; i >= 0; i--) {
          const x = list[i];
          if (x.kind === 'text' && x.live) {
            const copy = list.slice();
            copy[i] = { ...x, text: x.text + e.text };
            this.entries.set(copy);
            break;
          }
        }
        break;
      }
      case 'text_end': {
        // settle the oldest live block with the final text
        const i = this.entries().findIndex((x) => x.kind === 'text' && !!x.live);
        if (i < 0) { this.push({ kind: 'text', text: e.text }); break; }
        const copy = this.entries().slice();
        copy[i] = { kind: 'text', text: e.text };
        this.entries.set(copy);
        break;
      }
      case 'tool': this.push({ kind: 'tool', id: e.id, name: e.name, input: e.input }); break;
      case 'tool_result': {
        this.patch((x) => x.kind === 'tool' && x.id === e.id, { result: e.content, isError: e.isError });
        const tool = this.entries().find((x): x is Extract<Entry, { kind: 'tool' }> => x.kind === 'tool' && x.id === e.id);
        if (tool && /^(Bash|PowerShell)$/.test(tool.name) && isTestCommand(tool.input?.command)) {
          if (e.isError) this.testsFailing = true;
          else if (this.testsFailing) { this.testsFailing = false; this.pendingReaction = 'testsFixed'; }
        }
        break;
      }
      case 'question': this.push({ kind: 'question', id: e.id, questions: e.questions }); break;
      case 'permission': this.push({ kind: 'permission', id: e.id, toolName: e.toolName, input: e.input, always: e.always ?? [], shownAt: Date.now() }); break;
      case 'context': this.context.set(e); break;
      case 'compact_start': this.push({ kind: 'compact', trigger: e.trigger, state: 'running', tokens: e.tokens }); break;
      case 'compact_done':
        this.patch((x) => x.kind === 'compact' && x.state === 'running', {
          state: e.ok ? 'done' : 'failed', before: e.before, after: e.after, costUsd: e.costUsd, error: e.error,
        });
        if (e.ok) this.react('compacted');
        break;
      case 'compacted': this.push({ kind: 'compact', trigger: 'claude', state: 'done', before: e.before, after: e.after }); break;
      case 'turn_changes': this.push({ kind: 'turn', turn: e.turn, files: e.files }); break;
      case 'undo_result':
        this.patch((x) => x.kind === 'turn' && x.turn === e.turn, {
          working: false,
          // undone if anything was put back; a redo that put anything back re-applies the turn
          ...(e.restored.length ? { undone: !e.redo } : {}),
          result: { redo: e.redo, restored: e.restored, skipped: e.skipped, failed: e.failed },
        });
        if (e.restored.length) this.react(e.redo ? 'redo' : 'undo');
        break;
      case 'done':
        setTimeout(() => this.loadFileStatus(), 600); // the server refreshes the file list after each run
        this.push({ kind: 'done', isError: e.isError, costUsd: e.costUsd, sessionCostUsd: e.sessionCostUsd, durationMs: e.durationMs, tokens: e.tokens });
        if (this.pendingReaction) { this.react(this.pendingReaction); this.pendingReaction = undefined; }
        break;
      case 'error':
        this.entries.update((l) => l.map((x) => (x.kind === 'turn' && x.working ? { ...x, working: false } : x)));
        this.push({ kind: 'error', text: e.message });
        break;
    }
  }
}

/** One-line summary of a tool call, like Claude Code shows in the terminal. */
export function toolSummary(name: string, input: any): string {
  if (!input || typeof input !== 'object') return '';
  if (name === 'AskUserQuestion') return input.questions?.[0]?.question ?? '';
  if (name === 'ExitPlanMode') return 'plan ready for review';
  return input.file_path ?? input.command ?? input.pattern ?? input.path ?? input.url ?? input.description ?? '';
}

/** Edit cards start open (so you see the diff); everything else starts closed. */
export function isOpen(e: Extract<Entry, { kind: 'tool' }>): boolean {
  return e.open ?? !!e.diff;
}

/** "just now", "45s ago", "3m ago", "2h ago" */
export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}
