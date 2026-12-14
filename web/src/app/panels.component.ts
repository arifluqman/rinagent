import { Component, EventEmitter, Input, OnDestroy, OnInit, Output, ViewChild, computed, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { AgentService, CommitResult, FilePick, RootChanges, SessionSummary } from './agent.service';
import { CommitLogComponent } from './commits.component';
import { LoadingComponent, SkeletonComponent } from './loading.component';
import { IconComponent, fileIcon, statusIcon } from './icon.component';
import type { ScanProgress } from './agent.service';
import { FormsModule } from '@angular/forms';
import { DiffViewComponent } from './diff-view.component';
import { MarkdownPipe, followAnchor } from './markdown.pipe';
import { ThemeService } from './theme.service';
import { firstChangedLine, joinPath } from './editor';
import { reviewPrompt } from './nightcord';
import { OpenerService } from './opener.service';

/**
 * Panel on the right with a title bar. Floating (over the conversation, with a dimmed backdrop) or docked
 * (a column beside it, so you can read both; drag its left edge to resize). The choice is remembered.
 */
@Component({
  selector: 'app-drawer',
  standalone: true,
  imports: [IconComponent],
  template: `
    @if (!docked()) { <div class="backdrop" (click)="closed.emit()"></div> }
    <aside [class.docked]="docked()" [attr.aria-label]="title">
      @if (docked()) {
        <div class="grip" role="separator" aria-orientation="vertical" aria-label="Resize panel" title="Drag to resize"
          (pointerdown)="startResize($event)" (pointermove)="resize($event)" (pointerup)="endResize($event)"
          (dblclick)="theme.dockWidth.set(460)"></div>
      }
      <div class="bar">
        <b>{{ title }}</b>
        <span class="spacer"></span>
        <ng-content select="[actions]" />
        <button class="dock" (click)="theme.dock.set(docked() ? 'float' : 'dock')"
          [title]="docked() ? 'Float over the conversation' : 'Dock beside the conversation, so you can see both'"
          [attr.aria-label]="docked() ? 'Float panel' : 'Dock panel'"><app-icon name="panel-right" /> {{ docked() ? 'Float' : 'Dock' }}</button>
        <button (click)="closed.emit()" [title]="docked() ? 'Close' : 'Close (Esc)'" aria-label="Close panel"><app-icon name="x" /></button>
      </div>
      <div class="body"><ng-content /></div>
    </aside>
  `,
  styles: [`
    .backdrop { position: fixed; inset: 0; background: #0006; z-index: 8; }
    aside.docked { width: var(--dock, 460px); box-shadow: none; animation: none; }
    .grip { position: absolute; left: -3px; top: 0; bottom: 0; width: 7px; cursor: col-resize; z-index: 1; touch-action: none; }
    .grip:hover, .grip:active { background: color-mix(in srgb, var(--accent) 45%, transparent); }
    .dock { font-size: 12px; padding: 2px 8px; }
    aside { position: fixed; top: 0; right: 0; bottom: 0; width: min(900px, 92vw); z-index: 9; display: flex; flex-direction: column;
      background: var(--panel); border-left: 1px solid var(--border); box-shadow: -8px 0 24px #0008; animation: slide .15s ease-out; }
    @keyframes slide { from { transform: translateX(40px); opacity: 0; } }
    .bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: 1px solid var(--border); }
    .bar ::ng-deep button, .bar > button { white-space: nowrap; }
    .spacer { flex: 1; }
    .body { flex: 1; overflow: auto; padding: 14px; }
  `],
  // Esc closes a floating panel. A docked one stays open (Esc is also "stop Claude", and it's meant to stay put).
  host: { '(document:keydown.escape)': '!docked() && closed.emit()' },
})
export class DrawerComponent {
  @Input() title = '';
  @Output() closed = new EventEmitter<void>();
  theme = inject(ThemeService);
  docked = () => this.theme.dock() === 'dock';
  private resizing = false;

  startResize(ev: PointerEvent) {
    this.resizing = true;
    (ev.target as HTMLElement).setPointerCapture(ev.pointerId);
    ev.preventDefault();
  }
  resize(ev: PointerEvent) {
    if (!this.resizing) return;
    // keep at least 420px for the conversation
    this.theme.dockWidth.set(Math.max(300, Math.min(window.innerWidth - ev.clientX, window.innerWidth - 420)));
  }
  endResize(ev: PointerEvent) {
    this.resizing = false;
    (ev.target as HTMLElement).releasePointerCapture?.(ev.pointerId);
  }
}

const VIEW_KEY = 'rinagent.changesView';
function readView(): 'uncommitted' | 'commits' {
  try { return localStorage.getItem(VIEW_KEY) === 'commits' ? 'commits' : 'uncommitted'; } catch { return 'uncommitted'; }
}

/** Everything uncommitted in each repo, file by file, so you can review before committing. */
@Component({
  selector: 'app-changes-panel',
  standalone: true,
  imports: [DrawerComponent, DiffViewComponent, CommitLogComponent, FormsModule, LoadingComponent, SkeletonComponent, IconComponent],
  template: `
    <app-drawer title="Changes" (closed)="closed.emit()">
      <div actions class="views" role="tablist" aria-label="Changes panel view">
        <button role="tab" [attr.aria-selected]="view() === 'uncommitted'" [class.on]="view() === 'uncommitted'" (click)="setView('uncommitted')"
          title="Files changed since the last commit">Uncommitted@if (tabCount()) { <span class="n">{{ tabCount() }}</span> }</button>
        <button role="tab" [attr.aria-selected]="view() === 'commits'" [class.on]="view() === 'commits'" (click)="setView('commits')"
          title="Recent commits on each repo's current branch">Commits</button>
      </div>
      @if (view() === 'commits') { <button actions (click)="log?.reload()"><app-icon name="refresh-cw" /> Refresh</button> }
      @if (view() !== 'commits') {
        <button actions (click)="toggleLayout()" [title]="'Switch to ' + (theme.diffMode() === 'split' ? 'one-column' : 'side-by-side') + ' diffs'">
          <app-icon [name]="theme.diffMode() === 'split' ? 'rows-3' : 'columns-2'" /> {{ theme.diffMode() === 'split' ? 'One column' : 'Side by side' }}</button>
      }
      @if (view() !== 'commits') {
        <button actions (click)="togglePaths()" [attr.aria-pressed]="fullPaths()"
          [title]="fullPaths() ? 'Show file names only' : 'Show the folder each file is in'">{{ fullPaths() ? 'File names' : 'Full paths' }}</button>
      }
      @if (view() !== 'commits') { <button actions (click)="load()" [disabled]="loading()"><app-icon name="refresh-cw" /> Refresh</button> }
      @if (view() === 'commits') {
        <app-commit-log #logView />
      } @else {
      @if (fileCount()) {
        <div class="commitbox">
          <textarea [(ngModel)]="message" (ngModelChange)="saveMessage()" rows="3" aria-label="Commit message"
            placeholder="Commit message: the first line is the summary" (keydown.control.enter)="commit()"></textarea>
          <div class="cb-row">
            <button (click)="draft()" [disabled]="drafting() || !pickedCount()"
              [title]="'Claude (Haiku) writes a message from the ticked changes, in the style of your recent commits. Separate from your conversation.' + (draftTokens() ? ' Sends about ' + draftTokens()!.toLocaleString() + ' tokens.' : '')">
              {{ drafting() ? 'Drafting…' : '✻ Draft with Claude' }}</button>
            <span class="muted">{{ draftNote() }}</span>
            <span class="spacer"></span>
            <button class="primary" (click)="commit()" [disabled]="!canCommit()" [title]="commitHint()">{{ committing() ? 'Committing…' : commitLabel() }}</button>
          </div>
          @for (r of results(); track r.alias) {
            @if (r.ok) { <div class="ok">✓ Committed <span class="mono">{{ r.sha }}</span> to {{ r.label }} ({{ r.files }} file{{ r.files === 1 ? '' : 's' }})</div> }
            @else { <div class="error">✗ {{ r.label }}: nothing committed. {{ r.error }}</div> }
          }
        </div>
        <div class="review">
          <button (click)="askReview()" [disabled]="agent.busy() || !agent.connected()"
            [title]="agent.busy() ? 'Claude is working: wait for it to finish' : 'Claude reviews every uncommitted change in this workspace the way ' + theme.current().name + ' would, without changing any files'">
            {{ theme.current().emoji }} Ask {{ theme.current().name }} to review</button>
          <span class="muted">{{ reviewFocus() }}</span>
        </div>
      }
      @for (r of roots(); track r.alias) {
        <section class="rin-arrive">
          <h4>
            @if (r.files.length) {
              <input type="checkbox" [checked]="allPicked(r)" [indeterminate]="somePicked(r)" (change)="pickAll(r, $any($event.target).checked)"
                [attr.aria-label]="'Commit every file in ' + r.label" [title]="'Tick or untick every file in ' + r.label" />
            }
            <span [style.color]="agent.aliasColors()[r.alias]">{{ r.label }}</span>
            @if (scanning()[r.alias]; as s) { <app-loading [label]="scanLabel(s.progress, true)" [count]="scanCount(s.progress)" [since]="s.since" /> }
            <span class="muted">{{ r.files.length }} file{{ r.files.length === 1 ? '' : 's' }} in <span class="mono">{{ r.path }}</span></span></h4>
          @if (r.error) { <div class="error">{{ r.error }}</div> }
          @for (f of r.files; track f.path) {
            <div class="file">
              <div class="head" (click)="toggle(r.alias + f.path)">
                <input type="checkbox" [checked]="picked(r.alias, f.path)" (click)="$event.stopPropagation()"
                  (change)="pick(r.alias, f.path, $any($event.target).checked)" [attr.aria-label]="'Include ' + f.path + ' in the commit'" />
                <span class="caret">{{ open().has(r.alias + f.path) ? '▾' : '▸' }}</span>
                <span class="status" [attr.data-s]="f.status"><app-icon [name]="statusIcon(f.status)" /> {{ f.status }}</span>
                <span class="path mono" [title]="f.path">
                  <app-icon class="fic" [name]="fileIcon(f.path)" />
                  @if (fullPaths()) { <span class="dir">{{ dirOf(f.path) }}</span>{{ nameOf(f.path) }} }
                  @else {
                    {{ nameOf(f.path) }}
                    @if (sameName(r, f.path)) { <span class="hint">{{ parentOf(f.path) }}</span> }
                  }
                </span>
                <span class="add">+{{ f.added }}</span><span class="del">−{{ f.removed }}</span>
                @if (theme.editor() !== 'off' && f.status !== 'deleted') {
                  <button class="open" (click)="$event.stopPropagation(); opener.open(abs(r, f.path), firstChangedLine(f.patch))"
                    [title]="'Open in your editor, at the first change'"><app-icon name="external-link" /> Open</button>
                }
              </div>
              @if (open().has(r.alias + f.path)) {
                <div animate.enter="open-anim" animate.leave="close-anim"><app-diff-view [patch]="f.patch" [path]="f.path" [openPath]="f.status === 'deleted' ? undefined : abs(r, f.path)" /></div>
              }
            </div>
          } @empty {
            @if (!r.error) { <div class="muted">No changes.</div> }
          }
        </section>
      }
      @for (s of pending(); track s.alias) {
        <section>
          <h4><span [style.color]="agent.aliasColors()[s.alias]">{{ s.label }}</span>
            <app-loading [label]="scanLabel(s.progress, false)" [count]="scanCount(s.progress)" [since]="s.since" /></h4>
          <app-skeleton [rows]="3" />
        </section>
      }
      }
    </app-drawer>
  `,
  styles: [`
    section { margin-bottom: 18px; }
    h4 { margin: 0 0 8px; display: flex; gap: 10px; align-items: baseline; font-size: 14px; }
    .file { border: 1px solid var(--border); border-radius: 6px; margin-bottom: 6px; overflow: hidden; }
    .head { display: flex; gap: 8px; align-items: center; padding: 5px 10px; cursor: pointer; background: var(--panel-2); }
    .caret { width: 12px; color: var(--muted); }
    .path { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: ltr; }
    .dir { color: var(--muted); }
    .hint { color: var(--muted); font-size: 11px; margin-left: 8px; }
    .fic { color: var(--muted); margin-right: 3px; }
    .status { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; padding: 0 6px; border-radius: 4px; border: 1px solid var(--border); color: var(--yellow); }
    .status[data-s="added"], .status[data-s="untracked"] { color: var(--green); }
    .status[data-s="deleted"] { color: var(--red); }
    .add { color: var(--green); } .del { color: var(--red); }
    .open { padding: 0 8px; font-size: 12px; margin-left: 4px; }
    .views { display: flex; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
    .views button { border: none; border-radius: 0; padding: 3px 12px; background: transparent; color: var(--muted); }
    .views button.on { background: var(--panel-2); color: var(--heading); }
    .views .n { margin-left: 6px; font-size: 11px; padding: 0 6px; border-radius: 9px; background: var(--accent); color: var(--bg); }
    .commitbox { display: flex; flex-direction: column; gap: 8px; margin: 0 0 16px; padding: 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--panel-2); }
    .commitbox textarea { font: inherit; font-size: 13px; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 6px;
      padding: 7px 9px; resize: vertical; min-height: 54px; }
    .commitbox textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 0; }
    .cb-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
    .cb-row .spacer { flex: 1; }
    .primary { border-color: var(--accent); color: var(--heading); }
    .primary:disabled { border-color: var(--border); }
    .ok { color: var(--green); font-size: 13px; }
    h4 input, .head input { accent-color: var(--accent); margin: 0; }
    .review { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 0 0 14px; }
    .review button { border-color: var(--accent); }
    .review .muted { flex: 1; min-width: 180px; }
    .muted { color: var(--muted); font-size: 12px; }
    .error { color: var(--red); white-space: pre-wrap; }
  `],
})
export class ChangesPanelComponent implements OnInit, OnDestroy {
  agent = inject(AgentService);
  theme = inject(ThemeService);
  opener = inject(OpenerService);
  toggleLayout() { this.theme.diffMode.set(this.theme.diffMode() === 'split' ? 'unified' : 'split'); }
  fullPaths = () => this.theme.changePaths() === 'full';
  firstChangedLine = firstChangedLine;
  fileCount = () => this.roots().reduce((n, r) => n + r.files.length, 0);
  /** What the current member looks at in a review (short, for the panel). */
  reviewFocus = () => ({
    kanade: 'Gentle and thorough: logic that feels off, timing, what will be hard to follow later.',
    mafuyu: 'Terse and exact: a list of real problems, nothing else.',
    ena: 'How it looks and reads: UI, naming, messy structure.',
    mizuki: 'The sneaky stuff: edge cases and odd inputs.',
  })[this.theme.id()];

  /** Sends the review request as a normal message, then gets out of the way (a docked panel stays). */
  askReview() {
    const t = this.theme.current();
    this.agent.prompt({ text: reviewPrompt(t.id, t.name) });
    if (this.theme.dock() !== 'dock') this.closed.emit();
  }
  abs(r: RootChanges, rel: string) { return joinPath(r.path, rel); }
  togglePaths() { this.theme.changePaths.set(this.fullPaths() ? 'name' : 'full'); }

  fileIcon = fileIcon;
  statusIcon = statusIcon;
  nameOf(p: string) { return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p; }
  dirOf(p: string) { return p.slice(0, p.length - this.nameOf(p).length); }
  /** Last folder before the name, shown when two changed files in one repo share a name (e.g. two index.ts). */
  parentOf(p: string) { const d = this.dirOf(p).replace(/[\\/]+$/, ''); return d ? d.split(/[\\/]/).pop() + '/' : './'; }
  sameName(r: RootChanges, p: string) { const n = this.nameOf(p); return r.files.filter((f) => this.nameOf(f.path) === n).length > 1; }
  @Output() closed = new EventEmitter<void>();
  roots = signal<RootChanges[]>([]);
  open = signal(new Set<string>());
  loading = signal(false);

  // ---- views ----
  @ViewChild('logView') log?: CommitLogComponent;
  view = signal<'uncommitted' | 'commits'>(readView());
  setView(v: 'uncommitted' | 'commits') {
    this.view.set(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* ignore */ }
    if (v === 'uncommitted' && !this.loaded && !this.loading()) this.load();
  }

  // ---- what to commit: every file is ticked unless you untick it ----
  private unpicked = signal(new Set<string>());
  picked = (alias: string, p: string) => !this.unpicked().has(alias + '\0' + p);
  pick(alias: string, p: string, on: boolean) {
    const s = new Set(this.unpicked());
    on ? s.delete(alias + '\0' + p) : s.add(alias + '\0' + p);
    this.unpicked.set(s);
  }
  allPicked = (r: RootChanges) => r.files.every((f) => this.picked(r.alias, f.path));
  somePicked = (r: RootChanges) => !this.allPicked(r) && r.files.some((f) => this.picked(r.alias, f.path));
  pickAll(r: RootChanges, on: boolean) {
    const s = new Set(this.unpicked());
    for (const f of r.files) on ? s.delete(r.alias + '\0' + f.path) : s.add(r.alias + '\0' + f.path);
    this.unpicked.set(s);
  }
  /** The ticked files, per repo. */
  pickedFiles(): FilePick {
    const out: FilePick = {};
    for (const r of this.roots()) {
      const ps = r.files.filter((f) => this.picked(r.alias, f.path)).map((f) => f.path);
      if (ps.length) out[r.alias] = ps;
    }
    return out;
  }
  pickedCount = () => Object.values(this.pickedFiles()).reduce((n, a) => n + a.length, 0);
  private pickedLabels = () => this.roots().filter((r) => this.pickedFiles()[r.alias]).map((r) => r.label);

  // ---- the commit ----
  message = '';
  private wsId = '';
  saveMessage() { this.agent.commitMessages.set(this.wsId, this.message); }
  committing = signal(false);
  results = signal<CommitResult[]>([]);
  canCommit = () => !this.committing() && !this.loading() && !this.agent.busy() && !!this.message.trim() && this.pickedCount() > 0;
  commitLabel() {
    const n = this.pickedCount(), repos = this.pickedLabels();
    return n ? `Commit ${n} file${n === 1 ? '' : 's'} to ${repos.join(' and ')}` : 'Commit';
  }
  commitHint() {
    if (this.agent.busy()) return 'Wait for Claude to finish in this tab';
    if (this.loading()) return 'Wait for every folder to finish loading';
    if (!this.pickedCount()) return 'Tick the files to commit';
    if (!this.message.trim()) return 'Write a commit message (or draft one with Claude)';
    return 'One commit in each repo with ticked files, with this message. Only the ticked files go in. (Ctrl+Enter)';
  }
  commit() {
    if (!this.canCommit() || !this.agent.beforeRepoWrite()) return;
    this.committing.set(true);
    this.results.set([]);
    this.agent.commit(this.message, this.pickedFiles()).subscribe({
      next: (res) => {
        this.results.set(res);
        this.committing.set(false);
        if (res.some((r) => r.ok) && res.every((r) => r.ok)) { this.message = ''; this.saveMessage(); this.draftNote.set(''); }
        this.load();
      },
      error: (e) => { this.results.set([{ alias: '', label: 'Commit', ok: false, files: 0, error: e?.error?.error ?? 'RinAgent could not commit.' }]); this.committing.set(false); },
    });
  }

  // ---- Draft with Claude ----
  drafting = signal(false);
  draftNote = signal('');
  private lastDraft = '';
  /**
   * About how many tokens a draft sends, from the diffs already on screen (no second trip to git). Same recipe as the
   * server's prompt: the file list, the diffs up to ~24k characters, the instructions and recent subjects, and Claude
   * Code's own short system prompt.
   */
  draftTokens = computed(() => {
    const pick = this.pickedFiles();
    let chars = 1200, budget = 24_000;
    for (const r of this.roots()) {
      for (const f of r.files) {
        if (!pick[r.alias]?.includes(f.path)) continue;
        chars += f.path.length + 24;
        const p = Math.min(f.patch.length, Math.max(budget, 0));
        chars += p; budget -= p;
      }
    }
    return chars > 1200 ? Math.ceil(chars / 3.5) + 3000 : null;
  });
  draft() {
    if (this.message.trim() && this.message !== this.lastDraft && !confirm('Replace the message you wrote with Claude\u2019s draft?')) return;
    this.drafting.set(true);
    this.draftNote.set('');
    this.agent.draftMessage(this.pickedFiles()).subscribe({
      next: (r) => {
        this.message = this.lastDraft = r.message;
        this.saveMessage();
        this.drafting.set(false);
        this.draftNote.set(`Drafted by Claude${r.costUsd !== undefined ? ` for $${r.costUsd.toFixed(4)}` : ''}. Edit it as you like.`);
      },
      error: (e) => { this.drafting.set(false); this.draftNote.set(e?.error?.error ?? 'Claude couldn\u2019t draft a message.'); },
    });
  }

  ngOnInit() {
    this.wsId = this.agent.currentWorkspaceId() ?? '';
    this.message = this.agent.commitMessages.get(this.wsId) ?? '';
    if (this.view() === 'uncommitted') this.load(); // the Commits view doesn't need the (slow on big repos) scan
  }
  private loaded = false;
  /** The Uncommitted tab's number: the list's, once loaded; before that, the folder chips' count. */
  tabCount = computed(() => (this.roots().length && !this.loading() ? this.roots().reduce((n, r) => n + r.files.length, 0) : this.agent.roots().reduce((n, r) => n + (r.dirty || 0), 0)));

  // ---- loading, one repo at a time: each shows as soon as it's ready ----
  /** Repos being scanned, with how far each has got. */
  scanning = signal<Record<string, { alias: string; label: string; progress: ScanProgress | null; since: number }>>({});
  /** Repos still scanning that have nothing on screen yet (first load): shown as placeholders. */
  pending = computed(() => Object.values(this.scanning()).filter((s) => !this.roots().some((r) => r.alias === s.alias)));
  scanLabel(p: ScanProgress | null, refreshing: boolean) {
    if (p?.phase === 'untracked') return 'Reading new files';
    return refreshing ? 'Checking again' : 'Comparing with the last commit';
  }
  scanCount(p: ScanProgress | null) { return p?.phase === 'untracked' ? `${p.done} / ${p.total}` : ''; }
  private abort?: AbortController;

  load() {
    const order = this.agent.roots().map((r) => ({ alias: r.alias, label: r.label, path: r.path }));
    if (!order.length) return;
    this.abort?.abort();
    const ac = (this.abort = new AbortController());
    const since = Date.now();
    const first = !this.loaded;
    this.loading.set(true);
    this.scanning.set(Object.fromEntries(order.map((r) => [r.alias, { alias: r.alias, label: r.label, progress: null, since }])));
    const done = (alias: string, result: RootChanges) => {
      if (ac.signal.aborted) return;
      // Put it in place, in the workspace's folder order.
      this.roots.update((list) => order.map((o) => (o.alias === alias ? result : list.find((x) => x.alias === o.alias))).filter((x): x is RootChanges => !!x));
      this.scanning.update((s) => { const n = { ...s }; delete n[alias]; return n; });
      if (Object.keys(this.scanning()).length) return;
      this.loading.set(false);
      this.loaded = true;
      // first time: open everything when there are only a few files
      const total = this.roots().reduce((n, x) => n + x.files.length, 0);
      if (first && total <= 5) this.open.set(new Set(this.roots().flatMap((x) => x.files.map((f) => x.alias + f.path))));
    };
    for (const r of order) {
      this.agent.repoChanges(r.alias, (p) => {
        if (!ac.signal.aborted) this.scanning.update((s) => (s[r.alias] ? { ...s, [r.alias]: { ...s[r.alias], progress: p } } : s));
      }, ac.signal).then(
        (res) => done(r.alias, res),
        (err) => { if (!ac.signal.aborted) done(r.alias, { alias: r.alias, label: r.label, path: r.path, files: [], error: err?.message ?? String(err) }); },
      );
    }
  }
  ngOnDestroy() { this.abort?.abort(); }

  toggle(key: string) {
    const s = new Set(this.open());
    s.has(key) ? s.delete(key) : s.add(key);
    this.open.set(s);
  }
}

/** Earlier conversations in this workspace; click one to continue it. */
@Component({
  selector: 'app-history-panel',
  standalone: true,
  imports: [DrawerComponent, DatePipe, LoadingComponent, SkeletonComponent, IconComponent],
  template: `
    <app-drawer title="History" (closed)="closed.emit()">
      @if (loading()) { <app-loading label="Finding your conversations" /><app-skeleton [rows]="5" /> }
      @for (s of sessions(); track s.sessionId) {
        <button class="item" [class.current]="s.sessionId === agent.sessionId()" (click)="pick.emit(s.sessionId)">
          <span class="title">{{ s.title }}</span>
          <span class="meta">
            {{ s.lastModified | date: 'd MMM, h:mm a' }}
            @if (s.gitBranch) { · <app-icon name="git-branch" /> {{ s.gitBranch }} }
            @if (s.sessionId === agent.sessionId()) { · open now }
          </span>
        </button>
      } @empty {
        @if (!loading()) { <div class="muted">No saved conversations in this workspace yet.</div> }
      }
    </app-drawer>
  `,
  styles: [`
    .item { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; width: 100%; text-align: left; margin-bottom: 6px; padding: 8px 12px; }
    .item.current { border-color: var(--accent); }
    .title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 100%; }
    .meta, .muted { color: var(--muted); font-size: 12px; }
  `],
})
export class HistoryPanelComponent implements OnInit {
  agent = inject(AgentService);
  @Output() closed = new EventEmitter<void>();
  @Output() pick = new EventEmitter<string>();
  sessions = signal<SessionSummary[]>([]);
  loading = signal(true);

  ngOnInit() {
    this.agent.sessions().subscribe({
      next: (s) => { this.sessions.set(s); this.loading.set(false); },
      error: () => this.loading.set(false),
    });
  }
}

/** Shows docs/GUIDE.md. */
@Component({
  selector: 'app-help-panel',
  standalone: true,
  imports: [DrawerComponent, MarkdownPipe],
  template: `
    <app-drawer title="Help" (closed)="closed.emit()">
      <div #guide class="md guide" [innerHTML]="text() | markdown: 'doc'" (click)="follow($event, guide)"></div>
    </app-drawer>
  `,
  styles: [`.guide { max-width: 760px; }`],
})
export class HelpPanelComponent implements OnInit {
  private agent = inject(AgentService);
  @Output() closed = new EventEmitter<void>();
  text = signal('Loading…');
  follow = followAnchor;
  ngOnInit() { this.agent.guide().subscribe({ next: (t) => this.text.set(t), error: () => this.text.set('Could not load the guide.') }); }
}
