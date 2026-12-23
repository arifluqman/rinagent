import { Component, EventEmitter, Output, computed, inject, signal } from '@angular/core';
import { DrawerComponent } from './panels.component';
import { ThemeService } from './theme.service';
import { AgentService } from './agent.service';
import { EDITORS, editorName } from './editor';
import { desktop } from './desktop';
import { chime } from './tab-status';

/**
 * Every setting in one place, in sections. The theme menu keeps its quick toggles and links here.
 * Settings are this browser's (or the desktop app's), not per workspace, except the theme.
 */
@Component({
  selector: 'app-settings-panel',
  standalone: true,
  imports: [DrawerComponent],
  template: `
    <app-drawer title="Settings" (closed)="closed.emit()">
      <div class="settings">
        <section>
          <h3>Notifications</h3>
          <div class="row">
            <div class="what"><b>Tell me when a tab finishes or needs me</b>
              <span>Only while you're in another window or tab.{{ isDesktop ? ' Windows notifications; clicking one opens that tab.' : '' }}</span></div>
            <button role="switch" class="switch" [attr.aria-checked]="theme.notify()" [class.on]="theme.notify()" (click)="theme.notify.set(!theme.notify())"
              aria-label="Notifications"></button>
          </div>
          @if (!isDesktop && theme.notify()) {
            <div class="row sub">
              @switch (permission()) {
                @case ('granted') { <span class="ok">This browser may show RinAgent's notifications.</span> }
                @case ('denied') { <span class="warn">This browser has blocked RinAgent's notifications. Allow them in the site settings (the icon left of the address), then reload.</span> }
                @case ('unsupported') { <span class="warn">This browser can't show notifications. The tab's title and icon still change.</span> }
                @default {
                  <span>The browser asks once before it shows notifications.</span>
                  <button class="primary" (click)="askPermission()">Allow notifications</button>
                }
              }
            </div>
          }
          <div class="row">
            <div class="what"><b>Play a sound</b><span>A short chime with each notification.</span></div>
            <button class="test" (click)="testSound()">Test</button>
            <button role="switch" class="switch" [attr.aria-checked]="theme.notifySound()" [class.on]="theme.notifySound()"
              (click)="theme.notifySound.set(!theme.notifySound())" aria-label="Play a sound"></button>
          </div>
        </section>

        <section>
          <h3>Claude</h3>
          <div class="row">
            <div class="what"><b>Claude's voice</b><span>Just for fun: Claude talks in the manner of your theme's member. Code and warnings stay normal.</span></div>
            <div class="seg" role="radiogroup" aria-label="Claude's voice">
              <button role="radio" [attr.aria-checked]="theme.voice() === 'normal'" [class.on]="theme.voice() === 'normal'" (click)="theme.voice.set('normal')">Off</button>
              <button role="radio" [attr.aria-checked]="theme.voice() === 'theme'" [class.on]="theme.voice() === 'theme'" (click)="theme.voice.set('theme')">Like {{ theme.current().name }} {{ theme.current().emoji }}</button>
            </div>
          </div>
          @if (theme.voice() === 'theme') {
            <div class="row sub">
              <span>Strength (the theme menu shows what each costs)</span>
              <div class="seg" role="radiogroup" aria-label="How strong Claude's voice is">
                @for (l of ['light', 'normal', 'strong']; track l) {
                  <button role="radio" [attr.aria-checked]="theme.voiceLevel() === l" [class.on]="theme.voiceLevel() === l" (click)="theme.voiceLevel.set($any(l))">{{ cap(l) }}</button>
                }
              </div>
            </div>
          }
          <div class="row">
            <div class="what"><b>Auto-compact</b><span>After a reply that takes the conversation past this size, Claude summarises it and carries on from the summary, so later messages cost less.</span></div>
            <select [value]="theme.autoCompact()" (change)="theme.autoCompact.set($any($event.target).value)" aria-label="Auto-compact">
              @for (c of compactChoices; track c.v) { <option [value]="c.v" [selected]="c.v === theme.autoCompact()">{{ c.label }}</option> }
            </select>
          </div>
        </section>

        <section>
          <h3>Files and editors</h3>
          <div class="row">
            <div class="what"><b>Open files in</b><span>Open buttons and clickable line numbers use this editor. "Ask each time" can remember a choice per repo.</span></div>
            <select [value]="theme.editor()" (change)="theme.editor.set($any($event.target).value)" aria-label="Open files in">
              <option value="ask" [selected]="theme.editor() === 'ask'">Ask each time</option>
              @for (ed of editors; track ed.id) { <option [value]="ed.id" [selected]="ed.id === theme.editor()">{{ ed.name }}</option> }
              <option value="off" [selected]="theme.editor() === 'off'">Off</option>
            </select>
          </div>
          @if (remembered().length) {
            <div class="row sub"><span>Remembered: {{ remembered().join(', ') }}</span><button (click)="theme.repoEditors.set({})">Forget</button></div>
          }
        </section>

        <section>
          <h3>Look and layout</h3>
          <div class="row">
            <div class="what"><b>Theme</b><span>{{ theme.current().emoji }} {{ theme.current().name }}. Change it, or give a workspace its own, from the theme menu at the top right.</span></div>
          </div>
          <div class="row">
            <div class="what"><b>Text font</b></div>
            <div class="seg" role="radiogroup" aria-label="Text font">
              <button role="radio" [attr.aria-checked]="theme.font() === 'sans'" [class.on]="theme.font() === 'sans'" (click)="theme.setFont('sans')">Regular</button>
              <button role="radio" [attr.aria-checked]="theme.font() === 'mono'" [class.on]="theme.font() === 'mono'" (click)="theme.setFont('mono')">Monospace</button>
            </div>
          </div>
          <div class="row">
            <div class="what"><b>Diffs</b></div>
            <div class="seg" role="radiogroup" aria-label="Diff layout">
              <button role="radio" [attr.aria-checked]="theme.diffMode() === 'unified'" [class.on]="theme.diffMode() === 'unified'" (click)="theme.diffMode.set('unified')">One column</button>
              <button role="radio" [attr.aria-checked]="theme.diffMode() === 'split'" [class.on]="theme.diffMode() === 'split'" (click)="theme.diffMode.set('split')">Side by side</button>
            </div>
          </div>
          <div class="row">
            <div class="what"><b>Panels</b><span>Docked panels sit beside the conversation instead of over it.</span></div>
            <div class="seg" role="radiogroup" aria-label="Panels">
              <button role="radio" [attr.aria-checked]="theme.dock() === 'float'" [class.on]="theme.dock() === 'float'" (click)="theme.dock.set('float')">Over the conversation</button>
              <button role="radio" [attr.aria-checked]="theme.dock() === 'dock'" [class.on]="theme.dock() === 'dock'" (click)="theme.dock.set('dock')">Docked beside it</button>
            </div>
          </div>
          <div class="row">
            <div class="what"><b>Focus mode</b><span>Hides the top bars so the conversation gets the room.</span></div>
            <button role="switch" class="switch" [attr.aria-checked]="theme.focus()" [class.on]="theme.focus()" (click)="theme.focus.set(!theme.focus())" aria-label="Focus mode"></button>
          </div>
        </section>

        <section>
          <h3>Performance</h3>
          <div class="row">
            <div class="what"><b>Performance report</b><span>Where the time goes in each reply: Claude's own time (the same as in the
              Claude Code console) against what RinAgent adds, with a side-by-side check. Copy it to send.</span></div>
            <button (click)="perf.emit()">Open</button>
          </div>
        </section>

        <section>
          <h3>Keyboard</h3>
          <dl class="keys">
            @for (k of keys; track k[0]) { <dt><kbd>{{ k[0] }}</kbd></dt><dd>{{ k[1] }}</dd> }
          </dl>
        </section>
      </div>
    </app-drawer>
  `,
  styles: [`
    .settings { max-width: 720px; display: flex; flex-direction: column; gap: 22px; }
    section { display: flex; flex-direction: column; gap: 2px; }
    h3 { margin: 0 0 6px; font-size: 13px; color: var(--accent); font-weight: 600; }
    .row { display: flex; align-items: center; gap: 12px; padding: 9px 0; border-bottom: 1px solid var(--border); font-size: 13px; }
    .row.sub { padding: 6px 0 9px 14px; color: var(--muted); font-size: 12.5px; }
    .row.sub > span { flex: 1; }
    .what { flex: 1; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .what b { font-weight: 500; color: var(--text); }
    .what span { color: var(--muted); font-size: 12px; line-height: 1.45; }
    .seg { display: inline-flex; border: 1px solid var(--border); border-radius: 7px; overflow: hidden; flex: none; }
    .seg button { border: none; border-radius: 0; padding: 4px 10px; font-size: 12.5px; background: none; color: var(--muted); }
    .seg button + button { border-left: 1px solid var(--border); }
    .seg button.on { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--text); }
    select { font-size: 12.5px; padding: 3px 6px; flex: none; }
    .switch { width: 36px; height: 20px; border-radius: 10px; border: 1px solid var(--border); background: var(--panel-2); position: relative; padding: 0; flex: none; }
    .switch::after { content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--muted); transition: transform .15s; }
    .switch.on { background: color-mix(in srgb, var(--accent) 35%, transparent); border-color: var(--accent); }
    .switch.on::after { transform: translateX(16px); background: var(--accent); }
    @media (prefers-reduced-motion: reduce) { .switch::after { transition: none; } }
    .test { font-size: 12px; padding: 2px 10px; }
    .ok { color: var(--green); }
    .warn { color: var(--yellow); }
    .keys { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 4px 0 0; font-size: 13px; }
    .keys dt { text-align: right; }
    .keys dd { margin: 0; color: var(--muted); }
    kbd { font-family: var(--mono); font-size: 11px; padding: 1px 6px; border: 1px solid var(--border); border-radius: 4px; }
  `],
})
export class SettingsPanelComponent {
  theme = inject(ThemeService);
  private agent = inject(AgentService);
  @Output() closed = new EventEmitter<void>();
  /** "Performance report": open that panel. */
  @Output() perf = new EventEmitter<void>();
  editors = EDITORS;
  isDesktop = !!desktop;
  compactChoices = [
    { v: '100000', label: 'At 100k tokens' },
    { v: '200000', label: 'At 200k tokens' },
    { v: '400000', label: 'At 400k tokens' },
    { v: '0', label: "Off (Claude Code's own, near full)" },
  ];
  keys: [string, string][] = [
    ['Ctrl+K', 'Go to a tab, a conversation, a file or an action'],
    ['Ctrl+F', 'Search this conversation (Enter: older match, Shift+Enter: newer)'],
    ['Alt+1…9', 'Switch to tab 1…9'],
    ['Ctrl+Tab', 'Next tab (desktop app)'],
    ['Enter', 'Send (queued while Claude works); Shift+Enter for a new line'],
    ['@', 'Mention a file'],
    ['Esc', 'Stop Claude, or close a box'],
    ['A / Shift+A / D', 'Allow / always allow / deny an approval card'],
    ['Alt+Y / Alt+Shift+Y / Alt+N', 'The same while typing in the message box'],
    ['Ctrl+Shift+F', 'Focus mode'],
    ['Ctrl+Enter', 'Commit (in the Changes panel)'],
  ];
  private perm = signal(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission);
  permission = computed(() => this.perm());
  remembered = computed(() => {
    const roots = this.agent.roots();
    return Object.entries(this.theme.repoEditors()).map(([path, ed]) => {
      const r = roots.find((x) => x.path === path);
      return `${r ? r.label || r.alias : path.split(/[\\/]/).pop()} → ${editorName(ed)}`;
    });
  });
  cap = (s: string) => s[0].toUpperCase() + s.slice(1);

  askPermission() {
    if (typeof Notification === 'undefined') return;
    void Notification.requestPermission().then((p) => {
      this.perm.set(p);
      if (p === 'granted') { try { new Notification('RinAgent', { body: "Notifications are on. You'll see these when you're in another window.", silent: true }); } catch { /* ignore */ } }
    });
  }
  testSound() { chime(); }
}
