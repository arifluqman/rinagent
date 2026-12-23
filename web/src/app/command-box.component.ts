import { AfterViewInit, Component, ElementRef, EventEmitter, Input, OnDestroy, Output, ViewChild, computed, signal } from '@angular/core';
import { Subscription } from 'rxjs';
import type { Observable } from 'rxjs';
import { IconComponent } from './icon.component';
import type { IconName } from './icons';

/** One thing the box can do. `group` heads its section; `keywords` are searched along with the label. */
export interface Command { id: string; group: string; label: string; detail?: string; icon: IconName; keywords?: string; key?: string; run: () => void }
export interface FileHitLike { alias: string; rel: string; mention: string }

/**
 * Ctrl+K: one box to jump anywhere: open tabs, workspaces, earlier conversations, files (to @-mention),
 * and actions (Changes, History, New session…). Type to filter; ↑↓ to choose; Enter to run; Esc to close.
 */
@Component({
  selector: 'app-command-box',
  standalone: true,
  imports: [IconComponent],
  template: `
    <div class="backdrop" (mousedown)="closed.emit()">
      <div class="box" role="dialog" aria-label="Go to or do anything" (mousedown)="$event.stopPropagation()">
        <div class="field">
          <app-icon name="search" />
          <input #q [value]="query()" (input)="query.set(q.value); active.set(0); findFiles(q.value)" (keydown)="onKey($event)"
            placeholder="Go to a tab, a conversation, a file, or an action…" aria-label="Search" role="combobox"
            aria-controls="cmd-list" [attr.aria-activedescendant]="'cmd-' + active()" autocomplete="off" spellcheck="false" />
          <kbd>Esc</kbd>
        </div>
        <ul id="cmd-list" role="listbox" #list>
          @for (c of shown(); track c.id; let i = $index) {
            @if (i === 0 || shown()[i - 1].group !== c.group) { <li class="group" role="presentation">{{ c.group }}</li> }
            <li role="option" [id]="'cmd-' + i" [attr.aria-selected]="i === active()" [class.on]="i === active()"
              (mousemove)="active.set(i)" (click)="run(c)">
              <app-icon [name]="c.icon" />
              <span class="label">{{ c.label }}</span>
              @if (c.detail) { <span class="detail">{{ c.detail }}</span> }
              @if (c.key) { <kbd>{{ c.key }}</kbd> }
            </li>
          } @empty {
            <li class="empty">{{ query().length >= 2 && searching() ? 'Looking for files…' : 'Nothing matches “' + query() + '”.' }}</li>
          }
        </ul>
        <div class="foot"><span>↑↓ choose</span><span>Enter go</span><span>Type 2+ letters to find files to mention</span></div>
      </div>
    </div>
  `,
  styles: [`
    .backdrop { position: fixed; inset: 0; z-index: 60; background: rgb(0 0 0 / .35); display: flex; justify-content: center; align-items: flex-start; }
    .box { margin-top: 12vh; width: min(640px, 92vw); max-height: 70vh; display: flex; flex-direction: column; background: var(--panel);
      border: 1px solid var(--border); border-radius: 12px; box-shadow: 0 18px 50px rgb(0 0 0 / .4); overflow: hidden;
      animation: cb-in .14s ease-out; }
    @keyframes cb-in { from { opacity: 0; transform: translateY(-6px); } }
    @media (prefers-reduced-motion: reduce) { .box { animation: none; } }
    .field { display: flex; align-items: center; gap: 10px; padding: 12px 14px; border-bottom: 1px solid var(--border); color: var(--muted); }
    input { flex: 1; border: none; outline: none; background: none; color: var(--text); font: inherit; font-size: 15px; }
    ul { list-style: none; margin: 0; padding: 6px; overflow: auto; }
    li.group { font-size: 11.5px; color: var(--muted); padding: 8px 10px 4px; }
    li[role="option"] { display: flex; align-items: center; gap: 10px; padding: 7px 10px; border-radius: 7px; cursor: pointer; color: var(--text); font-size: 13.5px; }
    li[role="option"] app-icon { color: var(--muted); flex: none; }
    li.on { background: color-mix(in srgb, var(--accent) 16%, transparent); }
    li.on app-icon { color: var(--accent); }
    .label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .detail { margin-left: auto; padding-left: 12px; color: var(--muted); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 45%; }
    .empty { padding: 14px 10px; color: var(--muted); font-size: 13px; }
    kbd { font-family: var(--mono); font-size: 10.5px; padding: 0 5px; border: 1px solid var(--border); border-radius: 4px; color: var(--muted); }
    li kbd { margin-left: 8px; }
    .detail + kbd { margin-left: 8px; }
    li:not(:has(.detail)) kbd { margin-left: auto; }
    .foot { display: flex; gap: 16px; padding: 7px 14px; border-top: 1px solid var(--border); font-size: 11.5px; color: var(--muted); }
  `],
})
export class CommandBoxComponent implements AfterViewInit, OnDestroy {
  @Input() commands: Command[] = [];
  /** Files matching a query (the @-mention list). */
  @Input() searchFiles?: (q: string) => Observable<FileHitLike[]>;
  /** Letters typed between Ctrl+K and the box appearing (handed over so none are lost). */
  @Input() seed?: () => string;
  /** A file picked: put its @-mention in the message box. */
  @Output() mention = new EventEmitter<string>();
  @Output() closed = new EventEmitter<void>();
  @ViewChild('q', { static: true }) private input!: ElementRef<HTMLInputElement>;
  @ViewChild('list', { static: true }) private list!: ElementRef<HTMLUListElement>;

  query = signal('');
  active = signal(0);
  searching = signal(false);
  private files = signal<FileHitLike[]>([]);
  private fileSub?: Subscription;
  private fileTimer?: ReturnType<typeof setTimeout>;

  shown = computed(() => {
    const q = this.query().trim().toLowerCase();
    const scored = this.commands
      .map((c) => ({ c, s: q ? score(`${c.label} ${c.detail ?? ''} ${c.keywords ?? ''} ${c.group}`.toLowerCase(), q) : 1 }))
      .filter((x) => x.s > 0);
    // keep the groups together; best match first within each, groups in the order of their best match
    const best = new Map<string, number>();
    for (const x of scored) best.set(x.c.group, Math.max(best.get(x.c.group) ?? 0, x.s));
    const groups = [...best.keys()].sort((a, b) => (q ? best.get(b)! - best.get(a)! : 0));
    const out: Command[] = [];
    for (const g of groups) out.push(...scored.filter((x) => x.c.group === g).sort((a, b) => (q ? b.s - a.s : 0)).slice(0, q ? 6 : 50).map((x) => x.c));
    const files: Command[] = this.files().slice(0, 8).map((f) => ({
      id: 'file:' + f.mention, group: 'Files: mention in your message', label: f.rel, detail: f.alias, icon: 'file-code' as IconName,
      run: () => this.mention.emit('@' + f.mention),
    }));
    return q.length >= 2 ? [...out, ...files] : out;
  });

  // focus straight away, so letters typed right after Ctrl+K land here
  ngAfterViewInit() {
    const el = this.input.nativeElement;
    el.focus();
    const s = this.seed?.() ?? '';
    if (s) { el.value = s; this.query.set(s); this.findFiles(s); }
  }
  ngOnDestroy() { this.fileSub?.unsubscribe(); clearTimeout(this.fileTimer); }

  findFiles(q: string) {
    clearTimeout(this.fileTimer);
    this.fileSub?.unsubscribe();
    if (q.trim().length < 2 || !this.searchFiles) { this.files.set([]); this.searching.set(false); return; }
    this.searching.set(true);
    this.fileTimer = setTimeout(() => {
      this.fileSub = this.searchFiles!(q.trim()).subscribe({
        next: (f) => { this.files.set(f); this.searching.set(false); },
        error: () => { this.files.set([]); this.searching.set(false); },
      });
    }, 120);
  }

  onKey(ev: KeyboardEvent) {
    const n = this.shown().length;
    if (ev.key === 'Escape') { ev.preventDefault(); this.closed.emit(); return; }
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (!n) return;
      this.active.set((this.active() + (ev.key === 'ArrowDown' ? 1 : -1) + n) % n);
      setTimeout(() => this.list.nativeElement.querySelector('li.on')?.scrollIntoView({ block: 'nearest' }));
      return;
    }
    if (ev.key === 'Enter') { ev.preventDefault(); const c = this.shown()[this.active()]; if (c) this.run(c); }
  }

  // run first (a file's @-mention goes out through this box), then close
  run(c: Command) { c.run(); this.closed.emit(); }
}

/** How well `q` matches `text`: whole words and starts of words beat scattered letters; 0 = no match. */
function score(text: string, q: string): number {
  if (text.includes(q)) return 100 - Math.min(50, text.indexOf(q)) + (text.startsWith(q) || text.includes(' ' + q) ? 30 : 0);
  // every word of the query somewhere
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length > 1 && words.every((w) => text.includes(w))) return 60;
  // letters in order, close together ("hist" in "history", "nsess" in "new session"), not scattered over the line
  if (q.length < 3) return 0;
  for (let start = text.indexOf(q[0]); start >= 0; start = text.indexOf(q[0], start + 1)) {
    let i = 1, j = start + 1;
    for (; j < text.length && i < q.length; j++) if (text[j] === q[i]) i++;
    if (i === q.length && j - start <= q.length * 2) return 20;
  }
  return 0;
}
