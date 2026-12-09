import { execFile } from "node:child_process";
import { watch, type FSWatcher } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await run("git", args, { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return stdout.trim();
}

export interface BranchInfo {
  branch: string | null; // null = not a git repo
  detached: boolean;
  dirty: number; // count of changed files
}

export async function getBranchInfo(repo: string): Promise<BranchInfo> {
  try {
    const branch = await git(repo, "branch", "--show-current");
    const status = await git(repo, "status", "--porcelain");
    const dirty = status ? status.split("\n").length : 0;
    if (branch) return { branch, detached: false, dirty };
    const sha = await git(repo, "rev-parse", "--short", "HEAD");
    return { branch: sha, detached: true, dirty };
  } catch {
    return { branch: null, detached: false, dirty: 0 };
  }
}

/** Lists tracked + untracked (non-ignored) files, relative to the repo, with forward slashes. */
export async function listFiles(repo: string): Promise<string[]> {
  const out = await git(repo, "ls-files", "--cached", "--others", "--exclude-standard");
  return out ? out.split("\n") : [];
}

/**
 * Calls onChange whenever HEAD moves (branch switch) or the index changes (stage/commit).
 * Uses `git rev-parse --git-path` so it also works inside git worktrees.
 */
export async function watchRepo(repo: string, onChange: () => void): Promise<() => void> {
  let headPath: string;
  try {
    headPath = path.resolve(repo, await git(repo, "rev-parse", "--git-path", "HEAD"));
  } catch {
    return () => {};
  }
  const gitDir = path.dirname(headPath);
  let timer: NodeJS.Timeout | undefined;
  const fire = () => {
    clearTimeout(timer);
    timer = setTimeout(onChange, 250);
  };
  const watchers: FSWatcher[] = [];
  try {
    watchers.push(
      watch(gitDir, (_e, file) => {
        if (file === "HEAD" || file === "index") fire();
      }),
    );
  } catch (err) {
    console.warn(`[git] cannot watch ${gitDir}:`, err);
  }
  // Working-tree edits (by Claude or by you) change the dirty count; poll lightly for that.
  const poll = setInterval(onChange, 5000);
  return () => {
    clearInterval(poll);
    clearTimeout(timer);
    watchers.forEach((w) => w.close());
  };
}
