import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { AgentService, RootStatus } from './agent.service';
import { ThemeService } from './theme.service';
import { EDITORS, EditorId, editorName, openInEditor } from './editor';

/** A file waiting for you to pick an editor in the "Open in…" chooser. */
export interface PendingOpen { file: string; line?: number; root?: RootStatus }

/**
 * Every "Open" button and clickable line number goes through here. With "Open files in" set to "Ask each time"
 * (the default), it uses the editor you chose to always use for that repo, or shows the chooser.
 */
@Injectable({ providedIn: 'root' })
export class OpenerService {
  private theme = inject(ThemeService);
  private agent = inject(AgentService);
  private http = inject(HttpClient);

  readonly enabled = computed(() => this.theme.editor() !== 'off');
  readonly pending = signal<PendingOpen | null>(null);
  /** The chooser's "Always use this for <repo>" box (starts unticked each time). */
  readonly remember = signal(false);
  /** Which server-started IDEs are installed (null until checked). */
  readonly found = signal<{ visualstudio: boolean; webstorm: boolean } | null>(null);
  /** A short message after a failed open (shown for a few seconds). */
  readonly message = signal('');
  private messageTimer?: ReturnType<typeof setTimeout>;

  open(file: string, line?: number) {
    if (!this.enabled()) return;
    const root = this.rootOf(file);
    const setting = this.theme.editor();
    const editor = setting !== 'ask' && setting !== 'off' ? setting : root ? this.theme.repoEditors()[root.path] : undefined;
    if (editor) return this.launch(editor, file, line);
    this.remember.set(false);
    this.pending.set({ file, line, root });
    this.checkInstalled();
  }

  /** From the chooser. */
  choose(editor: EditorId) {
    const p = this.pending();
    if (!p) return;
    if (this.remember() && p.root) this.theme.setRepoEditor(p.root.path, editor);
    this.pending.set(null);
    this.launch(editor, p.file, p.line);
  }

  cancel() { this.pending.set(null); }

  checkInstalled() {
    if (this.found()) return;
    this.http.get<{ visualstudio: boolean; webstorm: boolean }>('/api/editors').subscribe({
      next: (f) => this.found.set(f),
      error: () => this.found.set({ visualstudio: false, webstorm: false }),
    });
  }

  private launch(editor: EditorId, file: string, line?: number) {
    if (EDITORS.find((e) => e.id === editor)?.via === 'link') return openInEditor(editor, file, line);
    const id = this.agent.currentWorkspaceId();
    if (!id) return;
    this.http.post(`/api/workspaces/${id}/open`, { editor, file, line }).subscribe({
      error: (err) => this.say(`Couldn't open it in ${editorName(editor)}: ${err?.error?.error ?? err?.message ?? 'unknown error'}`),
    });
  }

  private say(text: string) {
    clearTimeout(this.messageTimer);
    this.message.set(text);
    this.messageTimer = setTimeout(() => this.message.set(''), 7000);
  }

  /** The repo a file belongs to (the longest matching folder, so nested repos work). */
  private rootOf(file: string): RootStatus | undefined {
    const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const f = norm(file);
    return this.agent.roots()
      .filter((r) => f.startsWith(norm(r.path) + '/'))
      .sort((a, b) => b.path.length - a.path.length)[0];
  }
}
