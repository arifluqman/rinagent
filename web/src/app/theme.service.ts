import { Injectable, computed, effect, signal } from '@angular/core';
import { DEFAULT_THEME, THEMES, Theme, themeVars } from './themes';
import { Character, CharacterExtras, builtinExtras, isBuiltin, toTheme } from './characters';

/** A theme's id: a Nightcord member, or "c-…" for one of your own characters. */
type ThemeId = string;
const CHARS_KEY = 'rinagent.characters';
import { EDITOR_SETTINGS, EditorId, EditorSetting } from './editor';

const KEY = 'rinagent.theme';
const FONT_KEY = 'rinagent.font';
const DIFF_KEY = 'rinagent.diff';
const PATHS_KEY = 'rinagent.changes.paths';
const EDITOR_KEY = 'rinagent.editor';
const REPO_EDITORS_KEY = 'rinagent.editor.repos';
const COMPACT_KEY = 'rinagent.autocompact';
const DOCK_KEY = 'rinagent.panels.dock';
const DOCK_W_KEY = 'rinagent.panels.width';
const FOCUS_KEY = 'rinagent.focus';
const NOTIFY_KEY = 'rinagent.notify';
const SOUND_KEY = 'rinagent.notify.sound';
const VOICE_KEY = 'rinagent.voice';
const VOICE_LEVEL_KEY = 'rinagent.voice.level';

/** How strong Claude's voice is. */
export type VoiceLevel = 'light' | 'normal' | 'strong';

/** Auto-compact choices, in tokens ('0' = off: only Claude Code's own, near-full auto-compact). */
export const AUTO_COMPACT_CHOICES = ['100000', '200000', '400000', '0'] as const;
export type AutoCompact = (typeof AUTO_COMPACT_CHOICES)[number];

/** "sans": regular font for text, monospace only for code. "mono": monospace everywhere, like a terminal. */
export type FontMode = 'sans' | 'mono';
export type DiffMode = 'unified' | 'split';

function read<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key) as T | null;
    if (v && allowed.includes(v)) return v;
  } catch { /* ignore */ }
  return fallback;
}
function readJson(key: string): Record<string, EditorId> {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

function readNumber(key: string, fallback: number, min: number, max: number): number {
  try {
    const v = Number(localStorage.getItem(key));
    if (Number.isFinite(v) && v >= min && v <= max) return v;
  } catch { /* ignore */ }
  return fallback;
}

function write(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable: setting just isn't remembered */ }
}

/** Holds the chosen theme, applies its colours to the page and remembers it in this browser. */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  /** The four built-in Nightcord members (always there; can't be edited or deleted). */
  readonly themes = THEMES;
  /** Your own characters (characters.json on the server; cached here so a custom theme shows at once on start). */
  readonly custom = signal<Character[]>(readCharacters());
  /** Every theme: the Nightcord members, then yours. */
  readonly all = computed<Theme[]>(() => [...THEMES, ...this.custom().map(toTheme)]);
  byId(id: string | null | undefined): Theme | undefined { return id ? this.all().find((t) => t.id === id) : undefined; }
  character(id: string | null | undefined): Character | undefined { return id ? this.custom().find((c) => c.id === id) : undefined; }
  /** A theme's touches (greeting, reactions, working phrases…), built-in or yours. */
  extras(id: string | null | undefined): CharacterExtras | undefined {
    if (!id) return undefined;
    return isBuiltin(id) ? builtinExtras(id) : this.character(id)?.extras;
  }
  /** Fetches your characters from the server (on start, and after a change). */
  async loadCharacters() {
    try {
      const r = await fetch('/api/characters', { cache: 'no-store' });
      if (!r.ok) return;
      const list = (await r.json()) as Character[];
      this.custom.set(list);
      try { localStorage.setItem(CHARS_KEY, JSON.stringify(list)); } catch { /* ignore */ }
      // a theme that no longer exists (deleted elsewhere): back to the default
      if (!this.byId(this.id())) this.id.set(DEFAULT_THEME);
    } catch { /* offline: keep the cached list */ }
  }
  /** The theme menu's choice: used by every workspace that doesn't have its own. */
  readonly id = signal<ThemeId>(this.load());
  /** The open workspace's own theme, if it has one (set by AgentService when you switch tabs). */
  readonly override = signal<ThemeId | null>(null);
  /** The theme on screen now. */
  readonly effective = computed<ThemeId>(() => this.override() ?? this.id());
  readonly current = computed<Theme>(() => this.byId(this.effective()) ?? this.byId(this.id()) ?? THEMES[0]);
  readonly font = signal<FontMode>(read(FONT_KEY, ['sans', 'mono'] as const, 'sans'));
  readonly diffMode = signal<DiffMode>(read(DIFF_KEY, ['unified', 'split'] as const, 'unified'));
  /** Changes panel: show each file's full path ('full') or just its name ('name'). */
  readonly changePaths = signal<'name' | 'full'>(read(PATHS_KEY, ['name', 'full'] as const, 'name'));
  /** Which editor "Open" buttons and line numbers use: one editor, 'ask' (default), or 'off'. */
  readonly editor = signal<EditorSetting>(read(EDITOR_KEY, EDITOR_SETTINGS, 'ask'));
  /** With 'ask': editors you chose to always use for a repo (repo folder → editor). */
  readonly repoEditors = signal<Record<string, EditorId>>(readJson(REPO_EDITORS_KEY));
  setRepoEditor(repo: string, editor: EditorId | null) {
    this.repoEditors.update((m) => { const n = { ...m }; if (editor) n[repo] = editor; else delete n[repo]; return n; });
  }

  /** Compact the conversation automatically once it reaches this many tokens. */
  readonly autoCompact = signal<AutoCompact>(read(COMPACT_KEY, AUTO_COMPACT_CHOICES, '200000'));
  readonly autoCompactTokens = computed(() => Number(this.autoCompact()));

  /** Side panels (Changes, History, Help): 'dock' = a column beside the conversation, 'float' = over it. */
  readonly dock = signal<'float' | 'dock'>(read(DOCK_KEY, ['float', 'dock'] as const, 'float'));
  /** Width of the docked panel, in pixels (dragging its edge changes it). */
  readonly dockWidth = signal<number>(readNumber(DOCK_W_KEY, 460, 300, 2000));
  /** Focus mode: the top bars are hidden so the conversation gets the room. */
  readonly focus = signal<boolean>(read(FOCUS_KEY, ['on', 'off'] as const, 'off') === 'on');
  /** Tell me when a tab finishes or needs me while I'm in another window (a Windows notification). */
  readonly notify = signal<boolean>(read(NOTIFY_KEY, ['on', 'off'] as const, 'on') === 'on');
  /** Also play a short sound with those notifications. */
  readonly notifySound = signal<boolean>(read(SOUND_KEY, ['on', 'off'] as const, 'off') === 'on');

  /** "Claude's voice": 'theme' = Claude chats in the manner of the theme's member; 'normal' = as usual. */
  readonly voice = signal<'normal' | 'theme'>(read(VOICE_KEY, ['normal', 'theme'] as const, 'normal'));
  /** The character Claude speaks as right now (the theme's id), or '' for none. */
  readonly persona = computed(() => this.personaFor(this.override()));
  /** Claude's character in a workspace with this theme (null = the theme menu's choice), or '' when voices are off. */
  personaFor(theme: ThemeId | null | undefined): ThemeId | '' { return this.voice() === 'theme' ? (theme ?? this.id()) : ''; }
  /** The voice's extras for a workspace with this theme ('' at Light or with voices off). */
  flairFor(theme: ThemeId | null | undefined): ThemeId | '' { return this.voiceLevel() === 'light' ? '' : this.personaFor(theme); }
  /** Light: one in-character line per reply. Normal: noticeable throughout. Strong: fully in character. */
  readonly voiceLevel = signal<VoiceLevel>(read(VOICE_LEVEL_KEY, ['light', 'normal', 'strong'] as const, 'normal'));
  /**
   * The voice's extras around the conversation (rotating "Working…" phrases, reactions, footer status, notification
   * titles): on at Normal and Strong; Light keeps them calm.
   */
  readonly flair = computed(() => (this.voiceLevel() === 'light' ? '' : this.persona()));


  constructor() {
    // Applied in effects too, so the saved choice takes effect at startup and any direct signal change still applies.
    effect(() => this.applyTheme(this.current()));
    effect(() => this.applyFont(this.font()));
    effect(() => write(DIFF_KEY, this.diffMode()));
    effect(() => write(PATHS_KEY, this.changePaths()));
    effect(() => write(EDITOR_KEY, this.editor()));
    effect(() => write(REPO_EDITORS_KEY, JSON.stringify(this.repoEditors())));
    effect(() => write(COMPACT_KEY, this.autoCompact()));
    effect(() => write(DOCK_KEY, this.dock()));
    effect(() => write(DOCK_W_KEY, String(Math.round(this.dockWidth()))));
    effect(() => write(FOCUS_KEY, this.focus() ? 'on' : 'off'));
    effect(() => write(NOTIFY_KEY, this.notify() ? 'on' : 'off'));
    effect(() => write(SOUND_KEY, this.notifySound() ? 'on' : 'off'));
    effect(() => write(VOICE_KEY, this.voice()));
    effect(() => write(VOICE_LEVEL_KEY, this.voiceLevel()));
    effect(() => write(KEY, this.id()));
    void this.loadCharacters();
  }

  /** Shows a workspace's own theme (or the theme menu's, with null), crossfading when it changes. */
  setOverride(id: ThemeId | null) {
    if (id === this.override()) return;
    const change = () => { this.override.set(id); this.applyTheme(this.current()); };
    if ((id ?? this.id()) === this.effective()) change(); // same look: no fade
    else crossfade(change);
  }

  /** Switch theme with a short crossfade. */
  set(id: ThemeId) {
    if (id === this.id()) return;
    if (this.override()) { this.id.set(id); return; } // the workspace on screen has its own theme: nothing to repaint
    crossfade(() => {
      this.id.set(id);
      this.applyTheme(this.current()); // apply now (inside the transition), not on the next effect run
    });
  }

  /** Switch text font with a short crossfade. */
  setFont(f: FontMode) {
    if (f === this.font()) return;
    crossfade(() => {
      this.font.set(f);
      this.applyFont(f);
    });
  }

  private applyTheme(t: Theme) {
    const root = document.documentElement;
    for (const [k, v] of Object.entries(themeVars(t))) root.style.setProperty(k, v);
    root.dataset['theme'] = t.id;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t.colors.panel);
  }

  private applyFont(f: FontMode) {
    document.documentElement.dataset['font'] = f;
    write(FONT_KEY, f);
  }

  private load(): ThemeId {
    try {
      const saved = localStorage.getItem(KEY) as ThemeId | null;
      if (saved && (THEMES.some((t) => t.id === saved) || readCharacters().some((c) => c.id === saved))) return saved;
    } catch { /* ignore */ }
    return DEFAULT_THEME;
  }
}

/** Runs `change` inside a View Transition (old look fades into the new one), when supported and motion is allowed. */
function crossfade(change: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (doc.startViewTransition && !reduce) doc.startViewTransition(change);
  else change();
}

function readCharacters(): Character[] {
  try { const raw = localStorage.getItem(CHARS_KEY); const v = raw ? JSON.parse(raw) : []; return Array.isArray(v) ? v : []; } catch { return []; }
}
