// Code map: an optional map of a workspace's code, made with graphify (https://github.com/Graphify-Labs/graphify),
// so Claude can look things up ("who calls this?", "where is X defined?") instead of searching file after file.
// graphify isn't shipped with RinAgent: it's installed on first use, with your say-so. Maps are built offline
// (code only, no API key) into RinAgent's own folder, so nothing is written into your repos.
// Building and updating happen only when you click; the map remembers when, and from which commit.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Workspace } from "./config.js";
import { addApiEdges, findApiLinks } from "./apilinks.js";

interface RunResult { code: number; out: string; err: string }
/** Runs a program; `onLine` hears its output line by line (stdout and stderr). */
function run(cmd: string, args: string[], opts: { cwd?: string; onLine?: (l: string) => void; timeoutMs?: number } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    let out = "", err = "", buf = "";
    const p = spawn(cmd, args, { cwd: opts.cwd, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1", NO_COLOR: "1" } });
    const timer = opts.timeoutMs ? setTimeout(() => p.kill(), opts.timeoutMs) : undefined;
    const feed = (d: Buffer, to: "out" | "err") => {
      const s = d.toString("utf8");
      if (to === "out") out += s; else err += s;
      if (!opts.onLine) return;
      buf += s;
      let nl: number;
      while ((nl = buf.search(/\r?\n/)) >= 0) { const line = buf.slice(0, nl).trimEnd(); buf = buf.slice(nl + 1).replace(/^\n/, ""); if (line) opts.onLine(line); }
    };
    p.stdout.on("data", (d) => feed(d, "out"));
    p.stderr.on("data", (d) => feed(d, "err"));
    p.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, out, err: err + String(e.message) }); });
    p.on("close", (code) => { clearTimeout(timer); if (buf.trim() && opts.onLine) opts.onLine(buf.trim()); resolve({ code: code ?? -1, out, err }); });
  });
}
const WIN = process.platform === "win32";
const exeName = WIN ? "graphify.exe" : "graphify";

// ---------- finding and installing graphify ----------

export interface Installer { id: "uv" | "pipx" | "pip"; label: string; command: string[] }
export interface ToolInfo {
  installed: boolean;
  path?: string;
  version?: string;
  /** Ways to install it on this computer, best first (empty: no Python, uv or pipx found). */
  installers: Installer[];
  /** Why there's no way to install it, when there isn't. */
  note?: string;
}

let toolCache: { at: number; info: ToolInfo } | null = null;

async function versionOf(exe: string): Promise<string | null> {
  const r = await run(exe, ["--version"], { timeoutMs: 20_000 });
  const m = /graphify\s+([\w.+-]+)/i.exec(r.out + r.err);
  return r.code === 0 && m ? m[1] : null;
}
async function firstLine(cmd: string, args: string[]) {
  const r = await run(cmd, args, { timeoutMs: 20_000 });
  return r.code === 0 ? r.out.trim().split(/\r?\n/)[0].trim() : null;
}
/** Pythons that can run graphify (3.11.5 or newer), as [command, args before -m]. */
async function pythons(): Promise<{ cmd: string; pre: string[]; version: string }[]> {
  const found: { cmd: string; pre: string[]; version: string }[] = [];
  const tries: [string, string[]][] = WIN ? [["py", ["-3"]], ["python", []], ["python3", []]] : [["python3", []], ["python", []]];
  for (const [cmd, pre] of tries) {
    const v = await firstLine(cmd, [...pre, "-c", "import sys;print('%d.%d.%d' % sys.version_info[:3])"]);
    if (!v) continue;
    const [a, b, c] = v.split(".").map(Number);
    if (a > 3 || (a === 3 && (b > 11 || (b === 11 && c >= 5)))) found.push({ cmd, pre, version: v });
  }
  return found;
}

/** Where graphify might be: on PATH, in uv's or pipx's tool folder, or in Python's per-user scripts. */
async function candidates(): Promise<string[]> {
  const list = ["graphify"];
  const uvBin = await firstLine("uv", ["tool", "dir", "--bin"]);
  if (uvBin) list.push(path.join(uvBin, exeName));
  list.push(path.join(os.homedir(), ".local", "bin", exeName));
  for (const py of await pythons()) {
    const scripts = await firstLine(py.cmd, [...py.pre, "-c", "import sysconfig,os;print(sysconfig.get_path('scripts', os.name + '_user'))"]);
    if (scripts) list.push(path.join(scripts, exeName));
  }
  return [...new Set(list)];
}

/** Is graphify installed, where, and how it could be installed. Cached for a minute (`fresh` to look again). */
export async function graphifyInfo(fresh = false): Promise<ToolInfo> {
  if (!fresh && toolCache && Date.now() - toolCache.at < 60_000) return toolCache.info;
  let info: ToolInfo = { installed: false, installers: [] };
  for (const c of await candidates()) {
    if (c !== "graphify" && !existsSync(c)) continue;
    const v = await versionOf(c);
    if (v) { info = { installed: true, path: c, version: v, installers: [] }; break; }
  }
  if (!info.installed) {
    if (await firstLine("uv", ["--version"])) info.installers.push({ id: "uv", label: "uv", command: ["uv", "tool", "install", "graphifyy"] });
    if (await firstLine("pipx", ["--version"])) info.installers.push({ id: "pipx", label: "pipx", command: ["pipx", "install", "graphifyy"] });
    const py = (await pythons())[0];
    if (py) info.installers.push({ id: "pip", label: `Python ${py.version} (pip, for your user)`, command: [py.cmd, ...py.pre, "-m", "pip", "install", "--user", "graphifyy"] });
    if (!info.installers.length) info.note = "graphify needs Python 3.11.5 or newer (or uv). Install Python from python.org, then try again.";
  }
  toolCache = { at: Date.now(), info };
  return info;
}

/** Installs graphify with the chosen installer, streaming its output. Resolves with the new ToolInfo. */
export async function installGraphify(via: Installer["id"], onLine: (l: string) => void): Promise<ToolInfo> {
  const before = await graphifyInfo(true);
  if (before.installed) return before;
  const inst = before.installers.find((i) => i.id === via);
  if (!inst) throw new Error("That installer isn't available on this computer.");
  onLine(`> ${inst.command.join(" ")}`);
  const r = await run(inst.command[0], inst.command.slice(1), { onLine, timeoutMs: 15 * 60_000 });
  if (r.code !== 0) throw new Error(`The install stopped (exit code ${r.code}). See the output above.`);
  const after = await graphifyInfo(true);
  if (!after.installed) throw new Error("graphify installed, but RinAgent can't find it yet. Restart RinAgent, or add its folder to PATH.");
  return after;
}

// ---------- maps ----------

let mapsRoot = "";
/** Where maps live (a "maps" folder next to workspaces.json). Call once at startup. */
export function setMapsRoot(dir: string) { mapsRoot = dir; }
const safe = (s: string) => s.replace(/[^\w.-]+/g, "_");
export const mapDir = (wsId: string) => path.join(mapsRoot, safe(wsId));
/** The map Claude reads: every repo's graph merged, plus RinAgent's frontend → backend API links. */
export const mapFile = (wsId: string) => path.join(mapDir(wsId), "map.json");
const metaFile = (wsId: string) => path.join(mapDir(wsId), "meta.json");
const repoGraph = (wsId: string, alias: string) => path.join(mapDir(wsId), safe(alias), "graphify-out", "graph.json");

export interface RepoMapInfo { alias: string; label: string; commit: string | null; files: number | null; nodes: number | null; error?: string }
export interface MapMeta { builtAt: string; graphifyVersion?: string; repos: RepoMapInfo[]; apiLinks: number; apiCalls: number; apiEndpoints: number }
export interface MapStatus {
  enabled: boolean;
  exists: boolean;
  building: boolean;
  meta?: MapMeta;
  /** Repos whose current commit differs from the one the map was built from. */
  changedSince?: string[];
  /** Forward-slash path of map.json (what Claude passes as --graph). */
  graph?: string;
}

const building = new Set<string>();
function readMeta(wsId: string): MapMeta | undefined {
  try { return JSON.parse(readFileSync(metaFile(wsId), "utf8")); } catch { return undefined; }
}
async function headOf(repo: string) {
  return firstLine("git", ["-C", repo, "rev-parse", "HEAD"]);
}
export const slash = (p: string) => p.replace(/\\/g, "/");

export async function mapStatus(ws: Workspace): Promise<MapStatus> {
  const meta = readMeta(ws.id);
  const exists = !!meta && existsSync(mapFile(ws.id));
  const status: MapStatus = { enabled: !!ws.codeMap, exists, building: building.has(ws.id), ...(meta ? { meta } : {}) };
  if (exists) {
    status.graph = slash(mapFile(ws.id));
    const changed: string[] = [];
    for (const r of ws.roots) {
      const was = meta!.repos.find((x) => x.alias === r.alias);
      if (!was || was.commit !== (await headOf(r.path))) changed.push(r.label);
    }
    status.changedSince = changed;
  }
  return status;
}

export type BuildProgress =
  | { phase: "repo"; alias: string; label: string; index: number; count: number; files?: number }
  | { phase: "merge" }
  | { phase: "api" }
  | { line: string };

/**
 * Builds (or updates) a workspace's map: each repo with `graphify extract --code-only` into RinAgent's folder
 * (graphify skips files that haven't changed unless `full`), then merges them and adds the API links.
 */
export async function buildMap(ws: Workspace, full: boolean, onProgress: (p: BuildProgress) => void): Promise<MapStatus> {
  if (building.has(ws.id)) throw new Error("This map is already being built.");
  const tool = await graphifyInfo();
  if (!tool.installed || !tool.path) throw new Error("graphify isn't installed yet.");
  building.add(ws.id);
  try {
    mkdirSync(mapDir(ws.id), { recursive: true });
    const repos: RepoMapInfo[] = [];
    for (let i = 0; i < ws.roots.length; i++) {
      const r = ws.roots[i];
      onProgress({ phase: "repo", alias: r.alias, label: r.label, index: i, count: ws.roots.length });
      const info: RepoMapInfo = { alias: r.alias, label: r.label, commit: await headOf(r.path), files: null, nodes: null };
      // --no-cluster: graphify's grouping is most of the build time, and lookups don't need it
      const args = ["extract", r.path, "--code-only", "--no-cluster", "--out", path.join(mapDir(ws.id), safe(r.alias)), ...(full ? ["--force"] : [])];
      const res = await run(tool.path, args, {
        cwd: r.path,
        timeoutMs: 60 * 60_000,
        onLine: (line) => {
          const files = /extraction on ([\d,]+) code files/i.exec(line);
          if (files) { info.files = Number(files[1].replace(/,/g, "")); onProgress({ phase: "repo", alias: r.alias, label: r.label, index: i, count: ws.roots.length, files: info.files }); }
          const nodes = /graph\.json:\s*([\d,]+) nodes/i.exec(line);
          if (nodes) info.nodes = Number(nodes[1].replace(/,/g, ""));
          onProgress({ line });
        },
      });
      // Totals from the repo's graph (an update's output only counts the files that changed).
      try {
        const g = JSON.parse(readFileSync(repoGraph(ws.id, r.alias), "utf8")) as { nodes: { source_file?: string; file_type?: string }[] };
        info.nodes = g.nodes.length;
        info.files = new Set(g.nodes.filter((n) => n.source_file && n.file_type !== "external").map((n) => n.source_file)).size;
      } catch { /* no graph: the error below says why */ }
      if (res.code !== 0 || !existsSync(repoGraph(ws.id, r.alias))) info.error = (res.err || res.out).trim().split(/\r?\n/).slice(-3).join(" ").slice(0, 400) || `graphify stopped (exit code ${res.code})`;
      repos.push(info);
    }
    const ok = repos.filter((r) => !r.error);
    if (!ok.length) throw new Error(`No repo could be mapped. ${repos[0]?.error ?? ""}`.trim());

    onProgress({ phase: "merge" });
    const merged = path.join(mapDir(ws.id), "merged.json");
    if (ok.length === 1) copyFileSync(repoGraph(ws.id, ok[0].alias), merged);
    else {
      const res = await run(tool.path, ["merge-graphs", ...ok.map((r) => repoGraph(ws.id, r.alias)), "--out", merged], { onLine: (line) => onProgress({ line }) });
      if (res.code !== 0) throw new Error(`graphify couldn't merge the maps: ${(res.err || res.out).trim().slice(0, 300)}`);
    }

    onProgress({ phase: "api" });
    const graph = JSON.parse(readFileSync(merged, "utf8"));
    const roots = ws.roots.filter((r) => ok.some((o) => o.alias === r.alias));
    const api = await findApiLinks(roots);
    const apiLinks = addApiEdges(graph, api.links, ok.length === 1);
    writeFileSync(mapFile(ws.id), JSON.stringify(graph));
    rmSync(merged, { force: true }); // map.json has it all
    rmSync(viewsDir(ws.id), { recursive: true, force: true }); // drawn from the old map: made again when asked

    const meta: MapMeta = { builtAt: new Date().toISOString(), graphifyVersion: tool.version, repos, apiLinks, apiCalls: api.calls.length, apiEndpoints: api.endpoints.length };
    writeFileSync(metaFile(ws.id), JSON.stringify(meta, null, 1));
  } finally {
    building.delete(ws.id);
  }
  return mapStatus(ws);
}

// ---------- views (pages graphify draws from the map) ----------

export type ViewKind = "graph" | "around" | "flow" | "tree";
/** Above this many items graphify won't draw the whole map (it would need its slow grouping step). */
export const WHOLE_GRAPH_LIMIT = 5000;
const viewsDir = (wsId: string) => path.join(mapDir(wsId), "views");

/** graphify's pages load their drawing library from a CDN; RinAgent serves its own copy (works offline). */
const LOCAL_LIBS: [RegExp, string][] = [
  [/https:\/\/cdn\.jsdelivr\.net\/npm\/mermaid@[^"']*/g, "/vendor/mermaid.min.js"],
  [/https:\/\/d3js\.org\/d3\.v7(\.min)?\.js/g, "/vendor/d3.min.js"],
  [/https:\/\/unpkg\.com\/vis-network@[^"']*/g, "/vendor/vis-network.min.js"],
];
export function useLocalLibraries(html: string) {
  return LOCAL_LIBS.reduce((h, [re, local]) => h.replace(re, local), html);
}

interface MapGraph { directed?: boolean; multigraph?: boolean; graph?: unknown; nodes: { id: string; label?: string; source_file?: string; file_type?: string }[]; links: { source: string; target: string }[]; hyperedges?: unknown[] }
const readMap = (wsId: string) => JSON.parse(readFileSync(mapFile(wsId), "utf8")) as MapGraph;

/** Where things called `q` are: exact names first (Name, Name(), Class.Name(), file name), else names containing it. */
function findStarts(g: MapGraph, q: string) {
  const want = q.trim().toLowerCase().replace(/\(\)$/, "");
  const name = (n: MapGraph["nodes"][number]) => (n.label ?? "").toLowerCase().replace(/\(\)$/, "").replace(/^\./, "");
  const exact = g.nodes.filter((n) => n.file_type !== "external" && (name(n) === want || name(n).endsWith("." + want) || (n.source_file ?? "").toLowerCase().endsWith("/" + want)));
  if (exact.length) return { starts: exact.slice(0, 20), suggestions: [] as string[] };
  const near = [...new Set(g.nodes.filter((n) => n.file_type !== "external" && name(n).includes(want)).map((n) => n.label ?? ""))].slice(0, 12);
  return { starts: [], suggestions: near };
}

/** Everything within `depth` steps of the starting items (either direction), at most `cap` items. */
function around(g: MapGraph, starts: string[], depth: number, cap = 300): MapGraph {
  const adj = new Map<string, string[]>();
  for (const l of g.links) {
    (adj.get(l.source) ?? adj.set(l.source, []).get(l.source)!).push(l.target);
    (adj.get(l.target) ?? adj.set(l.target, []).get(l.target)!).push(l.source);
  }
  const keep = new Set(starts);
  let frontier = [...starts];
  for (let d = 0; d < depth && frontier.length && keep.size < cap; d++) {
    const next: string[] = [];
    for (const id of frontier) for (const nb of adj.get(id) ?? []) {
      if (keep.size >= cap) break;
      if (!keep.has(nb)) { keep.add(nb); next.push(nb); }
    }
    frontier = next;
  }
  return { ...g, nodes: g.nodes.filter((n) => keep.has(n.id)), links: g.links.filter((l) => keep.has(l.source) && keep.has(l.target)), hyperedges: [] };
}

export class ViewError extends Error {
  constructor(message: string, readonly suggestions: string[] = []) { super(message); }
}

/**
 * Draws one view of a workspace's map and returns the page's file (cached until the map is updated):
 *   graph   the whole map, as a network (small maps only)
 *   around  the items within `depth` steps of the things called `q` (any map size)
 *   flow    a call-flow diagram, section by section
 *   tree    the folders and files, as a collapsible tree
 */
export async function mapView(ws: Workspace, kind: ViewKind, q = "", depth = 2): Promise<string> {
  const tool = await graphifyInfo();
  if (!tool.installed || !tool.path) throw new ViewError("graphify isn't installed.");
  if (!existsSync(mapFile(ws.id))) throw new ViewError("There's no map to show yet: build it first.");
  const dir = viewsDir(ws.id);
  mkdirSync(dir, { recursive: true });
  const draw = async (args: string[], out: string) => {
    if (existsSync(out)) return out;
    const res = await run(tool.path!, args, { cwd: dir, timeoutMs: 10 * 60_000 });
    if (res.code !== 0 || !existsSync(out)) throw new ViewError(`graphify couldn't draw it: ${(res.err || res.out).trim().split(/\r?\n/).slice(-2).join(" ").slice(0, 300)}`);
    return out;
  };
  if (kind === "flow") return draw(["export", "callflow-html", "--graph", mapFile(ws.id), "--output", path.join(dir, "flow.html")], path.join(dir, "flow.html"));
  if (kind === "tree") return draw(["tree", "--graph", mapFile(ws.id), "--output", path.join(dir, "tree.html"), "--label", ws.name], path.join(dir, "tree.html"));
  if (kind === "graph") {
    const items = (readMeta(ws.id)?.repos ?? []).reduce((n, r) => n + (r.nodes ?? 0), 0);
    if (items > WHOLE_GRAPH_LIMIT) throw new ViewError(`This map has ${items.toLocaleString()} items, too many to draw at once. Draw around a class, method or file instead.`);
    // graphify writes graph.html next to the graph it's given
    const sub = path.join(dir, "all");
    mkdirSync(sub, { recursive: true });
    if (!existsSync(path.join(sub, "graph.json"))) copyFileSync(mapFile(ws.id), path.join(sub, "graph.json"));
    return draw(["export", "html", "--graph", path.join(sub, "graph.json")], path.join(sub, "graph.html"));
  }
  // around
  if (!q.trim()) throw new ViewError("Type the name of a class, method or file to draw around.");
  const d = Math.min(3, Math.max(1, Math.round(depth) || 2));
  const g = readMap(ws.id);
  const { starts, suggestions } = findStarts(g, q);
  if (!starts.length) throw new ViewError(`Nothing called "${q}" in the map.`, suggestions);
  const key = safe(`${q.trim().toLowerCase()}-${d}`).slice(0, 80);
  const sub = path.join(dir, `around-${key}`);
  if (!existsSync(path.join(sub, "graph.html"))) {
    mkdirSync(sub, { recursive: true });
    writeFileSync(path.join(sub, "graph.json"), JSON.stringify(around(g, starts.map((n) => n.id), d)));
  }
  return draw(["export", "html", "--graph", path.join(sub, "graph.json")], path.join(sub, "graph.html"));
}

/** Deletes a workspace's map files (the workspace itself is unchanged). */
export function deleteMap(wsId: string) {
  if (building.has(wsId)) throw new Error("Wait for the map to finish building.");
  rmSync(mapDir(wsId), { recursive: true, force: true });
}

// ---------- telling Claude ----------

const READ_ONLY = ["query", "def", "callers", "callees", "chain", "importers", "outline", "explain", "path", "affected", "tests", "god-nodes", "section"];

export interface MapForClaude {
  /** Added to Claude's instructions. */
  note: string;
  /** The command Claude runs (graphify, or its full path when it isn't on PATH). */
  exe: string;
  graph: string;
}

/** What Claude needs to use a workspace's map, or null when the map is off or not built. Synchronous (reads files only). */
export function mapForClaude(ws: Workspace): MapForClaude | null {
  if (!ws.codeMap || !existsSync(mapFile(ws.id))) return null;
  const meta = readMeta(ws.id);
  if (!meta) return null;
  const found = toolCache?.info.path;
  const exe = !found || found === "graphify" ? "graphify" : `"${slash(found)}"`;
  const graph = slash(mapFile(ws.id));
  const when = new Date(meta.builtAt).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  const repos = meta.repos.filter((r) => !r.error).map((r) => `${r.alias} = ${r.label}${r.commit ? ` (commit ${r.commit.slice(0, 8)})` : ""}`).join(", ");
  const note = [
    `\nCode map: this workspace has a map of its code (classes, methods, and who calls what, across all its repos), built ${when}. ` +
      `Before searching files with grep/rg/Glob, look things up in the map with these read-only commands (they're quick and cheap):`,
    `  ${exe} query "<question>" --graph "${graph}"`,
    `  ${exe} def NAME | callers NAME | callees NAME | chain FROM TO | importers FILE | outline FILE   (each with --graph "${graph}")`,
    `Results give file:line, relative to the repo named in repo= (${repos}). ` +
      (meta.apiLinks ? `Frontend HTTP calls are linked to the backend actions that serve them ("calls" with context "http GET /api/…"), so callers/chain work across the repos. ` : "") +
      `The map shows the code as it was when it was built: read a file to confirm before you change it, and search files normally when the map has nothing.`,
  ].join("\n");
  return { note, exe, graph };
}

/** A read-only graphify lookup on this map, safe to run without asking (no chaining, redirection or substitution). */
export function isMapLookup(command: string, map: MapForClaude): boolean {
  const c = command.trim();
  if (/[;&|`<>\r\n]|\$\(/.test(c)) return false;
  const exe = map.exe.replace(/"/g, "");
  const m = /^("([^"]+)"|'([^']+)'|(\S+))\s+([\w-]+)\s/.exec(c + " ");
  if (!m) return false;
  const prog = (m[2] ?? m[3] ?? m[4]).replace(/\\/g, "/");
  if (!(prog === exe || prog === "graphify" || /(^|\/)graphify(\.exe)?$/i.test(prog))) return false;
  if (!READ_ONLY.includes(m[5])) return false;
  const g = /--graph(?:=|\s+)("([^"]+)"|'([^']+)'|(\S+))/.exec(c);
  return !!g && (g[2] ?? g[3] ?? g[4]).replace(/\\/g, "/") === map.graph;
}

const SEARCH_BASH = /(^|[\s;&|(])(rg|grep|egrep|findstr|find|ag|ack|Select-String|git\s+grep)(\s|$)/i;
/** True for a search the map might answer: Grep, Glob, or a grep-like Bash command (not graphify itself). */
export function isFileSearch(toolName: string, input: Record<string, unknown>): boolean {
  if (toolName === "Grep" || toolName === "Glob") return true;
  if (toolName !== "Bash" && toolName !== "PowerShell") return false;
  const cmd = String(input.command ?? "");
  return SEARCH_BASH.test(cmd) && !/graphify/i.test(cmd);
}
