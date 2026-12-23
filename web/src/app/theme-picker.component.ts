import { Component, ElementRef, EventEmitter, Output, computed, inject, signal } from '@angular/core';
import { ThemeService } from './theme.service';
import { Theme } from './themes';
import { EDITORS, editorName } from './editor';
import { AgentService } from './agent.service';
import { HttpClient } from '@angular/common/http';
import type { VoiceLevel } from './theme.service';

/** Header button + menu for choosing one of the four Nightcord themes. Each option previews code in its own colours. */
@Component({
  selector: 'app-theme-picker',
  standalone: true,
  template: `
    <button class="trigger" (click)="open.set(!open())" [attr.aria-expanded]="open()" title="Theme and appearance">
      <span class="emoji">{{ theme.current().emoji }}</span>{{ theme.current().name }}
    </button>
    @if (open()) {
      <div class="menu">
        <div class="settings">
          <button class="all" (click)="open.set(false); settings.emit()">All settings (notifications, keyboard…)</button>
          <div class="setting">
            <span>Text font</span>
            <div class="seg" role="radiogroup" aria-label="Text font">
              <button role="radio" [attr.aria-checked]="theme.font() === 'sans'" [class.on]="theme.font() === 'sans'" (click)="theme.setFont('sans')">Regular</button>
              <button role="radio" class="mono" [attr.aria-checked]="theme.font() === 'mono'" [class.on]="theme.font() === 'mono'" (click)="theme.setFont('mono')">Monospace</button>
            </div>
          </div>
          <div class="setting">
            <span>Claude's voice</span>
            <div class="seg" role="radiogroup" aria-label="Claude's voice">
              <button role="radio" [attr.aria-checked]="theme.voice() === 'normal'" [class.on]="theme.voice() === 'normal'" (click)="theme.voice.set('normal')"
                title="Claude talks as usual">Off</button>
              <button role="radio" [attr.aria-checked]="theme.voice() === 'theme'" [class.on]="theme.voice() === 'theme'" (click)="theme.voice.set('theme')"
                title="Just for fun: Claude chats in the manner of your theme's member. Code, files and warnings stay normal. Starts with your next message.">
                Like {{ theme.current().name }} {{ theme.current().emoji }}</button>
            </div>
          </div>
          @if (theme.voice() === 'theme') {
            <div class="setting">
              <span>Strength</span>
              <div class="seg" role="radiogroup" aria-label="How strong Claude's voice is">
                @for (l of levels; track l.id) {
                  <button role="radio" [attr.aria-checked]="theme.voiceLevel() === l.id" [class.on]="theme.voiceLevel() === l.id"
                    (click)="theme.voiceLevel.set(l.id)" [title]="l.about + ' ' + costText(l.id)">{{ l.name }}</button>
                }
              </div>
            </div>
            <p class="cost-hint" role="status">{{ levelAbout() }} <span>{{ costText(theme.voiceLevel()) }}</span></p>
          }
          <div class="setting">
            <span>Open files in</span>
            <select class="ed" aria-label="Editor that Open buttons use" [value]="theme.editor()"
              (change)="theme.editor.set($any($event.target).value)"
              title="Open buttons and diff line numbers open the file in this editor. Ask each time shows a choice (and can remember it per repo).">
              <option value="ask" [selected]="theme.editor() === 'ask'">Ask each time</option>
              @for (ed of editors; track ed.id) { <option [value]="ed.id" [selected]="ed.id === theme.editor()">{{ ed.name }}</option> }
              <option value="off" [selected]="theme.editor() === 'off'">Off</option>
            </select>
          </div>
          @if (theme.editor() === 'ask' && repoChoices().length) {
            <div class="setting sub">
              <span class="muted">{{ repoChoices().join(', ') }}</span>
              <button class="forget" (click)="theme.repoEditors.set({})" title="Ask again for every repo">Forget</button>
            </div>
          }
          <div class="setting">
            <span>Auto-compact</span>
            <select class="ed" aria-label="When to compact the conversation automatically" [value]="theme.autoCompact()"
              (change)="theme.autoCompact.set($any($event.target).value)"
              title="Long conversations make every message cost more. After a reply that takes it past this size, RinAgent has Claude summarise it and continue from the summary.">
              @for (c of compactChoices; track c.v) { <option [value]="c.v" [selected]="c.v === theme.autoCompact()">{{ c.label }}</option> }
            </select>
          </div>
          <div class="setting">
            <span>Diffs</span>
            <div class="seg" role="radiogroup" aria-label="Diff layout">
              <button role="radio" [attr.aria-checked]="theme.diffMode() === 'unified'" [class.on]="theme.diffMode() === 'unified'" (click)="theme.diffMode.set('unified')">One column</button>
              <button role="radio" [attr.aria-checked]="theme.diffMode() === 'split'" [class.on]="theme.diffMode() === 'split'" (click)="theme.diffMode.set('split')">Side by side</button>
            </div>
          </div>
        </div>
        @if (agent.active()) {
          <div class="setting scope">
            <span>Theme for</span>
            <div class="seg" role="radiogroup" aria-label="Which workspaces this theme is for">
              <button role="radio" [attr.aria-checked]="!own()" [class.on]="!own()" (click)="setScope(false)"
                title="Every workspace without a theme of its own">All workspaces</button>
              <button role="radio" [attr.aria-checked]="own()" [class.on]="own()" (click)="setScope(true)"
                title="Only the workspace you're in: its tab keeps this look">Only this workspace</button>
            </div>
          </div>
        }
        <div role="listbox" aria-label="Theme" class="list">
        @for (t of theme.themes; track t.id) {
          <button role="option" class="opt" [attr.aria-selected]="t.id === theme.effective()" [class.on]="t.id === theme.effective()"
            [style.--c-accent]="t.colors.accent" (click)="choose(t)">
            <div class="row">
              <span class="big">{{ t.emoji }}</span>
              <span class="name">{{ t.name }}</span>
              <span class="dot" [style.background]="t.imageColor" [title]="'Image colour ' + t.imageColor"></span>
              @if (t.id === theme.effective()) { <span class="check">✓</span> }
            </div>
            <div class="tag">{{ t.tagline }}</div>
            <div class="voice" [class.live]="t.id === theme.effective() && theme.voice() === 'theme'"
              [title]="theme.voice() === 'theme' ? 'Claude talks like this now' : 'Turn on Claude\u2019s voice above to have Claude talk like this'">
              <span class="vlabel">🗨 Voice</span> {{ t.voice.traits }}
              <span class="vsample">“{{ t.voice.sample }}”</span>
            </div>
            <!-- a tiny code sample drawn in this theme's own colours -->
            <pre class="sample" [style.background]="t.colors.bg" [style.color]="t.colors.text" [style.border-color]="t.colors.border"><span [style.color]="t.colors.syntax.comment" class="i">// 25:00, Nightcord</span>
<span [style.color]="t.colors.syntax.keyword">const</span> song<span>: </span><span [style.color]="t.colors.syntax.type">Song</span> = <span [style.color]="t.colors.syntax.function">compose</span>(<span [style.color]="t.colors.syntax.string">"Untitled"</span>, <span [style.color]="t.colors.syntax.number">25</span>);
<span [style.color]="t.colors.green">+ added</span>  <span [style.color]="t.colors.red">− removed</span></pre>
          </button>
        }
        </div>
      </div>
    }
  `,
  styles: [`
    :host { position: relative; }
    .trigger { display: inline-flex; gap: 6px; align-items: center; }
    .emoji { font-size: 15px; line-height: 1; }
    .menu { position: absolute; right: 0; top: calc(100% + 6px); z-index: 30; width: 380px; padding: 6px; display: flex; flex-direction: column; gap: 6px;
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px; box-shadow: 0 12px 32px #000a; }
    .settings { display: flex; flex-direction: column; gap: 6px; padding: 6px 8px 10px; border-bottom: 1px solid var(--border); }
    .setting { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; color: var(--muted); }
    .all { align-self: flex-end; border: none; background: none; padding: 0 0 4px; font-size: 12px; color: var(--accent); text-decoration: underline; cursor: pointer; }
    .setting.scope { padding: 8px 2px 2px; border-top: 1px solid var(--border); margin-top: 4px; }
    .ed { font-size: 12.5px; padding: 3px 6px; }
    .cost-hint { margin: -2px 0 8px; font-size: 11.5px; line-height: 1.45; color: var(--muted); white-space: normal; }
    .cost-hint span { display: block; margin-top: 2px; opacity: .9; }
    .setting.sub { font-size: 12px; margin-top: -4px; }
    .setting.sub .muted { flex: 1; white-space: normal; }
    .forget { font-size: 11.5px; padding: 1px 8px; }
    .seg { display: inline-flex; border: 1px solid var(--border); border-radius: 7px; overflow: hidden; }
    .seg button { border: none; border-radius: 0; padding: 3px 10px; font-size: 12.5px; background: transparent; color: var(--muted); }
    .seg button + button { border-left: 1px solid var(--border); }
    .seg button.on { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--heading); }
    .list { display: flex; flex-direction: column; gap: 6px; max-height: min(70vh, 640px); overflow: auto; }
    .opt { display: flex; flex-direction: column; gap: 6px; text-align: left; padding: 8px 10px; border-radius: 8px; background: transparent; border: 1px solid transparent; }
    .opt:hover { border-color: var(--border); background: var(--panel-2); }
    .opt.on { border-color: var(--c-accent); }
    .row { display: flex; gap: 8px; align-items: center; }
    .big { font-size: 18px; line-height: 1; }
    .name { color: var(--heading); font-weight: 600; }
    .dot { width: 10px; height: 10px; border-radius: 50%; margin-left: 2px; }
    .check { margin-left: auto; color: var(--c-accent); }
    .tag { color: var(--muted); font-size: 12px; white-space: normal; }
    .voice { margin-top: 6px; font-size: 12px; color: var(--muted); white-space: normal; line-height: 1.45; }
    .voice .vlabel { color: var(--text); font-weight: 600; margin-right: 2px; }
    .voice .vsample { display: block; margin-top: 2px; font-style: italic; color: var(--c-accent, var(--accent)); opacity: .9; }
    .voice.live .vlabel::after { content: ' · on'; color: var(--c-accent, var(--accent)); }
    .sample { margin: 0; padding: 6px 8px; border: 1px solid; border-radius: 6px; font-size: 11.5px; line-height: 1.5; white-space: pre; overflow: hidden; }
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
