import http from "node:http";
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import express from "express";
import { WebSocketServer, type WebSocket } from "ws";
import { CONFIG_PATH, loadConfig, primaryRoot, saveConfig, validateWorkspace, type Workspace } from "./config.js";
import { getBranchInfo, watchRepo } from "./git.js";
import { FileIndex, expandMentions } from "./fileIndex.js";
import { AgentSession, SETTABLE_MODES, workspaceSessions, sessionTitleOf, renameWorkspaceSession, type AgentEvent, type QuestionReply, IMAGE_TYPES, type PromptImage } from "./agent.js";
import type { PermissionMode } from "@anthropic-ai/claude-agent-sdk";
import { aroundData, buildMap, deleteMap, graphifyInfo, installGraphify, mapStatus, mapView, parsePageTheme, saveSkip, setMapsRoot, stopBuild, themePage, useLocalLibraries, ViewError, type ViewKind } from "./codemap.js";
import { commitDetail, commitFiles, draftMessage, repoLog, setMarksFile } from "./commits.js";
import { recentChanges, repoChanges, workspaceChanges } from "./diffs.js";
import { repoImpact } from "./impact.js";
import { API_VERSION } from "./version.js";
import { listFolders } from "./folders.js";
import { createTask, removeTaskWorktrees } from "./tasks.js";
import { findEditors, insideRoots, openInEditor } from "./editors.js";
import { isPersona, voiceTokens } from "./persona.js";
import { clearPerf, compareWithConsole, perfReport, perfSnapshot, recordClient, recordRequest, setLogsRoot } from "./perf.js";
import { snapshot } from "./snapshots.js";
import { CharacterError, deleteCharacter, draftCharacter, isCustomId, listCharacters, saveCharacter, setCharactersFile } from "./characters.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");

export interface ServerOptions {
  /** Port to listen on. 0 = any free port. Default: "port" from workspaces.json (4317). */
  port?: number;
  /** Default 127.0.0.1 (this computer only): the server can read folders and run Claude. */
  host?: string;
  /** workspaces.json location. Default: RINAGENT_CONFIG or the RinAgent folder. */
  configPath?: string;
  /** Built Angular app to serve. Default: web/dist/rinagent-web/browser. */
  webDist?: string;
  /** User guide for the Help panel. Default: docs/GUIDE.md. */
  guidePath?: string;
  /** Claude Code program, when the SDK can't find its own (packaged desktop app). */
  claudeExecutable?: string;
}

export interface RunningServer {
  port: number;
  url: string;
  close(): Promise<void>;
}

/** Starts RinAgent's REST + WebSocket server. Used by `npm start` (index.ts) and by the desktop app. */
export async function startServer(opts: ServerOptions = {}): Promise<RunningServer> {
  const configPath = opts.configPath ?? CONFIG_PATH;
  const webDist = opts.webDist ?? path.join(repoRoot, "web", "dist", "rinagent-web", "browser");
  const guidePath = opts.guidePath ?? path.join(repoRoot, "docs", "GUIDE.md");
  const HOST = opts.host ?? process.env.RINAGENT_HOST ?? "127.0.0.1";
  const config = loadConfig(configPath);
  const indexes = new Map(config.workspaces.map((w) => [w.id, new FileIndex(w)]));
  const getWs = (id: string) => config.workspaces.find((w) => w.id === id);
  const STARTED = new Date().toISOString();
  setMarksFile(path.join(path.dirname(configPath), "claude-commits.json"));
  setMapsRoot(path.join(path.dirname(configPath), "maps"));
  setLogsRoot(path.join(path.dirname(configPath), "logs"));
  setCharactersFile(path.join(path.dirname(configPath), "characters.json"));

  async function rootStatus(ws: Workspace) {
    return Promise.all(
      ws.roots.map(async (r) => ({ alias: r.alias, label: r.label, path: r.path, color: r.color, primary: r.alias === ws.primary, ...(await getBranchInfo(r.path)) })),
    );
  }

  // ---------- REST ----------
  const app = express();
  app.use(express.json());
  // Performance log: how long each server request took (by route, not the ids in it).
  app.use((req, res, next) => {
    if (!req.path.startsWith("/api/") || req.path.startsWith("/api/perf")) return next();
    const s = Date.now();
    res.on("finish", () => {
      const route = req.route?.path ? `${req.method} ${req.baseUrl ?? ""}${req.route.path}` : "";
      if (route) recordRequest({ at: new Date(s).toISOString(), route, ms: Date.now() - s, status: res.statusCode });
    });
    next();
  });

  // Lets the page (and start.ps1) check which RinAgent server it's talking to.
  app.get("/api/info", (_req, res) => {
    res.json({ app: "rinagent", version: API_VERSION, pid: process.pid, started: STARTED });
  });

  app.get("/api/workspaces", (_req, res) => {
    res.json(config.workspaces.map((w) => ({ id: w.id, name: w.name, roots: w.roots, primary: w.primary, color: w.color, theme: w.theme, codeMap: w.codeMap, task: w.task, permissionMode: w.permissionMode ?? "default" })));
  });

  app.get("/api/workspaces/:id", (req, res) => {
    const ws = getWs(req.params.id);
    if (!ws) return void res.status(404).json({ error: "unknown workspace" });
    res.json(ws);
  });

  // Create (POST) or update (PUT) a workspace from the UI, then save workspaces.json.
  function upsert(req: express.Request, res: express.Response) {
    try {
      const ws = validateWorkspace({ ...req.body, id: req.params.id ?? undefined });
      const i = config.workspaces.findIndex((w) => w.id === ws.id);
      if (req.params.id && i < 0) return void res.status(404).json({ error: "unknown workspace" });
      if (i >= 0) config.workspaces[i] = ws;
      else config.workspaces.push(ws);
      indexes.set(ws.id, new FileIndex(ws));
      saveConfig(config, configPath);
      res.json(ws);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  }
  app.post("/api/workspaces", upsert);
  app.put("/api/workspaces/:id", upsert);

  // New task: a git worktree + branch in every repo of the workspace, saved as its own workspace.
  app.post("/api/workspaces/:id/tasks", async (req, res) => {
    const base = getWs(req.params.id);
    if (!base) return void res.status(404).json({ error: "unknown workspace" });
    if (base.task) return void res.status(400).json({ error: "Start new tasks from the main workspace, not from another task." });
    try {
      const siblings = config.workspaces.filter((w) => w.id === base.id || w.task?.parentId === base.id);
      const ws = await createTask(base, { name: String(req.body?.name ?? ""), branchPrefix: req.body?.branchPrefix }, siblings);
      if (getWs(ws.id)) return void res.status(400).json({ error: `A task workspace "${ws.id}" already exists.` });
      config.workspaces.push(ws);
      indexes.set(ws.id, new FileIndex(ws));
      saveConfig(config, configPath);
      res.json(ws);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ?removeWorktrees=1 also deletes a task's worktree folders (branches are kept). &force=1 ignores uncommitted changes.
  app.delete("/api/workspaces/:id", async (req, res) => {
    const i = config.workspaces.findIndex((w) => w.id === req.params.id);
    if (i < 0) return void res.status(404).json({ error: "unknown workspace" });
    const ws = config.workspaces[i];
    if (ws.task && req.query.removeWorktrees === "1") {
      const problems = await removeTaskWorktrees(ws, getWs(ws.task.parentId), req.query.force === "1");
      if (problems.length) return void res.status(409).json({ error: problems.join("\n"), dirty: true });
    }
    config.workspaces.splice(i, 1);
    indexes.delete(req.params.id);
    saveConfig(config, configPath);
    res.json({ ok: true });
  });

  // Folder browser for picking project roots.
  app.get("/api/folders", async (req, res) => {
    try {
      res.json(await listFolders(req.query.path ? String(req.query.path) : undefined));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Everything uncommitted in each repo, for the Changes panel.
  app.get("/api/workspaces/:id/changes", async (req, res) => {
    const ws = getWs(req.params.id);
    if (!ws) return void res.status(404).json({ error: "unknown workspace" });
    res.json(await workspaceChanges(ws));
  });

  // One repo's uncommitted changes, streamed as lines of JSON: progress first ({"phase":…}), then {"result":…}.
  // The panel asks for every repo at once and shows each as soon as it's ready.
  app.get("/api/workspaces/:id/changes/:alias", async (req, res) => {
    const ws = getWs(req.params.id);
    const r = ws?.roots.find((x) => x.alias === req.params.alias);
    if (!r) return void res.status(404).json({ error: "unknown workspace or folder" });
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Accel-Buffering", "no");
    const line = (o: unknown) => { if (!res.writableEnded) res.write(JSON.stringify(o) + "\n"); };
    line({ result: await repoChanges(r, (p) => line(p)) });
    res.end();
  });

  // ---- your own characters (themes + voices), next to the built-in Nightcord members ----
  app.get("/api/characters", (_req, res) => res.json(listCharacters()));
  app.put("/api/characters/:id", (req, res) => {
    if (!isCustomId(req.params.id)) return void res.status(400).json({ error: "The Nightcord members are built in and can't be changed." });
    try { res.json(saveCharacter({ ...req.body, id: req.params.id })); }
    catch (err) { res.status(err instanceof CharacterError ? 400 : 500).json({ error: err instanceof Error ? err.message : String(err) }); }
  });
  /** Import: checks a character file's contents and gives it a new id (so it never overwrites one of yours). */
  app.post("/api/characters/import", (req, res) => {
    try { res.json(saveCharacter({ ...req.body, id: undefined })); }
    catch (err) { res.status(400).json({ error: err instanceof Error ? err.message : String(err) }); }
  });
  app.delete("/api/characters/:id", (req, res) => {
    if (!isCustomId(req.params.id) || !deleteCharacter(req.params.id)) return void res.status(404).json({ error: "No such character." });
    // workspaces that used it go back to the theme menu's choice
    let changed = false;
    for (const w of config.workspaces) if (w.theme === req.params.id) { delete w.theme; changed = true; }
    if (changed) saveConfig(config, configPath);
    res.json({ ok: true, workspacesReset: changed });
  });
  /** Claude writes a character from a description (or revises one with feedback). Nothing is saved yet. */
  app.post("/api/characters/draft", async (req, res) => {
    try { res.json(await draftCharacter(req.body ?? {}, opts.claudeExecutable)); }
    catch (err) { res.status(err instanceof CharacterError ? 400 : 500).json({ error: err instanceof Error ? err.message : String(err) }); }
  });

  // ---- performance log ----
  const perfEnv = () => {
    const open = config.workspaces.filter((w) => indexes.has(w.id)).map((w) => {
      const s = indexes.get(w.id)!.status();
      return `${w.task?.name ?? w.name} (${w.roots.length} repo${w.roots.length === 1 ? "" : "s"}, ${s.total.toLocaleString()} files${w.codeMap ? ", code map on" : ""})`;
    });
    const env: Record<string, string> = {};
    if (open.length) env.Workspaces = open.join("; ");
    return env;
  };
  app.get("/api/perf", (_req, res) => res.json(perfSnapshot(perfEnv())));
  app.get("/api/perf/report", (req, res) => {
    const hours = Math.min(24 * 14, Math.max(1, Number(req.query.hours) || 24));
    res.type("text/markdown").send(perfReport(perfSnapshot(perfEnv()), hours));
  });
  app.post("/api/perf/client", (req, res) => {
    const { kind, ms, detail } = req.body ?? {};
    if (typeof kind !== "string" || kind.length > 60 || typeof ms !== "number" || !(ms >= 0) || ms > 3_600_000) return void res.status(400).json({ error: "bad timing" });
    recordClient({ at: new Date().toISOString(), kind, ms: Math.round(ms), ...(typeof detail === "string" ? { detail: detail.slice(0, 80) } : {}) });
    res.json({ ok: true });
  });
  app.delete("/api/perf", (_req, res) => { clearPerf(); res.json({ ok: true }); });
  // One tiny prompt with the Claude Code console and with RinAgent's way, in this workspace's main folder.
  app.post("/api/perf/compare", async (req, res) => {
    const ws = getWs(String(req.body?.workspaceId ?? ""));
    if (!ws) return void res.status(404).json({ error: "unknown workspace" });
    try {
      const s0 = Date.now();
      for (const r of ws.roots) await snapshot(r.path).catch(() => null); // what recording files for Undo costs here
      res.json(await compareWithConsole(primaryRoot(ws).path, opts.claudeExecutable, Date.now() - s0));
    } catch (err) { res.status(500).json({ error: err instanceof Error ? err.message : String(err) }); }
  });

  // Impact check: for one repo's uncommitted changes, the methods they touch and what uses them (from the code map).
  app.get("/api/workspaces/:id/impact/:alias", async (req, res) => {
    const ws = getWs(req.params.id);
    const r = ws?.roots.find((x) => x.alias === req.params.alias);
    if (!ws || !r) return void res.status(404).json({ error: "unknown workspace or folder" });
    if (!ws.codeMap) return void res.json({ alias: r.alias, builtAt: null, files: [], error: "The code map is off here." });
    try { res.json(repoImpact(ws, r, await recentChanges(r))); }
    catch (err) { res.status(500).json({ error: err instanceof Error ? err.message : String(err) }); }
  });

  // ---- Changes panel: Commits view and committing ----
  const rootOf = (ws: Workspace, alias: unknown) => ws.roots.find((r) => r.alias === alias);
  const asPick = (v: unknown): Record<string, string[]> =>
    Object.fromEntries(Object.entries(v && typeof v === "object" ? v : {}).map(([k, a]) => [k, Array.isArray(a) ? a.filter((x) => typeof x === "string") : []]));
  const fail = (res: express.Response, err: unknown) => res.status(400).json({ error: err instanceof Error ? err.message : String(err) });

  // One repo's newest commits on its current branch. ?skip=50 (from the last answer) for older ones.
  app.get("/api/workspaces/:id/commits/:alias", async (req, res) => {
    const ws = getWs(req.params.id);
    const r = ws && rootOf(ws, req.params.alias);
    if (!r) return void res.status(404).json({ error: "unknown workspace or folder" });
    const skip = Math.max(0, Number(req.query.skip) || 0);
    res.json(await repoLog(r, skip).catch((e) => ({ repo: { alias: r.alias, label: r.label, branch: null, upstream: null, error: String(e?.message ?? e) }, commits: [], skip, more: false, unpushedCount: 0 })));
  });

  // ---- Code map (graphify, optional) ----
  const ndjson = (res: express.Response) => {
    res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return (o: unknown) => { if (!res.writableEnded) res.write(JSON.stringify(o) + "\n"); };
  };
  // Is graphify installed (?fresh=1 to look again), and how it could be installed.
  app.get("/api/codemap/tool", async (req, res) => res.json(await graphifyInfo(req.query.fresh === "1")));
  // Install it: { via: "uv" | "pipx" | "pip" }. Streams {line} as it goes, then {result} or {error}.
  app.post("/api/codemap/install", async (req, res) => {
    const line = ndjson(res);
    try { line({ result: await installGraphify(req.body?.via, (l) => line({ line: l })) }); }
    catch (err) { line({ error: err instanceof Error ? err.message : String(err) }); }
    res.end();
  });
  app.get("/api/workspaces/:id/codemap", async (req, res) => {
    const ws = getWs(req.params.id);
    if (!ws) return void res.status(404).json({ error: "unknown workspace" });
    res.json(await mapStatus(ws));
  });
  // Build or update the map ({ full: true } rebuilds from scratch). Streams progress, then {result} or {error}.
  app.post("/api/workspaces/:id/codemap/build", async (req, res) => {
    const ws = getWs(req.params.id);
    if (!ws) return void res.status(404).json({ error: "unknown workspace" });
    const line = ndjson(res);
    try { line({ result: await buildMap(ws, req.body?.full === true, (p) => line(p)) }); }
    catch (err) { line({ error: err instanceof Error ? err.message : String(err) }); }
    res.end();
  });
  // Stop a running build.
  app.post("/api/workspaces/:id/codemap/stop", (req, res) => res.json({ stopped: stopBuild(req.params.id) }));
  // What's left out of the map: { patterns: [...] } (.gitignore style). Used from the next build.
  app.put("/api/workspaces/:id/codemap/skip", (req, res) => {
    if (!getWs(req.params.id)) return void res.status(404).json({ error: "unknown workspace" });
    try { res.json({ skip: saveSkip(req.params.id, req.body?.patterns) }); } catch (err) { res.status(400).json({ error: err instanceof Error ? err.message : String(err) }); }
  });

  // The piece of the map around a name, as data for RinAgent's own view (?q=Name&depth=2).
  app.get("/api/workspaces/:id/codemap/around", (req, res) => {
    const ws = getWs(req.params.id);
    if (!ws) return void res.status(404).json({ error: "unknown workspace" });
    try { res.json(aroundData(ws, String(req.query.q ?? ""), Number(req.query.depth ?? 2))); }
    catch (err) { res.status(404).json({ error: err instanceof Error ? err.message : String(err), suggestions: err instanceof ViewError ? err.suggestions : [] }); }
  });

  // A view of the map, as a page (?q=Name&depth=2 for "around"). Errors come back as a small page too,
  // with "did you mean" links, since this opens in its own browser tab.
  app.get("/api/workspaces/:id/codemap/view/:kind", async (req, res) => {
    const ws = getWs(req.params.id);
    const kind = req.params.kind as ViewKind;
    if (!ws || !["graph", "around", "flow", "tree"].includes(kind)) return void res.status(404).send("Unknown workspace or view");
    const q = String(req.query.q ?? ""), depth = Number(req.query.depth ?? 2);
    try {
      const file = await mapView(ws, kind, q, depth);
      res.setHeader("Cache-Control", "no-store");
      const what = { graph: "whole map", flow: "call flow", tree: "folders and files", around: `around ${q.trim()}` }[kind];
      const title = `Code map · ${ws.name} · ${what}`.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
      let html = useLocalLibraries(readFileSync(file, "utf8")).replace(/<title>[^<]*<\/title>/i, `<title>${title}</title>`);
      // graphify titles the call flow after the map's folder name: use the workspace's name instead
      if (kind === "flow") html = html.replace(/<h1>[^<—]*—/, `<h1>${title.split(" · ")[1]} —`);
      const look = parsePageTheme(req.query.theme);
      if (look) html = themePage(html, kind, look);
      res.type("html").send(html);
    } catch (err) {
      const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
      const msg = err instanceof Error ? err.message : String(err);
      const sugg = err instanceof ViewError ? err.suggestions : [];
      const link = (s: string) => `<a href="around?q=${encodeURIComponent(s)}&amp;depth=${depth || 2}">${esc(s)}</a>`;
      res.status(404).type("html").send(`<!doctype html><meta charset="utf-8"><title>Code map</title>
<body style="font:15px system-ui,sans-serif;background:#1b1d26;color:#e6e6ef;padding:40px;max-width:720px;line-height:1.5">
<h2 style="margin-top:0">Code map: ${esc(ws.name)}</h2><p>${esc(msg)}</p>
${sugg.length ? `<p>Did you mean: ${sugg.map(link).join(", ")}?</p>` : ""}
<form action="around"><input name="q" value="${esc(q)}" placeholder="Class, method or file" style="font:inherit;padding:6px 10px">
<input type="hidden" name="depth" value="${depth || 2}"> <button style="font:inherit;padding:6px 12px">Draw around it</button></form></body>`);
    }
  });
  app.delete("/api/workspaces/:id/codemap", (req, res) => {
    try { deleteMap(req.params.id); res.json({ ok: true }); } catch (err) { res.status(409).json({ error: err instanceof Error ? err.message : String(err) }); }
  });

  // One commit: its message and diff.
  app.get("/api/workspaces/:id/commits/:alias/:sha", async (req, res) => {
    const ws = getWs(req.params.id);
    const r = ws && rootOf(ws, req.params.alias);
    if (!r) return void res.status(404).json({ error: "unknown workspace or folder" });
    try { res.json(await commitDetail(r.path, req.params.sha)); } catch (err) { fail(res, err); }
  });

  // Commit the chosen files: { message, files: { fe: ["src/a.ts"], be: [...] } }. One result per repo.
  app.post("/api/workspaces/:id/commit", async (req, res) => {
    const ws = getWs(req.params.id);
    if (!ws) return void res.status(404).json({ error: "unknown workspace" });
    try { res.json(await commitFiles(ws, String(req.body?.message ?? ""), asPick(req.body?.files))); } catch (err) { fail(res, err); }
  });

  // "Draft with Claude": a commit message for the ticked files.
  app.post("/api/workspaces/:id/commit/draft", async (req, res) => {
    const ws = getWs(req.params.id);
    if (!ws) return void res.status(404).json({ error: "unknown workspace" });
    try { res.json(await draftMessage(ws, asPick(req.body?.files), opts.claudeExecutable)); } catch (err) { fail(res, err); }
  });

  // Past conversations, for the History panel.
  app.get("/api/workspaces/:id/sessions", async (req, res) => {
    const ws = getWs(req.params.id);
    if (!ws) return void res.status(404).json({ error: "unknown workspace" });
    res.json(await workspaceSessions(ws));
  });

  // The open conversation's name (GET), and renaming it (PUT { title }).
  app.get("/api/workspaces/:id/sessions/:sid", async (req, res) => {
    const ws = getWs(req.params.id);
    if (!ws) return void res.status(404).json({ error: "unknown workspace" });
    const info = await sessionTitleOf(ws, req.params.sid);
    if (!info) return void res.status(404).json({ error: "unknown conversation" });
    res.json(info);
  });
  app.put("/api/workspaces/:id/sessions/:sid", async (req, res) => {
    const ws = getWs(req.params.id);
    if (!ws) return void res.status(404).json({ error: "unknown workspace" });
    try { res.json(await renameWorkspaceSession(ws, req.params.sid, String(req.body?.title ?? ""))); }
    catch (err) { res.status(400).json({ error: err instanceof Error ? err.message : String(err) }); }
  });

  app.get("/api/workspaces/:id/status", async (req, res) => {
    const ws = getWs(req.params.id);
    if (!ws) return void res.status(404).json({ error: "unknown workspace" });
    res.json(await rootStatus(ws));
  });

  // Size of "Claude's voice" instructions per level, for the hint in the theme menu.
  app.get("/api/voice/:id/tokens", (req, res) => {
    if (!isPersona(req.params.id)) return void res.status(404).json({ error: "unknown voice" });
    res.json(voiceTokens(req.params.id));
  });

  // "Open in editor" for Visual Studio and WebStorm (VS Code-style editors open from the page with a link instead).
  app.get("/api/editors", async (_req, res) => {
    const found = await findEditors();
    res.json({ visualstudio: !!found.visualstudio, webstorm: !!found.webstorm });
  });
  app.post("/api/workspaces/:id/open", async (req, res) => {
    const ws = getWs(req.params.id);
    if (!ws) return void res.status(404).json({ error: "unknown workspace" });
    const { editor, file, line } = req.body ?? {};
    if (editor !== "visualstudio" && editor !== "webstorm") return void res.status(400).json({ error: "Unknown editor." });
    if (typeof file !== "string" || !insideRoots(file, ws.roots.map((r) => r.path)))
      return void res.status(400).json({ error: "That file isn't inside this workspace's folders." });
    try {
      await openInEditor(editor, file, typeof line === "number" ? line : undefined);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // @-mention file list: how many files per folder and when it was last refreshed.
  app.get("/api/workspaces/:id/files/status", (req, res) => {
    const index = indexes.get(req.params.id);
    if (!index) return void res.status(404).json({ error: "unknown workspace" });
    res.json(index.status());
  });

  // Refresh the @-mention file list now (e.g. after creating files outside RinAgent).
  app.post("/api/workspaces/:id/files/refresh", async (req, res) => {
    const index = indexes.get(req.params.id);
    if (!index) return void res.status(404).json({ error: "unknown workspace" });
    await index.refresh();
    res.json(index.status());
  });

  app.get("/api/workspaces/:id/files", async (req, res) => {
    const index = indexes.get(req.params.id);
    if (!index) return void res.status(404).json({ error: "unknown workspace" });
    const files = await index.search(String(req.query.q ?? ""), 20);
    res.json(files.map(({ alias, rel, mention }) => ({ alias, rel, mention })));
  });

  // The user guide, shown in the app's Help panel.
  app.get("/api/guide", (_req, res) => {
    try {
      res.type("text/markdown").send(readFileSync(guidePath, "utf8"));
    } catch {
      res.status(404).send("# Guide not found\n\nExpected `docs/GUIDE.md` in the RinAgent folder.");
    }
  });

  // Serve the built Angular app in "production" mode (npm run build in /web first).
  if (existsSync(webDist)) {
    app.use(express.static(webDist));
    app.get(/^(?!\/api|\/ws).*/, (_req, res) => res.sendFile(path.join(webDist, "index.html")));
  }

  // ---------- WebSocket: one agent session per connection ----------
  type ClientMsg =
    | { type: "open"; workspaceId: string; autoCompactAt?: number; persona?: string; voiceLevel?: string; sessionId?: string }
    | { type: "prompt"; text: string; images?: unknown; persona?: string; voiceLevel?: string }
    | { type: "permission"; id: string; allow: boolean; always?: number }
    | { type: "interrupt" }
    | { type: "new" }
    | { type: "resume"; sessionId: string }
    | { type: "mode"; mode: PermissionMode }
    | { type: "undo"; turn: string; redo?: boolean }
    | { type: "compact" }
    | { type: "autocompact"; tokens: number }
    | { type: "persona"; persona?: string; voiceLevel?: string }
    | { type: "map"; codeMap?: boolean }
    | { type: "voice" }
    | ({ type: "answer"; id: string } & QuestionReply);

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: "/ws" });

  wss.on("connection", (sock: WebSocket) => {
    let ws: Workspace | undefined;
    let session: AgentSession | undefined;
    let stopWatchers: Array<() => void> = [];

    const send = (e: AgentEvent | { type: "status"; roots: unknown }) => {
      if (sock.readyState === sock.OPEN) sock.send(JSON.stringify(e));
    };
    const pushStatus = async () => ws && send({ type: "status", roots: await rootStatus(ws) });

    const close = () => {
      stopWatchers.forEach((s) => s());
      stopWatchers = [];
      session?.close(); // ends the open Claude Code session (the conversation can still be resumed from History)
    };

    sock.on("message", async (raw) => {
      let msg: ClientMsg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }
      switch (msg.type) {
        case "open": {
          close();
          ws = getWs(msg.workspaceId);
          if (!ws) return send({ type: "error", message: `Unknown workspace ${msg.workspaceId}` });
          session = new AgentSession(ws, send, opts.claudeExecutable);
          session.announceMode();
          if (typeof msg.autoCompactAt === "number") session.setAutoCompact(msg.autoCompactAt);
          session.setPersona(msg.persona, msg.voiceLevel);
          // Reconnecting after a lost connection: carry on the conversation that's on screen (no replay).
          if (typeof msg.sessionId === "string" && /^[\w-]{8,80}$/.test(msg.sessionId)) session.continueFrom(msg.sessionId);
          stopWatchers = await Promise.all(ws.roots.map((r) => watchRepo(r.path, pushStatus)));
          await pushStatus();
          break;
        }
        case "prompt": {
          if (!ws || !session) return send({ type: "error", message: "Open a workspace first" });
          const images = checkImages(msg.images);
          if (typeof images === "string") return send({ type: "error", message: images });
          const raw = typeof msg.text === "string" ? msg.text : "";
          if (!raw.trim() && !images.length) break;
          if ("persona" in msg) session.setPersona(msg.persona, msg.voiceLevel);
          const p0 = Date.now();
          const { text } = await expandMentions(raw, indexes.get(ws.id)!);
          send({ type: "user", text: raw, ...(images.length ? { images } : {}) });
          await session.prompt(text, images, Date.now() - p0);
          await pushStatus();
          await session.finishPerf(); // the reply's timings, now that the page is up to date
          // Claude may have created or deleted files: refresh the @ list in the background.
          void indexes.get(ws.id)?.refresh();
          break;
        }
        case "permission":
          session?.answerPermission(msg.id, msg.allow, typeof msg.always === "number" ? msg.always : undefined);
          break;
        case "answer":
          session?.answerQuestion(msg.id, { answers: msg.answers ?? null, notes: msg.notes });
          break;
        case "interrupt":
          await session?.interrupt();
          break;
        case "new":
          session?.reset();
          break;
        case "mode":
          if (SETTABLE_MODES.includes(msg.mode)) await session?.setMode(msg.mode);
          break;
        case "resume":
          await session?.resume(msg.sessionId);
          break;
        case "compact":
          await session?.compact("manual");
          break;
        case "persona":
          session?.setPersona(msg.persona, msg.voiceLevel);
          break;
        case "voice": // one of your characters was edited
          session?.refreshVoice();
          break;
        case "map": // the code map changed (built, updated, turned on or off)
          session?.refreshMap(msg.codeMap);
          break;
        case "autocompact":
          session?.setAutoCompact(Number(msg.tokens));
          break;
        case "undo":
          if (typeof msg.turn !== "string") break;
          await session?.undoTurn(msg.turn, msg.redo === true);
          await pushStatus();
          if (ws) void indexes.get(ws.id)?.refresh();
          break;
      }
    });

    sock.on("close", close);
  });

  const port = opts.port ?? config.port ?? 4317;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const actual = (server.address() as AddressInfo).port;
  return {
    port: actual,
    url: `http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${actual}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const c of wss.clients) c.terminate();
        wss.close();
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

export { API_VERSION };

/** Images sent with a message: at most 8, each a supported type and at most 5 MB (Claude's limit). Error text if not. */
const MAX_IMAGE_B64 = Math.ceil((5 * 1024 * 1024 * 4) / 3);
function checkImages(v: unknown): PromptImage[] | string {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return "Images must be a list.";
  if (v.length > 8) return "You can send up to 8 images with one message.";
  const out: PromptImage[] = [];
  for (const i of v) {
    const mediaType = (i as PromptImage)?.mediaType, data = (i as PromptImage)?.data;
    if (!(IMAGE_TYPES as readonly string[]).includes(mediaType) || typeof data !== "string" || !/^[A-Za-z0-9+/]+=*$/.test(data))
      return "One of the images isn't a PNG, JPEG, GIF or WebP picture.";
    if (data.length > MAX_IMAGE_B64) return "One of the images is over 5 MB, which is Claude's limit. Try a smaller screenshot.";
    out.push({ mediaType, data });
  }
  return out;
}
