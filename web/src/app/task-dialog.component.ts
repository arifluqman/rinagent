import { Component, EventEmitter, Input, Output, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgentService } from './agent.service';

/**
 * Starts a task: each repo gets its own git worktree (a separate folder) on a new branch,
 * so several tasks can run side by side without touching each other's files.
 */
@Component({
  selector: 'app-task-dialog',
  standalone: true,
  imports: [FormsModule],
  template: `
    <div class="backdrop" (click)="closed.emit(null)">
      <form class="dialog" (click)="$event.stopPropagation()" (ngSubmit)="create()">
        <h3>New task in {{ workspaceName }}</h3>
        <label class="row">Task <input name="n" [ngModel]="name()" (ngModelChange)="name.set($event)" placeholder="e.g. claims status column" autofocus /></label>
        <label class="row">Branch prefix
          <select name="p" [ngModel]="prefix()" (ngModelChange)="prefix.set($event)">
            <option value="feature/">feature/</option>
            <option value="bugfix/">bugfix/</option>
            <option value="hotfix/">hotfix/</option>
            <option value="">(none)</option>
          </select>
        </label>

        <div class="plan">
          <div class="muted">This will create branch <b class="branch mono">{{ branch() || '…' }}</b> in:</div>
          @for (r of agent.roots(); track r.alias) {
            <div>
              <b [style.color]="agent.aliasColors()[r.alias]">{{ r.label }}</b>
              @if (r.branch) {
                <span class="muted"> from </span><span class="branch mono">{{ r.branch }}</span>
                @if (r.dirty) { <span class="warn"> · {{ r.dirty }} uncommitted changes stay in the main folder</span> }
                <div class="path mono">{{ worktreeDir(r.path) }}</div>
              } @else {
                <span class="muted"> not a git repo, so it's shared as-is</span>
              }
            </div>
          }
        </div>

        @if (error()) { <div class="error">{{ error() }}</div> }
        <div class="actions">
          <span class="spacer"></span>
          <button type="button" (click)="closed.emit(null)">Cancel</button>
          <button type="submit" class="primary" [disabled]="!slug() || busy()">{{ busy() ? 'Creating…' : 'Create task' }}</button>
        </div>
      </form>
    </div>
  `,
  styles: [`
    .backdrop { position: fixed; inset: 0; background: #0009; display: grid; place-items: center; z-index: 10; }
    .dialog { width: min(680px, 94vw); display: flex; flex-direction: column; gap: 12px; padding: 18px;
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px; }
    h3 { margin: 0; font-size: 15px; }
    .row { display: flex; gap: 10px; align-items: center; }
    .row input, .row select { flex: 1; font: inherit; color: var(--text); background: var(--panel-2); border: 1px solid var(--border); border-radius: 6px; padding: 4px 8px; }
    .plan { display: flex; flex-direction: column; gap: 8px; padding: 10px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); }
    .path { color: var(--muted); font-size: 12px; padding-left: 12px; }
    .branch { color: var(--green); }
    .warn { color: var(--yellow); font-size: 12px; }
    .muted { color: var(--muted); }
    .error { color: var(--red); white-space: pre-wrap; }
    .actions { display: flex; gap: 8px; }
    .spacer { flex: 1; }
    .primary { border-color: var(--accent); color: var(--accent); }
  `],
})
export class TaskDialogComponent {
  agent = inject(AgentService);
  @Input({ required: true }) workspaceId!: string;
  @Input() workspaceName = '';
  /** Emits the new task workspace id, or null when cancelled. */
  @Output() closed = new EventEmitter<string | null>();

  name = signal('');
  prefix = signal('feature/');
  busy = signal(false);
  error = signal('');

  // Mirrors slugify() on the server so the preview matches what gets created.
  slug = computed(() =>
    this.name().toLowerCase().trim().replace(/[^a-z0-9/._-]+/g, '-').replace(/-+/g, '-').replace(/^[-/.]+|[-/.]+$/g, '').slice(0, 60));
  branch = computed(() => (this.slug() ? this.prefix() + this.slug() : ''));

  worktreeDir(repo: string) {
    const sep = repo.includes('\\') ? '\\' : '/';
    const parts = repo.split(/[\\/]/);
    const base = parts.pop();
    return [...parts, `${base}.worktrees`, (this.slug() || '…').replace(/\//g, '-')].join(sep);
  }

  create() {
    if (!this.slug()) return;
    this.busy.set(true);
    this.error.set('');
    this.agent.createTask(this.workspaceId, this.name(), this.prefix()).subscribe({
      next: (ws) => this.closed.emit(ws.id),
      error: (e) => { this.error.set(e?.error?.error ?? 'Could not create the task'); this.busy.set(false); },
    });
  }
}
