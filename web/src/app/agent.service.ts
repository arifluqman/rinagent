/** A theme's id: a Nightcord member, or "c-…" for one of your own characters. */
type ThemeId = string;
import { Injectable, NgZone, computed, effect, inject, signal, untracked } from '@angular/core';
import { WorkspaceSession } from './session';
import { ThemeService } from './theme.service';
import type { PromptImage } from './images';
import { ColorName } from './colors';
import { HttpClient } from '@angular/common/http';
import { EMPTY, Observable, of } from 'rxjs';

export interface WorkspaceRoot { alias: string; label: string; path: string; color?: ColorName; }
export interface TaskInfo { name: string; branch: string; parentId: string; }
export interface Workspace { id: string; name: string; roots: WorkspaceRoot[]; primary: string; color?: ColorName; theme?: ThemeId; codeMap?: boolean; task?: TaskInfo; permissionMode?: PermissionMode; }
export interface RootStatus extends WorkspaceRoot { primary: boolean; branch: string | null; detached: boolean; dirty: number; }
export interface FileHit { alias: string; rel: string; mention: string; }
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'auto';
/** What each mode is called on screen. */
export const MODE_NAMES: Record<string, string> = {
  default: 'Ask first', acceptEdits: 'Accept edits', plan: 'Plan only', auto: 'Auto', dontAsk: "Don't ask", bypassPermissions: 'Bypass permissions',
};
export interface WorkspaceConfig { id?: string; name: string; roots: WorkspaceRoot[]; primary: string; permissionMode: PermissionMode; color?: ColorName; theme?: ThemeId; codeMap?: boolean; task?: TaskInfo; }
export interface FolderEntry { name: string; path: string; isGitRepo: boolean; }
export interface FolderListing { path: string | null; parent: string | null; isGitRepo: boolean; folders: FolderEntry[]; }
export interface FileDiff { path: string; patch: string; added: number; removed: number; created: boolean; }
export interface ChangedFile { path: string; oldPath?: string; status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'; added: number; removed: number; patch: string; }
export interface CommitRow {
  alias: string; sha: string; short: string; author: string; time: number; subject: string; refs: string[];
  merge: boolean; pushed: boolean | null; claude: boolean;
}
export interface RepoLogInfo { alias: string; label: string; branch: string | null; upstream: string | null; error?: string }
export interface CommitLog { repo: RepoLogInfo; commits: CommitRow[]; skip: number; more: boolean; unpushedCount: number }
export interface CommitDetail { sha: string; body: string; parents: number; files: ChangedFile[]; trimmed: boolean }
export interface CommitResult { alias: string; label: string; ok: boolean; sha?: string; files: number; error?: string }
/** Files to commit, per folder alias. */
export type FilePick = Record<string, string[]>;
/** Progress while one repo is scanned. */
export type ScanProgress = { phase: 'diff' } | { phase: 'untracked'; done: number; total: number };
export interface RootChanges { alias: string; label: string; path: string; error?: string; files: ChangedFile[]; }
export interface Question { question: string; header: string; options: { label: string; description: string; preview?: string }[]; multiSelect: boolean; }
/** An "always allow" choice on an approval card. */
export interface AlwaysOption { index: number; label: string; scope: string; }
export interface RootFileStatus { alias: string; label: string; count: number; error?: string; }
export interface FileStatus { total: number; roots: RootFileStatus[]; builtAt: number; buildMs: number; refreshing: boolean; listing?: { done: number; total: number; since: number }; }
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
  | { kind: 'impact'; id: string; note: CommitNote }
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

/**
 * The page's view of RinAgent: every open workspace tab (WorkspaceSession), and the active one's state
 * under the same names the page always used. Requests not tied to a tab (workspaces, folders, the guide) live here too.
 */
@Injectable({ providedIn: 'root' })
export class AgentService {
  private http = inject(HttpClient);
  private zone = inject(NgZone);
  private theme = inject(ThemeService);

  /** Open workspace tabs, in order, and the one on screen. */
  readonly tabs = signal<WorkspaceSession[]>([]);
  readonly active = signal<WorkspaceSession | null>(null);

  constructor() {
    setInterval(() => this.now.set(Date.now()), 15_000);
    // Settings that apply to every tab's server session.
    effect(() => {
      const tokens = this.theme.autoCompactTokens();
      untracked(() => this.tabs().forEach((s) => s.send({ type: 'autocompact', tokens })));
    });
    // Claude's voice, per tab: each workspace's own theme, or the theme menu's.
    const sentPersona = new WeakMap<WorkspaceSession, string>();
    effect(() => {
      const voiceLevel = this.theme.voiceLevel();
      for (const s of this.tabs()) {
        const persona = this.theme.personaFor(this.workspaceThemes()[s.workspaceId]);
        const key = `${persona}|${voiceLevel}`;
        if (sentPersona.get(s) === key) continue;
        const first = !sentPersona.has(s);
        sentPersona.set(s, key);
        if (!first) untracked(() => s.send({ type: 'persona', persona, voiceLevel })); // a new tab sends it when it opens
      }
    });
    // The page wears the active workspace's theme.
    effect(() => {
      const a = this.active();
      const own = a ? this.workspaceThemes()[a.workspaceId] ?? null : null;
      untracked(() => this.theme.setOverride(own));
    });
    // A tab counts as watched when it's the active one and the window is visible.
    const watch = () => { const a = this.active(); this.tabs().forEach((s) => (s.watched = s === a && !document.hidden)); if (a && !document.hidden) a.unseen.set(null); };
    effect(() => { this.active(); this.tabs(); untracked(watch); });
    document.addEventListener('visibilitychange', () => this.zone.run(watch));
    window.addEventListener('focus', () => this.zone.run(watch));
  }

  /** Ticks every 15 s so "updated 2m ago" stays current. */
  readonly now = signal(Date.now());

  // ---- the active tab, as the rest of the page sees it ----
  readonly entries = computed(() => this.active()?.entries() ?? []);
  /** Lost the connection: next try and tries so far (see Session.reconnect). */
  readonly reconnect = computed(() => this.active()?.reconnect() ?? null);
  readonly reconnected = computed(() => this.active()?.reconnected() ?? false);
  retryNow() { this.active()?.retryNow(); }
  /** After editing a character: every tab picks up the new voice. */
  refreshVoices() { for (const s of this.tabs()) s.refreshVoice(); }
  readonly roots = computed(() => this.active()?.roots() ?? []);
  readonly busy = computed(() => this.active()?.busy() ?? false);
  readonly starting = computed(() => this.active()?.starting() ?? null);
  readonly connected = computed(() => this.active()?.connected() ?? false);
  readonly model = computed(() => this.active()?.model() ?? '');
  readonly sessionTitle = computed(() => this.active()?.title() ?? '');
  readonly sessionTitleCustom = computed(() => this.active()?.customTitle() ?? false);
  renameSession(title: string) { return this.active()?.rename(title) ?? Promise.reject(new Error('No workspace open.')); }
  readonly sessionId = computed(() => this.active()?.sessionId() ?? '');
  /** Permission mode in effect, as Claude Code reports it. */
  readonly mode = computed(() => this.active()?.mode() ?? 'default');
  /** Set while a mode switch is on its way. */
  readonly modeSwitching = computed(() => this.active()?.modeSwitching() ?? false);
  /** Why the mode differs from what was asked for (e.g. auto isn't available). */
  readonly modeNote = computed(() => this.active()?.modeNote() ?? '');
  clearModeNote() { this.active()?.modeNote.set(''); }
  /** The @-mention file list: counts per folder and when it was last refreshed. */
  readonly fileStatus = computed(() => this.active()?.fileStatus() ?? null);
  readonly context = computed(() => this.active()?.context() ?? null);
  readonly refreshingFiles = computed(() => this.active()?.refreshingFiles() ?? false);
  /** Chip colour for each repo alias in the open workspace, e.g. { fe: 'var(--fe)', api: '#b495ea' }. */
  readonly aliasColors = computed<Record<string, string>>(() => this.active()?.aliasColors() ?? {});
  /** The open workspace's id (for requests made outside this service). */
  currentWorkspaceId() { return this.active()?.workspaceId; }

  // ---- tabs ----
  private makeSession(id: string) {
    return new WorkspaceSession(id, {
      http: this.http, zone: this.zone, theme: this.theme,
      persona: () => this.theme.personaFor(this.workspaceThemes()[id]),
    });
  }

  /** Each workspace's own theme (workspaces without one aren't listed). Kept up to date by setWorkspaceList. */
  readonly workspaceThemes = signal<Record<string, ThemeId>>({});
  setWorkspaceList(list: Workspace[]) {
    this.workspaceThemes.set(Object.fromEntries(list.filter((w) => w.theme).map((w) => [w.id, w.theme!])));
  }
  /** Gives a workspace its own theme (null = follow the theme menu), and saves it. */
  setWorkspaceTheme(id: string, theme: ThemeId | null) {
    this.workspaceThemes.update((m) => { const n = { ...m }; if (theme) n[id] = theme; else delete n[id]; return n; });
    this.getWorkspace(id).subscribe((ws) => {
      const { theme: _old, ...rest } = ws;
      this.saveWorkspace(theme ? { ...rest, theme } : rest).subscribe();
    });
  }

  /** Opens a workspace in a tab (or goes to its tab if it's already open). */
  openTab(workspaceId: string, activate = true) {
    let s = this.tabs().find((t) => t.workspaceId === workspaceId);
    if (!s) {
      s = this.makeSession(workspaceId);
      this.tabs.update((l) => [...l, s!]);
      s.connect();
    }
    if (activate) this.active.set(s);
    this.saveTabs();
  }

  activate(s: WorkspaceSession) { this.active.set(s); this.saveTabs(); }

  /** Closes a tab; the one next to it becomes active. Its Claude Code stops. */
  closeTab(s: WorkspaceSession) {
    const list = this.tabs();
    const i = list.indexOf(s);
    if (i < 0) return;
    const rest = list.filter((t) => t !== s);
    this.tabs.set(rest);
    if (this.active() === s) this.active.set(rest[i] ?? rest[i - 1] ?? null);
    s.close();
    this.saveTabs();
  }

  /** A workspace's folders changed: give its tab a fresh connection, in the same place. */
  reopenTab(workspaceId: string) {
    const old = this.tabs().find((t) => t.workspaceId === workspaceId);
    if (!old) return this.openTab(workspaceId);
    const s = this.makeSession(workspaceId);
    this.tabs.update((l) => l.map((t) => (t === old ? s : t)));
    if (this.active() === old) this.active.set(s);
    old.close();
    s.connect();
  }

  moveTab(s: WorkspaceSession, to: number) {
    const rest = this.tabs().filter((t) => t !== s);
    rest.splice(Math.max(0, Math.min(to, rest.length)), 0, s);
    this.tabs.set(rest);
    this.saveTabs();
  }

  /** The tabs that were open last time (workspace ids, in order) and the active one. */
  savedTabs(): { ids: string[]; active: string | null } {
    try {
      const v = JSON.parse(localStorage.getItem('rinagent.tabs') ?? '[]');
      return { ids: Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [], active: localStorage.getItem('rinagent.workspace') };
    } catch { return { ids: [], active: null }; }
  }

  private saveTabs() {
    try {
      localStorage.setItem('rinagent.tabs', JSON.stringify(this.tabs().map((t) => t.workspaceId)));
      const a = this.active();
      if (a) localStorage.setItem('rinagent.workspace', a.workspaceId);
    } catch { /* storage unavailable: tabs just won't be remembered */ }
  }

  prompt(msg: { text: string; images?: PromptImage[] }) { this.active()?.prompt(msg); }
  /** While Claude works: hold the message and send it when Claude finishes. */
  queue(msg: { text: string; images?: PromptImage[] }) { this.active()?.queue(msg); }
  readonly queued = computed(() => this.active()?.queued() ?? null);
  clearQueued() { this.active()?.queued.set(null); }
  stopAndSend() { this.active()?.stopAndSend(); }
  /** Switch permission mode; works while Claude is working too. */
  setMode(mode: PermissionMode) { this.active()?.setMode(mode); }
  interrupt() { this.active()?.interrupt(); }
  /** Replace the conversation so far with a summary, so later messages send less. */
  compact() { this.active()?.compact(); }
  newSession() { this.active()?.newSession(); }
  resume(sessionId: string, title = '') { this.active()?.resume(sessionId, title); }
  /** Opening an earlier conversation in the current tab (see Session.opening). */
  readonly opening = computed(() => this.active()?.opening() ?? null);
  answer(entry: Extract<Entry, { kind: 'permission' }>, allow: boolean, always?: AlwaysOption) { this.active()?.answer(entry, allow, always); }
  answerQuestion(entry: Extract<Entry, { kind: 'question' }>, reply: { answers: Record<string, string> | null; notes?: Record<string, string> }) {
    this.active()?.answerQuestion(entry, reply);
  }
  undoTurn(entry: Extract<Entry, { kind: 'turn' }>, redo = false) { this.active()?.undoTurn(entry, redo); }
  toggle(entry: Extract<Entry, { kind: 'tool' }>) { this.active()?.toggle(entry); }
  loadFileStatus() { this.active()?.loadFileStatus(); }
  refreshFiles(): Observable<FileStatus> { return this.active()?.refreshFiles() ?? EMPTY; }
  searchFiles(q: string): Observable<FileHit[]> { return this.active()?.searchFiles(q) ?? of([]); }
  changes(): Observable<RootChanges[]> { return this.active()?.changes() ?? of([]); }

  /**
   * One repo's uncommitted changes, with progress as it goes (see server: GET /changes/:alias).
   * `signal` cancels it (closing the panel, or loading again).
   */
  async repoChanges(alias: string, onProgress: (p: ScanProgress) => void, signal?: AbortSignal): Promise<RootChanges> {
    const res = await fetch(this.wsUrl(`/changes/${encodeURIComponent(alias)}`), { signal, cache: 'no-store' });
    if (!res.ok || !res.body) throw new Error((await res.json().catch(() => null))?.error ?? `Could not read the changes (${res.status}).`);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buf += value;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.result) return msg.result as RootChanges;
        this.zone.run(() => onProgress(msg as ScanProgress));
      }
      if (done) throw new Error('The server stopped before sending the changes.');
    }
  }

  // ---- Changes panel: commits ----
  private wsUrl(rest: string) { return `/api/workspaces/${encodeURIComponent(this.currentWorkspaceId() ?? "")}${rest}`; }
  /** One repo's newest commits; `skip` (from the last answer) for older ones. */
  commitLog(alias: string, skip = 0): Observable<CommitLog> {
    return this.http.get<CommitLog>(this.wsUrl(`/commits/${encodeURIComponent(alias)}`), { params: { skip } });
  }
  commitDetail(alias: string, sha: string): Observable<CommitDetail> {
    return this.http.get<CommitDetail>(this.wsUrl(`/commits/${encodeURIComponent(alias)}/${encodeURIComponent(sha)}`));
  }
  commit(message: string, files: FilePick): Observable<CommitResult[]> {
    return this.http.post<CommitResult[]>(this.wsUrl('/commit'), { message, files });
  }
  /** What one repo's uncommitted changes touch, from the code map (uses the changes the panel just loaded). */
  impact(alias: string): Observable<RepoImpact> {
    return this.http.get<RepoImpact>(this.wsUrl(`/impact/${encodeURIComponent(alias)}`));
  }
  draftMessage(files: FilePick): Observable<{ message: string; costUsd?: number }> {
    return this.http.post<{ message: string; costUsd?: number }>(this.wsUrl('/commit/draft'), { files });
  }
  /** Commit messages being written, per workspace (kept while the panel is closed). */
  readonly commitMessages = new Map<string, string>();
  /**
   * Asked before committing (set by the page): false when you'd rather not, e.g. Claude is busy in another tab on the
   * same repo and you cancelled.
   */
  beforeRepoWrite: () => boolean = () => true;
  sessions(): Observable<SessionSummary[]> { return this.active()?.sessions() ?? of([]); }

  // ---- not tied to a tab ----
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

  info(): Observable<{ app: string; version: number; pid: number; started: string }> {
    return this.http.get<{ app: string; version: number; pid: number; started: string }>('/api/info');
  }

  guide(): Observable<string> {
    return this.http.get('/api/guide', { responseType: 'text' });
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
// ---- impact check (server: impact.ts) ----
export interface ImpactRef { id: string; name: string; repo: string | null; file: string | null; line: number | null }
export interface ImpactUse { ref: ImpactRef; how: 'call' | 'http' | 'sends' | 'type'; detail?: string; also?: ImpactUse[]; alsoMore?: number }
export type ImpactKind = 'removed' | 'signature' | 'body' | 'type';
/** Before Claude commits: committed changes something in another repo uses (server: commitImpact). */
export interface CommitNote { repo: string; items: { name: string; kind: ImpactKind; repos: string[]; places: string[] }[]; others: { label: string; changed: number; total: number }[] }
export interface ImpactChange { ref: ImpactRef; kind: ImpactKind; uses: ImpactUse[]; more: number }
export interface FileImpact { path: string; changes: ImpactChange[] }
export interface RepoImpact { alias: string; builtAt: string | null; files: FileImpact[]; error?: string }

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
