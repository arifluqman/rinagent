import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";

/** Named colours for workspaces and repo chips. The page maps each name to a shade that suits the active theme. */
export const COLORS = ["red", "orange", "yellow", "green", "blue", "purple", "brown", "grey"] as const;
export type ColorName = (typeof COLORS)[number];
const asColor = (v: unknown): ColorName | undefined => (COLORS.includes(v as ColorName) ? (v as ColorName) : undefined);
/** The page's themes: the four Nightcord members (built in), or one of your own characters ("c-…", characters.json). */
export const THEME_IDS = ["kanade", "mafuyu", "ena", "mizuki"] as const;
export type ThemeId = string;
const asTheme = (v: unknown): ThemeId | undefined =>
  (THEME_IDS as readonly string[]).includes(v as string) || (typeof v === "string" && /^c-[a-z0-9-]{2,48}$/.test(v)) ? (v as string) : undefined;

export interface WorkspaceRoot {
  /** Short prefix used in @-mentions, e.g. "fe" → @fe:src/app/app.ts */
  alias: string;
  label: string;
  path: string;
  /** Chip colour; unset = automatic. */
  color?: ColorName;
}

export interface Workspace {
  id: string;
  name: string;
  roots: WorkspaceRoot[];
  /** Alias of the root Claude starts in (its cwd). The others are added as extra directories. */
  primary: string;
  permissionMode?: PermissionMode;
  /** Stripe colour across the top of the page; unset = none. */
  color?: ColorName;
  /** Theme this workspace always uses (and Claude's voice in it, when voices are on); unset = the theme menu's choice. */
  theme?: ThemeId;
  /** Code map (graphify) turned on for this workspace: Claude is told about the map and nudged to use it. */
  codeMap?: boolean;
  /** Set for task workspaces made by "New task": each repo is a git worktree on its own branch. */
  task?: { name: string; branch: string; parentId: string };
}

export interface AppConfig {
  port: number;
  workspaces: Workspace[];
}

const here = path.dirname(fileURLToPath(import.meta.url));
export const CONFIG_PATH =
  process.env.RINAGENT_CONFIG ?? path.resolve(here, "..", "..", "workspaces.json");

export function loadConfig(configPath = CONFIG_PATH): AppConfig {
  if (!existsSync(configPath)) {
    return { port: 4317, workspaces: [] };
  }
  const cfg = JSON.parse(readFileSync(configPath, "utf8")) as AppConfig;
  cfg.workspaces ??= [];
  for (const ws of cfg.workspaces) {
    if (!ws.roots.some((r) => r.alias === ws.primary)) {
      throw new Error(`Workspace "${ws.id}": primary "${ws.primary}" is not one of its roots`);
    }
    for (const r of ws.roots) {
      if (!existsSync(r.path)) console.warn(`[config] ${ws.id}/${r.alias}: path does not exist: ${r.path}`);
    }
  }
  return cfg;
}

export function saveConfig(cfg: AppConfig, configPath = CONFIG_PATH) {
  mkdirSync(path.dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
}

const MODES: PermissionMode[] = ["default", "acceptEdits", "plan", "auto"];

/** Validates a workspace coming from the UI. Returns a clean copy, or throws with a readable message. */
export function validateWorkspace(input: any): Workspace {
  const name = String(input?.name ?? "").trim();
  if (!name) throw new Error("Give the workspace a name.");
  const roots: WorkspaceRoot[] = (Array.isArray(input?.roots) ? input.roots : []).map((r: any) => ({
    alias: String(r?.alias ?? "").trim().toLowerCase(),
    label: String(r?.label ?? "").trim(),
    path: path.resolve(String(r?.path ?? "").trim()),
    ...(asColor(r?.color) ? { color: asColor(r?.color) } : {}),
  }));
  if (!roots.length) throw new Error("Add at least one folder.");
  const seen = new Set<string>();
  for (const r of roots) {
    if (!/^[a-z][a-z0-9-]{0,11}$/.test(r.alias)) throw new Error(`Alias "${r.alias}" must be short letters/numbers, e.g. fe or be.`);
    if (seen.has(r.alias)) throw new Error(`Alias "${r.alias}" is used twice.`);
    seen.add(r.alias);
    if (!r.label) r.label = r.alias;
    if (!existsSync(r.path) || !statSync(r.path).isDirectory()) throw new Error(`Folder not found: ${r.path}`);
  }
  const primary = roots.some((r) => r.alias === input?.primary) ? String(input.primary) : roots[0].alias;
  const permissionMode = MODES.includes(input?.permissionMode) ? input.permissionMode : "default";
  const id =
    String(input?.id ?? "").trim() ||
    name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") + "-" + Date.now().toString(36);
  const t = input?.task;
  const task =
    t && typeof t.name === "string" && typeof t.branch === "string" && typeof t.parentId === "string"
      ? { name: t.name, branch: t.branch, parentId: t.parentId }
      : undefined;
  const color = asColor(input?.color);
  const theme = asTheme(input?.theme);
  const codeMap = input?.codeMap === true;
  return { id, name, roots, primary, permissionMode, ...(color ? { color } : {}), ...(theme ? { theme } : {}), ...(codeMap ? { codeMap } : {}), ...(task ? { task } : {}) };
}

export function primaryRoot(ws: Workspace): WorkspaceRoot {
  return ws.roots.find((r) => r.alias === ws.primary)!;
}

export function extraRoots(ws: Workspace): WorkspaceRoot[] {
  return ws.roots.filter((r) => r.alias !== ws.primary);
}
