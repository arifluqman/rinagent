import { execFile, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { VS_OPEN_PS1 } from "./vsOpen.js";

/**
 * "Open in editor" for IDEs that can't be opened with a vscode://-style link: RinAgent's server starts them.
 *
 *  - Visual Studio: found with vswhere (installed with every Visual Studio since 2017). If one or more are running,
 *    the one whose open solution contains the file opens it at the line and comes to the front (vsOpen.ts). Otherwise
 *    `devenv.exe /Edit <file>` opens it in a running Visual Studio (or a new one), at the top: devenv can't take a line.
 *  - WebStorm: found on PATH, in the JetBrains Toolbox, or in the usual install folders, opened with
 *    `webstorm64.exe --line <n> <file>`, which also reuses the open window.
 *
 * Only Windows installs are looked for (that's where these IDEs run); elsewhere they report "not found".
 * Installed somewhere unusual? Set RINAGENT_VISUALSTUDIO or RINAGENT_WEBSTORM to the full path of the .exe.
 */

const run = promisify(execFile);
export type ServerEditor = "visualstudio" | "webstorm";

let cache: { at: number; found: Record<ServerEditor, string | null> } | undefined;

/** Where each IDE is installed (null = not found). Looked up at most once a minute. */
export async function findEditors(): Promise<Record<ServerEditor, string | null>> {
  if (cache && Date.now() - cache.at < 60_000) return cache.found;
  const found = { visualstudio: await findVisualStudio(), webstorm: await findWebStorm() };
  cache = { at: Date.now(), found };
  return found;
}

/** RINAGENT_VISUALSTUDIO / RINAGENT_WEBSTORM: full path to devenv.exe / webstorm64.exe, for unusual install folders. */
function fromEnv(name: string): string | null {
  const v = process.env[name];
  return v && existsSync(v) ? v : null;
}

async function findVisualStudio(): Promise<string | null> {
  const env = fromEnv("RINAGENT_VISUALSTUDIO");
  if (env) return env;
  if (process.platform !== "win32") return null;
  const pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
  const vswhere = path.join(pf86, "Microsoft Visual Studio", "Installer", "vswhere.exe");
  if (!existsSync(vswhere)) return null;
  try {
    const { stdout } = await run(vswhere, ["-latest", "-prerelease", "-products", "*", "-property", "productPath"], { windowsHide: true });
    const exe = stdout.trim().split(/\r?\n/)[0];
    return exe && existsSync(exe) && /devenv\.exe$/i.test(exe) ? exe : null;
  } catch {
    return null;
  }
}

async function findWebStorm(): Promise<string | null> {
  const env = fromEnv("RINAGENT_WEBSTORM");
  if (env) return env;
  if (process.platform !== "win32") return null;
  // 1. On PATH (WebStorm's "Add launchers dir to the PATH" option)
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const exe = path.join(dir, "webstorm64.exe");
    if (dir && existsSync(exe)) return exe;
  }
  const local = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
  const pf = process.env.ProgramFiles ?? "C:\\Program Files";
  const candidates: string[] = [];
  // 2. Standalone installer: C:\Program Files\JetBrains\WebStorm 2025.2\bin, or per-user under AppData\Local\Programs
  for (const base of [path.join(pf, "JetBrains"), path.join(local, "Programs")]) {
    for (const d of listDirs(base).filter((n) => /^webstorm/i.test(n)).sort().reverse()) candidates.push(path.join(base, d, "bin", "webstorm64.exe"));
  }
  // 3. JetBrains Toolbox: AppData\Local\JetBrains\Toolbox\apps\WebStorm\ch-0\<version>\bin  (newer Toolbox: apps\webstorm\bin)
  const toolbox = path.join(local, "JetBrains", "Toolbox", "apps");
  for (const app of listDirs(toolbox).filter((n) => /^webstorm$/i.test(n))) {
    candidates.push(path.join(toolbox, app, "bin", "webstorm64.exe"));
    for (const ch of listDirs(path.join(toolbox, app)).filter((n) => /^ch-/.test(n))) {
      for (const v of listDirs(path.join(toolbox, app, ch)).sort().reverse()) candidates.push(path.join(toolbox, app, ch, v, "bin", "webstorm64.exe"));
    }
  }
  return candidates.find((c) => existsSync(c)) ?? null;
}

function listDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
}

/** Starts the IDE on the file (it must already be checked to be inside the workspace). */
export async function openInEditor(editor: ServerEditor, file: string, line?: number): Promise<void> {
  const exe = (await findEditors())[editor];
  if (!exe) throw new Error(editor === "visualstudio" ? "Visual Studio wasn't found on this computer." : "WebStorm wasn't found on this computer.");
  // Visual Studio: first try the window that has the file's solution open (at the line); otherwise plain /Edit below.
  if (editor === "visualstudio" && process.platform === "win32" && (await openInRunningVisualStudio(file, line)) === 0) return;
  const args = editor === "visualstudio"
    ? ["/Edit", file]
    : [...(line && line > 0 ? ["--line", String(Math.floor(line))] : []), file];
  await new Promise<void>((resolve, reject) => {
    // No shell: the file path is passed as one argument, so odd characters in names can't run anything.
    const child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: false });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(); });
  });
}

/** Whether `file` is inside one of `roots` (after resolving . and ..). */
export function insideRoots(file: string, roots: string[]): boolean {
  const f = path.resolve(file);
  const same = (a: string, b: string) => (process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b);
  return roots.some((r) => {
    const root = path.resolve(r);
    const rel = path.relative(root, f);
    return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel) && same(path.join(root, rel), f);
  });
}

/**
 * Asks each running Visual Studio whether its solution contains the file, and opens it there at the line.
 * Returns the script's exit code (0 = opened). The path and line go in environment variables, never in the command.
 */
export async function openInRunningVisualStudio(file: string, line?: number, powershell = "powershell.exe"): Promise<number> {
  const encoded = Buffer.from(VS_OPEN_PS1, "utf16le").toString("base64");
  return new Promise((resolve) => {
    const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], {
      windowsHide: true,
      stdio: "ignore",
      env: { ...process.env, RINAGENT_VS_FILE: file, RINAGENT_VS_LINE: String(line && line > 0 ? Math.floor(line) : 0) },
    });
    const timer = setTimeout(() => { child.kill(); resolve(1); }, 25_000);
    child.once("error", () => { clearTimeout(timer); resolve(1); });
    child.once("exit", (code) => { clearTimeout(timer); resolve(code ?? 1); });
  });
}
