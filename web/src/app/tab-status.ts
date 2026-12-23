import { Signal, computed, effect, inject, untracked } from '@angular/core';
import type { WorkspaceSession } from './session';
import { AgentService } from './agent.service';
import { ThemeService } from './theme.service';
import { desktop } from './desktop';
import { NOTIFY } from './nightcord';

export type TabState = 'idle' | 'working' | 'needs-you' | 'done' | 'error' | 'disconnected';

/**
 * The window's status, from every open workspace tab: the most urgent one wins (needs you > working > error > done).
 *   browser tab   title "● Needs you — Billing", and the theme's emoji with a coloured dot as the icon
 *   desktop app   the same on the taskbar icon, and a Windows notification per workspace tab when one finishes,
 *                 needs you or fails while you're elsewhere (clicking it opens that tab)
 * Call once from a component's constructor (it needs an injection context).
 */
export function setupTabStatus(nameOf: (workspaceId: string) => string): Signal<TabState> {
  const agent = inject(AgentService);
  const theme = inject(ThemeService);
  const order: TabState[] = ['needs-you', 'working', 'error', 'done', 'disconnected', 'idle'];

  /** The tab that decides the window's status. */
  const lead = computed<WorkspaceSession | null>(() => {
    const tabs = agent.tabs();
    for (const s of order) { const hit = (agent.active()?.state() === s ? agent.active() : null) ?? tabs.find((t) => t.state() === s); if (hit) return hit; }
    return null;
  });
  const state = computed<TabState>(() => lead()?.state() ?? 'idle');

  effect(() => {
    const s = state();
    const who = lead();
    const label = who && s !== 'idle' ? nameOf(who.workspaceId) : agent.active() ? nameOf(agent.active()!.workspaceId) : '';
    const prefix: Record<TabState, string> = {
      idle: '', working: '✻ Working', 'needs-you': '● Needs you', done: '✓ Done', error: '✗ Error', disconnected: '⚠ Disconnected',
    };
    const others = agent.tabs().filter((t) => t !== who && t.state() === 'working').length;
    // Status first, so it's still readable when the tab is narrow.
    document.title = s === 'idle' ? (label ? `${label} — RinAgent` : 'RinAgent')
      : `${prefix[s]} — ${label || 'RinAgent'}${others ? ` (+${others} working)` : ''}`;
    setFavicon(theme.current().emoji, theme.current().colors, s);
    const c = theme.current().colors;
    // Desktop: taskbar status; this page sends the notifications itself, per tab (notifies: true).
    desktop?.setStatus({ state: s, label: label || 'RinAgent', colors: { accent: c.accent, yellow: c.yellow, green: c.green, red: c.red, muted: c.muted, bg: c.bg }, notifies: true });
  });

  // Notifications, per workspace tab: when one finishes, needs you, or fails while you're in another window.
  // Desktop app: Windows notifications. Browser: the browser's, once you've allowed them (Settings). Either way a
  // short chime of RinAgent's own when "Play a sound" is on (Windows' sound is off, so it's the same everywhere).
  const away = () => document.hidden || !document.hasFocus();
  const notify = (n: { title: string; body: string; workspaceId: string }) => {
    if (!theme.notify() || !away()) return;
    if (theme.notifySound()) chime();
    if (desktop?.notify) return desktop.notify({ ...n, silent: true });
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try {
      const shown = new Notification(n.title, { body: n.body, tag: `rinagent-${n.workspaceId}`, silent: true });
      shown.onclick = () => { window.focus(); const s = agent.tabs().find((t) => t.workspaceId === n.workspaceId); if (s) agent.activate(s); shown.close(); };
    } catch { /* some browsers only allow notifications from a service worker */ }
  };
  const last = new Map<WorkspaceSession, TabState>();
  effect(() => {
    const tabs = agent.tabs();
    for (const s of tabs) {
      const now = s.state(), prev = last.get(s);
      last.set(s, now);
      if (prev === undefined || prev === now) continue;
      untracked(() => {
        // In that tab's own voice (its workspace's theme), not the one on screen.
        const id = theme.flairFor(agent.workspaceThemes()[s.workspaceId]) as keyof typeof NOTIFY | '';
        const v = id ? NOTIFY[id] : undefined;
        const emoji = theme.themes.find((x) => x.id === id)?.emoji ?? '';
        const title = (line: string | undefined, plain: string) => (line ? `${emoji} ${line}` : plain);
        const name = nameOf(s.workspaceId);
        if (now === 'needs-you') notify({ title: title(v?.needsYou, 'Claude needs you'), body: `${name}: approve a change or answer a question.`, workspaceId: s.workspaceId });
        else if (prev === 'working' && (now === 'done' || now === 'idle')) notify({ title: title(v?.done, 'Claude is done'), body: name, workspaceId: s.workspaceId });
        else if (prev === 'working' && now === 'error') notify({ title: title(v?.error, 'Claude stopped with an error'), body: name, workspaceId: s.workspaceId });
      });
    }
    for (const s of [...last.keys()]) if (!tabs.includes(s)) last.delete(s);
  });
  // Clicking a notification opens that workspace's tab.
  desktop?.onActivate?.((id) => { const s = agent.tabs().find((t) => t.workspaceId === id); if (s) agent.activate(s); });

  return state;
}

/** A short, soft two-note chime (made in the browser; no sound file). */
export function chime() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    [[659.25, 0], [987.77, 0.13]].forEach(([f, at]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      const t = ctx.currentTime + at;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      o.connect(g).connect(ctx.destination);
      o.start(t); o.stop(t + 0.5);
    });
    setTimeout(() => void ctx.close(), 1200);
  } catch { /* no audio here */ }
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
