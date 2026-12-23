/**
 * The little Nightcord at 25:00 touches: greetings, the 25:00 moment, notification titles, reactions, the footer
 * status and member reviews. All lines are written for RinAgent (nothing is quoted from the game). Edit freely.
 *
 * 'normal' is used when Claude's voice is off. Where a feature is voice-only, 'normal' has no line.
 */
import type { ThemeId } from './themes';

type Who = 'normal' | ThemeId;

/** Shown in an empty conversation. */
export const GREETING: Record<Who, string> = {
  normal: 'Ready when you are. Describe a task below, or use @ to point at a file.',
  kanade: '…Oh, you\'re here. What should we work on tonight?',
  mafuyu: 'Ready. …What do you need?',
  ena: '…Well? What are we fixing tonight? It had better not be another CSS mess.',
  mizuki: 'Heyy~ what are we making today? ♪',
};

/** The 25:00 moment (1 AM): the pill's tooltip, and a one-time line per night when the voice is on. */
export const TWENTY_FIVE: Record<Who, string> = {
  normal: "It's 25:00, Nightcord time. Maybe save your work and get some sleep soon?",
  kanade: "It's 25:00… our usual time. Just — please don't forget to sleep tonight, okay?",
  mafuyu: '25:00. …You\'re still here too.',
  ena: "Ugh, it's 25:00 already?! I'm SO tired. …You too, right? Don't stay up as late as me.",
  mizuki: '25:00~ Nightcord hours ♪ Snack break first, then one more fix?',
};

/** Desktop notification titles (the message underneath stays factual). Voice only. */
export const NOTIFY: Record<ThemeId, { done: string; needsYou: string; error: string }> = {
  kanade: { done: "It's done… take a look when you can.", needsYou: 'Sorry… I need your okay on something.', error: 'Something went wrong… sorry. Can you check?' },
  mafuyu: { done: 'Done.', needsYou: 'I need your approval.', error: 'It stopped. There was an error.' },
  ena: { done: 'Done. Go look at it. Now.', needsYou: "Hey! I need you to approve something. Don't keep me waiting.", error: 'Ugh, it broke. Come see.' },
  mizuki: { done: 'All done~ come see ♪', needsYou: 'Psst~ need your okay on something!', error: 'Uh-oh~ something went wrong!' },
};

/** One-line reactions to a few moments. Voice only, so they stay rare and charming. */
export type ReactionKind = 'testsFixed' | 'undo' | 'redo' | 'compacted';
export const REACTIONS: Record<ThemeId, Record<ReactionKind, string>> = {
  kanade: {
    testsFixed: '…It passes now. That\'s a relief.',
    undo: 'I put it back the way it was. Sorry for the detour…',
    redo: 'I brought it back.',
    compacted: 'I wrote down the important parts… we can keep going.',
  },
  mafuyu: { testsFixed: 'Tests pass.', undo: 'Undone.', redo: 'Redone.', compacted: 'Compacted.' },
  ena: {
    testsFixed: 'FINALLY. Green. …I knew it would work.',
    undo: "Fine, scrap it. …It wasn't my best anyway.",
    redo: 'Oh, so you DID like it. Hmph.',
    compacted: 'Cleaned up. Way less clutter now.',
  },
  mizuki: {
    testsFixed: 'Green across the board~ ✨',
    undo: 'Rewound it~ like it never happened ♪',
    redo: 'And it\'s back~ ta-da!',
    compacted: 'Packed it all up nice and tidy~',
  },
};

/** Footer while Claude works: "Ena is sketching · 14s". */
export const STATUS_VERB: Record<Who, string> = {
  normal: 'working', kanade: 'composing', mafuyu: 'working', ena: 'sketching', mizuki: 'editing',
};

/** "Ask <member> to review": what each one looks at, and how she talks. Sent as a normal message. */
export const REVIEW: Record<ThemeId, { focus: string; voice: string }> = {
  kanade: {
    focus: 'the flow of the logic: things that are subtly off, ordering and timing problems, edge cases that would make it fall apart later, and anything that will be hard for the next person to follow',
    voice: 'gentle and thorough, soft-spoken, a little apologetic when pointing out problems, quietly determined',
  },
  mafuyu: {
    focus: 'correctness only: a terse, exact list of real problems (bugs, missing error handling, wrong types, broken cases), most serious first, and nothing else',
    voice: 'flat and deadpan: very short sentences, no praise, no exclamation marks, no emoji',
  },
  ena: {
    focus: 'how it looks and reads: UI and styling, spacing and alignment, naming, messy structure and copy-paste, plus anything that would bite the user visually',
    voice: 'dramatic and opinionated: grumbles at messy code, openly pleased by anything that looks good, a bit prickly but never rude to the user',
  },
  mizuki: {
    focus: 'the sneaky stuff: edge cases, empty and odd inputs, things that only break sometimes, and what a real user might do that nobody planned for',
    voice: 'bubbly and teasing, with the odd ~ and ♪, gives bugs cute nicknames, and is genuinely encouraging at the end',
  },
};

export function reviewPrompt(r: { focus: string; voice: string }, name: string): string {
  return (
    `Please review my uncommitted changes in every repo in this workspace (use git status and git diff; include new untracked files). ` +
    `Don't change any files: just review.\n\n` +
    `Review it as ${name} would. Focus on ${r.focus}. Write the review in ${name}'s voice: ${r.voice}. ` +
    `Point to each issue as repo:path:line, say why it matters and what you'd change, and finish with a short verdict. ` +
    `Keep the facts exact even when the tone is playful.`
  );
}

/**
 * A faint background pattern for the empty conversation, drawn from simple shapes in the theme's accent colour:
 * notes (Kanade), small flowers (Mafuyu), paint dabs (Ena), sparkles (Mizuki).
 */
export function motif(shape: string, color: string): string {
  const c = encodeURIComponent(color);
  if (shape === 'none') return 'none';
  const shapes: Record<string, string> = {
    notes:
      `<g fill='${c}' fill-opacity='0.09'><ellipse cx='22' cy='58' rx='7' ry='5' transform='rotate(-20 22 58)'/><rect x='27' y='24' width='2.2' height='34'/>` +
      `<path d='M29 24 q10 4 9 14 q-2-8-9-8z'/><ellipse cx='88' cy='112' rx='6' ry='4.5' transform='rotate(-20 88 112)'/>` +
      `<ellipse cx='108' cy='106' rx='6' ry='4.5' transform='rotate(-20 108 106)'/><rect x='92' y='80' width='2' height='32'/>` +
      `<rect x='112' y='74' width='2' height='32'/><path d='M92 80 L114 74 L114 79 L92 85z'/></g>`,
    flowers:
      `<g fill='${c}' fill-opacity='0.09'>${[0, 72, 144, 216, 288].map((a) => `<ellipse cx='34' cy='24' rx='5' ry='9' transform='rotate(${a} 34 34)'/>`).join('')}` +
      `<circle cx='34' cy='34' r='3.5' fill-opacity='.6'/>` +
      `${[36, 108, 180, 252, 324].map((a) => `<ellipse cx='100' cy='94' rx='3.5' ry='6.5' transform='rotate(${a} 100 101)'/>`).join('')}</g>`,
    paint:
      `<g fill='${c}' fill-opacity='0.09'><path d='M18 40 q6-14 22-10 q14 4 8 16 q-4 8-16 8 q-16 0-14-14z'/><circle cx='28' cy='36' r='2.5' fill-opacity='0'/>` +
      `<circle cx='96' cy='96' r='7'/><circle cx='112' cy='108' r='4'/><circle cx='86' cy='112' r='3'/>` +
      `<rect x='60' y='60' width='26' height='3' rx='1.5' transform='rotate(-35 60 60)'/></g>`,
    sparkles:
      `<g fill='${c}' fill-opacity='0.09'><path d='M30 14 L33 27 L46 30 L33 33 L30 46 L27 33 L14 30 L27 27z'/>` +
      `<path d='M100 84 L102 93 L111 95 L102 97 L100 106 L98 97 L89 95 L98 93z'/>` +
      `<path d='M70 118 q-8-6-12 0 q4 6 12 0 q8-6 12 0 q-4 6-12 0z'/><circle cx='70' cy='118' r='2'/></g>`,
    // for your own characters
    stars:
      `<g fill='${c}' fill-opacity='0.09'><path d='M34 14 l5 11 12 1 -9 8 3 12 -11-6 -11 6 3-12 -9-8 12-1z'/>` +
      `<path d='M104 88 l3 7 8 1 -6 5 2 8 -7-4 -7 4 2-8 -6-5 8-1z'/><circle cx='70' cy='60' r='2'/><circle cx='20' cy='110' r='1.6'/></g>`,
    hearts:
      `<g fill='${c}' fill-opacity='0.09'><path d='M34 46 C14 32 18 16 30 18 C34 19 34 22 34 24 C34 22 34 19 38 18 C50 16 54 32 34 46z'/>` +
      `<path d='M104 112 C92 104 94 94 101 95 C103 95.5 104 97 104 98 C104 97 105 95.5 107 95 C114 94 116 104 104 112z'/></g>`,
    leaves:
      `<g fill='${c}' fill-opacity='0.09'><path d='M20 50 Q22 22 50 18 Q48 46 20 50z'/><rect x='19' y='48' width='1.8' height='10' transform='rotate(35 20 50)'/>` +
      `<path d='M92 116 Q94 96 114 92 Q112 112 92 116z'/></g>`,
    waves:
      `<g fill='none' stroke='${c}' stroke-opacity='0.11' stroke-width='2.2' stroke-linecap='round'>` +
      `<path d='M10 34 q12-10 24 0 t24 0'/><path d='M74 98 q12-10 24 0 t24 0'/><path d='M40 124 q8-6 16 0'/></g>`,
  };
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='140' height='140'>${shapes[shape] ?? shapes['sparkles']}</svg>`;
  return `url("data:image/svg+xml;utf8,${svg}")`;
}

/** Is it 25:00 (1 AM, local time)? */
export function isTwentyFive(d = new Date()) {
  return d.getHours() === 1;
}

/** Was this a test run? (npm/ng/dotnet/pytest/jest/vitest and friends) */
export function isTestCommand(cmd: unknown): boolean {
  return typeof cmd === 'string' && /\b(test|tests|jest|vitest|karma|mocha|pytest|xunit|nunit|spec)\b/i.test(cmd);
}
