import { Component, Input, computed, inject, signal } from '@angular/core';
import { highlightLines, languageForPath } from './highlight';
import { OpenerService } from './opener.service';
import { DiffMode, ThemeService } from './theme.service';

/** `at`: line in the file as it is now (for removed lines, where they used to be), used by the clickable line numbers. */
interface Line { kind: 'add' | 'del' | 'ctx' | 'hunk' | 'note'; text: string; html?: string; oldNo?: number; newNo?: number; at?: number; }
/** One row of the side-by-side view: a full-width header/note, or a left (before) / right (after) pair. */
type Row = { full: Line } | { left?: Line; right?: Line };

/** Renders a unified diff with old/new line numbers, red/green lines and syntax colours for the file's language. */
@Component({
  selector: 'app-diff-view',
  standalone: true,
  template: `
    @if (mode() === 'split') {
      <div class="diff split">
        @for (r of rows(); track $index) {
          @if (isFull(r)) {
            <div class="full" [class]="r.full.kind"><span class="code">{{ r.full.text }}</span></div>
          } @else {
            <div class="half" [class]="r.left?.kind ?? 'empty'">
              <span class="no" [class.go]="canOpen() && r.left" [attr.title]="canOpen() && r.left ? openTitle : null" (click)="go(r.left)">{{ r.left?.oldNo ?? '' }}</span>
              @if (r.left?.html !== undefined) { <span class="code" [innerHTML]="r.left!.html"></span> }
              @else { <span class="code">{{ r.left?.text }}</span> }
            </div>
            <div class="half right" [class]="r.right?.kind ?? 'empty'">
              <span class="no" [class.go]="canOpen() && r.right" [attr.title]="canOpen() && r.right ? openTitle : null" (click)="go(r.right)">{{ r.right?.newNo ?? '' }}</span>
              @if (r.right?.html !== undefined) { <span class="code" [innerHTML]="r.right!.html"></span> }
              @else { <span class="code">{{ r.right?.text }}</span> }
            </div>
          }
        } @empty {
          <div class="full note"><span class="code">No changes</span></div>
        }
      </div>
    } @else {
    <div class="diff">
      @for (l of lines(); track $index) {
        <div class="line" [class]="l.kind">
          <span class="no" [class.go]="canOpen()" [attr.title]="canOpen() ? openTitle : null" (click)="go(l)">{{ l.oldNo ?? '' }}</span><span class="no" [class.go]="canOpen()" [attr.title]="canOpen() ? openTitle : null" (click)="go(l)">{{ l.newNo ?? '' }}</span>
          <span class="sign">{{ l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : '' }}</span>
          @if (l.html !== undefined) { <span class="code" [innerHTML]="l.html"></span> }
          @else { <span class="code">{{ l.text }}</span> }
        </div>
      } @empty {
        <div class="line note"><span class="code">No changes</span></div>
      }
    </div>
    }
  `,
  styles: [`
    .diff { font-family: var(--mono); font-size: 12px; line-height: 1.45; overflow: auto; max-height: 480px; background: var(--bg); }
    .line { display: grid; grid-template-columns: 40px 40px 16px 1fr; white-space: pre; }
    .no { color: color-mix(in srgb, var(--muted) 65%, var(--bg)); text-align: right; padding-right: 6px; user-select: none; }
    .sign { user-select: none; text-align: center; }
    .no.go { cursor: pointer; }
    .no.go:hover { color: var(--accent); text-decoration: underline; }
    .code { white-space: pre-wrap; word-break: break-word; padding-right: 8px; }
    .add { background: color-mix(in srgb, var(--green) 10%, transparent); box-shadow: inset 2px 0 var(--green); }
    .add .sign { color: var(--green); }
    .del { background: color-mix(in srgb, var(--red) 10%, transparent); box-shadow: inset 2px 0 var(--red); }
    .del .sign { color: var(--red); }
    .del .code { opacity: .8; }
    .hunk { color: var(--fe); background: color-mix(in srgb, var(--fe) 7%, transparent); }
    .hunk .code, .note .code { grid-column: 1 / -1; padding: 2px 8px; }
    .note { color: var(--muted); }
    /* side by side */
    .split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
    .full { grid-column: 1 / -1; }
    .full .code { display: block; padding: 2px 8px; }
    .half { display: grid; grid-template-columns: 40px minmax(0, 1fr); white-space: pre; }
    .half.right { border-left: 1px solid var(--border); }
    .half.empty { background: repeating-linear-gradient(135deg, transparent 0 6px, color-mix(in srgb, var(--border) 45%, transparent) 6px 7px); }
    .half .code { padding-left: 6px; }
  `],
})
export class DiffViewComponent {
  private patchText = signal('');
  private filePath = signal<string | undefined>(undefined);
  @Input({ required: true }) set patch(v: string) { this.patchText.set(v ?? ''); }
  /** File path (any form, e.g. "be:Controllers/X.cs") used to pick the syntax colours. */
  @Input() set path(v: string | undefined) { this.filePath.set(v); }
  /** Force a layout; otherwise the user's choice from the appearance menu is used. */
  @Input() set layout(v: DiffMode | undefined) { this.forced.set(v); }
  private forced = signal<DiffMode | undefined>(undefined);
  /** Full path of the file on disk: when set, clicking a line number opens the file at that line in your editor. */
  @Input() set openPath(v: string | undefined) { this.fileOnDisk.set(v); }
  private fileOnDisk = signal<string | undefined>(undefined);
  private opener = inject(OpenerService);
  canOpen = computed(() => !!this.fileOnDisk() && this.opener.enabled());
  readonly openTitle = 'Open the file at this line in your editor';
  go(l: Line | undefined) {
    const f = this.fileOnDisk();
    if (!f || !l || !this.opener.enabled() || l.kind === 'hunk' || l.kind === 'note') return;
    this.opener.open(f, l.at);
  }
  private theme = inject(ThemeService);
  mode = computed<DiffMode>(() => this.forced() ?? this.theme.diffMode());

  isFull(r: Row): r is { full: Line } { return 'full' in r; }

  /** Pairs removed lines with the added lines that replace them, so each change sits next to its replacement. */
  rows = computed<Row[]>(() => {
    const out: Row[] = [];
    const ls = this.lines();
    for (let i = 0; i < ls.length;) {
      const l = ls[i];
      if (l.kind === 'hunk' || l.kind === 'note') { out.push({ full: l }); i++; continue; }
      if (l.kind === 'ctx') { out.push({ left: l, right: l }); i++; continue; }
      const dels: Line[] = [], adds: Line[] = [];
      while (i < ls.length && ls[i].kind === 'del') dels.push(ls[i++]);
      while (i < ls.length && ls[i].kind === 'add') adds.push(ls[i++]);
      for (let k = 0; k < Math.max(dels.length, adds.length); k++) out.push({ left: dels[k], right: adds[k] });
    }
    return out;
  });

  lines = computed<Line[]>(() => {
    const patch = this.patchText();
    const out: Line[] = [];
    let oldNo = 0, newNo = 0, inHunk = false;
    let firstPath: string | undefined;
    for (const raw of patch.split('\n')) {
      const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
      if (h) {
        oldNo = +h[1]; newNo = +h[2]; inHunk = true;
        out.push({ kind: 'hunk', text: raw });
        continue;
      }
      if (!inHunk) {
        const p = /^\+\+\+ (?:b\/)?(.+?)\s*$/.exec(raw);
        if (p && p[1] !== '/dev/null') firstPath ??= p[1];
        // skip git/patch headers (diff --git, index, ---, +++, Index:, ===), keep plain notes like "(binary file)"
        if (raw && !/^(diff --git|index |--- |\+\+\+ |Index: |=+$|new file mode|deleted file mode|similarity|rename |old mode|new mode)/.test(raw)) {
          out.push({ kind: 'note', text: raw });
        }
        continue;
      }
      if (raw.startsWith('+')) { out.push({ kind: 'add', text: raw.slice(1), newNo, at: newNo }); newNo++; }
      else if (raw.startsWith('-')) out.push({ kind: 'del', text: raw.slice(1), oldNo: oldNo++, at: Math.max(1, newNo) });
      else if (raw.startsWith(' ')) { out.push({ kind: 'ctx', text: raw.slice(1), oldNo: oldNo++, newNo, at: newNo }); newNo++; }
      else if (raw.startsWith('\\')) continue; // "\ No newline at end of file"
      else if (raw.startsWith('diff --git')) inHunk = false; // next file in a multi-file patch
    }

    // Syntax colours: highlight the "after" side (context + added) and the "before" side (context + removed)
    // as whole blocks so multi-line comments/strings keep their colour, then hand each line its HTML.
    const lang = languageForPath(this.filePath() ?? firstPath);
    if (lang) {
      const after = out.filter((l) => l.kind === 'add' || l.kind === 'ctx');
      const before = out.filter((l) => l.kind === 'del');
      highlightLines(after.map((l) => l.text).join('\n'), lang).forEach((html, i) => after[i] && (after[i].html = html));
      highlightLines(before.map((l) => l.text).join('\n'), lang).forEach((html, i) => before[i] && (before[i].html = html));
    }
    return out;
  });
}
