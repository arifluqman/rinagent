import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Finding the plan Claude wrote in plan mode.
 *
 * Claude Code may hand over its plan in two ways when it asks to leave plan mode (ExitPlanMode):
 *   - as the `plan` argument, or
 *   - by writing it to a plan file and calling ExitPlanMode with no arguments. The approval request
 *     then carries no plan and no file path, so we look for the file ourselves.
 * Plan files live in Claude Code's "plans" folder (~/.claude/plans, or CLAUDE_CONFIG_DIR/plans),
 * or in the folder a project's settings name in "plansDirectory".
 */
export function planDirectories(cwd: string): string[] {
  const dirs: string[] = [];
  for (const file of ["settings.local.json", "settings.json"]) {
    try {
      const s = JSON.parse(readFileSync(path.join(cwd, ".claude", file), "utf8"));
      if (typeof s?.plansDirectory === "string" && s.plansDirectory.trim()) dirs.push(path.resolve(cwd, s.plansDirectory));
    } catch { /* no settings file */ }
  }
  const configDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  dirs.push(path.join(configDir, "plans"));
  return [...new Set(dirs)];
}

/** The newest plan file written at or after `since` (ms), or undefined. */
export function findRecentPlan(cwd: string, since: number): { file: string; text: string } | undefined {
  let best: { file: string; mtime: number } | undefined;
  for (const dir of planDirectories(cwd)) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.toLowerCase().endsWith(".md")) continue;
      const file = path.join(dir, name);
      try {
        const st = statSync(file);
        // Only files written after this conversation started (anything older belongs to another session).
        // 250 ms of slack: file times can be a few ms behind the clock that recorded `since`.
        if (st.isFile() && st.mtimeMs >= since - 250 && (!best || st.mtimeMs > best.mtime)) best = { file, mtime: st.mtimeMs };
      } catch { /* vanished */ }
    }
  }
  if (!best) return undefined;
  try {
    const text = readFileSync(best.file, "utf8").trim();
    return text ? { file: best.file, text } : undefined;
  } catch {
    return undefined;
  }
}
