import { reportTiming } from './perf-client';
import { HttpClient } from '@angular/common/http';
import { NgZone, computed, signal } from '@angular/core';
import { Observable } from 'rxjs';
import type { ThemeService } from './theme.service';
import type { PromptImage } from './images';
import { ReactionKind, isTestCommand } from './nightcord';
import { rootColor } from './colors';
import {
  AlwaysOption, ContextSize, Entry, FileHit, FileStatus, PermissionMode, RootChanges, RootStatus, SessionSummary, isOpen,
} from './agent.service';

export interface SessionDeps {
  http: HttpClient; zone: NgZone; theme: ThemeService;
  /** Claude's character in this workspace ('' = none): its own theme's, or the theme menu's. */
  persona: () => string;
}

/** What a workspace tab is doing, for its tab and the window's status. */
export type SessionState = 'idle' | 'working' | 'needs-you' | 'done' | 'error' | 'disconnected';

/**
 * One open workspace: its own connection to the server (so its own Claude Code), conversation, status,
 * mode, @-mention file list and context meter. Each tab has one; AgentService points the page at the active one.
 */
export class WorkspaceSession {
  constructor(readonly workspaceId: string, private deps: SessionDeps) {}

  /** When Claude started the current run (for the tab's timer), 0 when idle. */
  readonly busySince = signal(0);
  /** A run finished while you weren't looking at this tab: shown on the tab until you open it. */
  readonly unseen = signal<'done' | 'error' | null>(null);
  private everConnected = false;
  readonly needsYou = computed(() =>
    this.entries().some((e) => (e.kind === 'permission' && !e.answered) || (e.kind === 'question' && !e.answers)));
  readonly state = computed<SessionState>(() => {
    if (this.everConnected && !this.connected()) return 'disconnected';
    if (this.needsYou()) return 'needs-you';
    if (this.busy()) return 'working';
    return this.unseen() ?? 'idle';
  });

  private sock?: WebSocket;
  private closed = false;

  readonly entries = signal<Entry[]>([]);
  readonly roots = signal<RootStatus[]>([]);
  readonly busy = signal(false);
  private readonly created = Date.now();
  /** Your next message, typed while Claude was working: sent as soon as Claude finishes. */
  readonly queued = signal<{ text: string; images?: PromptImage[] } | null>(null);
  /** Before Claude's first output in a turn: noting files for Undo ('snapshot'), or starting Claude Code ('claude'). */
  readonly starting = signal<'snapshot' | 'claude' | null>(null);
  /**
   * Opening an earlier conversation: the server reads its transcript (total 0 until it arrives), then it's drawn
   * here a slice at a time so the page stays responsive (done / total steps).
   */
  readonly opening = signal<{ id: string; title: string; since: number; done: number; total: number } | null>(null);
  private replayToken = 0;
  readonly connected = signal(false);
  readonly model = signal<string>('');
  readonly sessionId = signal<string>('');
  /** The conversation's name ('' until it has one), and whether you chose it. */
  readonly title = signal('');
  readonly customTitle = signal(false);
  /** Asks the server for the open conversation's name (Claude Code writes its own once the conversation gets going). */
  loadTitle() {
    const sid = this.sessionId();
    if (!sid) { this.title.set(''); this.customTitle.set(false); return; }
    this.deps.http.get<{ sessionId: string; title: string; custom: boolean }>(`/api/workspaces/${this.workspaceId}/sessions/${encodeURIComponent(sid)}`)
      .subscribe({
        next: (r) => { if (r.sessionId === this.sessionId()) { this.title.set(r.title === '(untitled session)' ? '' : r.title); this.customTitle.set(r.custom); } },
        error: () => { /* not saved yet: keep what we have */ },
      });
  }
  /** Names the open conversation. Resolves with the saved name, or rejects with the server's message. */
  rename(title: string): Promise<string> {
    const sid = this.sessionId();
    return new Promise((resolve, reject) => {
      if (!sid) return reject(new Error('Send a message first: the conversation is saved once it starts.'));
      this.deps.http.put<{ title: string }>(`/api/workspaces/${this.workspaceId}/sessions/${encodeURIComponent(sid)}`, { title }).subscribe({
        next: (r) => { this.title.set(r.title); this.customTitle.set(true); resolve(r.title); },
        error: (e) => reject(new Error(e?.error?.error ?? 'Could not rename the conversation.')),
      });
    });
  }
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
    const id = this.deps.theme.flair();
    if (!id || this.replaying) return;
    const text = this.deps.theme.extras(id)?.reactions[kind];
    if (text) this.push({ kind: 'reaction', text, emoji: this.deps.theme.current().emoji });
  }
  readonly refreshingFiles = signal(false);
  private statusTimer?: ReturnType<typeof setTimeout>;
  /** Chip colour for each repo alias in the open workspace, e.g. { fe: 'var(--fe)', api: '#b495ea' }. */
  readonly aliasColors = computed<Record<string, string>>(() =>
    Object.fromEntries(this.roots().map((r, i) => [r.alias, rootColor(r, i)])));











  /** Loads the file-list status; if a background refresh is running, checks again shortly. */
  loadFileStatus(attempt = 0) {
    const id = this.workspaceId;
    clearTimeout(this.statusTimer);
    this.deps.http.get<FileStatus>(`/api/workspaces/${id}/files/status`).subscribe({
      next: (s) => {
        if (this.closed) return;
        this.fileStatus.set(s);
        // keep asking while it's being built (a first listing of a big repo can take a while on Windows)
        const limit = s.builtAt ? 10 : 150;
        if ((s.refreshing || !s.builtAt) && attempt < limit) this.statusTimer = setTimeout(() => this.loadFileStatus(attempt + 1), s.builtAt ? 800 : 500);
      },
      error: () => this.fileStatus.set(null),
    });
  }

  /** Rebuilds the @-mention file list now. */
  refreshFiles(): Observable<FileStatus> {
    this.refreshingFiles.set(true);
    const r = this.deps.http.post<FileStatus>(`/api/workspaces/${this.workspaceId}/files/refresh`, {});
    r.subscribe({
      next: (s) => { this.fileStatus.set(s); this.refreshingFiles.set(false); },
      error: () => this.refreshingFiles.set(false),
    });
    return r;
  }

  searchFiles(q: string): Observable<FileHit[]> {
    return this.deps.http.get<FileHit[]>(`/api/workspaces/${this.workspaceId}/files`, { params: { q } });
  }

  /** Lost the connection: when the next try is (ms since epoch; 0 = not waiting), and how many tries so far. */
  readonly reconnect = signal<{ at: number; tries: number } | null>(null);
  /** Just reconnected (shown for a moment). */
  readonly reconnected = signal(false);
  private retryTimer?: ReturnType<typeof setTimeout>;

  /** Connects to the server and opens this workspace (once, when the tab is created). */
  connect() {
    const workspaceId = this.workspaceId;
    // First search builds the list; ask for it right away so the status shows up.
    this.deps.http.get(`/api/workspaces/${workspaceId}/files`, { params: { q: '' } }).subscribe({ complete: () => this.loadFileStatus() });
    this.openSocket();
  }

  /** One of your characters changed: Claude picks up the new voice (if it uses it) from the next message. */
  refreshVoice() { this.send({ type: 'voice' }); }

  /** Try again now instead of waiting. */
  retryNow() { if (!this.closed && !this.connected()) { clearTimeout(this.retryTimer); this.openSocket(); } }

  private openSocket() {
    const workspaceId = this.workspaceId;
    const again = this.everConnected;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const sock = new WebSocket(`${proto}://${location.host}/ws`);
    this.sock = sock;
    sock.onopen = () => this.deps.zone.run(() => {
      if (!again) reportTiming('Tab start: until connected', Date.now() - this.created);
      this.connected.set(true);
      this.everConnected = true;
      this.reconnect.set(null);
      // After a lost connection, carry on the conversation that's on screen.
      const sessionId = again && this.sessionId() ? this.sessionId() : undefined;
      sock.send(JSON.stringify({ type: 'open', workspaceId, autoCompactAt: this.deps.theme.autoCompactTokens(), persona: this.deps.persona(), voiceLevel: this.deps.theme.voiceLevel(), ...(sessionId ? { sessionId } : {}) }));
      if (again) {
        this.reconnected.set(true);
        setTimeout(() => this.reconnected.set(false), 2500);
        this.loadFileStatus();
      }
    });
    sock.onclose = () => this.deps.zone.run(() => {
      if (this.sock !== sock) return;
      const wasBusy = this.busy();
      this.connected.set(false); this.busy.set(false); this.starting.set(null);
      if (wasBusy) {
        this.entries.update((l) => l.map((x) => (x.kind === 'text' && x.live ? { ...x, live: false } : x)));
        this.push({ kind: 'error', text: 'Lost the connection to RinAgent while Claude was working, so that reply stopped. Once it reconnects, your next message carries on the conversation.' });
      }
      if (this.closed) return;
      // Try again: after 1 s, then 2, 4, 8, and every 10 s after that.
      const tries = (this.reconnect()?.tries ?? 0) + 1;
      const wait = Math.min(10_000, 1000 * 2 ** Math.max(0, tries - 1));
      this.reconnect.set({ at: Date.now() + wait, tries });
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => this.openSocket(), wait);
    });
    sock.onmessage = (ev) => this.deps.zone.run(() => this.onEvent(JSON.parse(ev.data)));
  }

  /** Closes the tab's connection (the server stops this workspace's Claude Code). */
  close() {
    this.closed = true;
    clearTimeout(this.retryTimer);
    clearTimeout(this.statusTimer);
    this.sock?.close();
    this.sock = undefined;
  }

  /** Holds a message until Claude finishes; a second one while waiting is added to it. */
  queue(msg: { text: string; images?: PromptImage[] }) {
    const q = this.queued();
    this.queued.set(q ? { text: [q.text, msg.text].filter(Boolean).join('\n\n'), images: [...(q.images ?? []), ...(msg.images ?? [])] } : msg);
  }
  private sendQueued() {
    const q = this.queued();
    if (!q || this.busy() || !this.connected()) return;
    this.queued.set(null);
    this.prompt(q);
  }
  /** "Stop and send now": stops Claude; the queued message goes out once it has stopped. */
  stopAndSend() { if (this.queued()) this.interrupt(); }

  prompt(msg: { text: string; images?: PromptImage[] }) {
    // The voice goes with every message, so a change made just before sending always applies to it.
    this.send({ type: 'prompt', text: msg.text, persona: this.deps.persona(), voiceLevel: this.deps.theme.voiceLevel(), ...(msg.images?.length ? { images: msg.images } : {}) });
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
  newSession() { this.queued.set(null); this.replayToken++; this.opening.set(null); this.entries.set([]); this.sessionId.set(''); this.title.set(''); this.customTitle.set(false); this.testsFailing = false; this.send({ type: 'new' }); }
  resume(sessionId: string, title = '') {
    this.replayToken++;
    this.opening.set({ id: sessionId, title, since: Date.now(), done: 0, total: 0 });
    this.send({ type: 'resume', sessionId });
  }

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

  /** Sends a setting change (auto-compact, voice) to this tab's server session. */
  send(msg: unknown) {
    if (this.sock?.readyState === WebSocket.OPEN) this.sock.send(JSON.stringify(msg));
  }

  /**
   * Replays a saved conversation. Steps are drawn in ~12 ms slices with a pause between them, so the page repaints
   * (and the progress counts up) instead of freezing on a long conversation. A short one finishes in the first slice.
   */
  private replayHistory(sessionId: string, events: any[]) {
    const token = ++this.replayToken;
    this.entries.set([]);
    this.sessionId.set(sessionId);
    this.title.set(''); this.customTitle.set(false); this.loadTitle();
    const was = this.opening();
    const readAt = Date.now();
    if (was?.since) reportTiming('Opening a conversation: reading it', readAt - was.since, `${events.length} steps`);
    this.opening.set({ id: sessionId, title: was?.title ?? '', since: was?.since ?? Date.now(), done: 0, total: events.length });
    let i = 0;
    const slice = () => {
      if (token !== this.replayToken) return; // another conversation was opened, or a new one started
      const t0 = performance.now();
      this.replaying = true;
      try { while (i < events.length && performance.now() - t0 < 12) this.onEvent(events[i++]); } finally { this.replaying = false; }
      if (i < events.length) {
        this.opening.update((o) => (o ? { ...o, done: i } : o));
        setTimeout(slice, 0);
        return;
      }
      this.testsFailing = false;
      this.opening.set(null);
      reportTiming('Opening a conversation: drawing it', Date.now() - readAt, `${events.length} steps`);
    };
    slice();
  }

  private push(e: Entry) { const x = this.replaying ? { ...e, quiet: true } : e; this.entries.update((list) => [...list, x]); }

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
        if (e.busy && !this.busy()) this.busySince.set(Date.now());
        if (!e.busy && this.busy()) {
          this.busySince.set(0); queueMicrotask(() => this.noteFinished());
          if (!this.customTitle()) setTimeout(() => this.loadTitle(), 800); // a first reply often brings Claude's own title
        }
        this.busy.set(e.busy);
        if (!e.busy) this.starting.set(null);
        if (!e.busy && this.queued()) setTimeout(() => this.sendQueued(), 0); // after the turn's last events
        if (!e.busy) this.entries.update((l) => l.map((x) => (x.kind === 'text' && x.live ? { ...x, live: false } : x)));
        break;
      case 'session': {
        const changed = e.sessionId !== this.sessionId();
        this.model.set(e.model); this.sessionId.set(e.sessionId);
        if (changed) { this.title.set(''); this.customTitle.set(false); this.loadTitle(); }
        break;
      }
      case 'history': this.replayHistory(e.sessionId, e.events ?? []); break;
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
      case 'starting': this.starting.set(e.step ?? null); break;
      case 'impact_note': this.push({ kind: 'impact', id: e.id, note: e.note }); break;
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
        if (this.opening()?.total === 0) this.opening.set(null); // the server couldn't open it
        this.entries.update((l) => l.map((x) => (x.kind === 'turn' && x.working ? { ...x, working: false } : x)));
        this.push({ kind: 'error', text: e.message });
        break;
    }
  }

  changes(): Observable<RootChanges[]> {
    return this.deps.http.get<RootChanges[]>(`/api/workspaces/${this.workspaceId}/changes`);
  }

  sessions(): Observable<SessionSummary[]> {
    return this.deps.http.get<SessionSummary[]>(`/api/workspaces/${this.workspaceId}/sessions`);
  }

  /** Called by AgentService: whether this tab is the one on screen (and the window is visible). */
  watched = true;
  /** Remember a finished run if nobody was watching this tab. */
  private noteFinished() {
    if (this.watched) return;
    const last = this.entries().at(-1);
    const failed = last?.kind === 'error' || (last?.kind === 'done' && last.isError);
    this.unseen.set(failed ? 'error' : 'done');
  }
}
