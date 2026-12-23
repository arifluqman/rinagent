// Performance log: where the time goes in each reply, split into Claude's own time (the same as in the Claude Code
// console) and RinAgent's (what it adds around it), plus slow requests and page timings. Kept in memory and in
// logs/perf.jsonl next to workspaces.json. The report holds timings and counts only: no prompts, code or file paths.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { API_VERSION } from "./version.js";

export interface TurnPerf {
  at: string;
  workspace: string;
  kind: "message" | "compact";
  /** This reply started a new Claude Code process (the first after opening, or after a quiet spell). */
  newProcess: boolean;
  ms: {
    /** RinAgent, before Claude: expanding @-mentions, reading the map note. */
    prepare: number;
    /** RinAgent, before Claude: recording the files for Undo. */
    snapshot: number;
    /** Starting Claude Code (new process only): spawn → ready. The console has this too. */
    claudeStart: number;
    /** Claude Code ready → first output (mostly the API's thinking time). */
    firstOutput: number;
    /** Claude Code ready → finished, approvals left out: Claude's time, as in the console. */
    claude: number;
    /** What Claude Code itself reports (duration_ms, duration_api_ms). */
    claudeReported?: number;
    apiReported?: number;
    /** RinAgent's hooks during the reply (diffs of edits, map nudges, the commit check). */
    hooks: number;
    /** Waiting for you on approval cards and questions (not anyone's slowness). */
    waitingForYou: number;
    /** RinAgent, after Claude: recording what changed (Undo), refreshing the repo status. */
    wrapUp: number;
    /** Enter → done, as RinAgent's server saw it. */
    total: number;
  };
  tools: number;
  /** The tools used, by name, with how many times (no inputs). */
  toolNames: Record<string, number>;
  /** Messages and bytes sent to the page during the reply. */
  events: number;
  bytes: number;
  error?: boolean;
}
export interface RequestPerf { at: string; route: string; ms: number; status: number }
export interface ClientPerf { at: string; kind: string; ms: number; detail?: string }
export interface CompareResult {
  at: string;
  model: string;
  console: RunTiming & { binary: string; version?: string };
  rinagent: RunTiming & { binary: string; version?: string; snapshotMs: number };
}
interface RunTiming { ready?: number; firstOutput?: number; total?: number; error?: string }

const MAX_TURNS = 300, MAX_REQ = 600, MAX_CLIENT = 300, MAX_FILE = 5 * 1024 * 1024;
const turns: TurnPerf[] = [], requests: RequestPerf[] = [], client: ClientPerf[] = [];
let compares: CompareResult[] = [];
let logFile = "";
let claudeVersion = "";
export function setClaudeVersion(v?: string) { if (v) claudeVersion = v; }
const started = Date.now();

export function setLogsRoot(dir: string) { logFile = path.join(dir, "perf.jsonl"); }

function persist(kind: string, rec: object) {
  if (!logFile) return;
  try {
    mkdirSync(path.dirname(logFile), { recursive: true });
    if (existsSync(logFile) && statSync(logFile).size > MAX_FILE) renameSync(logFile, logFile + ".1");
    appendFileSync(logFile, JSON.stringify({ type: kind, ...rec }) + "\n");
  } catch { /* the log is best-effort */ }
}
const push = <T>(list: T[], max: number, rec: T) => { list.push(rec); if (list.length > max) list.splice(0, list.length - max); };

export function recordTurn(t: TurnPerf) { push(turns, MAX_TURNS, t); persist("turn", t); }
export function recordRequest(r: RequestPerf) {
  push(requests, MAX_REQ, r);
  if (r.ms >= 500) persist("request", r); // only slow ones go to the file
}
export function recordClient(c: ClientPerf) { push(client, MAX_CLIENT, c); persist("page", c); }
export function clearPerf() { turns.length = 0; requests.length = 0; client.length = 0; compares = []; }

/** Times one reply. Created when a message is sent; finish() records it. */
export class TurnTimer {
  private t0 = Date.now();
  private marks: Partial<Record<"prepared" | "snapshotted" | "handed" | "ready" | "first" | "result" | "wrapped", number>> = {};
  hooks = 0;
  waiting = 0;
  events = 0;
  bytes = 0;
  tools: Record<string, number> = {};
  newProcess = false;
  claudeReported?: number;
  apiReported?: number;
  error = false;
  constructor(readonly workspace: string, readonly kind: TurnPerf["kind"] = "message", prepareMs = 0) {
    this.t0 -= prepareMs; // @-mentions were expanded (and the map note read) before this started
    this.marks.prepared = Date.now();
  }
  mark(m: keyof TurnTimer["marks"]) { if (this.marks[m] === undefined) this.marks[m] = Date.now(); }
  /** Times a hook (RinAgent's own work during the reply). */
  async hook<T>(fn: () => Promise<T>): Promise<T> {
    const s = Date.now();
    try { return await fn(); } finally { this.hooks += Date.now() - s; }
  }
  sent(json: string) { this.events++; this.bytes += json.length; }
  tool(name: string) { this.tools[name] = (this.tools[name] ?? 0) + 1; }
  finish() {
    const m = this.marks, now = Date.now();
    const handed = m.handed ?? m.snapshotted ?? this.t0;
    // Claude's part starts once Claude Code is ready (after a new process has started), so the steps add up.
    const from = this.newProcess && m.ready ? m.ready : handed;
    const result = m.result ?? now;
    const t: TurnPerf = {
      at: new Date(this.t0).toISOString(), workspace: this.workspace, kind: this.kind, newProcess: this.newProcess,
      ms: {
        prepare: (m.prepared ?? this.t0) - this.t0,
        snapshot: m.snapshotted !== undefined ? m.snapshotted - (m.prepared ?? this.t0) : 0,
        claudeStart: this.newProcess && m.ready ? m.ready - handed : 0,
        firstOutput: m.first ? Math.max(0, m.first - from) : 0,
        claude: Math.max(0, result - from - this.waiting),
        claudeReported: this.claudeReported,
        apiReported: this.apiReported,
        hooks: this.hooks,
        waitingForYou: this.waiting,
        wrapUp: (m.wrapped ?? now) - result,
        total: now - this.t0,
      },
      tools: Object.values(this.tools).reduce((a, b) => a + b, 0),
      toolNames: this.tools,
      events: this.events,
      bytes: this.bytes,
      ...(this.error ? { error: true } : {}),
    };
    recordTurn(t);
    return t;
  }
}

// ---------- the side-by-side check ----------
/** Runs one tiny prompt with the Claude Code console and with RinAgent's way (the SDK), in the same folder. */
export async function compareWithConsole(cwd: string, sdkBinary: string | undefined, snapshotMs: number): Promise<CompareResult> {
  const model = "haiku"; // cheap: this measures start-up and plumbing, not the model
  const prompt = "Reply with only the word OK.";
  const consoleBin = (await onPath("claude")) ?? sdkBinary ?? "claude";
  // Haiku keeps it cheap; if your setup doesn't offer it (a router or proxy), both run with your usual model instead.
  let con = await runConsole(consoleBin, cwd, prompt, model);
  let sdk = await runSdk(cwd, prompt, model, sdkBinary);
  let used = model;
  if ((con.timing.error || sdk.timing.error) && !/auth|401|403|api key|credential|log ?in/i.test(`${con.timing.error} ${sdk.timing.error}`)) {
    used = "your usual model";
    con = await runConsole(consoleBin, cwd, prompt);
    sdk = await runSdk(cwd, prompt, undefined, sdkBinary);
  }
  const r: CompareResult = {
    at: new Date().toISOString(), model: used,
    console: { ...con.timing, binary: consoleBin === sdkBinary ? "RinAgent's copy of Claude Code, as a console" : consoleBin, version: con.version },
    rinagent: { ...sdk.timing, binary: sdkBinary ?? "the SDK's own copy of Claude Code", version: sdk.version, snapshotMs },
  };
  compares.push(r); if (compares.length > 10) compares.shift();
  persist("compare", r);
  return r;
}

function runConsole(bin: string, cwd: string, prompt: string, model?: string): Promise<{ timing: RunTiming; version?: string }> {
  return new Promise((resolve) => {
    const t0 = Date.now(), timing: RunTiming = {};
    let version: string | undefined, buf = "";
    const child = spawn(bin, ["-p", prompt, "--output-format", "stream-json", "--verbose", ...(model ? ["--model", model] : []), "--max-turns", "1"],
      { cwd, windowsHide: true, shell: process.platform === "win32" && !/\.exe$/i.test(bin) }); // claude.cmd on Windows needs a shell
    const timer = setTimeout(() => { child.kill(); timing.error = "Timed out after 120 s"; }, 120_000);
    child.stdout.on("data", (d: Buffer) => {
      buf += d.toString();
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try {
          const m = JSON.parse(line);
          if (m.type === "system" && m.subtype === "init") { timing.ready ??= Date.now() - t0; version = m.claude_code_version; }
          else if (m.type === "assistant" || m.type === "stream_event") timing.firstOutput ??= Date.now() - t0;
          else if (m.type === "result") timing.total = Date.now() - t0;
        } catch { /* not JSON */ }
      }
    });
    child.on("error", (e) => { timing.error = e.message; });
    child.on("close", () => { clearTimeout(timer); timing.total ??= timing.error ? undefined : Date.now() - t0; resolve({ timing, version }); });
  });
}

async function runSdk(cwd: string, prompt: string, model?: string, bin?: string): Promise<{ timing: RunTiming; version?: string }> {
  const t0 = Date.now(), timing: RunTiming = {};
  let version: string | undefined;
  try {
    for await (const m of query({
      prompt,
      options: { cwd, ...(model ? { model } : {}), maxTurns: 1, persistSession: false, settingSources: ["user", "project", "local"], ...(bin ? { pathToClaudeCodeExecutable: bin } : {}) },
    })) {
      if (m.type === "system" && m.subtype === "init") { timing.ready ??= Date.now() - t0; version = (m as { claude_code_version?: string }).claude_code_version; }
      else if (m.type === "assistant") timing.firstOutput ??= Date.now() - t0;
      else if (m.type === "result") timing.total = Date.now() - t0;
    }
  } catch (e) { timing.error = e instanceof Error ? e.message : String(e); }
  return { timing, version };
}

function onPath(cmd: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn(process.platform === "win32" ? "where" : "which", [cmd], { windowsHide: true });
    let out = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.on("error", () => resolve(undefined));
    child.on("close", (code) => resolve(code === 0 ? out.split(/\r?\n/).map((s) => s.trim()).find(Boolean) : undefined));
  });
}

// ---------- the report ----------
const med = (xs: number[]) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.floor((s.length - 1) / 2)]; };
const p90 = (xs: number[]) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(s.length * 0.9) - 1)]; };
const fmt = (ms: number | undefined) => (ms === undefined ? "–" : ms >= 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`);
export const rinagentMs = (t: TurnPerf) => t.ms.prepare + t.ms.snapshot + t.ms.hooks + t.ms.wrapUp;

export interface Snapshot { turns: TurnPerf[]; requests: RequestPerf[]; client: ClientPerf[]; compares: CompareResult[]; env: Record<string, string> }
export function perfSnapshot(extraEnv: Record<string, string> = {}): Snapshot {
  return { turns: [...turns], requests: [...requests], client: [...client], compares: [...compares], env: environment(extraEnv) };
}

function environment(extra: Record<string, string>): Record<string, string> {
  const cpus = os.cpus();
  return {
    RinAgent: `API v${API_VERSION}`,
    "Running for": fmt(Date.now() - started),
    System: `${os.type()} ${os.release()} (${os.arch()})`,
    CPU: `${cpus[0]?.model?.trim() ?? "?"} × ${cpus.length}`,
    Memory: `${(os.totalmem() / 2 ** 30).toFixed(1)} GB (${(os.freemem() / 2 ** 30).toFixed(1)} GB free now)`,
    "Server memory": `${Math.round(process.memoryUsage().rss / 2 ** 20)} MB`,
    Node: process.version,
    ...(claudeVersion ? { "Claude Code": claudeVersion } : {}),
    ...extra,
  };
}

/** A Markdown report to paste into a chat: timings and counts only. */
export function perfReport(snap: Snapshot, hours = 24): string {
  const since = Date.now() - hours * 3600_000;
  const ts = snap.turns.filter((t) => Date.parse(t.at) >= since && t.kind === "message");
  const L: string[] = [];
  L.push(`# RinAgent performance report`, ``, `Generated ${new Date().toISOString()}, covering the last ${hours} h. Timings and counts only: no prompts, code or file paths.`, ``);
  L.push(`## Environment`, ``, ...Object.entries(snap.env).map(([k, v]) => `- **${k}:** ${v}`), ``);

  L.push(`## Replies (${ts.length})`, ``);
  if (!ts.length) L.push(`No replies recorded in this period.`, ``);
  else {
    const col = (f: (t: TurnPerf) => number, only?: (t: TurnPerf) => boolean) => { const xs = ts.filter(only ?? (() => true)).map(f); return `${fmt(med(xs))} | ${fmt(p90(xs))}`; };
    L.push(`| Step | Whose time | Median | 90% of replies under |`, `|---|---|---|---|`);
    L.push(`| Preparing (@-mentions, map note) | RinAgent | ${col((t) => t.ms.prepare)} |`);
    L.push(`| Recording files for Undo | RinAgent | ${col((t) => t.ms.snapshot)} |`);
    L.push(`| Starting Claude Code (${ts.filter((t) => t.newProcess).length} replies started one) | Claude Code, as in the console | ${col((t) => t.ms.claudeStart, (t) => t.newProcess)} |`);
    L.push(`| To Claude's first output | Claude / the API | ${col((t) => t.ms.firstOutput, (t) => t.ms.firstOutput > 0)} |`);
    L.push(`| Claude working (approvals excluded) | Claude, as in the console | ${col((t) => t.ms.claude)} |`);
    L.push(`| Hooks during the reply | RinAgent | ${col((t) => t.ms.hooks)} |`);
    L.push(`| Recording changes, repo status | RinAgent | ${col((t) => t.ms.wrapUp)} |`);
    L.push(`| **RinAgent's own time, in all** | RinAgent | ${col(rinagentMs)} |`);
    L.push(`| Waiting for you (approvals, questions) | you | ${col((t) => t.ms.waitingForYou)} |`);
    L.push(`| Whole reply | | ${col((t) => t.ms.total)} |`, ``);
    const share = ts.reduce((a, t) => a + rinagentMs(t), 0) / Math.max(1, ts.reduce((a, t) => a + t.ms.total - t.ms.waitingForYou, 0));
    L.push(`RinAgent's own time is **${(share * 100).toFixed(1)}%** of the replies' time (approvals left out).`, ``);
    L.push(`### Latest replies`, ``, `| When | Workspace | New process | RinAgent before | Claude start | First output | Claude | Hooks | RinAgent after | Total | Tools | To the page |`, `|---|---|---|---|---|---|---|---|---|---|---|---|`);
    for (const t of ts.slice(-15).reverse()) {
      L.push(`| ${t.at.slice(5, 16).replace("T", " ")} | ${t.workspace} | ${t.newProcess ? "yes" : ""} | ${fmt(t.ms.prepare + t.ms.snapshot)} | ${t.newProcess ? fmt(t.ms.claudeStart) : ""} | ${fmt(t.ms.firstOutput || undefined)} | ${fmt(t.ms.claude)} | ${fmt(t.ms.hooks)} | ${fmt(t.ms.wrapUp)} | ${fmt(t.ms.total)}${t.error ? " ✗" : ""} | ${t.tools} | ${t.events} msgs, ${(t.bytes / 1024).toFixed(0)} KB |`);
    }
    const tools: Record<string, number> = {};
    for (const t of ts) for (const [k, v] of Object.entries(t.toolNames)) tools[k] = (tools[k] ?? 0) + v;
    if (Object.keys(tools).length) L.push(``, `Tools used: ${Object.entries(tools).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(", ")}.`);
    L.push(``);
  }

  if (snap.compares.length) {
    L.push(`## Side-by-side check (same tiny prompt, model ${snap.compares.at(-1)!.model})`, ``, `| When | Way | Ready | First output | Done | Version | Note |`, `|---|---|---|---|---|---|---|`);
    for (const c of snap.compares.slice(-5).reverse()) {
      L.push(`| ${c.at.slice(5, 16).replace("T", " ")} | Claude Code console | ${fmt(c.console.ready)} | ${fmt(c.console.firstOutput)} | ${fmt(c.console.total)} | ${c.console.version ?? "?"} | ${c.console.error ?? c.console.binary} |`);
      L.push(`| | RinAgent (SDK) | ${fmt(c.rinagent.ready)} | ${fmt(c.rinagent.firstOutput)} | ${fmt(c.rinagent.total)} | ${c.rinagent.version ?? "?"} | ${c.rinagent.error ?? `+ ${fmt(c.rinagent.snapshotMs)} recording files for Undo per message`} |`);
    }
    L.push(``);
  }

  const reqs = snap.requests.filter((r) => Date.parse(r.at) >= since);
  if (reqs.length) {
    const by = new Map<string, number[]>();
    for (const r of reqs) (by.get(r.route) ?? by.set(r.route, []).get(r.route)!).push(r.ms);
    const rows = [...by.entries()].map(([route, xs]) => ({ route, n: xs.length, med: med(xs), max: Math.max(...xs) })).sort((a, b) => b.max - a.max).slice(0, 12);
    L.push(`## Slowest server requests`, ``, `| Request | Count | Median | Slowest |`, `|---|---|---|---|`, ...rows.map((r) => `| ${r.route} | ${r.n} | ${fmt(r.med)} | ${fmt(r.max)} |`), ``);
  }

  const cl = snap.client.filter((c) => Date.parse(c.at) >= since);
  if (cl.length) {
    const by = new Map<string, number[]>();
    for (const c of cl) (by.get(c.kind) ?? by.set(c.kind, []).get(c.kind)!).push(c.ms);
    L.push(`## In the page`, ``, `| What | Count | Median | Slowest |`, `|---|---|---|---|`,
      ...[...by.entries()].map(([k, xs]) => `| ${k} | ${xs.length} | ${fmt(med(xs))} | ${fmt(Math.max(...xs))} |`), ``);
  }
  return L.join("\n");
}
