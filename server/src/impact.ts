// Impact check: for each uncommitted change, which methods it touches and what uses them, from the code map:
// direct callers, frontend calls that reach a backend endpoint over HTTP (and the screens behind them), and the
// endpoints that send a handler its Query or Command.
//
// graphify records where each method starts (L42), not where it ends, and those lines drift as soon as a file is
// edited. So each mapped method is found again in the file as it is now; a method runs until the next method or
// class starts. A change counts as a signature change when it touches the declaration itself.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { promisify } from "node:util";
import path from "node:path";
import type { Workspace, WorkspaceRoot } from "./config.js";
import { parseGitDiff, type ChangedFile } from "./diffs.js";
import { mapBuiltAt, mapIndex, nameIn, slash, type MapIndex, type MapLink, type MapNode } from "./codemap.js";

export interface ImpactRef { id: string; name: string; repo: string | null; file: string | null; line: number | null }
export interface ImpactUse {
  ref: ImpactRef;
  /** call: calls it directly · http: a frontend call reaching this endpoint · sends: creates the Query/Command it handles
   *  · type: uses this type by name (a parameter, a field, a handler's Query or Response) */
  how: "call" | "http" | "sends" | "type";
  /** "GET /api/claims/{id}" for http, "CreateBank.Command" for sends */
  detail?: string;
  /** One step further: the screens behind a frontend call, or the frontend calls reaching an endpoint that sends it. */
  also?: ImpactUse[];
  alsoMore?: number;
}
/** removed or renamed · signature (the declaration line changed) · body · type (a class's or record's own lines: fields, properties, a record's members) */
export type ChangeKind = "removed" | "signature" | "body" | "type";
export interface ImpactChange { ref: ImpactRef; kind: ChangeKind; uses: ImpactUse[]; more: number }
export interface FileImpact { path: string; changes: ImpactChange[] }
export interface RepoImpact { alias: string; builtAt: string | null; files: FileImpact[]; error?: string }

const MAX_USES = 8, MAX_ALSO = 6, MAX_BYTES = 1_500_000;
const lineOf = (n: MapNode | undefined) => { const m = /^L(\d+)/.exec(n?.source_location ?? ""); return m ? +m[1] : null; };
const isMethod = (n: MapNode) => (n.label ?? "").endsWith("()");
/** "ClaimsController.GetStatus()" / ".load()" → "GetStatus" / "load" */
const shortName = (n: MapNode) => (n.label ?? "").replace(/\(\)$/, "").split(".").pop() ?? "";

// ---------- naming things for people ----------
function refOf(ix: MapIndex, id: string): ImpactRef {
  const n = ix.byId.get(id);
  return { id, name: nameIn(ix, id), repo: n?.repo ?? null, file: n?.source_file ? slash(n.source_file) : null, line: lineOf(n) };
}

// ---------- finding declarations in the file as it is now ----------
const NOT_DECL = /^\s*(return|await|new|if|else|for|foreach|while|switch|catch|throw|var|const|let|yield|case|using|lock|this\b|base\b|super\b|_?\w+\s*\?\.)/;
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where the parameter list ends and the body starts: the line with `{` or `=>` after the closing `)`, or null for `;`. */
function headerEnd(lines: string[], from: number, col: number): number | null {
  let depth = 0, opened = false;
  for (let i = from; i < Math.min(lines.length, from + 25); i++) {
    const s = i === from ? lines[i].slice(col) : lines[i];
    for (let j = 0; j < s.length; j++) {
      const c = s[j];
      if (c === "(") { depth++; opened = true; }
      else if (c === ")") depth--;
      else if (opened && depth === 0) {
        if (c === "{") return i;
        if (c === "=" && s[j + 1] === ">") return i;
        if (c === ";") return null;
      }
    }
  }
  return null;
}

interface Decl { line: number; end: number } // 0-based: declaration line, last header line
function methodDecls(lines: string[], name: string): Decl[] {
  const n = esc(name);
  const method = new RegExp(`^\\s*(?:[\\w$@<>\\[\\],?.:]+\\s+)*?(?:${n})\\s*(?:<[^()]*>)?\\s*\\(`);
  const field = new RegExp(`^\\s*(?:(?:public|private|protected|readonly|static)\\s+)*${n}\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:\\(|\\w+\\s*=>)`);
  const out: Decl[] = [];
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];
    if (!s.includes(name) || NOT_DECL.test(s)) continue;
    if (field.test(s)) { out.push({ line: i, end: i }); continue; }
    const m = method.exec(s);
    if (!m) continue;
    const end = headerEnd(lines, i, m[0].length - 1);
    if (end !== null) out.push({ line: i, end });
  }
  return out;
}
function classDecls(lines: string[], name: string): number[] {
  const re = new RegExp(`\\b(?:class|interface|record|struct|enum)\\s+${esc(name)}\\b`);
  return lines.flatMap((s, i) => (re.test(s) ? [i] : []));
}

// ---------- what a diff touched ----------
/**
 * What a unified diff did to the file as it is now (0-based lines): lines added or changed, and where lines were
 * deleted (the line now right after the gap).
 */
export function touchedLines(patch: string): { added: Set<number>; deleted: Set<number>; replaced: Map<number, string[]> } {
  const added = new Set<number>(), deleted = new Set<number>(), replaced = new Map<number, string[]>();
  let oldBlock: string[] = [];
  let n = -1;
  const rows = patch.split("\n");
  for (let i = 0; i < rows.length; i++) {
    const raw = rows[i];
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (h) { n = +h[1] - 1; continue; }
    if (n < 0) continue;
    if (raw.startsWith("+") && !raw.startsWith("+++")) { if (oldBlock.length) replaced.set(n, oldBlock); added.add(n++); }
    else if (raw.startsWith("-") && !raw.startsWith("---")) {
      // lines replaced (removed, then added in their place) count as the added lines; only a pure gap is a deletion
      let j = i; while (j + 1 < rows.length && rows[j + 1].startsWith("-")) j++;
      if (!(rows[j + 1] ?? "").startsWith("+")) { deleted.add(n); oldBlock = []; }
      else oldBlock = rows.slice(i, j + 1).map((s) => s.slice(1));
      i = j;
      continue;
    }
    else if (raw.startsWith(" ") || raw === "") n++;
    if (!raw.startsWith("+")) oldBlock = [];
  }
  return { added, deleted, replaced };
}

/** The map's items in a file (looked up under its old path too, for renames). */
function mappedIn(ix: MapIndex, alias: string, paths: string[]): MapNode[] {
  for (const p of paths) {
    const hit = ix.byFile.get(`${alias}|${slash(p)}`) ?? ix.byFile.get(`|${slash(p)}`);
    if (hit) return hit;
  }
  return [];
}

/** The methods a change touches, and how. */
export function changedMethods(ix: MapIndex, alias: string, root: string, f: Pick<ChangedFile, "path" | "oldPath" | "status" | "patch">): { node: MapNode; kind: ChangeKind }[] {
  if (f.status === "added" || f.status === "untracked") return []; // new code: nothing committed depends on it yet
  const items = mappedIn(ix, alias, [f.path, ...(f.oldPath ? [f.oldPath] : [])]);
  const methods = items.filter(isMethod);
  if (!methods.length) return [];
  if (f.status === "deleted") return methods.map((node) => ({ node, kind: "removed" as const }));
  const file = path.join(root, f.path);
  if (!existsSync(file) || statSync(file).size > MAX_BYTES) return [];
  const text = readFileSync(file, "utf8");
  const lines = text.split(/\r?\n/);
  const { added, deleted, replaced } = touchedLines(f.patch);
  // The declaration part of a line (before its body): a one-line method whose body changed keeps the same one.
  const headOf = (s: string) => s.split(/=>|\{/)[0].replace(/\s+/g, " ").trim();
  if (!added.size && !deleted.size) return [];

  // Find each method again; overloads (several items, one name) take the declarations in order.
  const byName = new Map<string, MapNode[]>();
  for (const m of methods) (byName.get(shortName(m)) ?? byName.set(shortName(m), []).get(shortName(m))!).push(m);
  const placed: { node: MapNode; decl: Decl }[] = [];
  const removed: MapNode[] = [];
  for (const [name, nodes] of byName) {
    const decls = methodDecls(lines, name);
    nodes.sort((a, b) => (lineOf(a) ?? 0) - (lineOf(b) ?? 0));
    if (!decls.length) {
      // Gone only if the name isn't in the file at all; otherwise we just couldn't tell where it is.
      if (!new RegExp(`\\b${esc(name)}\\b`).test(text)) removed.push(...nodes);
      continue;
    }
    nodes.forEach((node, i) => { const d = decls[Math.min(i, decls.length - 1)]; placed.push({ node, decl: d }); });
  }
  // Each line belongs to the nearest method or type starting at or above it (a method runs until the next one starts).
  const types: { node: MapNode; line: number }[] = [];
  for (const c of items.filter((n) => n._callable_class && n.label && /^[A-Za-z_]\w*$/.test(n.label))) {
    const at = classDecls(lines, c.label!);
    if (at.length) types.push({ node: c, line: at.reduce((best, l) => (Math.abs(l - ((lineOf(c) ?? 1) - 1)) < Math.abs(best - ((lineOf(c) ?? 1) - 1)) ? l : best)) });
  }
  type Start = { line: number; method?: { node: MapNode; decl: Decl }; type?: MapNode };
  const starts: Start[] = [...placed.map((p) => ({ line: p.decl.line, method: p })), ...types.map((ty) => ({ line: ty.line, type: ty.node }))]
    .sort((a, b) => a.line - b.line);
  const ownerAt = (l: number) => { let o: Start | undefined; for (const s of starts) { if (s.line <= l) o = s; else break; } return o; };
  const found = new Map<string, { node: MapNode; kind: ChangeKind }>();
  const mark = (node: MapNode, kind: ChangeKind) => {
    const was = found.get(node.id);
    if (!was || (kind === "signature" && was.kind === "body")) found.set(node.id, { node, kind });
  };
  const touch = (l: number, deletion: boolean) => {
    const o = ownerAt(l);
    if (!o) return; // imports, namespace
    if (o.method) {
      const { decl } = o.method;
      // A gap right at a declaration is between methods (a removed method, found separately), not this one.
      if (deletion && l === decl.line) return;
      let kind: ChangeKind = l <= decl.end ? "signature" : "body";
      if (kind === "signature" && decl.line === decl.end && !deletion && (replaced.get(l) ?? []).some((old) => headOf(old) === headOf(lines[l]))) kind = "body";
      mark(o.method.node, kind);
    } else if (o.type && !(deletion && l === o.line)) mark(o.type, l === o.line && !deletion ? "signature" : "type");
  };
  for (const l of added) touch(l, false);
  for (const l of deleted) touch(l, true);
  const out: { node: MapNode; kind: ChangeKind }[] = [...removed.map((node) => ({ node, kind: "removed" as const })), ...found.values()];
  const rank = { removed: 0, signature: 1, type: 2, body: 3 };
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || (lineOf(a.node) ?? 0) - (lineOf(b.node) ?? 0));
}

// ---------- what uses it ----------
const lineNo = (loc?: string) => { const m = /^L(\d+)/.exec(loc ?? ""); return m ? +m[1] : null; };
const howOf = (l: MapLink): ImpactUse["how"] => (l.context?.startsWith("http ") ? "http" : l.context?.startsWith("sends ") ? "sends" : "call");
const detailOf = (l: MapLink) => (l.context?.startsWith("http ") ? l.context.slice(5) : l.context?.startsWith("sends ") ? l.context.slice(6) : undefined);

function callersOf(ix: MapIndex, id: string, only?: ImpactUse["how"]): MapLink[] {
  const seen = new Set<string>();
  return (ix.callers.get(id) ?? []).filter((l) => {
    if (l.source === id || seen.has(l.source) || !ix.byId.has(l.source)) return false;
    if (only && howOf(l) !== only) return false;
    seen.add(l.source);
    return true;
  });
}

/** What uses an item: direct callers, then one step further through HTTP and sends links (to reach the screens). */
export function usesOf(ix: MapIndex, id: string): { uses: ImpactUse[]; more: number } {
  const self = ix.byId.get(id);
  const sameFile = (r: ImpactRef) => r.repo === (self?.repo ?? null) && r.file === (self?.source_file ? slash(self.source_file) : null);
  const step = (l: MapLink): ImpactUse => {
    const how = howOf(l), use: ImpactUse = { ref: refOf(ix, l.source), how, detail: detailOf(l) };
    let further: ImpactUse[] = [];
    if (how === "http") further = callersOf(ix, l.source).map((c) => ({ ref: refOf(ix, c.source), how: howOf(c), detail: detailOf(c) }));
    else if (how === "sends") {
      // the endpoint that sends it, and the frontend calls reaching that endpoint (with their screens). One
      // MapEndpoints() registers many routes: keep the route this send sits under (nearest route line above it).
      let http = callersOf(ix, l.source, "http");
      const at = lineNo(l.source_location), routes = http.map((c) => lineNo(c.target_location)).filter((x): x is number => x !== null);
      if (at !== null && routes.length) {
        const route = Math.max(...routes.filter((r) => r <= at), -1);
        if (route >= 0) http = http.filter((c) => lineNo(c.target_location) === route);
      }
      further = http.map((c) => ({
        ref: refOf(ix, c.source), how: "http" as const, detail: detailOf(c),
        also: callersOf(ix, c.source).slice(0, MAX_ALSO).map((s) => ({ ref: refOf(ix, s.source), how: howOf(s), detail: detailOf(s) })),
      }));
    }
    if (further.length) { use.also = further.slice(0, MAX_ALSO); if (further.length > MAX_ALSO) use.alsoMore = further.length - MAX_ALSO; }
    return use;
  };
  const all = callersOf(ix, id).map(step);
  // Most telling first: the other repo, HTTP and sends links, other files; calls from the same file last.
  const score = (u: ImpactUse) => (u.ref.repo !== (self?.repo ?? null) ? 0 : 4) + (u.how === "call" ? 2 : 0) + (sameFile(u.ref) ? 1 : 0)
    - (u.also?.some((a) => a.ref.repo !== (self?.repo ?? null)) ? 3 : 0);
  all.sort((a, b) => score(a) - score(b) || a.ref.name.localeCompare(b.ref.name));
  return { uses: all.slice(0, MAX_USES), more: Math.max(0, all.length - MAX_USES) };
}

/**
 * What uses a type (a class or record whose own lines changed): code naming it, and code creating it. A handler that
 * names it (its Query or Response) stands for its Handle method, so the chain reaches the endpoint and the screens.
 */
export function typeUsesOf(ix: MapIndex, id: string): { uses: ImpactUse[]; more: number } {
  const self = ix.byId.get(id);
  const seen = new Set<string>([id]);
  const all: ImpactUse[] = [];
  const links = [...(ix.refs.get(id) ?? []), ...(ix.callers.get(id) ?? [])];
  for (const l of links) {
    let src = l.source;
    // a method of the type itself (its constructor), or the type's own members: not a use
    if (ix.owner.get(src) === id || seen.has(src)) continue;
    // a sibling type in the same file (a Query naming its Response): noise; its handler is what matters
    const srcNode = ix.byId.get(src);
    if (srcNode?._callable_class && srcNode.source_file === self?.source_file && !handleOf(ix, src)) continue;
    // a method naming it in a generic argument: the class it belongs to says more (the handler), once
    const cls = ix.byId.get(src)?._callable_class ? src : ix.owner.get(src);
    const handle = cls ? handleOf(ix, cls) : undefined;
    if (handle) src = handle;
    if (seen.has(src)) continue;
    seen.add(src);
    if (handle) {
      const deeper = usesOf(ix, handle);
      all.push({ ref: refOf(ix, handle), how: "type", also: deeper.uses.length ? deeper.uses.slice(0, MAX_ALSO) : undefined, alsoMore: deeper.uses.length > MAX_ALSO ? deeper.uses.length - MAX_ALSO + deeper.more : deeper.more || undefined });
    } else all.push({ ref: refOf(ix, src), how: "type" });
  }
  const other = (u: ImpactUse) => (u.ref.repo !== (self?.repo ?? null) || u.also?.length ? 0 : 1);
  all.sort((a, b) => other(a) - other(b) || a.ref.name.localeCompare(b.ref.name));
  return { uses: all.slice(0, MAX_USES), more: Math.max(0, all.length - MAX_USES) };
}
/** A handler class's Handle method (classes whose methods include Handle() or HandleAsync()). */
const handleCache = new WeakMap<MapIndex, Map<string, string | undefined>>();
function handleOf(ix: MapIndex, cls: string): string | undefined {
  let m = handleCache.get(ix);
  if (!m) { m = new Map(); handleCache.set(ix, m); for (const [meth, owner] of ix.owner) if (/\.Handle(Async)?\(\)$/.test(ix.byId.get(meth)?.label ?? "")) m.set(owner, meth); }
  return m.get(cls);
}

/** Every repo a use (or anything behind it) is in. */
export function reposReached(u: ImpactUse, out = new Set<string>()): Set<string> {
  if (u.ref.repo) out.add(u.ref.repo);
  for (const a of u.also ?? []) reposReached(a, out);
  return out;
}

// ---------- per repo ----------
export function repoImpact(ws: Workspace, r: WorkspaceRoot, files: Pick<ChangedFile, "path" | "oldPath" | "status" | "patch">[]): RepoImpact {
  const ix = mapIndex(ws.id);
  if (!ix) return { alias: r.alias, builtAt: null, files: [], error: "No code map yet." };
  const out: FileImpact[] = [];
  for (const f of files) {
    const changes: ImpactChange[] = [];
    for (const { node, kind } of changedMethods(ix, r.alias, r.path, f)) {
      const { uses, more } = kind === "type" || (kind === "signature" && !isMethod(node)) ? typeUsesOf(ix, node.id) : usesOf(ix, node.id);
      changes.push({ ref: refOf(ix, node.id), kind, uses, more });
    }
    if (changes.length) out.push({ path: f.path, changes });
  }
  return { alias: r.alias, builtAt: mapBuiltAt(ws.id), files: out };
}

// ---------- when Claude commits ----------
const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await run("git", args, { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024 })).stdout;
const unquote = (s: string) => s.replace(/^["']|["']$/g, "");

/**
 * The repo a shell command commits in, and whether it commits everything (`-a`, or after a `git add` in the same
 * command) rather than what's staged. null when it isn't a commit.
 */
export function commitTarget(command: string, cwd: string): { dir: string; all: boolean } | null {
  const parts = command.split(/&&|\|\||;|\r?\n/);
  let dir = cwd, all = false, seenAdd = false;
  for (const raw of parts) {
    const p = raw.trim();
    const cd = /^(?:cd|Set-Location|pushd|sl)\s+(?:-Path\s+)?("[^"]+"|'[^']+'|\S+)/i.exec(p);
    if (cd) { dir = path.resolve(dir, unquote(cd[1])); continue; }
    const g = /^git((?:\s+(?:-C\s+(?:"[^"]+"|'[^']+'|\S+)|-c\s+\S+|--no-pager))*)\s+(\w[\w-]*)(.*)$/.exec(p);
    if (!g) continue;
    const at = /-C\s+("[^"]+"|'[^']+'|\S+)/.exec(g[1]);
    const where = at ? path.resolve(dir, unquote(at[1])) : dir;
    if (g[2] === "add") { seenAdd = true; continue; }
    if (g[2] !== "commit") continue;
    all = seenAdd || /(?:^|\s)-[a-zA-Z]*a[a-zA-Z]*(?:\s|$)|--all\b/.test(g[3]);
    return { dir: where, all };
  }
  return null;
}

const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
function rootFor(ws: Workspace, dir: string): WorkspaceRoot | undefined {
  const d = path.resolve(dir);
  return ws.roots
    .filter((r) => { const rel = path.relative(path.resolve(r.path), d); return same(path.resolve(r.path), d) || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel)); })
    .sort((a, b) => b.path.length - a.path.length)[0];
}

export interface CommitNoteItem { name: string; kind: ChangeKind; repos: string[]; places: string[] }
export interface CommitNote { repo: string; items: CommitNoteItem[]; others: { label: string; changed: number; total: number }[] }

/**
 * Before Claude commits: the committed changes that something in another repo of the workspace uses. Returns null
 * when there's nothing to say (not a commit, no map, nothing reaching another repo).
 */
export async function commitImpact(ws: Workspace, command: string, cwd: string): Promise<{ note: CommitNote; forClaude: string } | null> {
  const target = commitTarget(command, cwd);
  if (!target || ws.roots.length < 2) return null;
  const r = rootFor(ws, target.dir);
  const ix = r && mapIndex(ws.id);
  if (!r || !ix) return null;
  const diff = target.all ? await git(r.path, "diff", "HEAD", "--no-color", "-M", "--no-ext-diff") : await git(r.path, "diff", "--cached", "--no-color", "-M", "--no-ext-diff");
  const files = parseGitDiff(diff);
  const labelOf = (a: string) => ws.roots.find((x) => x.alias === a)?.label ?? a;
  const items: CommitNoteItem[] = [];
  const touchedFiles = new Map<string, Set<string>>(); // other repo → files used there
  for (const f of files) {
    for (const { node, kind } of changedMethods(ix, r.alias, r.path, f)) {
      const { uses } = kind === "type" || (kind === "signature" && !isMethod(node)) ? typeUsesOf(ix, node.id) : usesOf(ix, node.id);
      const places: string[] = [], repos = new Set<string>();
      const walk = (us: ImpactUse[]) => {
        for (const u of us) {
          if (u.ref.repo && u.ref.repo !== r.alias) {
            repos.add(u.ref.repo);
            places.push(u.how === "http" ? `${u.ref.name} (${u.detail})` : u.ref.name);
            if (u.ref.file) (touchedFiles.get(u.ref.repo) ?? touchedFiles.set(u.ref.repo, new Set()).get(u.ref.repo)!).add(u.ref.file);
          }
          walk(u.also ?? []);
        }
      };
      walk(uses);
      if (repos.size) items.push({ name: nameIn(ix, node.id), kind: kind === "signature" && !isMethod(node) ? "type" : kind, repos: [...repos].map(labelOf), places: [...new Set(places)].slice(0, 6) });
    }
  }
  if (!items.length) return null;
  // Do those other repos have uncommitted changes in the files that use these?
  const others: CommitNote["others"] = [];
  for (const [alias, used] of touchedFiles) {
    const other = ws.roots.find((x) => x.alias === alias);
    if (!other) continue;
    const status = await git(other.path, "status", "--porcelain").catch(() => "");
    const changed = new Set(status.split("\n").filter(Boolean).map((l) => slash(l.slice(3).replace(/^.* -> /, "").replace(/^"|"$/g, ""))));
    others.push({ label: other.label, changed: [...used].filter((u) => changed.has(u)).length, total: used.size });
  }
  const kindWord = { removed: "removed or renamed", signature: "signature changed", type: "declaration or fields changed", body: "changed" };
  const lines = items.map((i) => `- ${i.name} (${kindWord[i.kind]}) is used from ${i.repos.join(" and ")}: ${i.places.join(", ")}`);
  const status = others.map((o) => `${o.label} has ${o.changed ? `uncommitted changes in ${o.changed} of the ${o.total} file${o.total === 1 ? "" : "s"} that use these` : `no uncommitted changes in the ${o.total} file${o.total === 1 ? "" : "s"} that use these`}.`);
  const forClaude = `RinAgent impact check on this commit in ${r.label} (from the code map):\n${lines.join("\n")}\n${status.join(" ")}\n`
    + `This doesn't block the commit. If ${others.map((o) => o.label).join(" and ")} needs a matching change, say so to the user in your reply.`;
  return { note: { repo: r.label, items, others }, forClaude };
}
