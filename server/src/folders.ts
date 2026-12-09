import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export interface FolderEntry {
  name: string;
  path: string;
  isGitRepo: boolean;
}

export interface FolderListing {
  path: string | null; // null = top level (drive list on Windows)
  parent: string | null;
  isGitRepo: boolean;
  folders: FolderEntry[];
}

// Folders that are never project roots and only add noise.
const HIDDEN = new Set(["node_modules", "$RECYCLE.BIN", "System Volume Information", "bin", "obj", ".git", ".vs", ".angular"]);

function listDrives(): FolderEntry[] {
  const drives: FolderEntry[] = [];
  for (let c = 65; c <= 90; c++) {
    const p = `${String.fromCharCode(c)}:\\`;
    if (existsSync(p)) drives.push({ name: p, path: p, isGitRepo: false });
  }
  return drives;
}

/** Lists the sub-folders of a folder so the UI can browse to a project root. */
export async function listFolders(target?: string): Promise<FolderListing> {
  if (!target) {
    if (process.platform === "win32") return { path: null, parent: null, isGitRepo: false, folders: listDrives() };
    target = os.homedir();
  }
  const abs = path.resolve(target);
  const info = await stat(abs);
  if (!info.isDirectory()) throw new Error(`Not a folder: ${abs}`);

  const entries = await readdir(abs, { withFileTypes: true }).catch(() => []);
  const folders: FolderEntry[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || HIDDEN.has(e.name) || e.name.startsWith(".")) continue;
    const p = path.join(abs, e.name);
    folders.push({ name: e.name, path: p, isGitRepo: existsSync(path.join(p, ".git")) });
  }
  folders.sort((a, b) => Number(b.isGitRepo) - Number(a.isGitRepo) || a.name.localeCompare(b.name));

  const up = path.dirname(abs);
  const parent = up === abs ? (process.platform === "win32" ? "" : null) : up; // "" = back to drive list
  return { path: abs, parent, isGitRepo: existsSync(path.join(abs, ".git")), folders };
}
