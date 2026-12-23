import { Component, ElementRef, EventEmitter, Output, computed, inject, signal } from '@angular/core';
import { ThemeService } from './theme.service';
import { Theme } from './themes';
import { EDITORS, editorName } from './editor';
import { AgentService } from './agent.service';
import { HttpClient } from '@angular/common/http';
import { NgTemplateOutlet } from '@angular/common';
import { IconComponent } from './icon.component';
import { TipDirective } from './tip.directive';
import type { VoiceLevel } from './theme.service';

/** Header button + menu for choosing a theme: the four Nightcord members, then your own characters. Each previews code in its own colours. */
@Component({
  selector: 'app-theme-picker',
  standalone: true,
  imports: [NgTemplateOutlet, IconComponent, TipDirective],
  template: `
    <button class="trigger" (click)="open.set(!open())" [attr.aria-expanded]="open()" title="Theme and appearance">
      <span class="emoji">{{ theme.current().emoji }}</span>{{ theme.current().name }}
    </button>
    @if (open()) {
      <div class="menu" (mouseleave)="hover.set(null)">
        <div class="settings">
          <div class="setting">
            <span>Claude's voice</span>
            <div class="seg" role="radiogroup" aria-label="Claude's voice">
              <button role="radio" [attr.aria-checked]="theme.voice() === 'normal'" [class.on]="theme.voice() === 'normal'" (click)="theme.voice.set('normal')"
                tip="Claude talks as usual">Off</button>
              <button role="radio" [attr.aria-checked]="theme.voice() === 'theme'" [class.on]="theme.voice() === 'theme'" (click)="theme.voice.set('theme')"
                tip="Just for fun: Claude chats in the manner of your theme's character. Code, files and warnings stay normal. Starts with your next message.">
                Like {{ theme.current().name }} {{ theme.current().emoji }}</button>
            </div>
          </div>
          @if (theme.voice() === 'theme') {
            <div class="setting">
              <span>Strength</span>
              <div class="seg" role="radiogroup" aria-label="How strong Claude's voice is">
                @for (l of levels; track l.id) {
                  <button role="radio" [attr.aria-checked]="theme.voiceLevel() === l.id" [class.on]="theme.voiceLevel() === l.id"
                    (click)="theme.voiceLevel.set(l.id)" [tip]="l.about + ' ' + costText(l.id)">{{ l.name }}</button>
                }
              </div>
            </div>
          }
          @if (agent.active()) {
            <div class="setting">
              <span>Theme for</span>
              <div class="seg" role="radiogroup" aria-label="Which workspaces this theme is for">
                <button role="radio" [attr.aria-checked]="!own()" [class.on]="!own()" (click)="setScope(false)"
                  tip="Every workspace without a theme of its own">All workspaces</button>
                <button role="radio" [attr.aria-checked]="own()" [class.on]="own()" (click)="setScope(true)"
                  tip="Only the workspace you're in: its tab keeps this look">Only this one</button>
              </div>
            </div>
          }
        </div>

        <div role="listbox" aria-label="Theme" class="list">
          <div class="sec">Nightcord at 25:00</div>
          <div class="grid">
            @for (t of theme.themes; track t.id) { <ng-container *ngTemplateOutlet="opt; context: { $implicit: t }" /> }
          </div>
          <div class="sec">Your characters</div>
          @for (t of mine(); track t.id) {
            <div class="mine">
              <ng-container *ngTemplateOutlet="opt; context: { $implicit: t }" />
              <button class="ic" (click)="open.set(false); editCharacter.emit(t.id)" [attr.aria-label]="'Edit ' + t.name" tip="Edit (or ask Claude to change it)"><app-icon name="pencil" /></button>
              <button class="ic" (click)="remove(t)" [attr.aria-label]="'Delete ' + t.name" tip="Delete this character"><app-icon name="trash-2" /></button>
            </div>
          } @empty {
            <p class="none">Describe any character, from a game, a show, a book or your own, and Claude writes their colours and voice.</p>
          }
          <div class="mine-acts">
            <button (click)="open.set(false); editCharacter.emit(null)"><app-icon name="plus" /> New character…</button>
            <button (click)="file.click()" tip="Add a character from a file someone exported"><app-icon name="file" /> Import…</button>
            <input #file type="file" accept=".json,application/json" hidden (change)="importFile(file)" />
          </div>
          @if (importError()) { <p class="err" role="alert">{{ importError() }}</p> }
        </div>

        <!-- details for the character under the pointer (or the one in use) -->
        @if (shown(); as d) {
          <div class="detail" [style.--c-accent]="d.colors.accent" aria-live="polite">
            <div class="d-head"><span class="big">{{ d.emoji }}</span><b>{{ d.name }}</b>
              @if (d.id === theme.effective()) { <span class="in-use">in use</span> }</div>
            <div class="tag">{{ d.tagline }}</div>
            <div class="voice" [class.live]="d.id === theme.effective() && theme.voice() === 'theme'">
              <span class="vlabel">🗨 Voice</span> {{ d.voice.traits }}
              <span class="vsample">“{{ d.voice.sample }}”</span>
            </div>
            <pre class="sample" [style.background]="d.colors.bg" [style.color]="d.colors.text" [style.border-color]="d.colors.border"><span [style.color]="d.colors.syntax.keyword">const</span> song<span>: </span><span [style.color]="d.colors.syntax.type">Song</span> = <span [style.color]="d.colors.syntax.function">compose</span>(<span [style.color]="d.colors.syntax.string">"Untitled"</span>, <span [style.color]="d.colors.syntax.number">25</span>);
<span [style.color]="d.colors.green">+ added</span>  <span [style.color]="d.colors.red">− removed</span>  <span [style.color]="d.colors.syntax.comment" class="i">// 25:00</span></pre>
          </div>
        }
        <button class="all" (click)="open.set(false); settings.emit()"><app-icon name="settings" /> All settings: font, editor, auto-compact, diffs, notifications…</button>

        <ng-template #opt let-t>
          <button role="option" class="opt" [attr.aria-selected]="t.id === theme.effective()" [class.on]="t.id === theme.effective()"
            [style.--c-accent]="t.colors.accent" (click)="choose(t)" (mouseenter)="hover.set(t.id)" (focus)="hover.set(t.id)">
            <span class="big">{{ t.emoji }}</span>
            <span class="name">{{ t.name }}</span>
            <span class="dots" aria-hidden="true">
              <i [style.background]="t.colors.bg" [style.border-color]="t.colors.border"></i><i [style.background]="t.colors.accent"></i><i [style.background]="t.colors.fe"></i><i [style.background]="t.colors.be"></i>
            </span>
            @if (t.id === theme.effective()) { <span class="check" aria-label="in use">✓</span> }
          </button>
        </ng-template>
      </div>
    }
  `,
  styles: [`
    :host { position: relative; }
    .sec { font-size: 11.5px; color: var(--muted); padding: 8px 6px 2px; }
    .mine-acts { display: flex; gap: 6px; padding: 4px 4px 6px; }
    .mine-acts button { display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; }
    /* the header bar doesn't wrap text; these paragraphs should */
    .none { font-size: 12px; color: var(--muted); margin: 2px 6px 6px; line-height: 1.45; white-space: normal; overflow-wrap: anywhere; }
    .err { font-size: 12px; color: var(--red); margin: 0 6px 6px; white-space: normal; overflow-wrap: anywhere; }
    .trigger { display: inline-flex; gap: 6px; align-items: center; }
    .emoji { font-size: 15px; line-height: 1; }
    .menu { position: absolute; right: 0; top: calc(100% + 6px); z-index: 30; width: 380px; padding: 6px; display: flex; flex-direction: column; gap: 6px;
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 32px #000a; }
    .settings { display: flex; flex-direction: column; gap: 6px; padding: 6px 8px 8px; border-bottom: 1px solid var(--border); }
    .setting { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; color: var(--muted); }
    .seg { display: inline-flex; border: 1px solid var(--border); border-radius: 7px; overflow: hidden; }
    .seg button { border: none; border-radius: 0; padding: 3px 10px; font-size: 12.5px; background: transparent; color: var(--muted); }
    .seg button + button { border-left: 1px solid var(--border); }
    .seg button.on { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--heading); }
    .list { display: flex; flex-direction: column; gap: 3px; max-height: min(42vh, 380px); overflow: auto; padding: 0 2px; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 3px; }
    .opt { display: flex; align-items: center; gap: 8px; text-align: left; padding: 5px 8px; border-radius: 7px; background: transparent;
      border: 1px solid transparent; min-width: 0; width: 100%; }
    .opt:hover, .opt:focus-visible { border-color: var(--border); background: var(--panel-2); }
    .opt.on { border-color: var(--c-accent); }
    .big { font-size: 16px; line-height: 1; }
    .name { color: var(--heading); font-weight: 600; font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
    .dots { display: inline-flex; gap: 2px; margin-left: auto; flex: none; }
    .dots i { width: 8px; height: 8px; border-radius: 50%; border: 1px solid transparent; }
    .check { color: var(--c-accent); font-size: 12px; flex: none; }
    .mine { display: flex; align-items: center; gap: 2px; }
    .mine .opt { flex: 1; }
    .mine .ic { border: none; background: none; padding: 3px 4px; border-radius: 5px; color: var(--muted); flex: none; }
    .mine .ic:hover { color: var(--text); background: var(--panel-2); }
    .detail { border-top: 1px solid var(--border); padding: 8px 8px 2px; display: flex; flex-direction: column; gap: 5px; }
    .d-head { display: flex; align-items: center; gap: 7px; color: var(--heading); }
    .in-use { font-size: 11px; color: var(--c-accent); border: 1px solid var(--c-accent); border-radius: 8px; padding: 0 6px; }
    .tag { color: var(--muted); font-size: 12px; white-space: normal; }
    .voice { font-size: 12px; color: var(--muted); white-space: normal; line-height: 1.45; }
    .voice .vlabel { color: var(--text); font-weight: 600; margin-right: 2px; }
    .voice .vsample { display: block; margin-top: 2px; font-style: italic; color: var(--c-accent, var(--accent)); opacity: .9; }
    .voice.live .vlabel::after { content: ' · on'; color: var(--c-accent, var(--accent)); }
    .sample { margin: 0; padding: 5px 8px; border: 1px solid; border-radius: 6px; font-size: 11.5px; line-height: 1.5; white-space: pre; overflow: hidden; }
    .all { display: inline-flex; align-items: center; gap: 6px; border: none; background: none; padding: 6px 8px 4px; font-size: 12px; color: var(--accent);
      cursor: pointer; text-align: left; border-top: 1px solid var(--border); }
    .all:hover { text-decoration: underline; }
    .i { font-style: italic; }
  `],
  host: {
    '(document:click)': 'outside($event)',
    '(document:keydown.escape)': 'open.set(false)',
  },
})
export class ThemePickerComponent {
  /** "All settings": open the Settings page. */
  @Output() settings = new EventEmitter<void>();
  /** Edit one of your characters (its id), or make a new one (null). */
  @Output() editCharacter = new EventEmitter<string | null>();
  mine = computed(() => this.theme.all().filter((t) => t.custom));
  /** The character under the pointer; the details show it (or the one in use). */
  hover = signal<string | null>(null);
  shown = computed(() => this.theme.byId(this.hover()) ?? this.theme.current());
  importError = signal('');
  async remove(t: Theme) {
    if (!confirm(`Delete ${t.emoji} ${t.name}? Workspaces using it go back to the theme menu's choice.`)) return;
    await fetch(`/api/characters/${encodeURIComponent(t.id)}`, { method: 'DELETE' }).catch(() => undefined);
    this.agent.workspaceThemes.update((m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v !== t.id)));
    if (this.theme.id() === t.id) this.theme.set('kanade');
    await this.theme.loadCharacters();
    this.agent.refreshVoices();
  }
  async importFile(input: HTMLInputElement) {
    this.importError.set('');
    const f = input.files?.[0];
    input.value = '';
    if (!f) return;
    try {
      const body = JSON.parse(await f.text());
      const r = await fetch('/api/characters/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!r.ok) throw new Error(j?.error ?? `HTTP ${r.status}`);
      await this.theme.loadCharacters();
    } catch (e) { this.importError.set(`Couldn't import it: ${e instanceof Error ? e.message : String(e)}`); }
  }
  editors = EDITORS;

  /** Voice strength: what each level does, and a rough idea of the tokens it adds. */
  levels: { id: VoiceLevel; name: string; about: string; replyExtra: string }[] = [
    { id: 'light', name: 'Light', about: 'One short in-character line per reply; the rest reads normally. Working phrases, reactions and notifications stay plain.', replyExtra: '10–20' },
    { id: 'normal', name: 'Normal', about: 'Noticeable throughout each reply, with the extras (working phrases, reactions, notifications) on.', replyExtra: '30–60' },
    { id: 'strong', name: 'Strong', about: 'Fully in character from the first line to the last. Fun, but wordier over a long day.', replyExtra: '80–150' },
  ];
  levelAbout = computed(() => this.levels.find((l) => l.id === this.theme.voiceLevel())!.about);
  /** Exact size of the voice instructions per level (from the server), for the current member. */
  private voiceSize = signal<Partial<Record<VoiceLevel, number>>>({});
  private http = inject(HttpClient);
  private sizeFor = '';
  costText(level: VoiceLevel) {
    const id = this.theme.id();
    if (this.sizeFor !== id) {
      this.sizeFor = id;
      this.http.get<Record<VoiceLevel, number>>(`/api/voice/${id}/tokens`).subscribe({ next: (s) => this.voiceSize.set(s), error: () => this.voiceSize.set({}) });
    }
    const n = this.voiceSize()[level];
    const extra = this.levels.find((l) => l.id === level)!.replyExtra;
    return `Adds ${n ? `~${n}` : 'about 500'} tokens of instructions to each message (cached, so after the first one they cost about a tenth), ` +
      `and replies run roughly ${extra} tokens longer (an estimate: it depends on the task).`;
  }
  /** "Frontend → WebStorm" for each repo with a remembered editor (only repos in the open workspace are named). */
  repoChoices = computed(() => {
    const roots = this.agent.roots();
    return Object.entries(this.theme.repoEditors()).map(([path, ed]) => {
      const r = roots.find((x) => x.path === path);
      return `${r ? r.label || r.alias : path.split(/[\\/]/).pop()} → ${editorName(ed)}`;
    });
  });
  compactChoices = [
    { v: '100000', label: 'At 100k tokens' },
    { v: '200000', label: 'At 200k tokens' },
    { v: '400000', label: 'At 400k tokens' },
    { v: '0', label: "Off (Claude Code's own, near full)" },
  ];
  theme = inject(ThemeService);
  agent = inject(AgentService);
  private el = inject(ElementRef<HTMLElement>);
  open = signal(false);

  /** Whether the workspace on screen has a theme of its own. */
  own = computed(() => { const a = this.agent.active(); return !!a && !!this.agent.workspaceThemes()[a.workspaceId]; });
  setScope(own: boolean) {
    const a = this.agent.active();
    if (!a || own === this.own()) return;
    // "Only this workspace" keeps today's look for it; "All workspaces" hands it back to the menu's choice.
    this.agent.setWorkspaceTheme(a.workspaceId, own ? this.theme.effective() : null);
  }

  choose(t: Theme) {
    const a = this.agent.active();
    if (a && this.own()) this.agent.setWorkspaceTheme(a.workspaceId, t.id);
    else this.theme.set(t.id);
    this.open.set(false);
  }

  outside(ev: MouseEvent) {
    if (this.open() && !this.el.nativeElement.contains(ev.target as Node)) this.open.set(false);
  }
}
