/**
 * Phrases for the "✻ Working…" line while Claude works. They change every few seconds, like the terminal
 * Claude Code's spinner. With "Claude's voice" on, they're in that member's manner (written for RinAgent).
 */
import type { ThemeId } from './themes';

export const WORKING_PHRASES: Record<'normal' | ThemeId, string[]> = {
  normal: ['Pondering', 'Tinkering', 'Untangling', 'Reading the code', 'Connecting the dots', 'Thinking it through',
    'Mulling it over', 'Piecing it together', 'Checking the details', 'Following the thread'],
  kanade: ['Composing', 'One more pass', 'Tuning the details', "Listening for what's off", 'Arranging',
    'Working through the night', 'Finding the right note'],
  mafuyu: ['…', 'Working.', 'Still working.', 'Processing.', 'Reading.', '…'],
  ena: ['Sketching', 'Ugh, fine, working on it', 'Fixing the lines', 'Redrawing this part', 'Squinting at the layout',
    'Running on coffee', 'Hmph. Almost'],
  mizuki: ['Editing~', 'Cooking something cute~', 'Adding sparkles~', 'Hunting sneaky bugs~', 'Rendering~ ♪',
    'Almost there~', 'Ehehe, one sec~'],
};

/** How often the phrase changes. */
export const PHRASE_EVERY_MS = 4000;

/** Adds "…" unless the phrase already ends in its own way (~, ♪, ., …). */
export function withEllipsis(p: string) {
  return /[~♪.…!?]$/.test(p) ? p : p + '…';
}

/** 14 → "14s", 125 → "2m 05s". */
export function elapsed(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}
