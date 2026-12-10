import type { Workspace } from './agent.service';

/** One repo folder that two open workspaces both use. */
export interface Clash { otherId: string; otherName: string; folder: string; path: string; }

/** Compares paths the way the OS does: Windows paths ignore case and slash direction. */
function norm(p: string) {
  const win = /^[a-z]:|\\/i.test(p);
  let s = p.replace(/\\/g, '/').replace(/\/+$/, '');
  if (win) s = s.toLowerCase();
  return s;
}
/** Same folder, or one inside the other (a repo inside another workspace's folder). */
function overlaps(a: string, b: string) {
  const x = norm(a), y = norm(b);
  return x === y || x.startsWith(y + '/') || y.startsWith(x + '/');
}

/**
 * For each open workspace, the folders it shares with the other open ones. A task's worktrees are separate folders,
 * so a task never clashes with its workspace; that's what tasks are for.
 */
export function findClashes(open: Workspace[]): Record<string, Clash[]> {
  const out: Record<string, Clash[]> = {};
  for (const a of open) {
    for (const b of open) {
      if (a.id === b.id) continue;
      for (const r of a.roots) {
        const hit = b.roots.find((o) => overlaps(r.path, o.path));
        if (hit) (out[a.id] ??= []).push({ otherId: b.id, otherName: b.task ? b.task.name : b.name, folder: r.label, path: r.path });
      }
    }
  }
  return out;
}
