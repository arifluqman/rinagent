import { Component, EventEmitter, Input, OnInit, Output, computed, inject, signal } from '@angular/core';
import { AgentService } from './agent.service';
import { CodeMapService } from './codemap.service';
import { when } from './commits.component';
import { IconComponent } from './icon.component';
import { TipDirective } from './tip.directive';
import { LoadingComponent } from './loading.component';
import { DrawerComponent } from './panels.component';
import { ThemeService } from './theme.service';
import { resolveColor } from './colors';

/** The Code map panel: setting up graphify, building and updating the active workspace's map, turning it off. */
@Component({
  selector: 'app-codemap-panel',
  standalone: true,
  imports: [DrawerComponent, IconComponent, LoadingComponent, TipDirective],
  template: `
    <app-drawer title="Code map" (closed)="closed.emit()">
      <p class="intro">
        A map of this workspace's classes and methods, and what calls what, across all its folders. Claude looks things up
        in it ("who calls this?", "where is that defined?") instead of searching file after file. It's made by
        <a href="https://github.com/Graphify-Labs/graphify" target="_blank" rel="noopener">graphify</a>, offline, and kept
        in RinAgent's own folder: nothing is added to your repos.
      </p>

      @if (!enabled) {
        <section>
          <h4>Off for {{ name }}</h4>
          <p class="muted">Turn it on, then build the map. You can turn it off again at any time.</p>
          <button class="primary" (click)="setEnabled(true)" [disabled]="saving()" tip="Turns the map on for this workspace. Nothing is read until you build it."><app-icon name="map" /> Use a code map here</button>
        </section>
      } @else {
        <!-- 1. graphify itself -->
        @if (!svc.tool()) {
          <app-loading label="Looking for graphify" />
        } @else if (!svc.tool()!.installed) {
          <section>
            <h4>First, install graphify</h4>
            <p class="muted">It's a free, open-source program (Apache 2.0). RinAgent installs it for your user only, with the command shown, and only when you click.</p>
            @if (svc.tool()!.installers.length) {
              @for (i of svc.tool()!.installers; track i.id; let first = $first) {
                <div class="inst">
                  <button [class.primary]="first" (click)="svc.installTool(i.id)" [disabled]="!!svc.install() && !svc.install()!.error" tip="Runs the command shown, for your user only. No admin rights needed.">Install with {{ i.label }}</button>
                  <code>{{ i.command.join(' ') }}</code>
                </div>
              }
            } @else {
              <p class="warn"><app-icon name="triangle-alert" /> {{ svc.tool()!.note }}</p>
              <button (click)="svc.loadTool(true)" tip="Check again, for example after installing graphify yourself"><app-icon name="refresh-cw" /> Look again</button>
            }
            @if (svc.install(); as ins) {
              @if (!ins.done && !ins.error) { <app-loading label="Installing graphify" [since]="ins.since" /> }
              @if (ins.error) { <p class="err">{{ ins.error }}</p> }
              @if (ins.lines.length) { <pre class="log">{{ ins.lines.slice(-12).join('\\n') }}</pre> }
            }
          </section>
        } @else {
          <!-- 2. the map -->
          <section>
            @if (build(); as b) {
              @if (b.error) {
                @if (b.error.startsWith('Stopped')) {
                  <h4>Build stopped</h4>
                  <p class="muted">{{ b.error.replace('Stopped. ', '') }}</p>
                } @else {
                  <h4 class="err-h"><app-icon name="triangle-alert" /> The map couldn't be built</h4>
                  <p class="err">{{ b.error }}</p>
                }
                @if (b.log.length) { <pre class="log">{{ b.log.slice(-8).join('\\n') }}</pre> }
                <button (click)="svc.clearBuildError(wsId)">OK</button>
              } @else {
                <div class="building">
                  <app-loading [label]="b.text" [count]="b.files ? b.files.toLocaleString() + ' files to read' : ''" [since]="b.since" />
                  <button (click)="svc.stop(wsId)" tip="Stop building. graphify keeps the files it finished, so the next build picks up from there.">Stop</button>
                </div>
                @if (b.log.length) { <pre class="log">{{ b.log.slice(-4).join('\\n') }}</pre> }
                <p class="muted">You can close this panel: the map keeps building, and the chip under the tabs shows when it's done.</p>
              }
            } @else if (status()?.exists && status()!.meta; as m) {
              <h4>Last updated {{ ago(m.builtAt) }} <span class="muted">· {{ fullDate(m.builtAt) }}</span></h4>
              <table class="repos">
                @for (r of m.repos; track r.alias) {
                  <tr>
                    <td><b [style.color]="agent.aliasColors()[r.alias]">{{ r.label }}</b></td>
                    @if (r.error) { <td colspan="3" class="err">{{ r.error }}</td> }
                    @else {
                      <td class="mono" tip="The commit the map was built from">{{ r.commit ? r.commit.slice(0, 8) : '' }}</td>
                      <td tip="Code files graphify read, after the leave-out rules">{{ (r.files ?? 0).toLocaleString() }} code files</td>
                      <td class="muted" tip="Classes, methods, functions and files in the map">{{ (r.nodes ?? 0).toLocaleString() }} items</td>
                      <td class="muted" [tip]="r.seconds != null ? 'How long this folder took to map' : ''">@if (r.seconds != null) { {{ duration(r.seconds) }} }</td>
                    }
                  </tr>
                }
              </table>
              @if (m.apiCalls || m.apiEndpoints) {
                <p class="muted" tip="Angular HTTP calls matched by URL to the C# endpoints that serve them, so Claude can follow a click from a component to the backend.">{{ m.apiLinks }} frontend call{{ m.apiLinks === 1 ? '' : 's' }} linked to backend endpoints
                  ({{ m.apiCalls }} HTTP calls and {{ m.apiEndpoints }} endpoints found).</p>
              }
              @if (status()!.changedSince?.length) {
                <p class="warn"><app-icon name="triangle-alert" /> {{ status()!.changedSince!.join(' and ') }}
                  {{ status()!.changedSince!.length === 1 ? 'has' : 'have' }} new commits since then. Update the map so Claude sees them.</p>
              }
              <div class="acts">
                <button class="primary" (click)="svc.build(wsId, false)" tip="Reads only the files changed since the last build. The current map stays in use until it's done."><app-icon name="refresh-cw" /> Update now</button>
                <button (click)="svc.build(wsId, true)" tip="Reads every file again. Use it after changing what's left out, or if the map looks wrong. The current map stays in use until it's done.">Rebuild from scratch</button>
              </div>
              <p class="muted small">Only updates when you click. Claude reads it from your next message, and is told it may be out of date for files changed since.</p>

              <h4 class="see">See the map</h4>
              <form class="around" (submit)="$event.preventDefault(); openAround()">
                <input [value]="q()" (input)="q.set($any($event.target).value)" placeholder="A class, method or file, e.g. ClaimsService"
                  aria-label="Draw the map around this class, method or file" />
                <select [value]="depth()" (change)="depth.set(+$any($event.target).value)" aria-label="How far around it" tip="How many links away from it to draw. More steps, busier drawing.">
                  <option value="1">1 step around</option><option value="2">2 steps around</option><option value="3">3 steps around</option>
                </select>
                <button class="primary" type="submit" [disabled]="!q().trim()" tip="Draws it here with what it calls and what calls it"><app-icon name="search" /> Draw around it</button>
              </form>
              <p class="muted small">What it calls, what calls it, and their neighbours, drawn here in your theme's colours. Works on any size of map.</p>
              <div class="acts">
                @if (tooBig()) {
                  <span class="tipwrap" tabindex="0" [tip]="'This map has ' + items().toLocaleString() + ' items, too many to draw at once. Draw around something instead.'"><button disabled><app-icon name="map" /> Whole map</button></span>
                } @else {
                  <a class="btn" [href]="viewUrl('graph')" target="_blank" rel="noopener" tip="Everything in the map as one graph you can drag and zoom"><app-icon name="map" /> Whole map</a>
                }
                <a class="btn" [href]="viewUrl('flow')" target="_blank" rel="noopener" tip="Diagrams of how calls flow through the code, section by section"><app-icon name="arrow-right-left" /> Call flow</a>
                <a class="btn" [href]="viewUrl('tree')" target="_blank" rel="noopener" tip="Folders and files as a tree you can fold, with each file's classes and methods"><app-icon name="folder" /> Folders and files</a>
              </div>
              <p class="muted small">These open in a browser tab, in your theme's colours. The first time takes a moment to draw.</p>
            } @else {
              <h4>No map yet</h4>
              <p class="muted">Building reads every code file in {{ folderNames() }} once. It takes a few seconds for small repos and a few minutes for very large ones.</p>
              <button class="primary" (click)="svc.build(wsId, false)" tip="Reads every code file once, offline. You can close this panel while it builds."><app-icon name="map" /> Build the map</button>
            }
          </section>
          <details class="skip" [open]="skipOpen()" (toggle)="skipOpen.set($any($event.target).open)">
            <summary tip="Files graphify skips. Claude can still read and edit them: they just aren't in the map.">Leave out of the map <span class="muted">({{ (status()?.skip ?? []).length }} rule{{ (status()?.skip ?? []).length === 1 ? '' : 's' }})</span></summary>
            @if (heavy().length) {
              <p class="muted small">The biggest folders in this map. Leave out the ones that aren't code you work on (icon packs, copied libraries, generated files):</p>
              <ul class="heavy">
                @for (h of heavy(); track h.alias + h.folder) {
                  <li>
                    <i class="sw" [style.background]="agent.aliasColors()[h.alias]"></i>
                    <span class="mono">{{ h.folder }}</span>
                    <span class="muted" [tip]="h.share + '% of ' + h.label + '\u2019s map is in this folder'">{{ h.label }} · {{ h.share }}% of its map · {{ h.files.toLocaleString() }} files</span>
                    @if (isSkipped(h.folder)) { <span class="muted">left out</span> }
                    @else { <button (click)="skipFolder(h.folder)" [tip]="'Adds ' + h.folder + ' to the rules below. Save, then rebuild from scratch.'">Leave out</button> }
                  </li>
                }
              </ul>
            }
            <label class="muted small" for="skiplist">One rule per line, written like <code>.gitignore</code> (folders end with <code>/</code>):</label>
            <textarea id="skiplist" rows="6" spellcheck="false" [value]="skipText()" (input)="skipDraft.set($any($event.target).value)"></textarea>
            <div class="acts">
              <button class="primary" (click)="saveSkip()" [disabled]="skipDraft() === null" tip="Saves the rules for this workspace. They apply from the next build.">Save</button>
              @if (skipNote()) { <span class="muted small">{{ skipNote() }}</span> }
            </div>
            <p class="muted small">Applies from the next build. Use <b>Rebuild from scratch</b> to drop what's already in the map. Nothing is written into your repos.</p>
          </details>
          <p class="muted small"><span tip="The graphify version that builds the map">graphify {{ svc.tool()!.version }}</span></p>
        }

        <section class="off">
          <button (click)="setEnabled(false)" [disabled]="saving() || !!build()" tip="Claude stops using the map here. The map files are kept, so turning it back on needs no new build.">Turn off for {{ name }}</button>
          @if (status()?.exists) { <button (click)="remove()" [disabled]="!!build()" tip="Deletes this workspace's map, its views and its leave-out rules. You can build it again later.">Delete the map files</button> }
          @if (error()) { <span class="err">{{ error() }}</span> }
        </section>
      }
    </app-drawer>
  `,
  styles: [`
    .intro { margin: 0 0 14px; line-height: 1.55; color: var(--text); font-size: 13.5px; }
    .intro a { color: var(--accent); }
    section { margin-bottom: 16px; }
    h4 { margin: 0 0 8px; font-size: 14px; color: var(--heading); display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .muted { color: var(--muted); font-size: 12.5px; }
    .small { font-size: 12px; }
    .warn { color: var(--yellow); font-size: 13px; display: flex; gap: 6px; align-items: baseline; }
    .err, .err-h { color: var(--red); font-size: 13px; }
    .inst { display: flex; align-items: center; gap: 10px; margin: 6px 0; flex-wrap: wrap; }
    .inst code { font-size: 12px; color: var(--muted); }
    .primary { border-color: var(--accent); color: var(--heading); }
    button, .btn { display: inline-flex; align-items: center; gap: 6px; }
    .btn { padding: 4px 12px; border: 1px solid var(--border); border-radius: 8px; color: var(--text); text-decoration: none; font-size: 13px; }
    .btn:hover { border-color: var(--accent); }
    .acts { display: flex; gap: 8px; flex-wrap: wrap; margin: 10px 0 6px; }
    .log { max-height: 160px; overflow: auto; font-size: 11.5px; background: var(--panel-2); border: 1px solid var(--border); border-radius: 6px; padding: 8px; color: var(--muted); white-space: pre-wrap; }
    table.repos { border-collapse: collapse; font-size: 13px; margin: 4px 0 8px; }
    .repos td { padding: 3px 14px 3px 0; }
    h4.see { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--border); }
    .around { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; margin-bottom: 4px; }
    .around input { flex: 1 1 260px; font: inherit; font-size: 13px; padding: 5px 9px; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 6px; }
    .around input:focus-visible { outline: 2px solid var(--accent); outline-offset: 0; }
    .around select { font: inherit; font-size: 13px; }
    .tipwrap { display: inline-flex; border-radius: 8px; }
    .tipwrap:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .building { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    details.skip { margin: 4px 0 12px; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; }
    details.skip summary { cursor: pointer; color: var(--heading); font-size: 13.5px; }
    details.skip textarea { width: 100%; box-sizing: border-box; margin-top: 4px; font: 12.5px var(--mono); color: var(--text); background: var(--bg);
      border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; resize: vertical; }
    details.skip textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: 0; }
    .heavy { list-style: none; margin: 6px 0 10px; padding: 0; }
    .heavy li { display: flex; align-items: center; gap: 8px; padding: 3px 0; font-size: 13px; flex-wrap: wrap; }
    .heavy .mono { color: var(--heading); }
    .heavy button { font-size: 12px; padding: 1px 9px; margin-left: auto; }
    .sw { width: 8px; height: 8px; border-radius: 50%; display: inline-block; flex: none; }
    .off { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; padding-top: 12px; border-top: 1px solid var(--border); }
  `],
})
export class CodeMapPanelComponent implements OnInit {
  agent = inject(AgentService);
  svc = inject(CodeMapService);
  theme = inject(ThemeService);
  /** The workspace: its id, name and whether the map is on. */
  @Input({ required: true }) wsId = '';
  @Input() name = '';
  @Input() enabled = false;
  @Output() closed = new EventEmitter<void>();
  /** The map was turned on or off (the page reloads its workspace list). */
  @Output() changed = new EventEmitter<boolean>();
  /** "Draw around it": RinAgent's own view, in the window. */
  @Output() around = new EventEmitter<{ q: string; depth: number }>();

  saving = signal(false);
  error = signal('');
  status = computed(() => this.svc.status()[this.wsId]);
  build = computed(() => this.svc.builds()[this.wsId]);
  folderNames = computed(() => this.agent.roots().map((r) => r.label).join(' and ') || 'this workspace');
  // ---- views (pages graphify draws, opened in a browser tab) ----
  q = signal('');
  depth = signal(2);
  /** Items in the map (the whole-map view only draws up to 5,000). */
  items = computed(() => (this.status()?.meta?.repos ?? []).reduce((n, r) => n + (r.nodes ?? 0), 0));
  tooBig = computed(() => this.items() > 5000);
  /** The page's colours, fonts and folder colours, so graphify's pages are drawn in the theme. */
  private look = computed(() => {
    const c = this.theme.current().colors;
    const css = getComputedStyle(document.documentElement);
    const font = (v: string, fb: string) => css.getPropertyValue(v).trim() || fb;
    return JSON.stringify({
      bg: c.bg, panel: c.panel, panel2: c.panel2, border: c.border, text: c.text, muted: c.muted, heading: c.heading,
      accent: c.accent, yellow: c.yellow, green: c.green, red: c.red,
      font: font('--ui', 'Segoe UI, sans-serif'), mono: font('--mono', 'Consolas, monospace'),
      repos: Object.fromEntries(Object.entries(this.agent.aliasColors()).map(([k, v]) => [k, resolveColor(v)])),
    });
  });
  viewUrl(kind: 'graph' | 'flow' | 'tree' | 'around', q = '', depth = 2) {
    const base = `/api/workspaces/${encodeURIComponent(this.wsId)}/codemap/view/${kind}?theme=${encodeURIComponent(this.look())}`;
    return kind === 'around' ? `${base}&q=${encodeURIComponent(q)}&depth=${depth}` : base;
  }
  openAround() {
    if (this.q().trim()) this.around.emit({ q: this.q().trim(), depth: this.depth() });
  }

  // ---- what's left out ----
  skipOpen = signal(false);
  skipDraft = signal<string | null>(null);
  skipNote = signal('');
  skipText = computed(() => this.skipDraft() ?? (this.status()?.skip ?? []).join('\n'));
  heavy = computed(() => this.status()?.meta?.heavy ?? []);
  isSkipped = (folder: string) => (this.status()?.skip ?? []).some((p) => p.replace(/\/+$/, '') === folder);
  async saveSkip() {
    const lines = (this.skipDraft() ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
    try {
      const saved = await this.svc.saveSkip(this.wsId, lines);
      this.skipDraft.set(null);
      this.skipNote.set(`Saved ${saved.length} rule${saved.length === 1 ? '' : 's'}. Rebuild from scratch to apply them to the whole map.`);
    } catch (e) { this.skipNote.set((e as Error).message); }
  }
  async skipFolder(folder: string) {
    const list = [...(this.status()?.skip ?? []), `${folder}/`];
    try {
      await this.svc.saveSkip(this.wsId, list);
      this.skipDraft.set(null);
      this.skipNote.set(`${folder}/ will be left out. Rebuild from scratch to take it out of the map.`);
    } catch (e) { this.skipNote.set((e as Error).message); }
  }
  /** "45 s", "24 min", "1 h 5 min". */
  duration(s: number) {
    if (s < 60) return `${s} s`;
    const m = Math.round(s / 60);
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
  }

  ngOnInit() {
    this.svc.loadTool();
    this.svc.loadStatus(this.wsId);
  }

  ago(iso: string) { return when(Date.parse(iso) / 1000); }
  fullDate(iso: string) { return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }); }

  setEnabled(on: boolean) {
    this.saving.set(true);
    this.error.set('');
    this.agent.getWorkspace(this.wsId).subscribe({
      next: (ws) => {
        const { codeMap: _old, ...rest } = ws as typeof ws & { codeMap?: boolean };
        this.agent.saveWorkspace(on ? { ...rest, codeMap: true } : rest).subscribe({
          next: () => {
            this.saving.set(false);
            this.enabled = on;
            this.svc.tellTab(this.wsId, on);
            this.svc.loadStatus(this.wsId);
            if (on) this.svc.loadTool();
            this.changed.emit(on);
          },
          error: (e) => { this.saving.set(false); this.error.set(e?.error?.error ?? 'Could not save.'); },
        });
      },
      error: () => { this.saving.set(false); this.error.set('Could not read the workspace.'); },
    });
  }

  remove() {
    if (!confirm('Delete this workspace\u2019s map files? You can build the map again later.')) return;
    this.svc.deleteMap(this.wsId).catch((e: Error) => this.error.set(e.message));
  }
}
