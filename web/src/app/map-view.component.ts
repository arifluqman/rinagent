import { Component, ElementRef, EventEmitter, Input, OnDestroy, OnInit, Output, ViewChild, computed, effect, inject, signal, untracked } from '@angular/core';
import { AgentService } from './agent.service';
import { resolveColor } from './colors';
import { joinPath } from './editor';
import { IconComponent } from './icon.component';
import { TipDirective } from './tip.directive';
import { LoadingComponent } from './loading.component';
import { OpenerService } from './opener.service';
import { ThemeService } from './theme.service';

type ItemKind = 'method' | 'class' | 'file' | 'namespace' | 'outside' | 'other';
interface Item { id: string; label: string; kind: ItemKind; repo: string | null; file: string | null; line: number | null; start: boolean }
interface Link { from: string; to: string; relation: string; http?: string }
interface Around { query: string; depth: number; items: Item[]; links: Link[]; capped: boolean; repos: { alias: string; label: string }[] }

declare global { interface Window { vis?: any } }
let visLoading: Promise<any> | null = null;
/** vis-network, from RinAgent's own copy (loaded the first time a map is drawn). */
function loadVis(): Promise<any> {
  if (window.vis?.Network) return Promise.resolve(window.vis);
  visLoading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = '/vendor/vis-network.min.js';
    s.onload = () => resolve(window.vis);
    s.onerror = () => { visLoading = null; reject(new Error('Could not load the drawing library.')); };
    document.head.appendChild(s);
  });
  return visLoading;
}

const KIND_NAMES: Record<ItemKind, string> = { method: 'Method', class: 'Class', file: 'File', namespace: 'Namespace', outside: 'Outside the code', other: 'Type' };

/** "#rrggbb" + alpha → rgba(). */
function rgba(hex: string, a: number) {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex.trim());
  if (!m) return hex;
  return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${a})`;
}

/**
 * RinAgent's own "Draw around it" view of the code map: the classes, methods and files around a name,
 * drawn in the theme's colours, with each folder in its chip colour and frontend → backend HTTP calls called out.
 */
@Component({
  selector: 'app-map-view',
  standalone: true,
  imports: [IconComponent, LoadingComponent, TipDirective],
  host: { '(document:keydown.escape)': 'onEsc($event)' },
  template: `
    <div class="scrim" (click)="closed.emit()"></div>
    <section class="mv" role="dialog" aria-modal="true" [attr.aria-label]="'Code map around ' + (data()?.query ?? query)">
      <header>
        <span class="mark"><app-icon name="map" /></span>
        <form class="q" (submit)="$event.preventDefault(); draw(box.value)">
          <label for="mvq">Around</label>
          <input #box id="mvq" [value]="query" placeholder="A class, method or file" autocomplete="off" spellcheck="false" />
          <div class="seg" role="radiogroup" aria-label="How far around it">
            @for (d of [1, 2, 3]; track d) {
              <button type="button" role="radio" [attr.aria-checked]="depth() === d" [class.on]="depth() === d" (click)="setDepth(d, box.value)"
                [tip]="d === 1 ? 'Only what it calls and what calls it' : d + ' steps: their neighbours too, out to ' + d + ' links away'">{{ d }}</button>
            }
          </div>
        </form>
        <div class="legend" aria-label="Key">
          @for (r of data()?.repos ?? []; track r.alias) { <span [tip]="'Items in ' + r.label + ' are drawn in this colour'"><i class="sw" [style.background]="repoColor(r.alias)"></i>{{ r.label }}</span> }
          <span tip="A frontend call matched by its URL to the backend endpoint that serves it"><i class="ln http"></i>HTTP call</span>
          <span tip="One method or function calling another"><i class="ln call"></i>calls</span>
        </div>
        <button class="ic" (click)="listMode.set(!listMode())" [class.on]="listMode()" [attr.aria-pressed]="listMode()" aria-label="Show as a list" [tip]="listMode() ? 'Back to the drawing' : 'Show as a list, grouped by folder: easier to read when the drawing is busy'">
          <app-icon name="rows-3" /></button>
        <button class="ic" (click)="fit()" aria-label="Fit everything in view" tip="Fit everything in view" [disabled]="listMode()"><app-icon name="columns-2" /></button>
        <button class="ic" (click)="closed.emit()" aria-label="Close the map (Esc)" tip="Close (Esc)"><app-icon name="x" /></button>
      </header>

      <div class="stage" [class.hidden]="listMode()">
        <div #canvas class="canvas"></div>
        @if (loading()) { <div class="center"><app-loading [label]="'Drawing around ' + query" /></div> }
        @if (error(); as e) {
          <div class="center msg">
            <p>{{ e }}</p>
            @if (suggestions().length) {
              <p class="muted">Did you mean</p>
              <div class="sugg">@for (s of suggestions(); track s) { <button (click)="draw(s)" [tip]="'Draw around ' + s">{{ s }}</button> }</div>
            }
          </div>
        }
        @if (picked(); as p) {
          <aside class="card" aria-live="polite">
            <div class="kind"><i class="sw" [style.background]="p.repo ? repoColor(p.repo) : 'var(--muted)'"></i>{{ kindName(p.kind) }}@if (p.repo) { · {{ repoLabel(p.repo) }} }</div>
            <h3>{{ p.label }}</h3>
            @if (p.file) { <div class="where mono">{{ p.file }}@if (p.line) { <span>:{{ p.line }}</span> }</div> }
            <div class="counts" tip="Calls out: what it uses. Callers: what uses it. Over HTTP: frontend calls that reach it through an endpoint.">{{ counts(p.id).calls }} calls out · {{ counts(p.id).callers }} callers@if (counts(p.id).http) { · <b>{{ counts(p.id).http }} over HTTP</b> }</div>
            <div class="acts">
              @if (p.file && p.repo && theme.editor() !== 'off') { <button (click)="openItem(p)" tip="Open the file at this line in your editor"><app-icon name="external-link" /> Open</button> }
              @if (!p.start) { <button (click)="draw(p.label)" tip="Make this the centre and draw what's around it"><app-icon name="map" /> Draw around this</button> }
              <button (click)="askAbout(p)" tip="Starts a question about this in the message box, for you to finish and send"><app-icon name="message-square" /> Ask Claude</button>
            </div>
          </aside>
        }
        @if (data(); as d) {
          <div class="stats">{{ d.items.length }} items · {{ d.links.length }} links@if (d.capped) { · <span class="tipped" tip="There are more than 250 around it. Only the nearest 250 are drawn: use fewer steps or draw around something smaller.">nearest 250</span> }
            <span class="hint">Scroll to zoom · drag to move · double-click to draw around</span></div>
        }
      </div>

      @if (listMode() && data(); as d) {
        <div class="list">
          @for (r of groups(); track r.key) {
            <h4><i class="sw" [style.background]="r.color"></i>{{ r.label }} <span class="muted">{{ r.items.length }}</span></h4>
            <ul>
              @for (i of r.items; track i.id) {
                <li [class.start]="i.start">
                  <span class="k">{{ kindName(i.kind) }}</span>
                  <button class="nm" (click)="select(i.id); listMode.set(false)" tip="Show it in the drawing">{{ i.label }}</button>
                  @if (i.file) { <span class="mono muted">{{ i.file }}@if (i.line) {:{{ i.line }}}</span> }
                </li>
              }
            </ul>
          }
        </div>
      }
    </section>
  `,
  styles: [`
    :host { position: fixed; inset: 0; z-index: 60; display: grid; place-items: stretch; }
    .scrim { position: absolute; inset: 0; background: color-mix(in srgb, var(--bg) 55%, transparent); backdrop-filter: blur(3px); animation: rin-enter .2s ease-out both; }
    .mv { position: absolute; inset: 22px; display: flex; flex-direction: column; overflow: hidden; border-radius: 14px;
      background: var(--bg); border: 1px solid var(--border);
      box-shadow: 0 30px 80px rgba(0,0,0,.45), 0 0 0 1px color-mix(in srgb, var(--accent) 12%, transparent);
      animation: mv-in .28s cubic-bezier(.2,.8,.2,1) both; }
    @keyframes mv-in { from { opacity: 0; transform: translateY(10px) scale(.985); } }
    header { display: flex; align-items: center; gap: 14px; padding: 10px 12px 10px 16px; border-bottom: 1px solid var(--border); background: var(--panel); flex-wrap: wrap; }
    .mark { color: var(--accent); --icon-size: 18px; display: inline-flex; }
    .q { display: flex; align-items: center; gap: 8px; flex: 0 1 520px; min-width: 260px; }
    .q label { color: var(--muted); font-size: 13px; }
    .q input { flex: 1; min-width: 0; font: 600 14px var(--ui); color: var(--heading); background: var(--bg); border: 1px solid var(--border); border-radius: 8px; padding: 6px 10px; }
    .q input:focus-visible { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 22%, transparent); }
    .seg { display: inline-flex; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; }
    .seg button { border: none; border-radius: 0; padding: 5px 11px; background: transparent; color: var(--muted); font-variant-numeric: tabular-nums; }
    .seg button.on { background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--heading); }
    .legend { display: flex; gap: 14px; align-items: center; font-size: 12px; color: var(--muted); margin-left: auto; flex-wrap: wrap; }
    .legend span { display: inline-flex; align-items: center; gap: 6px; }
    .sw { width: 9px; height: 9px; border-radius: 50%; display: inline-block; flex: none; }
    .ln { width: 22px; height: 0; display: inline-block; border-top: 2px solid var(--muted); }
    .ln.http { border-top: 2px dashed var(--accent); }
    .ln.call { border-top-color: color-mix(in srgb, var(--text) 60%, transparent); }
    .ic { border: none; background: transparent; color: var(--muted); padding: 5px 7px; border-radius: 7px; display: inline-flex; --icon-size: 16px; }
    .ic:hover:not(:disabled), .ic.on { color: var(--heading); background: var(--panel-2); }
    .stage { position: relative; flex: 1; min-height: 0;
      background:
        radial-gradient(circle at 50% 42%, color-mix(in srgb, var(--accent) 7%, transparent), transparent 62%),
        radial-gradient(color-mix(in srgb, var(--border) 85%, transparent) 1px, transparent 1.2px) 0 0 / 22px 22px,
        var(--bg); }
    .stage.hidden { display: none; }
    .canvas { position: absolute; inset: 0; }
    .center { position: absolute; inset: 0; display: grid; place-items: center; pointer-events: none; }
    .msg { pointer-events: auto; text-align: center; align-content: center; gap: 4px; color: var(--text); }
    .msg p { margin: 4px; }
    .sugg { display: flex; gap: 6px; flex-wrap: wrap; justify-content: center; max-width: 560px; }
    .sugg button { font-size: 12.5px; padding: 3px 10px; border-radius: 12px; }
    .card { position: absolute; left: 16px; bottom: 16px; width: min(380px, calc(100% - 32px)); padding: 14px 16px; border-radius: 12px;
      background: color-mix(in srgb, var(--panel) 94%, transparent); border: 1px solid var(--border); backdrop-filter: blur(6px);
      box-shadow: 0 16px 40px rgba(0,0,0,.35); animation: rin-enter .18s ease-out both; }
    .card .kind { display: flex; align-items: center; gap: 7px; font-size: 12px; color: var(--muted); }
    .card h3 { margin: 4px 0 2px; font-size: 17px; color: var(--heading); word-break: break-word; }
    .card .where { font-size: 12px; color: var(--muted); word-break: break-all; }
    .card .counts { margin-top: 6px; font-size: 12.5px; color: var(--text); }
    .card .counts b { color: var(--accent); font-weight: 600; }
    .card .acts { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 10px; }
    .card .acts button { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; padding: 4px 10px; }
    .stats { position: absolute; right: 16px; bottom: 12px; font-size: 12px; color: var(--muted); display: flex; gap: 14px; align-items: center; pointer-events: none; }
    .stats .hint { opacity: .7; }
    .stats .tipped { pointer-events: auto; cursor: help; border-bottom: 1px dotted currentColor; }
    .list { flex: 1; overflow: auto; padding: 16px 22px; }
    .list h4 { display: flex; align-items: center; gap: 8px; margin: 14px 0 6px; color: var(--heading); font-size: 13.5px; }
    .list ul { list-style: none; margin: 0; padding: 0; }
    .list li { display: flex; gap: 10px; align-items: baseline; padding: 3px 0; font-size: 13px; }
    .list li.start .nm { color: var(--accent); font-weight: 600; }
    .list .k { width: 92px; flex: none; color: var(--muted); font-size: 12px; }
    .list .nm { border: none; background: none; padding: 0; color: var(--heading); text-align: left; }
    .list .nm:hover { text-decoration: underline; }
    .muted { color: var(--muted); }
    @media (max-width: 720px) { .mv { inset: 0; border-radius: 0; } .legend { display: none; } .stats .hint { display: none; } }
  `],
})
export class MapViewComponent implements OnInit, OnDestroy {
  agent = inject(AgentService);
  theme = inject(ThemeService);
  private opener = inject(OpenerService);

  @Input({ required: true }) wsId = '';
  @Input() query = '';
  @Input() set startDepth(d: number) { this.depth.set(d); }
  @Output() closed = new EventEmitter<void>();
  /** "Ask Claude about this": text for the message box. */
  @Output() ask = new EventEmitter<string>();
  @ViewChild('canvas', { static: true }) private canvasEl!: ElementRef<HTMLDivElement>;
  @ViewChild('box', { static: true }) private box!: ElementRef<HTMLInputElement>;

  depth = signal(2);
  data = signal<Around | null>(null);
  loading = signal(false);
  error = signal('');
  suggestions = signal<string[]>([]);
  listMode = signal(false);
  pickedId = signal<string | null>(null);
  picked = computed(() => this.data()?.items.find((i) => i.id === this.pickedId()) ?? null);

  private network: any = null;
  private nodes: any = null;
  private edges: any = null;
  private loadId = 0;

  constructor() {
    // Redraw in the new colours when the theme changes (e.g. switching tabs to a workspace with its own theme).
    effect(() => {
      this.theme.current();
      untracked(() => { if (this.data()) this.render(false); });
    });
  }

  ngOnInit() {
    this.draw(this.query);
    setTimeout(() => this.box.nativeElement.select());
  }
  ngOnDestroy() { this.network?.destroy(); }

  onEsc(ev: Event) { ev.stopPropagation(); this.closed.emit(); }
  kindName(k: ItemKind) { return KIND_NAMES[k]; }
  repoLabel(alias: string) { return this.data()?.repos.find((r) => r.alias === alias)?.label ?? alias; }
  repoColor(alias: string | null) { return resolveColor((alias && this.agent.aliasColors()[alias]) || 'var(--accent)'); }
  private cssVar(name: string) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

  setDepth(d: number, q: string) { this.depth.set(d); this.draw(q); }

  /** Fetches the piece of the map around `q` and draws it. */
  async draw(q: string) {
    q = q.trim();
    if (!q) return;
    this.query = q;
    if (this.box) this.box.nativeElement.value = q;
    const id = ++this.loadId;
    this.loading.set(true);
    this.error.set('');
    this.suggestions.set([]);
    this.pickedId.set(null);
    try {
      const [res] = await Promise.all([
        fetch(`/api/workspaces/${encodeURIComponent(this.wsId)}/codemap/around?q=${encodeURIComponent(q)}&depth=${this.depth()}`, { cache: 'no-store' }),
        loadVis(),
      ]);
      const body = await res.json();
      if (id !== this.loadId) return;
      if (!res.ok) {
        this.data.set(null);
        this.network?.setData({ nodes: [], edges: [] });
        this.error.set(body.error ?? 'Could not draw that.');
        this.suggestions.set(body.suggestions ?? []);
        return;
      }
      this.data.set(body as Around);
      // an exact item asked for by its id (from the Changes panel): show its name instead
      if (body.query && body.query !== q) { this.query = body.query; if (this.box) this.box.nativeElement.value = body.query; }
      this.render(true);
    } catch (e) {
      if (id === this.loadId) this.error.set((e as Error).message);
    } finally {
      if (id === this.loadId) this.loading.set(false);
    }
  }

  /** How many calls go out of / come into an item (HTTP ones counted separately). */
  counts(id: string) {
    const links = this.data()?.links ?? [];
    // A class's calls are its methods' calls.
    const own = new Set([id, ...links.filter((l) => l.from === id && l.relation === 'method').map((l) => l.to)]);
    const calls = links.filter((l) => l.relation === 'calls');
    return {
      calls: calls.filter((l) => own.has(l.from) && !own.has(l.to)).length,
      callers: calls.filter((l) => own.has(l.to) && !own.has(l.from)).length,
      http: calls.filter((l) => l.http && (own.has(l.from) || own.has(l.to))).length,
    };
  }

  /** Items grouped by folder, for the list view (starting items first). */
  groups = computed(() => {
    const d = this.data();
    if (!d) return [];
    const out = [...d.repos.map((r) => ({ key: r.alias, label: r.label, color: this.repoColor(r.alias), items: [] as Item[] })),
      { key: '', label: 'Outside the code', color: this.cssVar('--muted'), items: [] as Item[] }];
    for (const i of d.items) (out.find((g) => g.key === (i.kind === 'outside' ? '' : i.repo ?? '')) ?? out[out.length - 1]).items.push(i);
    for (const g of out) g.items.sort((a, b) => Number(b.start) - Number(a.start) || (a.file ?? '').localeCompare(b.file ?? '') || (a.line ?? 0) - (b.line ?? 0));
    return out.filter((g) => g.items.length);
  });

  select(id: string) {
    this.pickedId.set(id);
    this.network?.selectNodes([id]);
    this.network?.focus(id, { scale: 1.1, animation: { duration: 450, easingFunction: 'easeInOutQuad' } });
  }
  fit() { this.network?.fit({ animation: { duration: 450, easingFunction: 'easeInOutQuad' } }); }

  openItem(i: Item) {
    const root = this.agent.roots().find((r) => r.alias === i.repo);
    if (root && i.file) this.opener.open(joinPath(root.path, i.file), i.line ?? undefined);
  }
  askAbout(i: Item) {
    const where = i.file && i.repo ? ` in @${i.repo}/${i.file}${i.line ? ` (line ${i.line})` : ''}` : '';
    const what = i.kind === 'method' ? 'what it does, what calls it and what it calls' : i.kind === 'class' ? 'what it is for and how the rest of the code uses it' : 'what it is and how it fits in';
    this.ask.emit(`Explain \`${i.label}\`${where}: ${what}.`);
  }

  // ---------- drawing ----------

  private styleFor(i: Item, c: Record<string, string>) {
    const repo = i.kind === 'outside' ? c.muted : this.repoColor(i.repo);
    const glow = i.start ? { enabled: true, color: rgba(c.accent, .75), size: 34, x: 0, y: 0 } : { enabled: false };
    const font = (size: number, color: string, face = c.sans, bold = false) => ({ size, color, face, strokeWidth: 4, strokeColor: rgba(c.bg, .9), ...(bold ? { bold: { color, size, face, mod: 'bold' } } : {}) });
    const label = i.kind === 'method' ? i.label.replace(/^\./, '') : i.label;
    switch (i.kind) {
      case 'class': case 'other':
        return { label: i.kind === 'other' ? `◇ ${label}` : label, shape: 'box', margin: { top: 7, bottom: 7, left: 11, right: 11 }, borderWidth: i.start ? 2.5 : 1.5,
          shapeProperties: { borderRadius: 9 }, shadow: glow, font: { ...font(i.start ? 17 : 15, c.heading), strokeWidth: 0, multi: false },
          color: { background: i.start ? rgba(c.accent, .28) : rgba(repo, .16), border: i.start ? c.accent : repo, highlight: { background: rgba(repo, .3), border: c.accent }, hover: { background: rgba(repo, .24), border: repo } } };
      case 'method':
        return { label, shape: 'dot', size: i.start ? 12 : 7, borderWidth: i.start ? 3 : 1.5, shadow: glow, font: font(i.start ? 15 : 13.5, i.start ? c.heading : c.text),
          color: { background: repo, border: i.start ? c.accent : rgba(repo, .9), highlight: { background: repo, border: c.accent }, hover: { background: repo, border: c.heading } } };
      case 'file':
        return { label, shape: 'box', margin: { top: 4, bottom: 4, left: 8, right: 8 }, borderWidth: 1, shapeProperties: { borderRadius: 4, borderDashes: [4, 3] }, shadow: glow,
          font: { ...font(12, c.muted, c.mono), strokeWidth: 0 },
          color: { background: rgba(c.bg, .85), border: rgba(repo, .7), highlight: { background: c.panel, border: c.accent }, hover: { background: c.panel, border: repo } } };
      case 'namespace':
        return { label, shape: 'box', margin: { top: 3, bottom: 3, left: 7, right: 7 }, borderWidth: 0, shapeProperties: { borderRadius: 3 }, font: { ...font(11, c.muted, c.mono), strokeWidth: 0 },
          color: { background: rgba(c.border, .5), border: c.border, highlight: { background: c.panel, border: c.accent } } };
      default: // outside the code (libraries, framework types)
        return { label, shape: 'dot', size: 4, borderWidth: 1.5, font: font(11, c.muted),
          color: { background: c.bg, border: rgba(c.muted, .8), highlight: { background: c.bg, border: c.accent }, hover: { background: c.bg, border: c.text } } };
    }
  }

  private edgeFor(l: Link, c: Record<string, string>) {
    const smooth = { enabled: true, type: 'continuous', roundness: 0.35 };
    if (l.http) return { label: ` ${l.http} `, dashes: [7, 5], width: 2.4, arrows: { to: { enabled: true, scaleFactor: .75 } }, smooth: { enabled: true, type: 'curvedCW', roundness: .18 },
      color: { color: c.accent, highlight: c.accent, hover: c.accent, opacity: 1 },
      // labels stay level, on a small pill of the page colour, so routes are readable over the lines
      font: { size: 12, face: c.mono, color: c.accent, strokeWidth: 0, background: rgba(c.bg, .92), align: 'horizontal', vadjust: -2 } };
    if (l.relation === 'calls') return { width: 1.4, arrows: { to: { enabled: true, scaleFactor: .55 } }, smooth,
      color: { color: rgba(c.text, .5), highlight: c.accent, hover: rgba(c.text, .9) } };
    if (l.relation === 'inherits') return { width: 1.4, arrows: { to: { enabled: true, type: 'triangle', scaleFactor: .6 } }, smooth,
      color: { color: rgba(c.yellow, .7), highlight: c.yellow, hover: c.yellow } };
    if (l.relation === 'method' || l.relation === 'contains') return { width: 1, arrows: { to: { enabled: false } }, smooth: { enabled: false },
      color: { color: rgba(c.border, .9), highlight: rgba(c.muted, .9), hover: rgba(c.muted, .9) } };
    return { width: 1, dashes: [2, 4], arrows: { to: { enabled: false } }, smooth, color: { color: rgba(c.muted, .35), highlight: rgba(c.muted, .8), hover: rgba(c.muted, .7) } };
  }

  private colors() {
    const v = (n: string) => this.cssVar(n);
    return { bg: v('--bg'), panel: v('--panel'), border: v('--border'), text: v('--text'), muted: v('--muted'), heading: v('--heading'),
      accent: v('--accent'), yellow: v('--yellow'), sans: v('--ui') || 'Segoe UI, sans-serif', mono: v('--mono') || 'Consolas, monospace' };
  }

  /** Draws (or redraws, keeping positions when `fresh` is false) the current data. */
  private render(fresh: boolean) {
    const d = this.data();
    const vis = window.vis;
    if (!d || !vis) return;
    const c = this.colors();
    const nodes = d.items.map((i) => ({ id: i.id, ...this.styleFor(i, c), title: undefined }));
    const edges = d.links.map((l, k) => ({ id: `e${k}`, from: l.from, to: l.to, ...this.edgeFor(l, c) }));
    if (this.network && !fresh) {
      const pos = this.network.getPositions();
      this.nodes.update(nodes.map((n) => ({ ...n, ...(pos[n.id] ?? {}) })));
      this.edges.update(edges);
      return;
    }
    this.nodes = new vis.DataSet(nodes);
    this.edges = new vis.DataSet(edges);
    const options = {
      autoResize: true,
      interaction: { hover: true, tooltipDelay: 400, hideEdgesOnDrag: d.items.length > 150, navigationButtons: false, keyboard: false, zoomSpeed: .7 },
  physics: { solver: 'forceAtlas2Based', forceAtlas2Based: { gravitationalConstant: -85, centralGravity: .015, springLength: 125, springConstant: .06, damping: .55, avoidOverlap: .7 },
        stabilization: { enabled: true, iterations: 320, fit: true }, minVelocity: 1.2 },
      nodes: { chosen: true },
      edges: { selectionWidth: 1.2, hoverWidth: .6 },
      layout: { improvedLayout: d.items.length < 120, randomSeed: 7 },
    };
    if (this.network) this.network.destroy();
    const net = (this.network = new vis.Network(this.canvasEl.nativeElement, { nodes: this.nodes, edges: this.edges }, options));
    // Settle, then hold still: a calm picture you can rearrange by dragging.
    net.once('stabilizationIterationsDone', () => {
      net.setOptions({ physics: { enabled: false } });
      // Fit, then lean in a little: a fitted map leaves wide margins (and the card sits in one corner).
      net.fit({ animation: false });
      const fitted = net.getScale();
      net.moveTo({ scale: Math.min(1.6, fitted * 1.04), animation: { duration: 650, easingFunction: 'easeInOutQuad' } });
      // Show the card for the main match: a class, else a method, else a file.
      const order: ItemKind[] = ['class', 'method', 'file', 'other'];
      const main = d.items.filter((i) => i.start && order.includes(i.kind)).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0];
      if (main) this.pickedId.set(main.id);
    });
    net.on('click', (p: any) => this.pickedId.set(p.nodes[0] ?? null));
    net.on('doubleClick', (p: any) => { const item = d.items.find((i) => i.id === p.nodes[0]); if (item && !item.start) this.draw(item.label); });
    net.on('hoverNode', (p: any) => this.focusOn(p.node));
    net.on('blurNode', () => this.focusOn(null));
    net.on('dragStart', (p: any) => { if (p.nodes.length) net.setOptions({ physics: { enabled: false } }); });
  }

  /** Hovering an item: it and its neighbours stay bright, everything else fades back. */
  private focusOn(id: string | null) {
    if (!this.network || !this.nodes) return;
    const near = id ? new Set<string>([id, ...this.network.getConnectedNodes(id)]) : null;
    this.nodes.update(this.nodes.getIds().map((n: string) => ({ id: n, opacity: !near || near.has(n) ? 1 : 0.16 })));
    const touching = id ? new Set<string>(this.network.getConnectedEdges(id)) : null;
    this.edges.update(this.edges.getIds().map((e: string) => {
      const base = this.edges.get(e);
      const col = base.color ?? {};
      return { id: e, color: { ...col, opacity: !touching || touching.has(e) ? 1 : 0.08 } };
    }));
  }
}
