import { execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { COLORS, type Workspace, type WorkspaceRoot } from "./config.js";

const run = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (await run("git", args, { cwd, windowsHide: true })).stdout.trim();

const isRepo = (p: string) => existsSync(path.join(p, ".git"));

/** "Claims status column" → "claims-status-column" */
export function slugify(name: string): string {
  return name.toLowerCase().trim().replace(/[^a-z0-9/._-]+/g, "-").replace(/-+/g, "-").replace(/^[-/.]+|[-/.]+$/g, "").slice(0, 60);
}

/**
 * Where a task's worktree lives: next to the repo, never inside it.
 *   D:\src\my-app-web  →  D:\src\my-app-web.worktrees\<task-slug>
 */
export function worktreePath(repo: string, slug: string): string {
  return path.join(path.dirname(repo), `${path.basename(repo)}.worktrees`, slug.replace(/\//g, "-"));
}

export interface TaskRequest {
  name: string;
  branchPrefix?: string; // default "feature/"
}

/**
 * Creates one git worktree + branch per repo in the base workspace and returns a new workspace pointing at them.
 * Folders that are not git repos are shared as-is. Rolls back what it created if any repo fails.
 */
export async function createTask(base: Workspace, req: TaskRequest, siblings: Workspace[] = []): Promise<Workspace> {
  const slug = slugify(req.name);
  if (!slug) throw new Error("Give the task a name, e.g. claims-status-column.");
  const prefix = req.branchPrefix ?? "feature/";
  const branch = `${prefix}${slug}`;
  await git(process.cwd(), "check-ref-format", "--branch", branch).catch(() => {
    throw new Error(`"${branch}" is not a valid branch name.`);
  });

  const created: { repo: string; dir: string; newBranch: boolean }[] = [];
  const roots: WorkspaceRoot[] = [];
  try {
    for (const r of base.roots) {
      if (!isRepo(r.path)) {
        roots.push({ ...r });
        continue;
      }
      const dir = worktreePath(r.path, slug);
      if (existsSync(dir)) throw new Error(`${r.label}: folder already exists: ${dir}`);
      mkdirSync(path.dirname(dir), { recursive: true });

      const exists = await git(r.path, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).then(() => true, () => false);
      try {
        // New branch starts from whatever the main checkout is on right now.
        if (exists) await git(r.path, "worktree", "add", dir, branch);
        else await git(r.path, "worktree", "add", "-b", branch, dir, "HEAD");
      } catch (err: any) {
        throw new Error(`${r.label}: git worktree add failed: ${String(err?.stderr || err?.message || err).trim()}`);
      }
      created.push({ repo: r.path, dir, newBranch: !exists });
      roots.push({ ...r, path: dir });
    }
  } catch (err) {
    for (const c of created.reverse()) {
      await git(c.repo, "worktree", "remove", "--force", c.dir).catch(() => {});
      if (c.newBranch) await git(c.repo, "branch", "-D", branch).catch(() => {});
    }
    throw err;
  }
  if (!created.length) throw new Error("None of this workspace's folders are git repos, so there is nothing to branch.");

  return {
    id: `${base.id}--${slug.replace(/\//g, "-")}`,
    name: `${base.name} · ${req.name.trim()}`,
    roots,
    primary: base.primary,
    permissionMode: base.permissionMode,
    ...(base.theme ? { theme: base.theme } : {}),
    // Each task gets its own stripe colour (first one not used by its workspace or sibling tasks),
    // so it's obvious which task you're typing into.
    color: COLORS.find((c) => !siblings.some((s) => s.color === c)) ?? COLORS[siblings.length % COLORS.length],
    task: { name: req.name.trim(), branch, parentId: base.id },
  };
}

/**
 * Removes a task's worktree folders. The branches are kept (they hold your commits).
 * Refuses if a worktree has uncommitted changes unless force is set.
 */
export async function removeTaskWorktrees(task: Workspace, parent: Workspace | undefined, force = false): Promise<string[]> {
  const problems: string[] = [];
  for (const r of task.roots) {
    const main = parent?.roots.find((p) => p.alias === r.alias)?.path;
    if (!main || main === r.path || !existsSync(r.path)) continue; // shared folder or already gone
    if (!force) {
      const dirty = await git(r.path, "status", "--porcelain").catch(() => "");
      if (dirty) {
        problems.push(`${r.label} has uncommitted changes (${dirty.split("\n").length} files)`);
        continue;
      }
    }
    await git(main, "worktree", "remove", ...(force ? ["--force"] : []), r.path).catch((err: any) =>
      problems.push(`${r.label}: ${String(err?.stderr || err?.message).trim()}`),
    );
  }
  return problems;
}
