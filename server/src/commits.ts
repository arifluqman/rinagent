// The Changes panel's git helper: commit history across a workspace's repos, one commit's diff,
// committing chosen files, and a commit message drafted by Claude.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { Workspace, WorkspaceRoot } from "./config.js";
import { parseGitDiff, workspaceChanges, type ChangedFile } from "./diffs.js";

/** Runs git; rejects with its own message (stderr, else stdout) when it fails. `input` goes to stdin. */
function git(cwd: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn("git", args, { cwd, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error((err.trim() || out.trim() || `git ${args[0]} failed (${code})`)))));
    if (input !== undefined) p.stdin.end(input);
    else p.stdin.end();
  });
}

// ---------- Claude's commits ----------
// Commits that appeared while Claude was running a reply. Kept next to workspaces.json (not in the repos).

let marksFile = "";
let marks: Record<string, string[]> = {};
const KEEP_MARKS = 2000;
/** Where the marks live; call once at startup. */
export function setMarksFile(file: string) {
  marksFile = file;
  try { marks = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}; } catch { marks = {}; }
}
const repoKey = (repo: string) => path.resolve(repo).replace(/\\/g, "/").toLowerCase();

export async function headOf(repo: string): Promise<string | null> {
  return git(repo, ["rev-parse", "--verify", "--quiet", "HEAD"]).then((s) => s.trim() || null, () => null);
}

/** After a reply: remembers the commits made since `before` (skipped when it looks like a branch switch, not commits). */
export async function markClaudeCommits(repo: string, before: string | null, after: string | null) {
  if (!after || before === after || !marksFile) return;
  const range = before ? [after, `^${before}`] : [after];
  const shas = (await git(repo, ["rev-list", "-n", "51", ...range]).catch(() => "")).split("\n").filter(Boolean);
  if (!shas.length || shas.length > 50) return;
  const k = repoKey(repo);
  marks[k] = [...new Set([...shas, ...(marks[k] ?? [])])].slice(0, KEEP_MARKS);
  try {
    mkdirSync(path.dirname(marksFile), { recursive: true });
    writeFileSync(marksFile, JSON.stringify(marks, null, 1) + "\n", "utf8");
  } catch (err) { console.warn("[commits] cannot save", marksFile, err); }
}

// ---------- history ----------

export interface CommitRow {
  alias: string;
  sha: string;
  short: string;
  author: string;
  time: number; // seconds since 1970
  subject: string;
  refs: string[]; // branch and tag names pointing here
  merge: boolean;
  pushed: boolean | null; // null = the branch has no remote branch to compare with
  claude: boolean;
}
export interface RepoLogInfo { alias: string; label: string; branch: string | null; upstream: string | null; error?: string }
export interface CommitLog { repo: RepoLogInfo; commits: CommitRow[]; skip: number; more: boolean; /** Commits not on the remote branch yet (up to 1000). */ unpushedCount: number }

const SEP = "\x1f", END = "\x1e";
const ok = (p: Promise<string>) => p.then((s) => s.trim(), () => null);

/**
 * One repo's newest commits on its current branch, `limit` at a time (`skip` = how many the page already has).
 * The git commands run side by side: on Windows each one takes a moment just to start.
 */
export async function repoLog(r: WorkspaceRoot, skip = 0, limit = 50): Promise<CommitLog> {
  const repo: RepoLogInfo = { alias: r.alias, label: r.label, branch: null, upstream: null };
  const [heads, upstream, unpushedOut, out] = await Promise.all([
    ok(git(r.path, ["rev-parse", "HEAD", "--abbrev-ref", "HEAD"])), // "<sha>\n<branch>" (fails when there are no commits yet)
    ok(git(r.path, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])),
    ok(git(r.path, ["rev-list", "-n", "1000", "@{u}..HEAD"])),
    ok(git(r.path, ["log", `--format=%H${SEP}%h${SEP}%an${SEP}%at${SEP}%P${SEP}%D${SEP}%s${END}`, `--skip=${skip}`, "-n", String(limit + 1), "HEAD"])),
  ]);
  if (!heads) {
    const isRepo = await ok(git(r.path, ["rev-parse", "--git-dir"]));
    return { repo: isRepo ? repo : { ...repo, error: "Not a git repository" }, commits: [], skip, more: false, unpushedCount: 0 };
  }
  const branch = heads.split("\n")[1]?.trim();
  repo.branch = branch && branch !== "HEAD" ? branch : null;
  repo.upstream = upstream || null;
  const unpushed = repo.upstream ? new Set((unpushedOut ?? "").split("\n").filter(Boolean)) : null;
  const mine = new Set(marks[repoKey(r.path)] ?? []);
  const rows = (out ?? "").split(END).map((s) => s.replace(/^\n/, "")).filter(Boolean).map((line): CommitRow => {
    const [sha, short, author, at, parents, refs, subject] = line.split(SEP);
    return {
      alias: r.alias, sha, short, author, time: Number(at), subject: subject ?? "",
      refs: (refs ?? "").split(", ").map((x) => x.replace(/^HEAD -> /, "").replace(/^tag: /, "🏷 ")).filter((x) => x && x !== "HEAD"),
      merge: (parents ?? "").split(" ").filter(Boolean).length > 1,
      pushed: unpushed ? !unpushed.has(sha) : null,
      claude: mine.has(sha),
    };
  });
  const commits = rows.slice(0, limit);
  return { repo, commits, skip: skip + commits.length, more: rows.length > limit, unpushedCount: unpushed?.size ?? 0 };
}

// ---------- one commit ----------

export interface CommitDetail { sha: string; body: string; parents: number; files: ChangedFile[]; trimmed: boolean }
const MAX_FILE_PATCH = 150_000, MAX_TOTAL = 600_000;

export async function commitDetail(repo: string, sha: string): Promise<CommitDetail> {
  if (!/^[0-9a-f]{7,64}$/i.test(sha)) throw new Error("Not a commit id");
  const [full, parents, body] = (await git(repo, ["show", "-s", `--format=%H${SEP}%P${SEP}%B`, sha])).split(SEP);
  const n = parents.split(" ").filter(Boolean).length;
  // Merges: what the merge brought in (compared with the branch it was merged into).
  const diff = n === 0
    ? await git(repo, ["show", "--format=", "--patch", "-M", "--no-color", "--no-ext-diff", full])
    : await git(repo, ["diff", "-M", "--no-color", "--no-ext-diff", `${full}^1`, full]);
  let total = 0, trimmed = false;
  const files = parseGitDiff(diff).map((f) => {
    total += f.patch.length;
    if (f.patch.length > MAX_FILE_PATCH || total > MAX_TOTAL) { trimmed = true; return { ...f, patch: "(too large to show here: open it in your editor)" }; }
    return f;
  });
  return { sha: full, body: body.trim(), parents: n, files, trimmed };
}

// ---------- committing ----------

export interface CommitResult { alias: string; label: string; ok: boolean; sha?: string; files: number; error?: string }

/**
 * Commits the chosen files in each repo with one message. Only those files: anything else you staged stays staged
 * and out of the commit. The repo's hooks run as usual; if one fails, that repo gets no commit.
 */
export async function commitFiles(ws: Workspace, message: string, pick: Record<string, string[]>): Promise<CommitResult[]> {
  const msg = message.replace(/\r\n/g, "\n").trim();
  if (!msg) throw new Error("Write a commit message first.");
  const changes = await workspaceChanges(ws);
  const results: CommitResult[] = [];
  for (const r of ws.roots) {
    const wanted = new Set(pick[r.alias] ?? []);
    if (!wanted.size) continue;
    const rc = changes.find((c) => c.alias === r.alias);
    // Only files that really are uncommitted here (also keeps odd paths out of git's arguments).
    const files = (rc?.files ?? []).filter((f) => wanted.has(f.path));
    if (!files.length) { results.push({ alias: r.alias, label: r.label, ok: false, files: 0, error: "Those files have no uncommitted changes any more." }); continue; }
    const paths = [...new Set(files.flatMap((f) => (f.oldPath ? [f.oldPath, f.path] : [f.path])))];
    const list = (ps: string[]) => ps.join("\0") + "\0";
    try {
      // New files have to be added before git commits them by path.
      const untracked = files.filter((f) => f.status === "untracked").map((f) => f.path);
      if (untracked.length) await git(r.path, ["add", "--pathspec-from-file=-", "--pathspec-file-nul"], list(untracked));
      // git reads the message from stdin, so the paths go in a temporary file.
      const tmp = path.join(await gitDir(r.path), "RINAGENT_COMMIT_PATHS");
      writeFileSync(tmp, list(paths));
      try {
        await git(r.path, ["commit", "--file=-", "--cleanup=strip", "--only", `--pathspec-from-file=${tmp}`, "--pathspec-file-nul"], msg + "\n");
      } catch (err) {
        // No commit (a hook said no, say): put the new files back to untracked, as they were.
        if (untracked.length) await git(r.path, ["rm", "--cached", "-q", "--pathspec-from-file=-", "--pathspec-file-nul"], list(untracked)).catch(() => "");
        throw err;
      } finally { rmSync(tmp, { force: true }); }
      const sha = (await git(r.path, ["rev-parse", "--short", "HEAD"])).trim();
      results.push({ alias: r.alias, label: r.label, ok: true, sha, files: files.length });
    } catch (err: any) {
      results.push({ alias: r.alias, label: r.label, ok: false, files: files.length, error: String(err?.message ?? err).slice(0, 4000) });
    }
  }
  return results;
}

async function gitDir(repo: string) {
  return path.resolve(repo, (await git(repo, ["rev-parse", "--git-dir"])).trim());
}

// ---------- Draft with Claude ----------

const DRAFT_MODEL = "haiku";
/** A sign-in problem (retrying with another model won't help, so it's reported as it is). */
export const isAuthError = (err: unknown) => /auth|401|403|api key|credential|log ?in|not logged/i.test(String(err instanceof Error ? err.message : err));
const MAX_DIFF_CHARS = 24_000; // ~6k tokens

/** The prompt for a commit message (also used for the cost estimate). */
export async function draftPrompt(ws: Workspace, pick: Record<string, string[]>) {
  const changes = await workspaceChanges(ws);
  const parts: string[] = [];
  let budget = MAX_DIFF_CHARS;
  const styles: string[] = [];
  for (const rc of changes) {
    const files = rc.files.filter((f) => (pick[rc.alias] ?? []).includes(f.path));
    if (!files.length) continue;
    const root = ws.roots.find((r) => r.alias === rc.alias)!;
    const recent = (await git(root.path, ["log", "-n", "10", "--format=%s"]).catch(() => "")).trim();
    if (recent) styles.push(`${rc.label}:\n${recent}`);
    parts.push(`## ${rc.label}\n` + files.map((f) => `${f.status} ${f.path} (+${f.added} -${f.removed})`).join("\n"));
    for (const f of files) {
      if (budget <= 0) break;
      const p = f.patch.length > budget ? f.patch.slice(0, budget) + "\n…(cut)" : f.patch;
      budget -= p.length;
      parts.push(p);
    }
  }
  if (!parts.length) throw new Error("Tick at least one file first.");
  return [
    "Write a git commit message for the changes below. One commit message is used for every repository listed.",
    "Reply with the message only: no quotes, no code fences, no explanation.",
    "First line: at most 72 characters, imperative mood. Follow the style of the recent commit subjects if they share one",
    "(for example a `feat(scope):` prefix or a ticket number); otherwise write a plain sentence-case subject.",
    "If the change needs it, add a blank line and a short body (wrapped at 72) saying what changed and why. Small changes need no body.",
    styles.length ? `\nRecent commit subjects:\n${styles.join("\n\n")}` : "",
    `\nChanges:\n${parts.join("\n\n")}`,
  ].join("\n");
}

export async function draftMessage(ws: Workspace, pick: Record<string, string[]>, claudeExecutable?: string): Promise<{ message: string; costUsd?: number }> {
  const prompt = await draftPrompt(ws, pick);
  const primary = ws.roots.find((r) => r.alias === ws.primary) ?? ws.roots[0];
  const run = async (model?: string) => {
    const q = query({
      prompt,
      options: {
        cwd: primary.path,
        ...(model ? { model } : {}),
        tools: [], // nothing to run: the diff is in the prompt
        maxTurns: 1,
        persistSession: false, // not a conversation: keep it out of History
        // Your user settings only: they carry your sign-in and API endpoint (env, apiKeyHelper). No project CLAUDE.md or hooks.
        settingSources: ["user"],
        systemPrompt: "You write clear, conventional git commit messages.",
        ...(claudeExecutable ? { pathToClaudeCodeExecutable: claudeExecutable } : {}),
      },
    });
    let text = "", cost: number | undefined;
    for await (const m of q as AsyncIterable<any>) {
      if (m.type === "assistant") for (const b of m.message?.content ?? []) if (b.type === "text") text += b.text;
      if (m.type === "result") { cost = m.total_cost_usd; if (m.is_error && !text) throw new Error(String(m.result ?? "Claude couldn't write a message")); }
    }
    return { text, cost };
  };
  // The cheap model first; if your setup doesn't offer it (a router or proxy), your usual model.
  let r: { text: string; cost?: number };
  try { r = await run(DRAFT_MODEL); } catch (err) { if (isAuthError(err)) throw err; r = await run(); }
  let message = r.text;
  const costUsd = r.cost;
  message = message.trim().replace(/^```\w*\n?|```$/g, "").trim();
  if (!message) throw new Error("Claude didn't return a message. Try again.");
  return { message, costUsd };
}
