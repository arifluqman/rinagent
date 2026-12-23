import { Component, EventEmitter, Input, OnInit, Output, computed, inject, signal } from '@angular/core';
import { ThemeService } from './theme.service';
import { AgentService } from './agent.service';
import { Character, MOTIFS, toTheme } from './characters';
import { THEMES, themeVars } from './themes';
import { motif } from './nightcord';
import { LoadingComponent } from './loading.component';
import { IconComponent } from './icon.component';

const COLOR_FIELDS: [keyof Character['colors'], string][] = [
  ['bg', 'Background'], ['panel', 'Panels'], ['panel2', 'Raised panels'], ['border', 'Borders'],
  ['text', 'Text'], ['muted', 'Quiet text'], ['heading', 'Headings'], ['accent', 'Accent'],
  ['green', 'Success'], ['red', 'Errors'], ['yellow', 'Warnings'], ['fe', 'Frontend repo'], ['be', 'Backend repo'],
];
const SYNTAX_FIELDS = ['keyword', 'string', 'number', 'function', 'type', 'comment', 'property'] as const;

/**
 * Make or edit one of your own characters: describe them, Claude writes the colours and voice, you check it in a
 * live preview, ask for changes or edit any field, and save. The Nightcord members are built in and aren't edited here.
 */
@Component({
  selector: 'app-character-editor',
  standalone: true,
  imports: [LoadingComponent, IconComponent],
  template: `
    <div class="backdrop" (mousedown)="backdropDown($event)">
      <div class="dialog" role="dialog" aria-modal="true" [attr.aria-label]="id ? 'Edit character' : 'New character'">
        <header>
          <h3>{{ id ? 'Edit ' + (c()?.name ?? 'character') : 'New character' }}</h3>
          <button class="x" (click)="closed.emit()" [disabled]="!!busy()" aria-label="Close"><app-icon name="x" /></button>
        </header>

        <div class="body">
          <div class="form">
            <section class="ask">
              <label>Who is it?
                <input [value]="describe()" (input)="describe.set(val($event))" maxlength="300"
                  placeholder="e.g. Hatsune Miku (Vocaloid), Kohane from Vivid BAD SQUAD, or your own: a sleepy cat who loves tidy code" />
              </label>
              @if (!c()) {
                <label>Anything else? <span class="opt">(optional)</span>
                  <input [value]="notes()" (input)="notes.set(val($event))" maxlength="400" placeholder="e.g. green accents, keep the voice light, likes food jokes" />
                </label>
                <label>Start from <span class="opt">(optional: Claude adapts these colours)</span>
                  <select [value]="base()" (change)="base.set(val($event))">
                    <option value="">Nothing: Claude picks the colours</option>
                    @for (t of builtins; track t.id) { <option [value]="t.id">{{ t.emoji }} {{ t.name }}'s colours</option> }
                  </select>
                </label>
              }
              <div class="row">
                @if (busy(); as b) { <app-loading [label]="b.label" [since]="b.since" /> }
                @else if (!c()) {
                  <button class="primary" (click)="write()" [disabled]="describe().trim().length < 2">
                    <app-icon name="zap" /> Ask Claude to write it</button>
                  <span class="muted">About 20–40 seconds; a few cents.</span>
                }
              </div>
              @if (error()) { <p class="err" role="alert">{{ error() }}</p> }
            </section>

            @if (c(); as ch) {
              <section>
                <h4>Ask Claude to change it</h4>
                <div class="row">
                  <input class="grow" [value]="feedback()" (input)="feedback.set(val($event))" (keydown.enter)="revise()" maxlength="400"
                    placeholder="e.g. warmer colours, less dramatic, more food jokes" [disabled]="!!busy()" />
                  <button (click)="revise()" [disabled]="!feedback().trim() || !!busy()">Change it</button>
                </div>
              </section>

              <section>
                <h4>Name and look</h4>
                <div class="grid2">
                  <label>Name <input [value]="ch.name" (input)="set('name', val($event))" maxlength="40" /></label>
                  <label>Emoji <input class="emoji" [value]="ch.emoji" (input)="set('emoji', val($event))" maxlength="8" /></label>
                </div>
                <label>Tagline <input [value]="ch.tagline" (input)="set('tagline', val($event))" maxlength="140" /></label>
                <div class="colors">
                  @for (f of colorFields; track f[0]) {
                    <label class="sw"><input type="color" [value]="ch.colors[f[0]]" (input)="setColor(f[0], val($event))" /> {{ f[1] }}</label>
                  }
                </div>
                <details><summary>Code colours</summary>
                  <div class="colors">
                    @for (k of syntaxFields; track k) {
                      <label class="sw"><input type="color" [value]="ch.colors.syntax[k]" (input)="setSyntax(k, val($event))" /> {{ k }}</label>
                    }
                  </div>
                </details>
                <label>Background pattern
                  <select [value]="ch.extras.motif" (change)="setExtra('motif', val($event))">
                    @for (m of motifs; track m) { <option [value]="m" [selected]="m === ch.extras.motif">{{ m }}</option> }
                  </select>
                </label>
                <p class="muted small">RinAgent keeps text readable: colours too close to the background are lightened when saved.</p>
              </section>

              <section>
                <h4>Voice</h4>
                <label>In one line <input [value]="ch.voice.traits" (input)="setVoice('traits', val($event))" maxlength="220" /></label>
                <label>Sample line <input [value]="ch.voice.sample" (input)="setVoice('sample', val($event))" maxlength="200" /></label>
                <label>Claude speaks as <input [value]="ch.persona.who" (input)="setPersona('who', val($event))" maxlength="220" /></label>
                <label>How they talk <span class="opt">(one per line)</span>
                  <textarea rows="5" [value]="ch.persona.style.join('\\n')" (input)="setPersonaList('style', val($event))"></textarea></label>
                <label>Example lines <span class="opt">(one per line; Claude won't repeat them word for word)</span>
                  <textarea rows="4" [value]="ch.persona.examples.join('\\n')" (input)="setPersonaList('examples', val($event))"></textarea></label>
                <p class="muted small">≈ {{ tokens() }} tokens per message at Normal strength (cached after the first message, so about a tenth of that).</p>
              </section>

              <section>
                <h4>Little touches</h4>
                <label>Greeting (empty conversation) <input [value]="ch.extras.greeting" (input)="setExtra('greeting', val($event))" maxlength="160" /></label>
                <label>Working phrases <span class="opt">(one per line)</span>
                  <textarea rows="3" [value]="ch.extras.working.join('\\n')" (input)="setExtra('working', lines($event))"></textarea></label>
                <div class="grid2">
                  <label>Footer word <span class="opt">("{{ ch.name }} is …")</span><input [value]="ch.extras.statusVerb" (input)="setExtra('statusVerb', val($event))" maxlength="24" /></label>
                  <label>At 25:00 <input [value]="ch.extras.twentyFive" (input)="setExtra('twentyFive', val($event))" maxlength="180" /></label>
                </div>
                <details><summary>Notifications, reactions and review</summary>
                  <label>Done <input [value]="ch.extras.notify.done" (input)="setNested('notify', 'done', val($event))" /></label>
                  <label>Needs you <input [value]="ch.extras.notify.needsYou" (input)="setNested('notify', 'needsYou', val($event))" /></label>
                  <label>Error <input [value]="ch.extras.notify.error" (input)="setNested('notify', 'error', val($event))" /></label>
                  <label>Tests fixed <input [value]="ch.extras.reactions.testsFixed" (input)="setNested('reactions', 'testsFixed', val($event))" /></label>
                  <label>Undo <input [value]="ch.extras.reactions.undo" (input)="setNested('reactions', 'undo', val($event))" /></label>
                  <label>Redo <input [value]="ch.extras.reactions.redo" (input)="setNested('reactions', 'redo', val($event))" /></label>
                  <label>Compacted <input [value]="ch.extras.reactions.compacted" (input)="setNested('reactions', 'compacted', val($event))" /></label>
                  <label>Review looks at <input [value]="ch.extras.review.focus" (input)="setNested('review', 'focus', val($event))" /></label>
                  <label>Review sounds <input [value]="ch.extras.review.voice" (input)="setNested('review', 'voice', val($event))" /></label>
                </details>
              </section>
            }
          </div>

          <!-- live preview, drawn in the character's own colours -->
          <aside class="preview" aria-label="Preview">
            @if (c(); as ch) {
              <div class="mock" [style]="vars()">
                <div class="m-head"><span>{{ ch.emoji }} {{ ch.name }}</span><span class="m-chip fe">fe</span><span class="m-chip be">be</span></div>
                <div class="m-empty" [style.background-image]="motifBg()"><span>{{ ch.extras.greeting }}</span></div>
                <div class="m-user">Can you fix the claim total rounding?</div>
                <div class="m-claude">{{ ch.persona.examples[0] }}</div>
                <pre class="m-code"><span class="k">const</span> total<span class="p">:</span> <span class="t">number</span> = <span class="f">round</span>(<span class="s">"12.50"</span>, <span class="n">2</span>); <span class="c">// fixed</span>
<span class="add">+ return total;</span>
<span class="del">− return claim.amount;</span></pre>
                <div class="m-work">✻ {{ ch.extras.working[0] }}…</div>
                <div class="m-btns"><span class="m-btn">Allow</span><span class="m-ok">✓ Tests pass</span><span class="m-warn">! Warning</span><span class="m-err">✗ Error</span></div>
                <div class="m-foot">{{ ch.name }} is {{ ch.extras.statusVerb }} · 14s</div>
              </div>
              <p class="tagline">{{ ch.tagline }}</p>
            } @else {
              <div class="placeholder">The preview appears here once Claude has written the character.</div>
            }
          </aside>
        </div>

        <footer>
          @if (id) { <button class="danger" (click)="remove()" [disabled]="!!busy()">Delete</button> }
          @if (c()) { <button (click)="exportFile()" [disabled]="!!busy()"><app-icon name="file" /> Export</button> }
          <span class="spacer"></span>
          @if (c() && !id) {
            <label class="use"><input type="checkbox" [checked]="useNow()" (change)="useNow.set(!useNow())" /> Use it now</label>
          }
          <button (click)="closed.emit()" [disabled]="!!busy()">Cancel</button>
          <button class="primary" (click)="save()" [disabled]="!c() || !!busy()">{{ saving() ? 'Saving…' : 'Save' }}</button>
        </footer>
      </div>
    </div>
  `,
  styles: [`
    .backdrop { position: fixed; inset: 0; z-index: 50; background: rgb(0 0 0 / .45); display: flex; align-items: center; justify-content: center; }
    .dialog { width: min(1040px, 96vw); max-height: 92vh; display: flex; flex-direction: column; background: var(--panel); border: 1px solid var(--border);
      border-radius: 12px; box-shadow: 0 20px 60px rgb(0 0 0 / .5); }
    header { display: flex; align-items: center; padding: 12px 16px; border-bottom: 1px solid var(--border); }
    header h3 { margin: 0; flex: 1; font-size: 15px; color: var(--heading); }
    .x { border: none; background: none; color: var(--muted); }
    .body { display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 18px; padding: 14px 16px; overflow: auto; }
    @media (max-width: 860px) { .body { grid-template-columns: 1fr; } .preview { position: static !important; } }
    .form { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
    section { display: flex; flex-direction: column; gap: 8px; }
    h4 { margin: 4px 0 0; font-size: 12.5px; color: var(--accent); font-weight: 600; }
    label { display: flex; flex-direction: column; gap: 3px; font-size: 12.5px; color: var(--muted); }
    input:not([type=color]):not([type=checkbox]), textarea, select { font: inherit; font-size: 13px; color: var(--text); background: var(--bg); border: 1px solid var(--border); border-radius: 6px; padding: 6px 8px; }
    textarea { resize: vertical; line-height: 1.45; }
    .opt { font-size: 11.5px; opacity: .8; }
    .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .grow { flex: 1; min-width: 200px; }
    .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .emoji { width: 80px; font-size: 16px !important; }
    .colors { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 6px 10px; }
    .sw { flex-direction: row; align-items: center; gap: 6px; }
    .sw input { width: 28px; height: 22px; padding: 0; border: 1px solid var(--border); border-radius: 4px; background: none; }
    details summary { cursor: pointer; font-size: 12.5px; color: var(--muted); margin: 2px 0 6px; }
    details label { margin-bottom: 6px; }
    .muted { color: var(--muted); font-size: 12px; }
    .small { font-size: 11.5px; margin: 0; }
    .err { color: var(--red); font-size: 12.5px; margin: 0; }
    .preview { position: sticky; top: 0; align-self: start; }
    .placeholder { border: 1px dashed var(--border); border-radius: 10px; padding: 40px 18px; text-align: center; color: var(--muted); font-size: 12.5px; }
    .tagline { font-size: 12px; color: var(--muted); margin: 8px 2px 0; }
    .mock { background: var(--bg); color: var(--text); border: 1px solid var(--border); border-radius: 10px; overflow: hidden; font-size: 12.5px; }
    .m-head { display: flex; gap: 6px; align-items: center; padding: 8px 10px; background: var(--panel); border-bottom: 1px solid var(--border); color: var(--heading); font-weight: 600; }
    .m-head span:first-child { flex: 1; }
    .m-chip { font-size: 10.5px; font-weight: 500; padding: 0 6px; border-radius: 8px; border: 1px solid currentColor; }
    .m-chip.fe { color: var(--fe); } .m-chip.be { color: var(--be); }
    .m-empty { padding: 16px 12px; color: var(--muted); text-align: center; background-size: 140px; border-bottom: 1px solid var(--border); }
    .m-user { margin: 10px 10px 6px auto; max-width: 80%; width: fit-content; background: var(--panel-2); color: var(--text); padding: 6px 9px; border-radius: 9px; }
    .m-claude { margin: 4px 10px; color: var(--text); line-height: 1.45; }
    .m-code { margin: 8px 10px; padding: 8px; background: var(--panel); border: 1px solid var(--border); border-radius: 6px; font-size: 11.5px; white-space: pre-wrap; color: var(--syn-property); }
    .m-code .k { color: var(--syn-keyword); } .m-code .t { color: var(--syn-type); } .m-code .f { color: var(--syn-function); }
    .m-code .s { color: var(--syn-string); } .m-code .n { color: var(--syn-number); } .m-code .c { color: var(--syn-comment); font-style: italic; }
    .m-code .p { color: var(--text); } .m-code .add { color: var(--green); } .m-code .del { color: var(--red); }
    .m-work { margin: 4px 10px; color: var(--accent); }
    .m-btns { display: flex; gap: 6px; flex-wrap: wrap; margin: 8px 10px; font-size: 11.5px; }
    .m-btn { background: var(--accent); color: var(--bg); padding: 2px 10px; border-radius: 6px; font-weight: 600; }
    .m-ok { color: var(--green); } .m-warn { color: var(--yellow); } .m-err { color: var(--red); }
    .m-foot { padding: 6px 10px; border-top: 1px solid var(--border); background: var(--panel); color: var(--muted); font-size: 11.5px; }
    footer { display: flex; align-items: center; gap: 8px; padding: 10px 16px; border-top: 1px solid var(--border); }
    .spacer { flex: 1; }
    footer button { display: inline-flex; align-items: center; gap: 5px; }
    .use { flex-direction: row; align-items: center; gap: 6px; }
  `],
})
export class CharacterEditorComponent implements OnInit {
  /** The character to edit, or null for a new one. */
  @Input() id: string | null = null;
  @Output() closed = new EventEmitter<void>();
  private theme = inject(ThemeService);
  private agent = inject(AgentService);
  builtins = THEMES;
  colorFields = COLOR_FIELDS;
  syntaxFields = SYNTAX_FIELDS;
  motifs = MOTIFS;
  c = signal<Character | null>(null);
  describe = signal('');
  notes = signal('');
  base = signal('');
  feedback = signal('');
  busy = signal<{ label: string; since: number } | null>(null);
  saving = signal(false);
  error = signal('');
  useNow = signal(true);

  vars = computed(() => { const ch = this.c(); return ch ? themeVars(toTheme(ch)) : {}; });
  motifBg = computed(() => { const ch = this.c(); return ch ? motif(ch.extras.motif, ch.colors.accent) : 'none'; });
  /** Rough size of the voice instructions at Normal strength (≈ 4 characters per token, plus the fixed part). */
  tokens = computed(() => {
    const p = this.c()?.persona;
    return p ? Math.round((p.who.length + p.style.join(' ').length + p.examples.join(' ').length) / 4 + 260) : 0;
  });

  ngOnInit() {
    const ch = this.id ? this.theme.character(this.id) : undefined;
    if (ch) { this.c.set(structuredClone(ch)); this.describe.set(ch.from || ch.name); }
  }

  /**
   * A press on the dim area outside the dialog closes it. (A method, not an `a && b` expression in the template:
   * a template handler that evaluates to false cancels the event, and the fields could no longer be clicked into.)
   */
  backdropDown(ev: MouseEvent) {
    if (ev.target === ev.currentTarget && !this.busy()) this.closed.emit();
  }

  val = (e: Event) => (e.target as HTMLInputElement).value;
  lines = (e: Event) => this.val(e).split('\n').map((s) => s.trim()).filter(Boolean);
  private patch(fn: (c: Character) => void) { const c = this.c(); if (!c) return; const n = structuredClone(c); fn(n); this.c.set(n); }
  set(k: 'name' | 'emoji' | 'tagline', v: string) { this.patch((c) => { c[k] = v; }); }
  setColor(k: keyof Character['colors'], v: string) { this.patch((c) => { (c.colors as unknown as Record<string, string>)[k] = v; }); }
  setSyntax(k: (typeof SYNTAX_FIELDS)[number], v: string) { this.patch((c) => { c.colors.syntax[k] = v; }); }
  setVoice(k: 'traits' | 'sample', v: string) { this.patch((c) => { c.voice[k] = v; }); }
  setPersona(k: 'who', v: string) { this.patch((c) => { c.persona[k] = v; }); }
  setPersonaList(k: 'style' | 'examples', v: string) { this.patch((c) => { c.persona[k] = v.split('\n').map((s) => s.trim()).filter(Boolean); }); }
  setExtra<K extends keyof Character['extras']>(k: K, v: Character['extras'][K] | string) { this.patch((c) => { (c.extras as unknown as Record<string, unknown>)[k] = v; }); }
  setNested(group: 'notify' | 'reactions' | 'review', k: string, v: string) { this.patch((c) => { (c.extras[group] as Record<string, string>)[k] = v; }); }

  private async ask(body: object, label: string) {
    this.error.set('');
    this.busy.set({ label, since: Date.now() });
    try {
      const r = await fetch('/api/characters/draft', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
      // keep the id (editing), and what you described
      this.c.set({ ...j, id: this.c()?.id ?? j.id, from: this.describe().trim() });
      return true;
    } catch (e) { this.error.set(`Claude couldn't write it: ${e instanceof Error ? e.message : String(e)}`); return false; }
    finally { this.busy.set(null); }
  }
  async write() {
    const base = this.base() ? THEMES.find((t) => t.id === this.base()) : undefined;
    await this.ask({ describe: this.describe().trim(), notes: this.notes().trim() || undefined, base: base ? { colors: base.colors } : undefined },
      'Claude is writing the colours and voice');
  }
  async revise() {
    const c = this.c();
    if (!c || !this.feedback().trim()) return;
    if (await this.ask({ describe: this.describe().trim() || c.name, current: c, feedback: this.feedback().trim() }, 'Claude is changing it')) this.feedback.set('');
  }
  async save() {
    const c = this.c();
    if (!c) return;
    this.saving.set(true);
    this.error.set('');
    try {
      const r = await fetch(`/api/characters/${encodeURIComponent(c.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...c, from: this.describe().trim() || c.from }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
      await this.theme.loadCharacters();
      this.agent.refreshVoices();
      if (!this.id && this.useNow()) {
        const ws = this.agent.currentWorkspaceId();
        if (ws && this.agent.workspaceThemes()[ws]) this.agent.setWorkspaceTheme(ws, j.id);
        else this.theme.set(j.id);
      }
      this.closed.emit();
    } catch (e) { this.error.set(`Couldn't save it: ${e instanceof Error ? e.message : String(e)}`); }
    finally { this.saving.set(false); }
  }
  async remove() {
    const c = this.c();
    if (!c || !confirm(`Delete ${c.emoji} ${c.name}? Workspaces using it go back to the theme menu's choice.`)) return;
    await fetch(`/api/characters/${encodeURIComponent(c.id)}`, { method: 'DELETE' }).catch(() => undefined);
    this.agent.workspaceThemes.update((m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== c.id)));
    if (this.theme.id() === c.id) this.theme.set('kanade');
    await this.theme.loadCharacters();
    this.agent.refreshVoices();
    this.closed.emit();
  }
  exportFile() {
    const c = this.c();
    if (!c) return;
    const { createdAt: _a, updatedAt: _b, ...rest } = c;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify({ rinagentCharacter: 1, ...rest }, null, 2)], { type: 'application/json' }));
    a.download = `${c.name.replace(/[^\w-]+/g, '-').toLowerCase() || 'character'}.rinagent-character.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
}
