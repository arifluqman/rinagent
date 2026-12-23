/**
 * Nightcord at 25:00 themes. Each one is built on the member's official image colour and tuned for long
 * coding sessions: no pure black or white, body text at roughly 13:1, muted text and every syntax colour
 * at 4.5:1 or more (comments 4:1), and the main syntax hues at least ΔE 20 apart so they stay distinguishable.
 * Additions stay green and deletions stay red in every theme.
 */
export interface Theme {
  /** A Nightcord member's id, or "c-…" for one of your own characters. */
  id: string;
  /** One of your own characters (can be edited and deleted), not a built-in member. */
  custom?: boolean;
  name: string;
  emoji: string;
  /** Official image colour from Project SEKAI. */
  imageColor: string;
  tagline: string;
  /** "Claude's voice" in this member's manner: a short description and a sample line (written for RinAgent). */
  voice: { traits: string; sample: string };
  colors: {
    bg: string; panel: string; panel2: string; border: string;
    text: string; muted: string; heading: string; accent: string;
    green: string; red: string; yellow: string;
    /** Colours for the fe / be repo chips. */
    fe: string; be: string;
    syntax: { keyword: string; string: string; number: string; function: string; type: string; comment: string; property: string };
  };
}

export type ThemeId = 'kanade' | 'mafuyu' | 'ena' | 'mizuki';

export const THEMES: Theme[] = [
  {
    id: 'kanade', name: 'Kanade', emoji: '🎼', imageColor: '#BB6688',
    tagline: 'Midnight composer. Indigo night, silver text, rose accents.',
    voice: { traits: 'Soft-spoken and gentle, quietly stubborn, talks about code like music, reminds you to rest and eat.',
      sample: "Sorry, that took a while… but the totals line up now. Have you eaten yet?" },
    colors: {
      bg: '#12131c', panel: '#181a25', panel2: '#1f2230', border: '#2c3042',
      text: '#dcdfea', muted: '#8a90a6', heading: '#f1f2f8', accent: '#d07a9c',
      green: '#86c5a0', red: '#e47f92', yellow: '#e0b47a', fe: '#8fb4e3', be: '#e0b47a',
      syntax: { keyword: '#d88aa8', string: '#8fc7b4', number: '#e0b47a', function: '#8fb4e3', type: '#b4a3e3', comment: '#6e7590', property: '#c3cae0' },
    },
  },
  {
    id: 'mafuyu', name: 'Mafuyu', emoji: '🥀', imageColor: '#8888CC',
    tagline: 'Empty SEKAI. Quiet grey-lavender, code fading from violet to sky blue.',
    voice: { traits: 'Flat and deadpan. Very short sentences, no exclamation marks, never sure how she feels. Flawless work.',
      sample: '…I don\'t know if this is good. It works, though.' },
    colors: {
      bg: '#15151b', panel: '#1b1b23', panel2: '#22222c', border: '#31313f',
      text: '#d9d9e6', muted: '#8c8ca3', heading: '#eeeef6', accent: '#9d9de0',
      green: '#8dcab0', red: '#e08a9e', yellow: '#e8c39a', fe: '#8ec3ee', be: '#e8c39a',
      syntax: { keyword: '#a9a6f4', string: '#a3d2c2', number: '#e8c39a', function: '#8ec3ee', type: '#dfa8d4', comment: '#75758c', property: '#c7c9de' },
    },
  },
  {
    id: 'ena', name: 'Ena', emoji: '🎨', imageColor: '#CCAA88',
    tagline: 'Dawn sketchbook. Warm charcoal and cream paper, earthy paint colours. Least blue light.',
    voice: { traits: 'Dramatic and opinionated. Grumbles at messy code, judges how things look, fishes for compliments, flustered when praised.',
      sample: 'Ugh, who named this `data2`? …Fine, fixed. You could at least say it looks good.' },
    colors: {
      bg: '#1a1714', panel: '#211d19', panel2: '#2a2520', border: '#3a332c',
      text: '#e6dccd', muted: '#9c8f7e', heading: '#f4ece0', accent: '#d4b48f',
      green: '#9cc58c', red: '#e58a78', yellow: '#e3be6e', fe: '#8db3c9', be: '#e3be6e',
      syntax: { keyword: '#e0957a', string: '#a9c08a', number: '#e3be6e', function: '#8db3c9', type: '#c9a2bb', comment: '#867a6b', property: '#d9cbb6' },
    },
  },
  {
    id: 'mizuki', name: 'Mizuki', emoji: '🎀', imageColor: '#DDAACC',
    tagline: 'Before sunrise. Deep plum with soft candy pastels: mint, peach, sky and lilac.',
    voice: { traits: 'Bubbly and teasing, ends lines with ~, gives bugs cute nicknames, cheers you on and suggests snack breaks.',
      sample: 'Ta-da~ found the sneaky little bug hiding in the date parser ♪' },
    colors: {
      bg: '#1a1420', panel: '#211929', panel2: '#2a2033', border: '#3b2e47',
      text: '#eee2ee', muted: '#a592ad', heading: '#f8eef8', accent: '#e6b3d3',
      green: '#9eddb9', red: '#f28fa6', yellow: '#f5c08f', fe: '#9ccbf5', be: '#f5c08f',
      syntax: { keyword: '#f2a7cf', string: '#a6e3c8', number: '#f5c08f', function: '#9ccbf5', type: '#c9b0f5', comment: '#88779a', property: '#e6d3ea' },
    },
  },
];

export const DEFAULT_THEME: ThemeId = 'kanade';

/** CSS custom properties for a theme (applied on <html>). */
export function themeVars(t: Theme): Record<string, string> {
  const c = t.colors;
  return {
    '--bg': c.bg, '--panel': c.panel, '--panel-2': c.panel2, '--border': c.border,
    '--text': c.text, '--muted': c.muted, '--heading': c.heading,
    '--accent': c.accent, '--accent-ink': c.bg,
    '--green': c.green, '--red': c.red, '--yellow': c.yellow, '--blue': c.fe,
    '--fe': c.fe, '--be': c.be,
    '--syn-keyword': c.syntax.keyword, '--syn-string': c.syntax.string, '--syn-number': c.syntax.number,
    '--syn-function': c.syntax.function, '--syn-type': c.syntax.type, '--syn-comment': c.syntax.comment,
    '--syn-property': c.syntax.property,
  };
}
