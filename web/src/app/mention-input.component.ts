import { LoadingComponent } from './loading.component';
import { IconComponent, fileIcon } from './icon.component';
import { Component, ElementRef, EventEmitter, Input, Output, ViewChild, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subject, debounceTime, switchMap } from 'rxjs';
import { AgentService, FileHit, ago } from './agent.service';
import { MAX_IMAGES, PromptImage, imageUrl, toPromptImage } from './images';

/** What the box sends: text and any pictures pasted, dropped or picked. */
export interface PromptInput { text: string; images: PromptImage[] }

/**
 * Prompt box with @-mention autocomplete.
 * Type "@" then part of a file name: picks from both repos (fe:/be:).
 * Enter = send, Shift+Enter = new line, Tab/Enter in the popup = insert.
 * Pictures: paste (Ctrl+V), drop onto the box, or pick with the image button.
 */
@Component({
  selector: 'app-mention-input',
  standalone: true,
  imports: [FormsModule, IconComponent, LoadingComponent],
  template: `
    <div class="wrap" [class.dragging]="dragging()" (dragover)="onDragOver($event)" (dragleave)="dragging.set(false)" (drop)="onDrop($event)">
      @if (images().length || note()) {
        <div class="shots">
          @for (img of images(); track img.data; let i = $index) {
            <span class="shot">
              <img [src]="url(img)" alt="Picture {{ i + 1 }} to send" />
              <button type="button" class="rm" (click)="removeImage(i)" [attr.aria-label]="'Remove picture ' + (i + 1)" title="Remove"><app-icon name="x" /></button>
            </span>
          }
          @if (note()) { <span class="note" role="status">{{ note() }}</span> }
        </div>
      }
      @if (open()) {
        <div class="popup" (mousedown)="$event.preventDefault()">
          <ul class="mono" role="listbox" aria-label="Files to mention">
            @for (h of hits(); track h.mention; let i = $index) {
              <li role="option" [attr.aria-selected]="i === active()" [class.active]="i === active()" (mousedown)="pick(h)">
                <app-icon class="fic" [name]="fileIcon(h.rel)" /><span class="alias" [style.color]="agent.aliasColors()[h.alias]">{{ h.alias }}</span>{{ h.rel }}
              </li>
            } @empty {
              <li class="empty">
                @if (searching() && firstListing(); as l) {
                  <app-loading label="Listing this workspace's files for the first time" [count]="l.total > 1 ? l.done + ' / ' + l.total + ' folders' : ''" [since]="l.since" />
                }
                @else if (searching()) { Searching… }
                @else if (query()) { No files match “{{ query() }}”. Created it just now? Refresh the list. }
                @else { No files listed yet. }
              </li>
            }
          </ul>
          <div class="foot">
            @if (agent.fileStatus(); as fs) { @if (fs.builtAt) {
              <span>{{ fs.total.toLocaleString() }} {{ fs.total === 1 ? 'file' : 'files' }} in {{ fs.roots.length }} folder{{ fs.roots.length === 1 ? '' : 's' }}</span>
              <span class="dim">· updated {{ fs.builtAt ? agoText(fs.builtAt) : '…' }}</span>
              @for (r of fs.roots; track r.alias) {
                @if (r.error) { <span class="warn" [title]="r.error">· {{ r.alias }}: not a git repo</span> }
              }
            } }
            <span class="spacer"></span>
            <span class="dim keys">↑↓ choose · Tab insert · Esc close</span>
            <button type="button" (click)="refresh()" [disabled]="agent.refreshingFiles()">
              <span [class.spin]="agent.refreshingFiles()"><app-icon name="refresh-cw" /></span> Refresh
            </button>
          </div>
        </div>
      }
      <span class="caret">&gt;</span>
      <textarea #box rows="1" [(ngModel)]="value" [disabled]="disabled"
        [placeholder]="placeholder || 'Describe the task. Use @ to mention a file, paste a screenshot with Ctrl+V…'"
        (input)="onInput()" (keydown)="onKey($event)" (blur)="close()" (click)="onInput()" (paste)="onPaste($event)"></textarea>
      <button type="button" class="pic" (click)="picker.click()" [disabled]="disabled || images().length >= maxImages"
        title="Add a picture (or paste one with Ctrl+V, or drop it here)" aria-label="Add a picture"><app-icon name="image-plus" /><span class="pic-label">Image</span>@if (images().length) { <span class="pic-n">{{ images().length }}</span> }</button>
      <input #picker type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden (change)="onPick(picker)" />
    </div>
  `,
  styles: [`
    .wrap { position: relative; display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-start; border-radius: 8px; }
    .wrap.dragging { outline: 2px dashed var(--accent); outline-offset: 4px; }
    .shots { flex-basis: 100%; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 2px 0 2px 18px; }
    .shot { position: relative; }
    .shot img { display: block; height: 56px; max-width: 120px; object-fit: cover; border-radius: 6px; border: 1px solid var(--border); }
    .shot .rm { position: absolute; top: -6px; right: -6px; width: 18px; height: 18px; padding: 0; border-radius: 50%;
      font-size: 10px; line-height: 16px; background: var(--panel-2); }
    .note { font-size: 12px; color: var(--yellow); }
    .pic { display: inline-flex; align-items: center; gap: 6px; align-self: flex-start; margin-top: 1px; padding: 3px 10px 3px 8px;
      border-radius: 8px; border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--border));
      background: color-mix(in srgb, var(--accent) 8%, transparent); color: var(--accent); font-size: 12.5px; white-space: nowrap;
      --icon-size: 18px; transition: background .15s, border-color .15s; }
    .pic:hover:not(:disabled), .pic:focus-visible { background: color-mix(in srgb, var(--accent) 18%, transparent); border-color: var(--accent); }
    .pic:disabled { opacity: .45; }
    .pic-label { color: var(--text); }
    .pic-n { font-size: 11px; padding: 0 6px; border-radius: 9px; background: var(--accent); color: var(--bg); }
    @media (max-width: 720px) { .pic-label { display: none; } }
    .caret { color: var(--accent); padding-top: 6px; }
    textarea {
      flex: 1; resize: none; min-height: 34px; max-height: 240px; font: inherit; color: var(--text);
      background: transparent; border: none; outline: none; padding: 6px 0;
    }
    .popup {
      position: absolute; bottom: 100%; left: 0; right: 0; margin: 0 0 16px; z-index: 5;
      background: var(--panel-2); border: 1px solid var(--border); border-radius: 8px; overflow: hidden;
      box-shadow: 0 -6px 20px #0006; animation: rin-enter 140ms cubic-bezier(.2, .7, .3, 1);
    }
    ul { list-style: none; margin: 0; padding: 4px; max-height: 260px; overflow: auto; }
    .fic { color: var(--muted); margin-right: 6px; }
    li { padding: 3px 8px; border-radius: 4px; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    li.active { background: var(--border); }
    li.empty { cursor: default; color: var(--muted); white-space: normal; font-family: var(--ui); }
    .foot { display: flex; align-items: center; gap: 6px; padding: 5px 8px; border-top: 1px solid var(--border);
      font-size: 11.5px; color: var(--text); background: color-mix(in srgb, var(--bg) 40%, var(--panel-2)); white-space: nowrap; }
    .foot .dim { color: var(--muted); }
    .foot .warn { color: var(--yellow); }
    .foot .spacer { flex: 1; }
    .foot button { padding: 1px 8px; font-size: 11.5px; }
    .foot .keys { overflow: hidden; text-overflow: ellipsis; }
    .alias { display: inline-block; min-width: 28px; margin-right: 8px; color: var(--blue); }
  `],
})
export class MentionInputComponent {
  fileIcon = fileIcon;
  agent = inject(AgentService);
  @ViewChild('box', { static: true }) box!: ElementRef<HTMLTextAreaElement>;
  @Input() disabled = false;
  /** Shown in the empty box instead of the usual hint (e.g. while Claude works). */
  @Input() placeholder = '';
  /** Asked before sending; returning false keeps the message in the box. */
  @Input() beforeSend?: () => boolean;
  @Output() submitted = new EventEmitter<PromptInput>();
  /** The text or pictures changed (for saving the draft). */
  @Output() changed = new EventEmitter<void>();
  /** Pictures waiting to be sent with the message. */
  images = signal<PromptImage[]>([]);
  note = signal('');
  dragging = signal(false);
  readonly maxImages = MAX_IMAGES;
  url = imageUrl;

  value = '';
  hits = signal<FileHit[]>([]);
  active = signal(0);
  /** The @ popup is showing (typing after an @). */
  open = signal(false);
  /** What's been typed after the @. */
  query = signal('');
  searching = signal(false);
  /** The file list is being built for the first time (nothing to search yet): folders done so far. */
  firstListing = computed(() => {
    const s = this.agent.fileStatus();
    return !s?.builtAt ? (s?.listing ?? { done: 0, total: 0, since: 0 }) : null;
  });
  agoText = (ms: number) => ago(ms, this.agent.now());
  private token?: { start: number; end: number };
  private queries = new Subject<string>();

  constructor() {
    this.queries
      .pipe(debounceTime(80), switchMap((q) => this.agent.searchFiles(q)))
      .subscribe((h) => { this.hits.set(h); this.active.set(0); this.searching.set(false); });
  }

  close() {
    this.open.set(false);
    this.hits.set([]);
  }

  /** Rebuild the file list, then search again for what's typed. */
  refresh() {
    this.agent.refreshFiles().subscribe(() => {
      this.searching.set(true);
      this.queries.next(this.query());
    });
  }

  onInput() {
    this.changed.emit();
    this.autosize();
    const el = this.box.nativeElement;
    const before = this.value.slice(0, el.selectionStart);
    const m = /(^|\s)@([\w:./\\-]*)$/.exec(before);
    if (!m) { this.token = undefined; this.close(); return; }
    this.token = { start: before.length - m[2].length - 1, end: el.selectionStart };
    if (!this.open()) {
      this.open.set(true);
      if (!this.agent.fileStatus()) this.agent.loadFileStatus();
    }
    if (m[2] !== this.query() || !this.hits().length) {
      this.query.set(m[2]);
      this.searching.set(true);
      this.queries.next(m[2]);
    }
  }

  onKey(ev: KeyboardEvent) {
    const list = this.hits();
    if (this.open() && ev.key === 'Escape') { this.close(); ev.preventDefault(); return; }
    if (this.open() && list.length) {
      if (ev.key === 'ArrowDown') { this.active.set((this.active() + 1) % list.length); ev.preventDefault(); return; }
      if (ev.key === 'ArrowUp') { this.active.set((this.active() - 1 + list.length) % list.length); ev.preventDefault(); return; }
      if (ev.key === 'Enter' || ev.key === 'Tab') { this.pick(list[this.active()]); ev.preventDefault(); return; }
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      const text = this.value.trim();
      const images = this.images();
      if ((text || images.length) && !this.disabled) {
        if (this.beforeSend && !this.beforeSend()) return;
        this.submitted.emit({ text, images });
        this.setText('');
        this.images.set([]);
        this.changed.emit();
        this.note.set('');
        setTimeout(() => this.autosize());
      }
    }
  }

  onPaste(ev: ClipboardEvent) {
    const files = Array.from(ev.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
    if (!files.length) return; // plain text paste
    ev.preventDefault();
    void this.addImages(files);
  }

  onDragOver(ev: DragEvent) {
    if (this.disabled || !Array.from(ev.dataTransfer?.items ?? []).some((i) => i.kind === 'file')) return;
    ev.preventDefault();
    this.dragging.set(true);
  }

  onDrop(ev: DragEvent) {
    this.dragging.set(false);
    const files = Array.from(ev.dataTransfer?.files ?? []);
    if (!files.length || this.disabled) return;
    ev.preventDefault();
    void this.addImages(files);
  }

  onPick(input: HTMLInputElement) {
    void this.addImages(Array.from(input.files ?? []));
    input.value = '';
  }

  removeImage(i: number) {
    setTimeout(() => this.changed.emit());
    this.images.update((l) => l.filter((_, j) => j !== i));
    this.note.set('');
  }

  /** Puts pictures back (e.g. a queued message being edited, or a saved draft). */
  restoreImages(imgs: PromptImage[]) { this.images.update((l) => [...l, ...imgs].slice(0, this.maxImages)); this.changed.emit(); }
  /** What's in the box now, for keeping it as a draft. */
  draft(): { text: string; images: PromptImage[] } { return { text: this.value, images: this.images() }; }
  /** Replaces what's in the box with a saved draft (without taking the focus). */
  setDraft(d: { text: string; images?: PromptImage[] } | null) {
    this.setText(d?.text ?? '');
    this.images.set((d?.images ?? []).slice(0, this.maxImages));
    this.note.set('');
    this.close();
    setTimeout(() => this.autosize());
  }

  private async addImages(files: File[]) {
    if (this.disabled) return;
    this.note.set('');
    let skipped = 0, over = 0;
    for (const f of files) {
      if (this.images().length >= MAX_IMAGES) { over++; continue; }
      const img = await toPromptImage(f).catch(() => null);
      if (img) { this.images.update((l) => [...l, img]); this.changed.emit(); }
      else skipped++;
    }
    const notes = [];
    if (skipped) notes.push(`${skipped === 1 ? "That file isn't" : `${skipped} files aren't`} a picture Claude can read (PNG, JPEG, GIF or WebP).`);
    if (over) notes.push(`Up to ${MAX_IMAGES} pictures per message.`);
    this.note.set(notes.join(' '));
    this.box.nativeElement.focus();
  }

  pick(h: FileHit) {
    if (!this.token) return;
    const insert = `@${h.mention} `;
    this.setText(this.value.slice(0, this.token.start) + insert + this.value.slice(this.token.end));
    const pos = this.token.start + insert.length;
    this.close();
    this.token = undefined;
    setTimeout(() => { const el = this.box.nativeElement; el.focus(); el.setSelectionRange(pos, pos); this.autosize(); });
  }

  /**
   * Sets the box's text and writes it to the element straight away. Relying on ngModel alone misses changes
   * when typing and Enter land in the same frame (Angular sees the bound value go from '' to '' and skips the update),
   * which left sent text sitting in the box.
   */
  private setText(v: string) {
    this.value = v;
    this.box.nativeElement.value = v;
  }

  focus() { this.box.nativeElement.focus(); }

  /** Adds text at the cursor (or the end), with a space around it, and focuses the box. */
  insert(text: string) {
    const el = this.box.nativeElement;
    const at = document.activeElement === el ? el.selectionStart : this.value.length;
    const before = this.value.slice(0, at), after = this.value.slice(at);
    const piece = (before && !/\s$/.test(before) ? ' ' : '') + text + (after.startsWith(' ') ? '' : ' ');
    this.setText(before + piece + after);
    this.autosize();
    el.focus();
    const pos = (before + piece).length;
    el.setSelectionRange(pos, pos);
    this.changed.emit();
  }

  /** Puts text in the box (replacing what's there) and focuses it, cursor at the end, ready to edit or send. */
  prefill(text: string) {
    this.setText(text);
    this.autosize();
    const el = this.box.nativeElement;
    el.focus();
    el.setSelectionRange(text.length, text.length);
  }

  private autosize() {
    const el = this.box.nativeElement;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }
}
