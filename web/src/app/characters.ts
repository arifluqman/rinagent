/**
 * Your own characters (theme + Claude's voice), kept by the server in characters.json, next to the four built-in
 * Nightcord members. Built-in members get the same shape here (their lines live in nightcord.ts and working.ts).
 */
import type { Theme, ThemeId } from './themes';
import { GREETING, NOTIFY, REACTIONS, REVIEW, STATUS_VERB, TWENTY_FIVE, type ReactionKind } from './nightcord';
import { WORKING_PHRASES } from './working';

export const MOTIFS = ['notes', 'flowers', 'paint', 'sparkles', 'stars', 'hearts', 'leaves', 'waves', 'none'] as const;
export type Motif = (typeof MOTIFS)[number];

export interface CharacterExtras {
  greeting: string;
  twentyFive: string;
  notify: { done: string; needsYou: string; error: string };
  reactions: Record<ReactionKind, string>;
  statusVerb: string;
  review: { focus: string; voice: string };
  working: string[];
  motif: Motif;
}
export interface Character {
  id: string;
  name: string;
  emoji: string;
  tagline: string;
  from: string;
  colors: Theme['colors'];
  voice: { traits: string; sample: string };
  persona: { who: string; style: string[]; examples: string[] };
  extras: CharacterExtras;
  createdAt?: string;
  updatedAt?: string;
}

export const isBuiltin = (id: string): id is ThemeId => id === 'kanade' || id === 'mafuyu' || id === 'ena' || id === 'mizuki';

/** A character as a theme (its accent stands in for the official image colour). */
export function toTheme(c: Character): Theme {
  return { id: c.id, name: c.name, emoji: c.emoji, imageColor: c.colors.accent, tagline: c.tagline, voice: c.voice, colors: c.colors, custom: true };
}

const BUILTIN_MOTIF: Record<ThemeId, Motif> = { kanade: 'notes', mafuyu: 'flowers', ena: 'paint', mizuki: 'sparkles' };
/** A built-in member's touches, in the same shape as a custom character's. */
export function builtinExtras(id: ThemeId): CharacterExtras {
  return {
    greeting: GREETING[id], twentyFive: TWENTY_FIVE[id], notify: NOTIFY[id], reactions: REACTIONS[id],
    statusVerb: STATUS_VERB[id], review: REVIEW[id], working: WORKING_PHRASES[id], motif: BUILTIN_MOTIF[id],
  };
}
