// Code map: an optional map of a workspace's code, made with graphify (https://github.com/Graphify-Labs/graphify),
// so Claude can look things up ("who calls this?", "where is X defined?") instead of searching file after file.
// graphify isn't shipped with RinAgent: it's installed on first use, with your say-so. Maps are built offline
// (code only, no API key) into RinAgent's own folder, so nothing is written into your repos.
// Building and updating happen only when you click; the map remembers when, and from which commit.
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Workspace } from "./config.js";
import { addApiEdges, addCqrsEdges, findApiLinks } from "./apilinks.js";

interface RunResult { code: number; out: string; err: string }
/** Runs a program; `onLine` hears its output line by line (stdout and stderr). */
function run(cmd: string, args: string[], opts: { cwd?: string; onLine?: (l: string) => void; timeoutMs?: number; env?: Record<string, string>; onSpawn?: (p: ChildProcess) => void } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    let out = "", err = "", buf = "";
    const p = spawn(cmd, args, {
      cwd: opts.cwd, windowsHide: true, detached: !WIN, // its own process group, so Stop can end graphify's workers too
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1", NO_COLOR: "1", ...(opts.env ?? {}) },
    });
    opts.onSpawn?.(p);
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
/** Ends a program and everything it started (graphify runs its parsing in worker processes). */
function stopTree(p: ChildProcess) {
  if (!p.pid || p.exitCode !== null) return;
  if (WIN) spawn("taskkill", ["/pid", String(p.pid), "/T", "/F"], { windowsHide: true });
  else { try { process.kill(-p.pid, "SIGTERM"); } catch { p.kill("SIGTERM"); } }
}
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

export interface RepoMapInfo { alias: string; label: string; commit: string | null; files: number | null; nodes: number | null; seconds?: number; error?: string }
/** A folder that takes up a big share of a repo's map (a candidate to leave out if it isn't your code). */
export interface HeavyFolder { alias: string; label: string; folder: string; items: number; files: number; share: number }
export interface MapMeta { builtAt: string; graphifyVersion?: string; repos: RepoMapInfo[]; apiLinks: number; sendLinks?: number; apiCalls: number; apiEndpoints: number; heavy?: HeavyFolder[] }
export interface MapStatus {
  enabled: boolean;
  exists: boolean;
  building: boolean;
  meta?: MapMeta;
  /** Repos whose current commit differs from the one the map was built from. */
  changedSince?: string[];
  /** Forward-slash path of map.json (what Claude passes as --graph). */
  graph?: string;
  /** What's left out of the map (.gitignore style). */
  skip: string[];
}

const building = new Set<string>();
/** The graphify process each build is running now (for Stop). */
const running = new Map<string, ChildProcess>();
const stopped = new Set<string>();

// ---------- leaving things out ----------

/** Left out of every new map: built, copied or bundled files, not code someone wrote. */
export const DEFAULT_SKIP = ["*.min.js", "*.bundle.js", "*.chunk.js", "**/assets/**/*.js", "wwwroot/lib/"];
const skipFile = (wsId: string) => path.join(mapDir(wsId), "skip.json");
export function readSkip(wsId: string): string[] {
  try { const s = JSON.parse(readFileSync(skipFile(wsId), "utf8")); if (Array.isArray(s)) return s.filter((x) => typeof x === "string"); } catch { /* default */ }
  return [...DEFAULT_SKIP];
}
export function saveSkip(wsId: string, patterns: unknown): string[] {
  if (!Array.isArray(patterns)) throw new Error("Expected a list of patterns.");
  const clean = [...new Set(patterns.map((p) => String(p).trim()).filter((p) => p && !p.startsWith("#") && p.length < 300 && !/[\r\n]/.test(p)))].slice(0, 200);
  mkdirSync(mapDir(wsId), { recursive: true });
  writeFileSync(skipFile(wsId), JSON.stringify(clean, null, 1));
  return clean;
}

/**
 * graphify skips what git ignores, including git's user-wide excludes file. RinAgent hands it an excludes file of its
 * own for the run (your own global excludes, plus this workspace's leave-out list), through git's environment
 * settings: nothing is written into your repos or your git config.
 */
async function excludeEnv(wsId: string): Promise<Record<string, string>> {
  let mine = "";
  const configured = await firstLine("git", ["config", "--global", "--path", "--get", "core.excludesFile"]);
  const xdg = process.env.XDG_CONFIG_HOME;
  const own = configured || path.join(xdg && path.isAbsolute(xdg) ? xdg : path.join(os.homedir(), ".config"), "git", "ignore");
  try { mine = readFileSync(own, "utf8"); } catch { /* none */ }
  const file = path.join(mapDir(wsId), "exclude.txt");
  writeFileSync(file, `${mine.trimEnd()}\n\n# RinAgent code map: left out for this workspace\n${readSkip(wsId).join("\n")}\n`);
  return { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.excludesFile", GIT_CONFIG_VALUE_0: file };
}

/** The folders that make up most of a repo's map: deepest ones holding at least 8% of its items. */
function heavyFolders(alias: string, label: string, nodes: { source_file?: string }[]): HeavyFolder[] {
  const total = nodes.length;
  if (total < 500) return [];
  const items = new Map<string, number>(), files = new Map<string, Set<string>>();
  for (const n of nodes) {
    const f = slash(n.source_file ?? "");
    const parts = f.split("/");
    for (let d = 1; d < Math.min(parts.length, 8); d++) {
      const k = parts.slice(0, d).join("/");
      items.set(k, (items.get(k) ?? 0) + 1);
      (files.get(k) ?? files.set(k, new Set()).get(k)!).add(f);
    }
  }
  let cands = [...items].filter(([, n]) => n >= total * 0.08);
  // Prefer the specific folder: drop a folder when one inside it holds most (60%+) of its items.
  cands = cands.filter(([k, n]) => !cands.some(([c, m]) => c.startsWith(k + "/") && m >= n * 0.6));
  return cands.sort((a, b) => b[1] - a[1]).slice(0, 6)
    .map(([folder, n]) => ({ alias, label, folder, items: n, files: files.get(folder)!.size, share: Math.round((n / total) * 100) }));
}

/** Stops a running build (it ends with "Stopped"; graphify keeps the files it finished, so the next build is quicker). */
export function stopBuild(wsId: string): boolean {
  const p = running.get(wsId);
  if (!building.has(wsId)) return false;
  stopped.add(wsId);
  if (p) stopTree(p);
  return true;
}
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
  const status: MapStatus = { enabled: !!ws.codeMap, exists, building: building.has(ws.id), skip: readSkip(ws.id), ...(meta ? { meta } : {}) };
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
    stopped.delete(ws.id);
    const env = await excludeEnv(ws.id);
    const heavy: HeavyFolder[] = [];
    const repos: RepoMapInfo[] = [];
    for (let i = 0; i < ws.roots.length; i++) {
      const r = ws.roots[i];
      onProgress({ phase: "repo", alias: r.alias, label: r.label, index: i, count: ws.roots.length });
      const info: RepoMapInfo = { alias: r.alias, label: r.label, commit: await headOf(r.path), files: null, nodes: null };
      // --no-cluster: graphify's grouping is most of the build time, and lookups don't need it
      const args = ["extract", r.path, "--code-only", "--no-cluster", "--out", path.join(mapDir(ws.id), safe(r.alias)), ...(full ? ["--force"] : [])];
      const began = Date.now();
      const res = await run(tool.path, args, {
        cwd: r.path,
        env,
        onSpawn: (p) => running.set(ws.id, p),
        timeoutMs: 3 * 60 * 60_000,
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
        heavy.push(...heavyFolders(r.alias, r.label, g.nodes));
      } catch { /* no graph: the error below says why */ }
      running.delete(ws.id);
      info.seconds = Math.round((Date.now() - began) / 1000);
      if (stopped.has(ws.id)) throw new Error("Stopped. graphify keeps the files it had finished, so the next build picks up from there.");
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
    const apiLinks = addApiEdges({ nodes: graph.nodes, links: linksOf(graph) }, api.links, ok.length === 1);
    const sendLinks = addCqrsEdges({ nodes: graph.nodes, links: linksOf(graph) });
    writeFileSync(mapFile(ws.id), JSON.stringify(graph));
    rmSync(merged, { force: true }); // map.json has it all
    rmSync(viewsDir(ws.id), { recursive: true, force: true }); // drawn from the old map: made again when asked

    const meta: MapMeta = { builtAt: new Date().toISOString(), graphifyVersion: tool.version, repos, apiLinks, apiCalls: api.calls.length, apiEndpoints: api.endpoints.length, sendLinks, heavy };
    writeFileSync(metaFile(ws.id), JSON.stringify(meta, null, 1));
  } finally {
    building.delete(ws.id);
    running.delete(ws.id);
    stopped.delete(ws.id);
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

export interface MapNode { id: string; label?: string; source_file?: string; source_location?: string; file_type?: string; type?: string; repo?: string; _callable_class?: boolean }
export interface MapLink { source: string; target: string; relation?: string; context?: string; confidence?: string; source_location?: string; target_location?: string }
export interface MapGraph { directed?: boolean; multigraph?: boolean; graph?: unknown; nodes: MapNode[]; links: MapLink[]; hyperedges?: unknown[] }

/**
 * A graph's list of links. graphify has called it "links" and, in newer versions, "edges": this is the list either way
 * (the same array, so adding to it adds to the graph).
 */
export function linksOf(g: { links?: unknown; edges?: unknown }): any[] {
  if (Array.isArray(g.links)) return g.links;
  if (Array.isArray(g.edges)) return g.edges;
  (g as { links?: unknown[] }).links = [];
  return (g as { links: unknown[] }).links;
}
/** The name `like` (a graph graphify wrote) uses for its links: "edges" in newer graphify, "links" before. */
const linksKey = (like: object) => (Array.isArray((like as { edges?: unknown }).edges) && !Array.isArray((like as { links?: unknown }).links) ? "edges" : "links");

/** Maps are big (tens of MB for a large repo): keep the last few parsed, until the file changes. */
const mapCache = new Map<string, { mtime: number; g: MapGraph; raw: object; index?: MapIndex }>();
function readMapCached(wsId: string): { g: MapGraph; raw: object } {
  const file = mapFile(wsId);
  const mtime = statSync(file).mtimeMs;
  const hit = mapCache.get(wsId);
  if (hit && hit.mtime === mtime) return hit;
  const raw = JSON.parse(readFileSync(file, "utf8"));
  const g: MapGraph = { ...raw, links: linksOf(raw) };
  mapCache.delete(wsId);
  mapCache.set(wsId, { mtime, g, raw });
  while (mapCache.size > 3) mapCache.delete(mapCache.keys().next().value!);
  return { g, raw };
}
const readMap = (wsId: string) => readMapCached(wsId).g;

/** Lookups over one map, built once per map (kept with the parsed map until it changes). */
export interface MapIndex {
  g: MapGraph;
  byId: Map<string, MapNode>;
  /** "calls" links into each item (including RinAgent's HTTP and sends links). */
  callers: Map<string, MapLink[]>;
  /** Types used by name: "references", "inherits" and "implements" links into each item. */
  refs: Map<string, MapLink[]>;
  /** Items per file: key `repo|path` (repo "" in a one-folder map). */
  byFile: Map<string, MapNode[]>;
  /** Method → its class; class → the class it's nested in. */
  owner: Map<string, string>;
}
export function mapIndex(wsId: string): MapIndex | null {
  if (!existsSync(mapFile(wsId))) return null;
  const hit = readMapCached(wsId) as { g: MapGraph; raw: object; index?: MapIndex };
  if (hit.index) return hit.index;
  const { g } = hit;
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const callers = new Map<string, MapLink[]>(), refs = new Map<string, MapLink[]>(), byFile = new Map<string, MapNode[]>(), owner = new Map<string, string>();
  for (const l of g.links) {
    if (l.relation === "calls") (callers.get(l.target) ?? callers.set(l.target, []).get(l.target)!).push(l);
    else if (l.relation === "method") owner.set(l.target, l.source);
    else if (l.relation === "references" || l.relation === "inherits" || l.relation === "implements") (refs.get(l.target) ?? refs.set(l.target, []).get(l.target)!).push(l);
    else if (l.relation === "contains" && byId.get(l.source)?._callable_class && byId.get(l.target)?._callable_class) owner.set(l.target, l.source);
  }
  for (const n of g.nodes) {
    if (!n.source_file || n.file_type === "external") continue;
    const k = `${n.repo ?? ""}|${slash(n.source_file)}`;
    (byFile.get(k) ?? byFile.set(k, []).get(k)!).push(n);
  }
  return (hit.index = { g, byId, callers, refs, byFile, owner });
}
/** Class.Method(), with the outer class for nested ones (CreateBank.Handler.Handle()). */
export function qualifiedName(wsId: string, id: string): string { return nameIn(mapIndex(wsId), id); }
export function nameIn(ix: MapIndex | null, id: string): string {
  const n = ix?.byId.get(id);
  if (!ix || !n) return id;
  const label = (n.label ?? id).replace(/^\./, "");
  if (!label.endsWith("()")) return label;
  const cls = ix.owner.get(id), clsName = cls ? ix.byId.get(cls)?.label ?? "" : "";
  if (!clsName) return label;
  const outer = ix.owner.get(cls!), outerName = outer ? ix.byId.get(outer)?.label : "";
  return `${outerName ? outerName + "." : ""}${clsName}.${label.replace(/\(\)$/, "").split(".").pop()}()`;
}
export function mapBuiltAt(wsId: string): string | null { return readMeta(wsId)?.builtAt ?? null; }

/** Where things called `q` are: exact names first (Name, Name(), Class.Name(), file name), else names containing it. */
function findStarts(g: MapGraph, q: string) {
  const byId = g.nodes.find((n) => n.id === q.trim()); // an exact item (from the impact check)
  if (byId) return { starts: [byId], suggestions: [] as string[] };
  const want = q.trim().toLowerCase().replace(/\(\)$/, "");
  const name = (n: MapGraph["nodes"][number]) => (n.label ?? "").toLowerCase().replace(/\(\)$/, "").replace(/^\./, "");
  const exact = g.nodes.filter((n) => n.file_type !== "external" && (name(n) === want || name(n).endsWith("." + want) || (n.source_file ?? "").toLowerCase().endsWith("/" + want)));
  if (exact.length) return { starts: exact.slice(0, 20), suggestions: [] as string[] };
  const near = [...new Set(g.nodes.filter((n) => n.file_type !== "external" && name(n).includes(want)).map((n) => n.label ?? ""))].slice(0, 12);
  return { starts: [], suggestions: near };
}

/** What an item is, for drawing: a method, a class, a file, a namespace, something outside the code (a library), or other. */
export type ItemKind = "method" | "class" | "file" | "namespace" | "outside" | "other";
function kindOf(n: MapNode): ItemKind {
  const label = n.label ?? "";
  if (n.type === "external" || !n.source_file) return "outside";
  if (n.type === "namespace") return "namespace";
  if (label.endsWith("()")) return "method";
  if (label === path.posix.basename(slash(n.source_file))) return "file";
  if (n._callable_class) return "class";
  return "other";
}

/**
 * Everything within `depth` steps of the starting items (either direction), at most `cap` items.
 * Busy hubs (libraries like Injectable, namespaces, anything with hundreds of links) are drawn but not walked
 * through: two steps from one service would otherwise reach every service that shares a decorator.
 */
function around(g: MapGraph, starts: string[], depth: number, cap = 300): MapGraph {
  const adj = new Map<string, string[]>();
  for (const l of g.links) {
    (adj.get(l.source) ?? adj.set(l.source, []).get(l.source)!).push(l.target);
    (adj.get(l.target) ?? adj.set(l.target, []).get(l.target)!).push(l.source);
  }
  const byId = new Map(g.nodes.map((n) => [n.id, n]));
  const isHub = (id: string) => {
    const n = byId.get(id);
    return !n || ["outside", "namespace"].includes(kindOf(n)) || (adj.get(id)?.length ?? 0) > 150;
  };
  const keep = new Set(starts);
  let frontier = [...starts];
  for (let d = 0; d < depth && frontier.length && keep.size < cap; d++) {
    const next: string[] = [];
    for (const id of frontier) {
      if (d > 0 && isHub(id)) continue;
      for (const nb of adj.get(id) ?? []) {
        if (keep.size >= cap) break;
        if (!keep.has(nb)) { keep.add(nb); next.push(nb); }
      }
    }
    frontier = next;
  }
  return { ...g, nodes: g.nodes.filter((n) => keep.has(n.id)), links: g.links.filter((l) => keep.has(l.source) && keep.has(l.target)), hyperedges: [] };
}

export interface AroundItem { id: string; label: string; kind: ItemKind; repo: string | null; file: string | null; line: number | null; start: boolean }
export interface AroundLink { from: string; to: string; relation: string; http?: string }
export interface AroundData { query: string; depth: number; items: AroundItem[]; links: AroundLink[]; capped: boolean; repos: { alias: string; label: string }[] }

/** The piece of the map around the things called `q`, as data for RinAgent's own view. */
export function aroundData(ws: Workspace, q: string, depth = 2): AroundData {
  if (!existsSync(mapFile(ws.id))) throw new ViewError("There's no map yet: build it first.");
  if (!q.trim()) throw new ViewError("Type the name of a class, method or file.");
  const d = Math.min(3, Math.max(1, Math.round(depth) || 2));
  const g = readMap(ws.id);
  const { starts, suggestions } = findStarts(g, q);
  if (!starts.length) throw new ViewError(`Nothing called "${q}" in the map.`, suggestions);
  if (starts.length === 1 && starts[0].id === q.trim()) q = qualifiedName(ws.id, q.trim()); // shown, not the id
  const cap = 250;
  const sub = around(g, starts.map((n) => n.id), d, cap);
  const startIds = new Set(starts.map((n) => n.id));
  const single = ws.roots.length === 1 ? ws.roots[0].alias : null;
  // Links twice over (A→B as "calls" and as "references") would draw twice: keep the most telling one.
  const rank: Record<string, number> = { calls: 0, inherits: 1, references: 2, imports_from: 3, imports: 3, method: 4, contains: 5 };
  const best = new Map<string, AroundLink>();
  for (const l of sub.links) {
    if (l.source === l.target) continue;
    const key = `${l.source}>${l.target}`;
    const rel = l.relation ?? "references";
    const http = rel === "calls" && l.context?.startsWith("http ") ? l.context.slice(5) : undefined;
    const prev = best.get(key);
    if (!prev || (rank[rel] ?? 9) < (rank[prev.relation] ?? 9) || http) best.set(key, { from: l.source, to: l.target, relation: rel, ...(http ? { http } : {}) });
  }
  return {
    query: q.trim(), depth: d, capped: sub.nodes.length >= cap,
    repos: ws.roots.map((r) => ({ alias: r.alias, label: r.label })),
    items: sub.nodes.map((n) => ({
      id: n.id, label: n.label ?? n.id, kind: kindOf(n), repo: n.repo ?? single,
      file: n.source_file || null, line: Number(/^L(\d+)/.exec(n.source_location ?? "")?.[1]) || null, start: startIds.has(n.id),
    })),
    links: [...best.values()],
  };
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
    // Written the way this graphify writes graphs (its links called "edges" or "links"), since it reads it back.
    const { raw } = readMapCached(ws.id);
    const piece = around(g, starts.map((n) => n.id), d);
    const out: Record<string, unknown> = { ...raw, nodes: piece.nodes, hyperedges: [] };
    delete out.links; delete out.edges;
    out[linksKey(raw)] = piece.links;
    writeFileSync(path.join(sub, "graph.json"), JSON.stringify(out));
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

// ---------- dressing graphify's pages in RinAgent's theme ----------

/** `a` blended over `b` (both "#rrggbb"), `amount` of a. */
function mix(a: string, b: string, amount: number): string {
  const p = (h: string) => { const s = h.replace("#", ""); const f = s.length === 3 ? s.split("").map((x) => x + x).join("") : s.slice(0, 6); return [0, 2, 4].map((i) => parseInt(f.slice(i, i + 2), 16)); };
  const [x, y] = [p(a), p(b)];
  return "#" + x.map((v, i) => Math.round(v * amount + y[i] * (1 - amount)).toString(16).padStart(2, "0")).join("");
}

export interface PageTheme { bg: string; panel: string; panel2: string; border: string; text: string; muted: string; heading: string; accent: string; yellow: string; green: string; red: string; font: string; mono: string; repos: Record<string, string> }

/** The page's colours and fonts, from the ?theme= the page sent (anything that isn't a plain colour or font name is dropped). */
export function parsePageTheme(raw: unknown): PageTheme | null {
  let t: Record<string, unknown>;
  try { t = JSON.parse(String(raw ?? "")); } catch { return null; }
  if (!t || typeof t !== "object") return null;
  const hex = (v: unknown) => (typeof v === "string" && /^#[\da-f]{3,8}$/i.test(v.trim()) ? v.trim() : null);
  const font = (v: unknown, fb: string) => (typeof v === "string" && /^[\w\s,.'"-]{1,200}$/.test(v) ? v : fb);
  const keys = ["bg", "panel", "panel2", "border", "text", "muted", "heading", "accent", "yellow", "green", "red"] as const;
  const out: Partial<PageTheme> = {};
  for (const k of keys) { const v = hex(t[k]); if (!v) return null; out[k] = v; }
  const repos: Record<string, string> = {};
  if (t.repos && typeof t.repos === "object") for (const [k, v] of Object.entries(t.repos as Record<string, unknown>)) { const h = hex(v); if (h && /^[\w.-]{1,40}$/.test(k)) repos[k] = h; }
  return { ...(out as PageTheme), font: font(t.font, "Segoe UI, system-ui, sans-serif"), mono: font(t.mono, "Consolas, monospace"), repos };
}

/** Restyles one of graphify's pages in the theme: its colours, fonts, and each folder in its chip colour. */
export function themePage(html: string, kind: ViewKind, t: PageTheme): string {
  const head = (css: string, js = "") => html.replace(/<\/head>/i, `<style id="rinagent-theme">${css}</style>${js ? `<script>${js}</script>` : ""}</head>`);
  const base = `body{font-family:${t.font}!important}::selection{background:${t.accent}55}`;
  if (kind === "graph" || kind === "around") {
    html = head(`:root,[data-theme="light"]{--bg:${t.bg};--panel:${t.panel};--border:${t.border};--input-border:${t.border};--text:${t.text};--text-2:${t.muted};--text-3:${t.text};--muted:${t.muted};--count:${t.muted};--neighbor-border:${t.border};--node-label:${t.heading}}
${base}#search:focus{border-color:${t.accent}!important}#theme-wrap{display:none!important}#graph{background:radial-gradient(circle at 50% 45%,${t.accent}12,transparent 60%),${t.bg}}`);
    // Dots in their folder's colour (ids start with "<alias>::" on a merged map), lines in the theme's.
    const js = `(function(){var R=${JSON.stringify(t.repos)},A=${JSON.stringify(t.accent)},T=${JSON.stringify(t.text)},M=${JSON.stringify(t.muted)},H=${JSON.stringify(t.heading)},F=${JSON.stringify(t.font)};
function go(){if(typeof nodesDS==='undefined'||typeof edgesDS==='undefined')return;
nodesDS.update(nodesDS.get().map(function(n){var r=String(n.id).split('::')[0];var c=R[r]||(Object.keys(R).length===1?R[Object.keys(R)[0]]:A);
return{id:n.id,color:{background:c,border:c,highlight:{background:c,border:A},hover:{background:c,border:H}},font:{color:H,face:F,strokeWidth:3,strokeColor:${JSON.stringify(t.bg)}}}}));
edgesDS.update(edgesDS.get().map(function(e){var http=/^http /.test(e.title||e.label||'');return{id:e.id,color:{color:http?A:M,highlight:A,hover:T,opacity:http?1:.55},dashes:http?[6,4]:e.dashes}}));}
if(document.readyState!=='loading')setTimeout(go,0);else document.addEventListener('DOMContentLoaded',function(){setTimeout(go,0)});})();`;
    return html.replace(/<\/body>/i, `<script>${js}</script></body>`);
  }
  if (kind === "flow") {
    html = head(`:root{--bg:${t.bg};--surface:${t.panel};--border:${t.border};--text:${t.text};--muted:${t.muted};--accent:${t.accent};--warn:${t.yellow};--err:${t.red};--ok:${t.green}}
${base}h1{background:linear-gradient(135deg,${t.heading},${t.accent})!important;-webkit-background-clip:text!important}.mermaid-toolbar{background:${t.panel}ee!important}
code,pre,.mono{font-family:${t.mono}!important}table{border-color:${t.border}!important}th{background:${t.panel}!important;color:${t.heading}!important}td{border-color:${t.border}!important}`);
    // Mermaid draws with its own colours: give it the theme's.
    const vars: Record<string, string> = { primaryColor: t.panel, primaryTextColor: t.text, primaryBorderColor: t.accent, secondaryColor: t.bg, tertiaryColor: t.border, lineColor: t.muted, textColor: t.text };
    for (const [k, v] of Object.entries(vars)) html = html.replace(new RegExp(`(${k}\\s*:\\s*)'#[\\da-fA-F]{3,8}'`), `$1'${v}'`);
    // The diagrams' own box styles (module, class, API…): theme colours that keep their meaning, as tints of the page.
    const tint = (c: string) => mix(c, t.bg, 0.2);
    const box: Record<string, [string, string]> = {
      module: [t.panel2, t.accent], function: [t.bg, t.muted], klass: [tint(t.green), t.green], api: [tint(t.accent), t.accent],
      entry: [tint(t.yellow), t.yellow], async: [tint(t.muted), t.muted], ui: [tint(t.accent), t.accent], concept: [t.bg, t.border], test: [t.panel, t.border],
    };
    html = html.replace(/classDef (\w+) fill:#[\da-fA-F]{3,8},stroke:#[\da-fA-F]{3,8},color:#[\da-fA-F]{3,8}/g, (m, name: string) => {
      const b = box[name];
      return b ? `classDef ${name} fill:${b[0]},stroke:${b[1]},color:${t.heading}` : m;
    });
    return html.replace(/(themeVariables\s*:\s*\{)/, `$1 fontFamily: ${JSON.stringify(t.font)},`);
  }
  // tree
  const pal = Object.fromEntries(Object.entries(t.repos).map(([k, c]) => [k, [c, c, `${c}88`]]));
  html = head(`body{background:${t.bg}!important;color:${t.text}!important}h1{color:${t.heading}!important;font-weight:650!important}
${base}button{background:${t.panel}!important;color:${t.heading}!important;border:1px solid ${t.border}!important;box-shadow:none!important}button:hover{border-color:${t.accent}!important}
#tree-container{background:${t.panel}!important;border-color:${t.border}!important;box-shadow:none!important}svg{background:${t.panel}!important}
.node text{stroke:${t.panel}!important;font-family:${t.font}!important}.link{stroke-opacity:.55!important}`,
    `window.__RIN_REPOS=${JSON.stringify(pal)};`);
  return html
    .replace(/const pal = PALETTE\[i % PALETTE\.length\];/, "const pal = (window.__RIN_REPOS && window.__RIN_REPOS[c.name]) || PALETTE[i % PALETTE.length];")
    .replace(/(textPartColors\s*=\s*\{\s*name:\s*)'#[\da-fA-F]{3,8}'(,\s*count:\s*)'#[\da-fA-F]{3,8}'/, `$1'${t.text}'$2'${t.accent}'`)
    .replace(/"Root": \{ fill: "#4A4A4A", stroke: "#333333", collapsedFill: "#6C757D" \}/, `"Root": { fill: "${t.accent}", stroke: "${t.accent}", collapsedFill: "${t.muted}" }`);
}
