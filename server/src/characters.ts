// Your own characters (theme + Claude's voice), next to the four built-in Nightcord members. Kept in characters.json
// next to workspaces.json. Claude can write one from a short description; everything is checked here (lengths, colours,
// readable contrast) before it's saved or used, whether it came from Claude, an import or a hand edit.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { isAuthError } from "./commits.js";

export const BUILTIN_IDS = ["kanade", "mafuyu", "ena", "mizuki"] as const;
export const MOTIFS = ["notes", "flowers", "paint", "sparkles", "stars", "hearts", "leaves", "waves", "none"] as const;
export type Motif = (typeof MOTIFS)[number];
const COLOR_KEYS = ["bg", "panel", "panel2", "border", "text", "muted", "heading", "accent", "green", "red", "yellow", "fe", "be"] as const;
const SYNTAX_KEYS = ["keyword", "string", "number", "function", "type", "comment", "property"] as const;
const REACTION_KEYS = ["testsFixed", "undo", "redo", "compacted"] as const;

export interface Character {
  id: string; // "c-…"
  name: string;
  emoji: string;
  tagline: string;
  /** Who they are and where from, as you described them (shown in the editor). */
  from: string;
  colors: Record<(typeof COLOR_KEYS)[number], string> & { syntax: Record<(typeof SYNTAX_KEYS)[number], string> };
  /** The short description and sample line shown in the theme menu. */
  voice: { traits: string; sample: string };
  /** Claude's voice instructions: who they are, how they talk, example lines (written fresh, not quoted). */
  persona: { who: string; style: string[]; examples: string[] };
  extras: {
    greeting: string;
    twentyFive: string;
    notify: { done: string; needsYou: string; error: string };
    reactions: Record<(typeof REACTION_KEYS)[number], string>;
    statusVerb: string;
    review: { focus: string; voice: string };
    working: string[];
    motif: Motif;
  };
  createdAt: string;
  updatedAt: string;
}

let file = "";
let cache: Character[] | null = null;
export function setCharactersFile(f: string) { file = f; cache = null; }
export function listCharacters(): Character[] {
  if (cache) return cache;
  try { cache = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as unknown[]).flatMap((c) => { try { return [checkCharacter(c)]; } catch { return []; } }) : []; }
  catch { cache = []; }
  return cache;
}
export function getCharacter(id: string) { return listCharacters().find((c) => c.id === id); }
export const isCustomId = (v: unknown): v is string => typeof v === "string" && /^c-[a-z0-9-]{2,48}$/.test(v);
export function saveCharacter(raw: unknown): Character {
  const c = checkCharacter(raw);
  const list = listCharacters().filter((x) => x.id !== c.id);
  const was = getCharacter(c.id);
  const saved = { ...c, createdAt: was?.createdAt ?? c.createdAt, updatedAt: new Date().toISOString() };
  cache = [...list, saved];
  writeFileSync(file, JSON.stringify(cache, null, 2) + "\n");
  return saved;
}
export function deleteCharacter(id: string): boolean {
  const list = listCharacters();
  if (!list.some((c) => c.id === id)) return false;
  cache = list.filter((c) => c.id !== id);
  writeFileSync(file, JSON.stringify(cache, null, 2) + "\n");
  return true;
}
export function newCharacterId(name: string) {
  const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 24) || "character";
  return `c-${slug}-${Math.random().toString(36).slice(2, 7)}`;
}

// ---------- checking ----------
class CharacterError extends Error {}
const str = (v: unknown, max: number, what: string, min = 1): string => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  if (s.length < min) throw new CharacterError(`${what} is missing.`);
  return s.slice(0, max);
};
const list = (v: unknown, maxItems: number, maxLen: number, what: string, min = 1): string[] => {
  const xs = (Array.isArray(v) ? v : []).map((x) => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, maxLen) : "")).filter(Boolean).slice(0, maxItems);
  if (xs.length < min) throw new CharacterError(`${what}: needs at least ${min}.`);
  return xs;
};
const hex = (v: unknown, what: string): string => {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/.exec(s);
  if (!m) throw new CharacterError(`${what} isn't a colour (#rrggbb).`);
  const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  return `#${h}`;
};

/** Checks (and tidies) a character from anywhere: Claude, an import, the editor. Throws CharacterError with a reason. */
export function checkCharacter(raw: unknown): Character {
  const r = (raw ?? {}) as Record<string, any>;
  const name = str(r.name, 40, "The name");
  const c = r.colors ?? {};
  const colors = Object.fromEntries(COLOR_KEYS.map((k) => [k, hex(c[k], `Colour "${k}"`)])) as unknown as Character["colors"];
  colors.syntax = Object.fromEntries(SYNTAX_KEYS.map((k) => [k, hex(c.syntax?.[k], `Code colour "${k}"`)])) as Character["colors"]["syntax"];
  const e = r.extras ?? {};
  const now = new Date().toISOString();
  return {
    id: isCustomId(r.id) ? r.id : newCharacterId(name),
    name,
    emoji: str(r.emoji, 8, "The emoji"),
    tagline: str(r.tagline, 140, "The tagline"),
    from: str(r.from, 200, "Who they are", 0),
    colors: readable(colors),
    voice: { traits: str(r.voice?.traits, 220, "The voice's description"), sample: str(r.voice?.sample, 200, "The sample line") },
    persona: {
      who: str(r.persona?.who, 220, "Who Claude speaks as"),
      style: list(r.persona?.style, 7, 260, "How they talk", 2),
      examples: list(r.persona?.examples, 6, 200, "Example lines", 2),
    },
    extras: {
      greeting: str(e.greeting, 160, "The greeting"),
      twentyFive: str(e.twentyFive, 180, "The 25:00 line"),
      notify: { done: str(e.notify?.done, 80, "Notification: done"), needsYou: str(e.notify?.needsYou, 90, "Notification: needs you"), error: str(e.notify?.error, 80, "Notification: error") },
      reactions: Object.fromEntries(REACTION_KEYS.map((k) => [k, str(e.reactions?.[k], 120, `Reaction "${k}"`)])) as Character["extras"]["reactions"],
      statusVerb: str(e.statusVerb, 24, "The footer word").toLowerCase(),
      review: { focus: str(e.review?.focus, 260, "What their review looks at"), voice: str(e.review?.voice, 200, "How their review sounds") },
      working: list(e.working, 10, 40, "Working phrases", 3),
      motif: (MOTIFS as readonly string[]).includes(e.motif) ? e.motif : "sparkles",
    },
    createdAt: typeof r.createdAt === "string" ? r.createdAt : now,
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : now,
  };
}

// ---------- readable colours ----------
const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const lum = (h: string) => { const [r, g, b] = rgb(h).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
export const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const toHex = (v: number[]) => "#" + v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, "0")).join("");
/** Mixes a colour toward white (or black) until it reads well enough on the background. */
function lift(fg: string, bgs: string[], min: number, toward = "#ffffff"): string {
  let c = fg;
  const low = () => Math.min(...bgs.map((b) => contrast(c, b)));
  for (let i = 0; i < 60 && low() < min; i++) { const [a, b] = [rgb(c), rgb(toward)]; c = toHex(a.map((v, k) => v + (b[k] - v) * 0.08)); }
  return c;
}
/**
 * Dark themes only (the app is designed dark): darkens a background that's too light, then lifts any colour that would
 * be hard to read (text 7:1, muted 4.5:1, accents and status colours 3:1, code 4.5:1 on the background).
 */
function readable(c: Character["colors"]): Character["colors"] {
  const out = { ...c, syntax: { ...c.syntax } };
  for (const k of ["bg", "panel", "panel2", "border"] as const) {
    const limit = { bg: 0.03, panel: 0.05, panel2: 0.07, border: 0.13 }[k];
    while (lum(out[k]) > limit) out[k] = toHex(rgb(out[k]).map((v) => v * 0.9));
  }
  const on = [out.bg, out.panel, out.panel2];
  out.text = lift(out.text, on, 7);
  out.heading = lift(out.heading, on, 7.5);
  out.muted = lift(out.muted, on, 4.5);
  for (const k of ["accent", "green", "red", "yellow", "fe", "be"] as const) out[k] = lift(out[k], on, 3.2);
  for (const k of SYNTAX_KEYS) out.syntax[k] = lift(out.syntax[k], [out.bg, out.panel], k === "comment" ? 3.4 : 4.5);
  return out;
}

// ---------- Claude writes one ----------
export interface DraftRequest { describe: string; notes?: string; base?: unknown; current?: unknown; feedback?: string }

const SHAPE = `{
  "name": "display name, short",
  "emoji": "one emoji that suits them",
  "tagline": "the look in one line: a place or mood, then the colours (like 'Midnight composer. Indigo night, silver text, rose accents.')",
  "colors": {
    "bg": "#rrggbb (the darkest: page background)", "panel": "#rrggbb (a step lighter)", "panel2": "#rrggbb (another step)",
    "border": "#rrggbb", "text": "#rrggbb (light, very readable)", "muted": "#rrggbb (secondary text)", "heading": "#rrggbb (brightest text)",
    "accent": "#rrggbb (their signature colour, used for buttons and highlights)",
    "green": "#rrggbb (success)", "red": "#rrggbb (errors)", "yellow": "#rrggbb (warnings)",
    "fe": "#rrggbb (the frontend repo's colour)", "be": "#rrggbb (the backend repo's colour; clearly different from fe)",
    "syntax": { "keyword": "#rrggbb", "string": "#rrggbb", "number": "#rrggbb", "function": "#rrggbb", "type": "#rrggbb", "comment": "#rrggbb (dimmer)", "property": "#rrggbb" }
  },
  "voice": { "traits": "how they come across, one sentence", "sample": "one line they might say about a fix" },
  "persona": {
    "who": "<name>, <who they are in a few words>. (completes: 'talk in the voice of …')",
    "style": ["4 to 6 concrete speaking habits Claude can use: sentence length, punctuation, typical reactions, what they care about, how they'd describe code"],
    "examples": ["4 or 5 short example lines about coding work, in their voice"]
  },
  "extras": {
    "greeting": "shown in an empty conversation",
    "twentyFive": "a line at 1 AM, nudging the user to rest",
    "notify": { "done": "notification title when Claude finishes", "needsYou": "…when an approval is needed", "error": "…when it stopped with an error" },
    "reactions": { "testsFixed": "failing tests now pass", "undo": "a change was undone", "redo": "it was brought back", "compacted": "the conversation was summarised" },
    "statusVerb": "one -ing word for the footer: '<name> is …ing'",
    "review": { "focus": "what they'd look at when reviewing code", "voice": "how their review sounds" },
    "working": ["6 to 8 very short phrases shown while Claude works, in their style"],
    "motif": "one of: ${MOTIFS.join(", ")} (a faint background pattern)"
  }
}`;

/** Asks Claude to write (or revise) a character; returns it checked and tidied. */
export async function draftCharacter(req: DraftRequest, claudeExecutable?: string): Promise<Character> {
  const describe = str(req.describe, 300, "Who the character is");
  const parts = [
    `Write a theme and chat voice for RinAgent, a coding app, based on this character: ${describe}.`,
    req.notes ? `Notes from the user: ${String(req.notes).slice(0, 400)}` : "",
    req.base ? `Start from this existing theme's colours and adapt them (keep what fits):\n${JSON.stringify((req.base as any)?.colors ?? req.base).slice(0, 2000)}` : "",
    req.current ? `Here is the current version:\n${JSON.stringify(req.current).slice(0, 6000)}\n\nChange it as the user asks, and keep everything else as it is: ${String(req.feedback ?? "").slice(0, 400)}` : "",
    `Rules:
- If it's a real character from a game, show, book or similar, describe their personality in your own words. Don't quote their lines, catchphrases, songs or lyrics, and don't copy text from anywhere. All example lines are new and about coding work.
- Keep it kind and fun: no insults toward the user, nothing explicit, nothing about real people.
- Colours: a DARK theme (the app is designed for dark backgrounds): very dark bg, panels a little lighter, light readable text. Pick an accent and palette that suit the character. Make text clearly readable on bg and panels.
- Keep every line short.
Reply with ONLY this JSON (no other text):
${SHAPE}`,
  ].filter(Boolean);
  let text = "";
  let model: string | undefined = "sonnet"; // the cheaper model first; your usual one if your setup doesn't offer it
  const ask = async (prompt: string) => {
    let out = "";
    for await (const m of query({
      prompt,
      // Your user settings only: they carry your sign-in and API endpoint (env, apiKeyHelper). No project files or CLAUDE.md.
      options: { ...(model ? { model } : {}), tools: [], maxTurns: 1, persistSession: false, settingSources: ["user"], ...(claudeExecutable ? { pathToClaudeCodeExecutable: claudeExecutable } : {}) },
    })) {
      if (m.type === "assistant") for (const b of m.message.content) if (b.type === "text") out += b.text;
      if (m.type === "result" && m.is_error) throw new Error(m.subtype === "success" ? String(m.result) : `Claude couldn't write it (${m.subtype}).`);
    }
    return out;
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const prompt = attempt ? `${parts.join("\n\n")}\n\nYour last reply wasn't valid JSON in that shape. Reply with only the JSON.` : parts.join("\n\n");
    try { text = await ask(prompt); }
    catch (err) {
      if (isAuthError(err) || !model) throw err;
      model = undefined; // not offered here: try your usual model
      text = await ask(prompt);
    }
    const json = /\{[\s\S]*\}/.exec(text)?.[0];
    try {
      const c = checkCharacter({ ...JSON.parse(json ?? ""), from: describe, id: (req.current as any)?.id });
      return c;
    } catch (e) { if (attempt === 1) throw new Error(`Claude's reply didn't fit: ${e instanceof Error ? e.message : e}`); }
  }
  throw new Error("Claude couldn't write it.");
}
export { CharacterError };
