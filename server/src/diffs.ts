import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { createTwoFilesPatch } from "diff";
import type { HookCallbackMatcher } from "@anthropic-ai/claude-agent-sdk";
import type { Workspace, WorkspaceRoot } from "./config.js";

const run = promisify(execFile);
const MAX_BYTES = 1_000_000; // don't diff huge or generated files

function readText(file: string): string | null {
  try {
    if (!existsSync(file)) return null;
    if (statSync(file).size > MAX_BYTES) return null;
    const buf = readFileSync(file);
    if (buf.includes(0)) return null; // binary
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

/** "D:\src\web\src\app\x.ts" → "fe:src/app/x.ts" when it lives in a workspace root. */
export function displayPath(ws: Workspace, abs: string): string {
  for (const r of ws.roots) {
    const rel = path.relative(r.path, abs);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return `${r.alias}:${rel.replace(/\\/g, "/")}`;
  }
  return abs;
}

function countLines(patch: string) {
  let added = 0, removed = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

export interface FileDiffEvent {
  type: "file_diff";
  id: string; // tool_use_id this belongs to
  path: string; // display path, e.g. fe:src/app/x.ts
  patch: string; // unified diff
  added: number;
  removed: number;
  created: boolean;
}

const EDIT_TOOLS = "Edit|Write|MultiEdit|NotebookEdit";

/**
 * SDK hooks that snapshot a file before Claude edits it and diff it afterwards,
 * so the UI can show the real change with line numbers.
 */
export function editDiffHooks(ws: Workspace, send: (e: FileDiffEvent) => void): Partial<Record<"PreToolUse" | "PostToolUse", HookCallbackMatcher[]>> {
  const before = new Map<string, { file: string; text: string | null }>();
  const fileOf = (input: unknown): string | undefined => {
    const i = input as { file_path?: string; notebook_path?: string } | undefined;
    return i?.file_path ?? i?.notebook_path;
  };
  return {
    PreToolUse: [
      {
        matcher: EDIT_TOOLS,
        hooks: [
          async (input) => {
            if (input.hook_event_name === "PreToolUse") {
              const file = fileOf(input.tool_input);
              if (file) before.set(input.tool_use_id, { file, text: readText(file) });
            }
            return {};
          },
        ],
      },
    ],
    PostToolUse: [
      {
        matcher: EDIT_TOOLS,
        hooks: [
          async (input) => {
            if (input.hook_event_name !== "PostToolUse") return {};
            const snap = before.get(input.tool_use_id);
            before.delete(input.tool_use_id);
            if (!snap) return {};
            const after = readText(snap.file);
            if (after === null || after === snap.text) return {};
            const name = displayPath(ws, snap.file);
            const patch = createTwoFilesPatch(name, name, snap.text ?? "", after, "", "", { context: 3 });
            send({ type: "file_diff", id: input.tool_use_id, path: name, patch, created: snap.text === null, ...countLines(patch) });
            return {};
          },
        ],
      },
    ],
  };
}

// ---------- "Changes" view: everything uncommitted in each repo ----------

export interface ChangedFile {
  path: string; // relative to the repo
  /** Renames: the old path (committing a rename needs both). */
  oldPath?: string;
  status: "modified" | "added" | "deleted" | "renamed" | "untracked";
  added: number;
  removed: number;
  patch: string;
}

export interface RootChanges {
  alias: string;
  label: string;
  path: string;
  error?: string;
  files: ChangedFile[];
}

async function git(cwd: string, ...args: string[]) {
  return (await run("git", args, { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024 })).stdout;
}

export function parseGitDiff(out: string): ChangedFile[] {
  const files: ChangedFile[] = [];
  for (const chunk of out.split(/^(?=diff --git )/m)) {
    if (!chunk.startsWith("diff --git ")) continue;
    const header = chunk.slice(0, chunk.indexOf("\n"));
    const m = / b\/(.+)$/.exec(header);
    let status: ChangedFile["status"] = "modified";
    if (/^new file mode/m.test(chunk)) status = "added";
    else if (/^deleted file mode/m.test(chunk)) status = "deleted";
    else if (/^rename from/m.test(chunk)) status = "renamed";
    const binary = /^Binary files /m.test(chunk);
    const from = status === "renamed" ? /^rename from (.+)$/m.exec(chunk)?.[1] : undefined;
    files.push({
      path: m?.[1] ?? header,
      ...(from ? { oldPath: from } : {}),
      status,
      patch: binary ? "(binary file)" : chunk,
      ...countLines(chunk),
    });
  }
  return files;
}

/** Progress while one repo is scanned: comparing with the last commit, then reading new files one by one. */
export type ScanProgress = { phase: "diff" } | { phase: "untracked"; done: number; total: number };
const MAX_UNTRACKED = 200;

/** The last scan of each repo (by path), so the impact check can reuse what the Changes panel just loaded. */
const lastChanges = new Map<string, { at: number; files: ChangedFile[] }>();
export async function recentChanges(r: WorkspaceRoot, maxAgeMs = 120_000): Promise<ChangedFile[]> {
  const hit = lastChanges.get(r.path);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.files;
  return (await repoChanges(r)).files;
}

/** Everything uncommitted in one repo. `onProgress` hears how far it has got (for the panel's counter). */
export async function repoChanges(r: WorkspaceRoot, onProgress?: (p: ScanProgress) => void): Promise<RootChanges> {
  const base = { alias: r.alias, label: r.label, path: r.path };
  try {
    onProgress?.({ phase: "diff" });
    const hasHead = await git(r.path, "rev-parse", "--verify", "--quiet", "HEAD").then(() => true, () => false);
    // Staged + unstaged changes against the last commit (or against the index in a brand-new repo).
    const tracked = await git(r.path, "diff", ...(hasHead ? ["HEAD"] : ["--cached"]), "--no-color", "-M", "--no-ext-diff");
    const files = parseGitDiff(tracked);
    const untracked = (await git(r.path, "ls-files", "--others", "--exclude-standard")).split("\n").filter(Boolean).slice(0, MAX_UNTRACKED);
    for (let i = 0; i < untracked.length; i++) {
      if (onProgress && i % 10 === 0) {
        onProgress({ phase: "untracked", done: i, total: untracked.length });
        await new Promise((ok) => setImmediate(ok)); // let the progress line go out
      }
      const rel = untracked[i];
      const text = readText(path.join(r.path, rel));
      const patch = text === null ? "(binary or large file)" : createTwoFilesPatch("/dev/null", rel, "", text, "", "", { context: 3 });
      files.push({ path: rel, status: "untracked", patch, ...countLines(text === null ? "" : patch) });
    }
    lastChanges.set(r.path, { at: Date.now(), files });
    return { ...base, files };
  } catch (err: any) {
    return { ...base, files: [], error: String(err?.stderr || err?.message || err).trim() || "Not a git repo" };
  }
}

/** Everything uncommitted in each repo of the workspace. */
export async function workspaceChanges(ws: Workspace): Promise<RootChanges[]> {
  return Promise.all(ws.roots.map((r) => repoChanges(r)));
}
