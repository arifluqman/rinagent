import { Component, EventEmitter, Input, OnInit, Output, inject, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { AgentService, RootChanges, SessionSummary } from './agent.service';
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
          [attr.aria-label]="docked() ? 'Float panel' : 'Dock panel'">{{ docked() ? '⇤ Float' : '⇥ Dock' }}</button>
        <button (click)="closed.emit()" [title]="docked() ? 'Close' : 'Close (Esc)'" aria-label="Close panel">✕</button>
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

/** Everything uncommitted in each repo, file by file, so you can review before committing. */
@Component({
  selector: 'app-changes-panel',
  standalone: true,
  imports: [DrawerComponent, DiffViewComponent],
  template: `
    <app-drawer title="Changes (not yet committed)" (closed)="closed.emit()">
      <button actions (click)="toggleLayout()" [title]="'Switch to ' + (theme.diffMode() === 'split' ? 'one-column' : 'side-by-side') + ' diffs'">
        {{ theme.diffMode() === 'split' ? '☰ One column' : '◫ Side by side' }}</button>
      <button actions (click)="togglePaths()" [attr.aria-pressed]="fullPaths()"
        [title]="fullPaths() ? 'Show file names only' : 'Show the folder each file is in'">{{ fullPaths() ? 'File names' : 'Full paths' }}</button>
      <button actions (click)="load()" [disabled]="loading()">{{ loading() ? 'Loading…' : '↻ Refresh' }}</button>
      @if (fileCount()) {
        <div class="review">
          <button (click)="askReview()" [disabled]="agent.busy() || !agent.connected()"
            [title]="agent.busy() ? 'Claude is working: wait for it to finish' : 'Claude reviews every uncommitted change in this workspace the way ' + theme.current().name + ' would, without changing any files'">
            {{ theme.current().emoji }} Ask {{ theme.current().name }} to review</button>
          <span class="muted">{{ reviewFocus() }}</span>
        </div>
      }
      @for (r of roots(); track r.alias) {
        <section>
          <h4><span [style.color]="agent.aliasColors()[r.alias]">{{ r.label }}</span>
            <span class="muted">{{ r.files.length }} file{{ r.files.length === 1 ? '' : 's' }} in <span class="mono">{{ r.path }}</span></span></h4>
          @if (r.error) { <div class="error">{{ r.error }}</div> }
          @for (f of r.files; track f.path) {
            <div class="file">
              <div class="head" (click)="toggle(r.alias + f.path)">
                <span class="caret">{{ open().has(r.alias + f.path) ? '▾' : '▸' }}</span>
                <span class="status" [attr.data-s]="f.status">{{ f.status }}</span>
                <span class="path mono" [title]="f.path">
                  @if (fullPaths()) { <span class="dir">{{ dirOf(f.path) }}</span>{{ nameOf(f.path) }} }
                  @else {
                    {{ nameOf(f.path) }}
                    @if (sameName(r, f.path)) { <span class="hint">{{ parentOf(f.path) }}</span> }
                  }
                </span>
                <span class="add">+{{ f.added }}</span><span class="del">−{{ f.removed }}</span>
                @if (theme.editor() !== 'off' && f.status !== 'deleted') {
                  <button class="open" (click)="$event.stopPropagation(); opener.open(abs(r, f.path), firstChangedLine(f.patch))"
                    [title]="'Open in your editor, at the first change'">Open</button>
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
    .status { font-size: 11px; padding: 0 6px; border-radius: 4px; border: 1px solid var(--border); color: var(--yellow); }
    .status[data-s="added"], .status[data-s="untracked"] { color: var(--green); }
    .status[data-s="deleted"] { color: var(--red); }
    .add { color: var(--green); } .del { color: var(--red); }
    .open { padding: 0 8px; font-size: 12px; margin-left: 4px; }
    .review { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 0 0 14px; }
    .review button { border-color: var(--accent); }
    .review .muted { flex: 1; min-width: 180px; }
    .muted { color: var(--muted); font-size: 12px; }
    .error { color: var(--red); white-space: pre-wrap; }
  `],
})
export class ChangesPanelComponent implements OnInit {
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

  nameOf(p: string) { return p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? p; }
  dirOf(p: string) { return p.slice(0, p.length - this.nameOf(p).length); }
  /** Last folder before the name, shown when two changed files in one repo share a name (e.g. two index.ts). */
  parentOf(p: string) { const d = this.dirOf(p).replace(/[\\/]+$/, ''); return d ? d.split(/[\\/]/).pop() + '/' : './'; }
  sameName(r: RootChanges, p: string) { const n = this.nameOf(p); return r.files.filter((f) => this.nameOf(f.path) === n).length > 1; }
  @Output() closed = new EventEmitter<void>();
  roots = signal<RootChanges[]>([]);
  open = signal(new Set<string>());
  loading = signal(false);

  ngOnInit() { this.load(); }

  load() {
    this.loading.set(true);
    this.agent.changes().subscribe({
      next: (r) => {
        this.roots.set(r);
        // open everything when there are only a few files
        const total = r.reduce((n, x) => n + x.files.length, 0);
        if (total <= 5) this.open.set(new Set(r.flatMap((x) => x.files.map((f) => x.alias + f.path))));
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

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
  imports: [DrawerComponent, DatePipe],
  template: `
    <app-drawer title="History" (closed)="closed.emit()">
      @if (loading()) { <div class="muted">Loading…</div> }
      @for (s of sessions(); track s.sessionId) {
        <button class="item" [class.current]="s.sessionId === agent.sessionId()" (click)="pick.emit(s.sessionId)">
          <span class="title">{{ s.title }}</span>
          <span class="meta">
            {{ s.lastModified | date: 'd MMM, h:mm a' }}
            @if (s.gitBranch) { · ⎇ {{ s.gitBranch }} }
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
