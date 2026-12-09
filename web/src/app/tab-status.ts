import { DestroyRef, Signal, computed, effect, inject, signal } from '@angular/core';
import { AgentService } from './agent.service';
import { ThemeService } from './theme.service';
import { desktop } from './desktop';
import { NOTIFY } from './nightcord';

export type TabState = 'idle' | 'working' | 'needs-you' | 'done' | 'error' | 'disconnected';

/**
 * Shows what Claude is doing in the browser tab, so you can tell from another tab or window:
 *   title   "✻ Working — Claims status column", "● Needs you — …", "✓ Done — …"
 *   icon    the theme's emoji with a coloured status dot
 * "Done" / "Error" stay until you come back to the tab.
 * Call once from a component's constructor (it needs an injection context).
 */
export function setupTabStatus(workspaceLabel: Signal<string>): Signal<TabState> {
  const agent = inject(AgentService);
  const theme = inject(ThemeService);

  const unseen = signal<'done' | 'error' | null>(null);
  const wasConnected = signal(false);

  const needsYou = computed(() =>
    agent.entries().some((e) => (e.kind === 'permission' && !e.answered) || (e.kind === 'question' && !e.answers)));

  // When a run finishes while the tab is in the background, remember it until the user returns.
  let wasBusy = false;
  effect(() => {
    const busy = agent.busy();
    if (wasBusy && !busy && document.hidden) {
      const last = agent.entries().at(-1);
      const failed = last?.kind === 'error' || (last?.kind === 'done' && last.isError);
      unseen.set(failed ? 'error' : 'done');
    }
    wasBusy = busy;
  });
  effect(() => { if (agent.connected()) wasConnected.set(true); });

  const onVisible = () => { if (!document.hidden) unseen.set(null); };
  document.addEventListener('visibilitychange', onVisible);
  window.addEventListener('focus', onVisible);
  inject(DestroyRef).onDestroy(() => {
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener('focus', onVisible);
  });

  const state = computed<TabState>(() => {
    if (wasConnected() && !agent.connected()) return 'disconnected';
    if (needsYou()) return 'needs-you';
    if (agent.busy()) return 'working';
    return unseen() ?? 'idle';
  });

  effect(() => {
    const s = state();
    const label = workspaceLabel();
    const prefix: Record<TabState, string> = {
      idle: '', working: '✻ Working', 'needs-you': '● Needs you', done: '✓ Done', error: '✗ Error', disconnected: '⚠ Disconnected',
    };
    // Status first, so it's still readable when the tab is narrow.
    document.title = s === 'idle' ? (label ? `${label} — RinAgent` : 'RinAgent') : `${prefix[s]} — ${label || 'RinAgent'}`;
    setFavicon(theme.current().emoji, theme.current().colors, s);
    // Desktop app: same status on the taskbar icon, plus Windows notifications when you're elsewhere.
    const c = theme.current().colors;
    // With Claude's voice on, the notification titles are in the member's manner (the text underneath stays factual).
    const id = theme.persona() as keyof typeof NOTIFY | '';
    const voice = id ? { emoji: theme.current().emoji, ...NOTIFY[id] } : undefined;
    desktop?.setStatus({ state: s, label: label || 'RinAgent', colors: { accent: c.accent, yellow: c.yellow, green: c.green, red: c.red, muted: c.muted, bg: c.bg }, voice });
  });

  return state;
}

function setFavicon(emoji: string, c: { panel: string; accent: string; yellow: string; green: string; red: string; muted: string; bg: string }, s: TabState) {
  const dot: Record<TabState, string | null> = {
    idle: null, working: c.accent, 'needs-you': c.yellow, done: c.green, error: c.red, disconnected: c.muted,
  };
  const d = dot[s];
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">` +
    `<rect width="64" height="64" rx="14" fill="${c.panel}"/>` +
    `<text x="32" y="44" font-size="38" text-anchor="middle">${emoji}</text>` +
    (d ? `<circle cx="51" cy="51" r="12" fill="${d}" stroke="${c.bg}" stroke-width="4"/>` : '') +
    `</svg>`;
  let link = document.querySelector<HTMLLinkElement>('link#favicon');
  if (!link) {
    link = document.createElement('link');
    link.id = 'favicon';
    link.rel = 'icon';
    link.type = 'image/svg+xml';
    document.head.appendChild(link);
  }
  link.href = 'data:image/svg+xml,' + encodeURIComponent(svg);
}
