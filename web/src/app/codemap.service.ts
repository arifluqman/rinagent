import { Injectable, NgZone, inject, signal } from '@angular/core';
import { AgentService } from './agent.service';

export interface Installer { id: 'uv' | 'pipx' | 'pip'; label: string; command: string[] }
export interface ToolInfo { installed: boolean; path?: string; version?: string; installers: Installer[]; note?: string }
export interface RepoMapInfo { alias: string; label: string; commit: string | null; files: number | null; nodes: number | null; seconds?: number; error?: string }
export interface HeavyFolder { alias: string; label: string; folder: string; items: number; files: number; share: number }
export interface MapMeta { builtAt: string; graphifyVersion?: string; repos: RepoMapInfo[]; apiLinks: number; apiCalls: number; apiEndpoints: number; heavy?: HeavyFolder[] }
export interface MapStatus { enabled: boolean; exists: boolean; building: boolean; meta?: MapMeta; changedSince?: string[]; graph?: string; skip: string[] }
/** A build in progress: what it's doing, a real file count when graphify gives one, and its last output lines. */
export interface BuildState { text: string; files?: number; since: number; log: string[]; error?: string }

/**
 * Code maps (graphify, optional): whether graphify is installed, each workspace's map, and builds in progress.
 * Lives as long as the page, so a build keeps going (and showing) when you close the panel.
 */
@Injectable({ providedIn: 'root' })
export class CodeMapService {
  private zone = inject(NgZone);
  private agent = inject(AgentService);

  readonly tool = signal<ToolInfo | null>(null);
  readonly status = signal<Record<string, MapStatus>>({});
  readonly builds = signal<Record<string, BuildState>>({});
  readonly install = signal<{ lines: string[]; since: number; error?: string; done?: boolean } | null>(null);

  async loadTool(fresh = false) {
    const r = await fetch(`/api/codemap/tool${fresh ? '?fresh=1' : ''}`, { cache: 'no-store' });
    if (r.ok) this.tool.set(await r.json());
  }

  async loadStatus(wsId: string) {
    if (!wsId) return;
    const r = await fetch(`/api/workspaces/${encodeURIComponent(wsId)}/codemap`, { cache: 'no-store' });
    if (r.ok) { const s = (await r.json()) as MapStatus; this.status.update((m) => ({ ...m, [wsId]: s })); }
  }

  /** Reads a stream of JSON lines (NDJSON), calling `each` per line inside Angular's zone. */
  private async stream(url: string, body: unknown, each: (msg: any) => void) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok || !res.body) throw new Error(`RinAgent answered ${res.status}.`);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buf += value;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) this.zone.run(() => each(JSON.parse(line)));
      }
      if (done) return;
    }
  }

  async installTool(via: Installer['id']) {
    this.install.set({ lines: [], since: Date.now() });
    const add = (l: string) => this.install.update((s) => (s ? { ...s, lines: [...s.lines, l].slice(-200) } : s));
    try {
      await this.stream('/api/codemap/install', { via }, (m) => {
        if (m.line) add(m.line);
        if (m.result) { this.tool.set(m.result); this.install.update((s) => (s ? { ...s, done: true } : s)); }
        if (m.error) this.install.update((s) => (s ? { ...s, error: m.error } : s));
      });
    } catch (e) {
      this.install.update((s) => (s ? { ...s, error: (e as Error).message } : s));
    }
  }

  /** Builds or updates a workspace's map (`full` rebuilds from scratch), then tells its tab so Claude gets the news. */
  async build(wsId: string, full: boolean) {
    if (this.builds()[wsId] && !this.builds()[wsId].error) return;
    const set = (patch: Partial<BuildState>) => this.builds.update((b) => ({ ...b, [wsId]: { ...(b[wsId] ?? { text: '', since: Date.now(), log: [] }), ...patch } }));
    this.builds.update((b) => ({ ...b, [wsId]: { text: 'Starting graphify', since: Date.now(), log: [] } }));
    let ok = false;
    try {
      await this.stream(`/api/workspaces/${encodeURIComponent(wsId)}/codemap/build`, { full }, (m) => {
        if (m.line) set({ log: [...(this.builds()[wsId]?.log ?? []), m.line].slice(-60) });
        else if (m.phase === 'repo') set({ text: `Mapping ${m.label}${m.count > 1 ? ` (${m.index + 1} of ${m.count})` : ''}`, files: m.files });
        else if (m.phase === 'merge') set({ text: 'Joining the repos into one map', files: undefined });
        else if (m.phase === 'api') set({ text: 'Linking frontend calls to backend endpoints', files: undefined });
        if (m.result) { this.status.update((s) => ({ ...s, [wsId]: m.result })); ok = true; }
        if (m.error) set({ error: m.error });
      });
    } catch (e) {
      set({ error: (e as Error).message });
    }
    if (ok) {
      this.builds.update((b) => { const n = { ...b }; delete n[wsId]; return n; });
      this.tellTab(wsId);
    }
  }

  /** Tells the workspace's open tab that its map changed (Claude is told from the next message). */
  tellTab(wsId: string, codeMap?: boolean) {
    this.agent.tabs().find((t) => t.workspaceId === wsId)?.send({ type: 'map', ...(codeMap === undefined ? {} : { codeMap }) });
  }

  clearBuildError(wsId: string) { this.builds.update((b) => { const n = { ...b }; delete n[wsId]; return n; }); }

  /** Stops a build in progress (graphify keeps what it finished). */
  async stop(wsId: string) {
    await fetch(`/api/workspaces/${encodeURIComponent(wsId)}/codemap/stop`, { method: 'POST' });
  }

  /** Saves what's left out of the map (used from the next build). */
  async saveSkip(wsId: string, patterns: string[]) {
    const r = await fetch(`/api/workspaces/${encodeURIComponent(wsId)}/codemap/skip`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ patterns }),
    });
    const body = await r.json().catch(() => null);
    if (!r.ok) throw new Error(body?.error ?? 'Could not save.');
    this.status.update((s) => (s[wsId] ? { ...s, [wsId]: { ...s[wsId], skip: body.skip } } : s));
    return body.skip as string[];
  }

  async deleteMap(wsId: string) {
    const r = await fetch(`/api/workspaces/${encodeURIComponent(wsId)}/codemap`, { method: 'DELETE' });
    if (!r.ok) throw new Error((await r.json().catch(() => null))?.error ?? 'Could not delete the map.');
    await this.loadStatus(wsId);
    this.tellTab(wsId);
  }
}
