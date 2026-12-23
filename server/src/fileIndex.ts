import path from "node:path";
import Fuse from "fuse.js";
import type { Workspace } from "./config.js";
import { listFiles } from "./git.js";

export interface IndexedFile {
  alias: string; // "fe" | "be" | ...
  rel: string; // path relative to its root, forward slashes
  abs: string; // absolute path on disk
  mention: string; // "fe:src/app/app.component.ts"
}

/** After this long, the next search refreshes the list in the background (you never wait for it). */
const STALE_MS = 60_000;

export interface RootFileStatus {
  alias: string;
  label: string;
  count: number;
  /** Set when the folder couldn't be listed, e.g. it isn't a git repo. */
  error?: string;
}

export interface FileIndexStatus {
  total: number;
  roots: RootFileStatus[];
  /** When the list was last built (ms since epoch); 0 = never. */
  builtAt: number;
  /** How long the last build took, in ms. */
  buildMs: number;
  /** A refresh is running right now. */
  refreshing: boolean;
  /** While a list is being built: how many folders are done, of how many, and since when (ms since epoch). */
  listing?: { done: number; total: number; since: number };
}

/**
 * Per-workspace list of files for @-mentions (git ls-files across every folder).
 * Built on first use, refreshed in the background when older than a minute, after each Claude run,
 * and whenever the user clicks refresh.
 */
export class FileIndex {
  private files: IndexedFile[] = [];
  private fuse = new Fuse<IndexedFile>([], { keys: ["mention"], threshold: 0.4, ignoreLocation: true });
  private builtAt = 0;
  private buildMs = 0;
  private roots: RootFileStatus[] = [];
  private building?: Promise<void>;
  private progress?: { done: number; total: number; since: number };

  constructor(private ws: Workspace) {}

  private async rebuild() {
    const started = Date.now();
    const all: IndexedFile[] = [];
    const roots: RootFileStatus[] = [];
    const progress = (this.progress = { done: 0, total: this.ws.roots.length, since: started });
    // List every folder at the same time.
    const lists = await Promise.all(
      this.ws.roots.map((root) => listFiles(root.path)
        .then((files) => ({ files }), (err: unknown) => ({ err }))
        .finally(() => { progress.done++; })),
    ).finally(() => { if (this.progress === progress) this.progress = undefined; });
    this.ws.roots.forEach((root, i) => {
      const r = lists[i];
      if ("err" in r) {
        console.warn(`[index] ${root.alias}: git ls-files failed (is it a git repo?)`, r.err);
        roots.push({ alias: root.alias, label: root.label, count: 0, error: "Not a git repo, so its files can't be listed" });
        return;
      }
      for (const rel of r.files) {
        all.push({ alias: root.alias, rel, abs: path.join(root.path, rel), mention: `${root.alias}:${rel}` });
      }
      roots.push({ alias: root.alias, label: root.label, count: r.files.length });
    });
    this.files = all;
    this.fuse.setCollection(all);
    this.roots = roots;
    this.builtAt = Date.now();
    this.buildMs = this.builtAt - started;
  }

  /** Rebuilds now (or joins a rebuild already running). */
  refresh(): Promise<void> {
    this.building ??= this.rebuild().finally(() => (this.building = undefined));
    return this.building;
  }

  /** First use waits for the list; after that a stale list is refreshed in the background. */
  private async ensure() {
    if (!this.builtAt) return this.refresh();
    if (Date.now() - this.builtAt > STALE_MS) void this.refresh();
  }

  status(): FileIndexStatus {
    return {
      total: this.files.length,
      roots: this.roots,
      builtAt: this.builtAt,
      buildMs: this.buildMs,
      refreshing: !!this.building,
      ...(this.building && this.progress ? { listing: { ...this.progress } } : {}),
    };
  }

  async search(q: string, limit = 20): Promise<IndexedFile[]> {
    await this.ensure();
    if (!q) return this.files.slice(0, limit);
    return this.fuse.search(q, { limit }).map((r) => r.item);
  }

  async resolve(mention: string): Promise<IndexedFile | undefined> {
    await this.ensure();
    let hit = this.files.find((f) => f.mention === mention);
    if (!hit && !this.building) {
      // Maybe a file created moments ago: refresh once and look again.
      await this.refresh();
      hit = this.files.find((f) => f.mention === mention);
    }
    return hit;
  }
}

/**
 * Turns "@fe:src/app/x.ts" tokens into absolute paths so Claude can open them with its Read tool.
 * Unknown mentions are left as-is.
 */
export async function expandMentions(text: string, index: FileIndex): Promise<{ text: string; files: IndexedFile[] }> {
  const re = /@([\w-]+:[^\s`'"]+)/g;
  const found: IndexedFile[] = [];
  const parts: string[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const file = await index.resolve(m[1]);
    parts.push(text.slice(last, m.index));
    if (file) {
      found.push(file);
      parts.push(`\`${file.abs}\``);
    } else {
      parts.push(m[0]);
    }
    last = m.index! + m[0].length;
  }
  parts.push(text.slice(last));
  let out = parts.join("");
  if (found.length) {
    out += `\n\n<referenced_files>\n${found.map((f) => `- ${f.abs}`).join("\n")}\n</referenced_files>\nRead the referenced files before answering.`;
  }
  return { text: out, files: found };
}
