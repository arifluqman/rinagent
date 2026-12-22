// Links between a frontend's HTTP calls and the backend endpoints that serve them, added to the code map
// ("calls" edges whose context starts with "http", e.g. "http GET /api/claims/{id}/status"). graphify parses each repo on its own, offline, so it can't see that
// `http.get('/api/claims/' + id + '/status')` in Angular is served by `[HttpGet("{id}/status")]` in a C# controller.
// This is a best-effort text scan, tuned for Angular HttpClient / Kendo DataSource URLs and ASP.NET (Core and
// Web API 2) attribute routes. Conventional routes (`api/{controller}/{id}` in WebApiConfig) aren't covered.
import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { WorkspaceRoot } from "./config.js";

const run = promisify(execFile);
const MAX_BYTES = 1_000_000;

export interface ApiCall { repo: string; file: string; line: number; verb: string; url: string; segs: string[] }
export interface ApiEndpoint {
  repo: string; file: string; line: number; verb: string; route: string; segs: string[]; action: string; controller: string;
  /** A Minimal API route (app.MapGet(…) inside a method): the line is inside the method that registers it. */
  minimal?: boolean;
}
export interface ApiLink { call: ApiCall; endpoint: ApiEndpoint }

/** Route or URL → lower-case segments, with every parameter as "{}" and a leading "api" dropped. */
export function segments(p: string): string[] {
  const segs = p
    .replace(/^[a-z]+:\/\/[^/]+/i, "") // host
    .split(/[?#]/)[0]
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (/^\{.*\}$/.test(s) || s.includes("${") || s === "\u0000" ? "{}" : s.toLowerCase()));
  if (segs[0] === "api") segs.shift();
  return segs;
}

/** The literal part of a URL expression as the page builds it: `${base}/claims/${id}/status` → /claims/{}/status. */
export function urlOf(literal: string, appended: boolean): string | null {
  let s = literal.slice(1, -1); // drop the quotes
  s = s.replace(/^\$\{[^}]*\}/, ""); // a base URL in front: `${environment.api}/claims`
  s = s.replace(/\$\{[^}]*\}/g, "\u0000"); // parameters in the middle
  if (appended && s.endsWith("/")) s += "\u0000"; // '/claims/' + id
  if (!s.includes("/")) return null;
  if (/\.(html?|json|svg|png|css|js)(\?|$)/i.test(s)) return null; // assets, not APIs
  return s;
}

const TS_CALL = /\.(get|post|put|patch|delete)\s*(?:<[^()]*?>)?\s*\(\s*(?:[\w.$\]\[]+\s*\+\s*)?(`[^`]*`|'[^']*'|"[^"]*")(\s*\+)?/g;
const KENDO_URL = /\burl\s*:\s*(?:[\w.$\]\[]+\s*\+\s*)?(`[^`]*`|'[^']*'|"[^"]*")(\s*\+)?/g;

export function scanCalls(repo: string, file: string, text: string): ApiCall[] {
  const out: ApiCall[] = [];
  const lineAt = (i: number) => text.slice(0, i).split("\n").length;
  for (const m of text.matchAll(TS_CALL)) {
    const url = urlOf(m[2], !!m[3]);
    if (url) out.push({ repo, file, line: lineAt(m.index!), verb: m[1].toUpperCase(), url, segs: segments(url) });
  }
  for (const m of text.matchAll(KENDO_URL)) {
    const url = urlOf(m[1], !!m[2]);
    if (url) out.push({ repo, file, line: lineAt(m.index!), verb: "*", url, segs: segments(url) });
  }
  return out.filter((c) => c.segs.length > 0 && c.segs.some((s) => s !== "{}"));
}

/** A C# attribute at the start of `s` ("[Route(\"api/[controller]\")]"): its inside and length, minding nested [] and quotes. */
function leadingAttr(s: string): { inner: string; end: number } | null {
  const start = s.search(/\S/);
  if (start < 0 || s[start] !== "[") return null;
  let depth = 0, quote = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (quote) { if (ch === "\\") i++; else if (ch === '"') quote = false; continue; }
    if (ch === '"') quote = true;
    else if (ch === "[") depth++;
    else if (ch === "]" && --depth === 0) return { inner: s.slice(start + 1, i), end: i + 1 };
  }
  return null;
}
export function scanEndpoints(repo: string, file: string, text: string): ApiEndpoint[] {
  const out: ApiEndpoint[] = [];
  const lines = text.split("\n");
  let classRoute = "";
  let controller = "";
  let pendingRoute: string | null = null;
  let pendingVerb: string | null = null;
  let pendingVerbRoute: string | null = null;
  let attrLine = 0;
  const attrArg = (a: string) => /\(\s*@?"([^"]*)"/.exec(a)?.[1];
  for (let i = 0; i < lines.length; i++) {
    let rest = lines[i];
    // Attributes, possibly several on one line: [HttpGet("{id}")][Authorize]
    let m: { inner: string; end: number } | null;
    while ((m = leadingAttr(rest))) {
      for (const a of m.inner.split(/,(?![^(]*\))/)) {
        const name = a.trim().split("(")[0].trim();
        if (/^(Route|RoutePrefix)$/.test(name)) { pendingRoute = (name === "RoutePrefix" ? "\u0001" : "") + (attrArg(a) ?? ""); attrLine ||= i + 1; }
        const v = /^Http(Get|Post|Put|Patch|Delete)$/.exec(name);
        if (v) { pendingVerb = v[1].toUpperCase(); pendingVerbRoute = attrArg(a) ?? null; attrLine ||= i + 1; }
      }
      rest = rest.slice(m.end);
    }
    const cls = /\bclass\s+(\w+)/.exec(rest);
    if (cls) {
      controller = cls[1];
      const r = pendingRoute?.replace("\u0001", "") ?? "";
      classRoute = r.replace(/\[controller\]/gi, controller.replace(/Controller$/, ""));
      pendingRoute = pendingVerb = pendingVerbRoute = null; attrLine = 0;
      continue;
    }
    const meth = /\b(?:public|internal)\s+(?:async\s+|virtual\s+|override\s+|static\s+)*[\w<>\[\],.? ]+\s+(\w+)\s*\(/.exec(rest);
    if (meth && (pendingVerb || pendingRoute !== null)) {
      const own = pendingVerbRoute ?? (pendingRoute && !pendingRoute.startsWith("\u0001") ? pendingRoute : null);
      let route: string;
      if (own != null && /^[~/]/.test(own)) route = own.replace(/^~?\//, ""); // absolute: ignores the controller's prefix
      else route = [classRoute, own ?? ""].filter(Boolean).join("/");
      route = route.replace(/\[controller\]/gi, controller.replace(/Controller$/, "")).replace(/\[action\]/gi, meth[1]);
      const segs = segments(route);
      if (segs.length) out.push({ repo, file, line: attrLine || i + 1, verb: pendingVerb ?? "*", route: "/" + route, segs, action: meth[1], controller });
      pendingRoute = pendingVerb = pendingVerbRoute = null; attrLine = 0;
    }
  }
  return out;
}

// Minimal APIs: app.MapGet("api/claims/{id}", …), group = app.MapGroup("api/claims"); group.MapPost("", …),
// app.MapGroup("api/claims").MapGet("{id}", …). Groups made in another file (passed in as a parameter) aren't known here.
const MAP_GROUP = /(?:\b(?:var|RouteGroupBuilder)\s+)?(\w+)\s*=\s*(\w+)((?:\s*\.\s*MapGroup\(\s*@?"[^"]*"\s*\))+)/g;
const MAP_CALL = /(\w+)((?:\s*\.\s*MapGroup\(\s*@?"[^"]*"\s*\))*)\s*\.\s*Map(Get|Post|Put|Patch|Delete)\s*(?:<[^>()]*>)?\(\s*@?"([^"]*)"/g;
const groupPath = (chain: string) => [...chain.matchAll(/MapGroup\(\s*@?"([^"]*)"/g)].map((m) => m[1]).filter(Boolean).join("/");
const joinRoute = (...parts: string[]) => parts.map((p) => p.replace(/^~?\/+|\/+$/g, "")).filter(Boolean).join("/");

export function scanMinimalEndpoints(repo: string, file: string, text: string): ApiEndpoint[] {
  if (!/\.Map(Get|Post|Put|Patch|Delete)\s*(<[^>()]*>)?\(/.test(text)) return [];
  const lineAt = (i: number) => text.slice(0, i).split("\n").length;
  // The method each line is in (for the link's target, and the class name for the label).
  const methods = [...text.matchAll(/\b(?:public|private|internal|protected)\s+(?:static\s+|async\s+|override\s+|virtual\s+)*[\w<>\[\],.? ]+\s+(\w+)\s*\(/g)].map((m) => ({ name: m[1], line: lineAt(m.index!) }));
  const cls = /\bclass\s+(\w+)/.exec(text)?.[1] ?? path.basename(file, ".cs");
  const groups = new Map<string, string>();
  for (const m of text.matchAll(MAP_GROUP)) groups.set(m[1], joinRoute(groups.get(m[2]) ?? "", groupPath(m[3])));
  const out: ApiEndpoint[] = [];
  for (const m of text.matchAll(MAP_CALL)) {
    const route = joinRoute(groups.get(m[1]) ?? "", groupPath(m[2]), m[4]);
    const segs = segments(route);
    if (!segs.length) continue;
    const line = lineAt(m.index!);
    const inMethod = methods.filter((x) => x.line <= line).pop();
    out.push({ repo, file, line, verb: m[3].toUpperCase(), route: "/" + route, segs, action: inMethod?.name ?? "", controller: cls, minimal: true });
  }
  return out;
}

const segMatch = (a: string[], b: string[]) => a.length === b.length && a.every((s, i) => s === b[i] || s === "{}" || b[i] === "{}");
/** How well a call fits an endpoint: exact segments beat parameters. 0 = no match. */
function score(c: ApiCall, e: ApiEndpoint) {
  if (!(c.verb === "*" || e.verb === "*" || c.verb === e.verb)) return 0;
  if (!segMatch(c.segs, e.segs)) return 0;
  return 1 + c.segs.filter((s, i) => s !== "{}" && s === e.segs[i]).length;
}

async function listFiles(root: WorkspaceRoot, exts: string[]): Promise<string[]> {
  const out = await run("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", ...exts.map((e) => `*.${e}`)],
    { cwd: root.path, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }).then((r) => r.stdout, () => "");
  return out.split("\n").map((s) => s.trim()).filter((f) => f && !/(^|\/)(node_modules|dist|bin|obj|wwwroot\/lib)\//.test(f) && !/\.(spec|test|d)\.ts$/.test(f));
}
function read(file: string) {
  try { if (statSync(file).size > MAX_BYTES) return null; return readFileSync(file, "utf8"); } catch { return null; }
}

/** Every HTTP call and endpoint in the workspace's repos, and which call goes to which endpoint. */
export async function findApiLinks(roots: WorkspaceRoot[]): Promise<{ calls: ApiCall[]; endpoints: ApiEndpoint[]; links: ApiLink[] }> {
  const calls: ApiCall[] = [], endpoints: ApiEndpoint[] = [];
  for (const r of roots) {
    for (const f of await listFiles(r, ["ts", "js"])) { const t = read(path.join(r.path, f)); if (t && /\.(get|post|put|patch|delete)\s*[<(]|\burl\s*:/.test(t)) calls.push(...scanCalls(r.alias, f, t)); }
    for (const f of await listFiles(r, ["cs"])) {
      const t = read(path.join(r.path, f));
      if (!t) continue;
      if (/\[(Http\w+|Route|RoutePrefix)\b/.test(t)) endpoints.push(...scanEndpoints(r.alias, f, t));
      endpoints.push(...scanMinimalEndpoints(r.alias, f, t));
    }
  }
  const links: ApiLink[] = [];
  for (const c of calls) {
    let best: ApiEndpoint | null = null, bestScore = 0, tie = false;
    for (const e of endpoints) {
      const s = score(c, e);
      if (s > bestScore) { best = e; bestScore = s; tie = false; } else if (s && s === bestScore) tie = true;
    }
    if (best && !tie) links.push({ call: c, endpoint: best });
  }
  return { calls, endpoints, links };
}

interface GNode { id: string; label?: string; repo?: string; source_file?: string; source_location?: string }
interface Graph { nodes: GNode[]; links: Record<string, unknown>[] }
const lineOf = (n: GNode) => Number(/^L(\d+)/.exec(n.source_location ?? "")?.[1] ?? NaN);
const norm = (f: string) => f.replace(/\\/g, "/");

/**
 * Adds a "calls" edge per link, from the method making the call to the controller action serving it.
 * `single` = the graph is one repo's (its nodes have no repo tag). Returns how many edges were added.
 */
export function addApiEdges(graph: Graph, links: ApiLink[], single: boolean): number {
  const byFile = new Map<string, GNode[]>();
  for (const n of graph.nodes) {
    if (!n.source_file) continue;
    const k = `${single ? "" : n.repo ?? ""}|${norm(n.source_file)}`;
    (byFile.get(k) ?? byFile.set(k, []).get(k)!).push(n);
  }
  const methods = (repo: string, file: string) =>
    (byFile.get(`${single ? "" : repo}|${norm(file)}`) ?? []).filter((n) => (n.label ?? "").endsWith("()") && !isNaN(lineOf(n)));
  let added = 0;
  const seen = new Set<string>();
  for (const { call, endpoint } of links) {
    // the caller: the nearest method starting at or above the call
    const from = methods(call.repo, call.file).filter((n) => lineOf(n) <= call.line).sort((a, b) => lineOf(b) - lineOf(a))[0];
    // the action: the method with that name, else the first one after the attribute;
    // for a Minimal API route, the method it's registered in (MapEndpoints() and the like)
    const inFile = methods(endpoint.repo, endpoint.file);
    const to = endpoint.minimal
      ? inFile.filter((n) => lineOf(n) <= endpoint.line).sort((a, b) => lineOf(b) - lineOf(a))[0]
      : inFile.find((n) => (n.label ?? "").endsWith(`.${endpoint.action}()`) && lineOf(n) >= endpoint.line)
        ?? inFile.filter((n) => lineOf(n) >= endpoint.line).sort((a, b) => lineOf(a) - lineOf(b))[0];
    if (!from || !to) continue;
    const key = `${from.id}>${to.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    graph.links.push({
      // "calls", so graphify's own callers / callees / chain lookups follow it across the repos
      source: from.id, target: to.id, relation: "calls", confidence: "INFERRED", confidence_score: 0.8, weight: 1,
      context: `http ${call.verb === "*" ? endpoint.verb : call.verb} ${endpoint.route}`, source_file: call.file, source_location: `L${call.line}`,
      target_location: `L${endpoint.line}`, // the route's own line: one MapEndpoints() registers many routes
      _origin: "rinagent",
    });
    added++;
  }
  return added;
}

/**
 * CQRS / mediator links: a handler (a class implementing a `…Handler` interface, such as IRequestHandler<Query, Res>
 * or IResultCommandHandler<Command>) runs when someone creates its Query, Command or Request and sends it. Nothing
 * calls the handler directly, so without these links "who uses this handler?" finds nothing.
 *
 * graphify already records both halves: the code that creates the message (`calls` → the Query class) and the
 * handler's generic argument (`references` → the same Query). This adds a "calls" edge from each creator to the
 * handler's Handle method, context "sends <Feature>.Query". Returns how many were added.
 */
export function addCqrsEdges(graph: Graph): number {
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Map<string, Record<string, unknown>[]>(), inn = new Map<string, Record<string, unknown>[]>();
  for (const l of graph.links) {
    const s = String(l.source), t = String(l.target);
    (out.get(s) ?? out.set(s, []).get(s)!).push(l);
    (inn.get(t) ?? inn.set(t, []).get(t)!).push(l);
  }
  const label = (id: unknown) => byId.get(String(id))?.label ?? "";
  const parentName = (id: string) => {
    const p = (inn.get(id) ?? []).find((l) => l.relation === "contains" && (byId.get(String(l.source)) as { _callable_class?: boolean } | undefined)?._callable_class);
    return p ? `${label(p.source)}.` : "";
  };
  let added = 0;
  const seen = new Set<string>();
  for (const h of graph.nodes) {
    if (!(h as { _callable_class?: boolean })._callable_class) continue;
    const hl = out.get(h.id) ?? [];
    if (!hl.some((l) => l.relation === "implements" && /Handler$/.test(label(l.target)))) continue;
    const handle = hl.find((l) => l.relation === "method" && /\.Handle(Async)?\(\)$/.test(label(l.target)));
    if (!handle) continue;
    const messages = hl.filter((l) => l.relation === "references" && l.context === "generic_arg" && /(Query|Command|Request)$/.test(label(l.target)));
    for (const m of messages) {
      const msgId = String(m.target);
      for (const c of inn.get(msgId) ?? []) {
        if (c.relation !== "calls" || !label(c.source).endsWith("()")) continue;
        if ((out.get(h.id) ?? []).some((l) => l.relation === "method" && l.target === c.source)) continue; // the handler itself
        const key = `${c.source}>${handle.target}`;
        if (seen.has(key)) continue;
        seen.add(key);
        graph.links.push({
          source: c.source, target: handle.target, relation: "calls", confidence: "INFERRED", confidence_score: 0.8, weight: 1,
          context: `sends ${parentName(msgId)}${label(msgId)}`, source_file: c.source_file, source_location: c.source_location, _origin: "rinagent",
        });
        added++;
      }
    }
  }
  return added;
}
