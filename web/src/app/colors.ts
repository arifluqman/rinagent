/**
 * Named colours for workspace stripes and repo chips. Tuned to read on all four themes
 * (at least 5.6:1 contrast on every background, and at least ΔE 22 apart from each other).
 * The emoji stands in where real colours can't be shown, like the workspace dropdown.
 */
export const COLOR_NAMES = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'brown', 'grey'] as const;
export type ColorName = (typeof COLOR_NAMES)[number];

export const COLOR_HEX: Record<ColorName, string> = {
  red: '#e8838b', orange: '#eda86b', yellow: '#e3c76f', green: '#84c99a',
  blue: '#7eaeed', purple: '#b495ea', brown: '#b8977c', grey: '#a3a8b5',
};

export const COLOR_EMOJI: Record<ColorName, string> = {
  red: '🔴', orange: '🟠', yellow: '🟡', green: '🟢', blue: '🔵', purple: '🟣', brown: '🟤', grey: '⚪',
};

/** Automatic chip colours when a folder has none set: fe and be keep the theme's own, others take syntax colours. */
const AUTO = ['var(--syn-type)', 'var(--syn-string)', 'var(--syn-keyword)', 'var(--syn-function)', 'var(--syn-number)'];

/** A colour as the browser draws it: resolves "var(--fe)" to its value (canvas drawing and other pages need real colours). */
export function resolveColor(c: string): string {
  const m = /^var\((--[\w-]+)\)$/.exec(c.trim());
  return m ? getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim() || c : c;
}

export function rootColor(root: { alias: string; color?: ColorName | null }, index = 0): string {
  if (root.color && COLOR_HEX[root.color]) return COLOR_HEX[root.color];
  if (root.alias === 'fe') return 'var(--fe)';
  if (root.alias === 'be') return 'var(--be)';
  return AUTO[index % AUTO.length];
}
