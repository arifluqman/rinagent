import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

/**
 * "Undo this turn": before and after each turn, the files in every repo are saved as a git tree
 * (using a throwaway index, so your staging area, branches and stash are never touched). Undoing
 * a turn puts back only the files that differ between the two trees, and skips any file that has
 * changed again since the turn ended, so your own later edits are never overwritten.
 *
 * The trees are ordinary git objects with nothing pointing to them; git's housekeeping removes
 * them after a couple of weeks.
 */

const run = promisify(execFile);

async function git(cwd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<string> {
  const { stdout } = await run("git", args, {
    cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024,
    env: env ? { ...process.env, ...env } : process.env,
  });
  return stdout.trim();
}

/** Saves the repo's working files (tracked + untracked, not ignored) as a tree. Returns null when it isn't a git repo. */
export async function snapshot(repo: string): Promise<string | null> {
  let realIndex: string;
  try {
    realIndex = path.resolve(repo, await git(repo, ["rev-parse", "--git-path", "index"]));
  } catch {
    return null;
  }
  const dir = path.join(os.tmpdir(), "rinagent-snapshots");
  await mkdir(dir, { recursive: true });
  const tmpIndex = path.join(dir, randomUUID());
  try {
    // Starting from a copy of the real index lets git skip files it already knows are unchanged.
    await copyFile(realIndex, tmpIndex).catch(() => {});
    const env = { GIT_INDEX_FILE: tmpIndex };
    await git(repo, ["add", "-A", "--", "."], env);
    return await git(repo, ["write-tree"], env);
  } catch {
    return null;
  } finally {
    await rm(tmpIndex, { force: true }).catch(() => {});
  }
}

export interface ChangedFile {
  path: string; // relative to the repo, forward slashes
  status: "added" | "modified" | "deleted";
  /** Blob ids before and after the turn ("" when the file didn't exist). */
  before: string;
  after: string;
}

/** Files that differ between two trees. */
export async function changedBetween(repo: string, before: string, after: string): Promise<ChangedFile[]> {
  if (before === after) return [];
  // --raw: ":<mode> <mode> <blob> <blob> <status>\t<path>", NUL-separated for odd file names
  const out = await git(repo, ["diff-tree", "-r", "-z", "--raw", "--no-renames", before, after]);
  const parts = out.split("\0").filter(Boolean);
  const files: ChangedFile[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [, , a, b, s] = parts[i].split(" ");
    const zero = /^0+$/;
    files.push({
      path: parts[i + 1],
      status: s === "A" ? "added" : s === "D" ? "deleted" : "modified",
      before: zero.test(a) ? "" : a,
      after: zero.test(b) ? "" : b,
    });
  }
  return files;
}

/**
 * git's blob id for a file on disk as `git add` would store it ("" when it doesn't exist). Uses the repo's
 * own conversions (e.g. Windows line endings with core.autocrlf) so it matches the snapshot. Writes nothing.
 */
async function blobOf(repo: string, rel: string, abs: string): Promise<string> {
  try {
    if (!(await stat(abs)).isFile()) return "?";
  } catch {
    return "";
  }
  return git(repo, ["hash-object", "--path", rel, "--", abs]).catch(() => "?");
}

export interface UndoOutcome {
  restored: string[];
  /** Files left alone because they changed again after the turn. */
  skipped: string[];
  failed: { path: string; error: string }[];
}

/**
 * Puts the given files back the way they were before the turn, unless they've changed since.
 */
export async function restore(repo: string, files: ChangedFile[]): Promise<UndoOutcome> {
  const out: UndoOutcome = { restored: [], skipped: [], failed: [] };
  const root = path.resolve(repo);
  for (const f of files) {
    const abs = path.resolve(root, f.path);
    if (!abs.startsWith(root + path.sep)) {
      out.failed.push({ path: f.path, error: "outside the repo" });
      continue;
    }
    if ((await blobOf(repo, f.path, abs)) !== f.after) {
      out.skipped.push(f.path);
      continue;
    }
    try {
      if (!f.before) {
        await unlink(abs); // Claude created it: remove it, and any folders it made that are now empty
        for (let d = path.dirname(abs); d.startsWith(root + path.sep); d = path.dirname(d)) {
          try { await rmdir(d); } catch { break; }
        }
      }
      else {
        // --filters applies the repo's checkout conversions (line endings), like `git checkout` would
        const { stdout } = await run("git", ["cat-file", "--filters", `--path=${f.path}`, f.before], {
          cwd: repo, windowsHide: true, encoding: "buffer", maxBuffer: 256 * 1024 * 1024,
        });
        await mkdir(path.dirname(abs), { recursive: true });
        await writeFile(abs, stdout as unknown as Buffer);
      }
      out.restored.push(f.path);
    } catch (err) {
      out.failed.push({ path: f.path, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return out;
}
