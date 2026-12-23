import { ChangeDetectorRef, Component, EventEmitter, Input, OnInit, Output, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgentService, WorkspaceConfig, WorkspaceRoot } from './agent.service';
import { IconComponent } from './icon.component';
import { FolderPickerComponent } from './folder-picker.component';
import { ThemeService } from './theme.service';
import { COLOR_EMOJI, COLOR_HEX, COLOR_NAMES, rootColor } from './colors';
import { desktop } from './desktop';
import { LoadingComponent } from './loading.component';

/** Create or edit a workspace: name + the folders Claude may work in (e.g. frontend and backend). */
@Component({
  selector: 'app-workspace-editor',
  standalone: true,
  imports: [FormsModule, FolderPickerComponent, IconComponent, LoadingComponent],
  template: `
    <div class="backdrop">
      <div class="dialog">
        <h3>{{ workspaceId ? 'Edit workspace' : 'New workspace' }}</h3>
        @if (loadingWs()) {
          <div class="ws-loading"><app-loading label="Loading the workspace" /></div>
        } @else {

        <label class="row">Name <input [(ngModel)]="model.name" placeholder="e.g. Billing Portal" /></label>

        <div class="row">
          <span>Colour</span>
          <div class="swatches" role="radiogroup" aria-label="Workspace colour">
            <button type="button" class="sw none" role="radio" [attr.aria-checked]="!model.color" [class.on]="!model.color"
              (click)="model.color = undefined" title="No colour">∅</button>
            @for (c of colorNames; track c) {
              <button type="button" class="sw" role="radio" [attr.aria-checked]="model.color === c" [class.on]="model.color === c"
                [style.background]="hex[c]" (click)="model.color = c" [title]="c"></button>
            }
          </div>
          <span class="hint">Shown as a stripe across the top, so you always know which {{ model.task ? 'task' : 'workspace' }} you're typing into.</span>
        </div>

        <label class="row">Theme
          <select [(ngModel)]="model.theme" aria-label="Theme for this workspace">
            <option [ngValue]="undefined">Default (the theme menu's choice)</option>
            @for (th of themes(); track th.id) { <option [ngValue]="th.id">{{ th.emoji }} {{ th.name }}</option> }
          </select>
          <span class="hint">This {{ model.task ? 'task' : 'workspace' }} always looks like this, and Claude talks like this member here when Claude's voice is on.</span>
        </label>

        <label class="row check">Code map
          <span class="cm"><input type="checkbox" [(ngModel)]="model.codeMap" aria-label="Use a code map" />
            Let Claude look things up in a map of this {{ model.task ? 'task' : 'workspace' }}'s code (optional, made with graphify)</span>
          <span class="hint">After saving, click <b>Map</b> under the tabs to install graphify (if needed) and build the map. It's built offline and kept outside your repos.</span>
        </label>

        <div class="roots">
          <div class="head"><span>Starts in</span><span>Label</span><span>Alias (&#64;)</span><span>Chip colour</span><span>Folder</span><span></span></div>
          @for (r of model.roots; track $index; let i = $index) {
            <div class="root">
              <input type="radio" name="primary" [value]="r.alias" [(ngModel)]="model.primary" title="Claude starts in this folder" />
              <input [(ngModel)]="r.label" placeholder="Frontend" />
              <input class="alias mono" [(ngModel)]="r.alias" (ngModelChange)="syncPrimary(i, $event)" placeholder="fe"
                [style.color]="chipColor(r, i)" />
              <select [(ngModel)]="r.color" [style.color]="chipColor(r, i)" title="Colour of this folder's chip and @ label">
                <option [ngValue]="undefined">Auto</option>
                @for (c of colorNames; track c) { <option [ngValue]="c">{{ emoji[c] }} {{ c }}</option> }
              </select>
              <div class="path">
                <input class="mono" [(ngModel)]="r.path" placeholder="D:\\src\\my-app" />
                <button type="button" (click)="browse(i)">Browse…</button>
              </div>
              <button type="button" class="x" (click)="remove(i)" [disabled]="model.roots.length === 1" title="Remove" aria-label="Remove this folder"><app-icon name="x" /></button>
            </div>
          }
          <button type="button" (click)="add()">+ Add folder</button>
        </div>

        <label class="row">Approvals
          <select [(ngModel)]="model.permissionMode">
            <option value="default">Ask before edits and commands</option>
            <option value="acceptEdits">Auto-approve file edits, ask for commands</option>
            <option value="plan">Plan only (no changes)</option>
            <option value="auto">Auto: Claude decides, asks you when unsure</option>
          </select>
        </label>

        @if (model.task) {
          <div class="task">
            <div>Task workspace on branch <span class="branch mono">{{ model.task.branch }}</span>. Its folders are git worktrees.</div>
            <label><input type="checkbox" [(ngModel)]="removeWorktrees" /> When deleting, also remove the worktree folders (the branches and their commits are kept)</label>
          </div>
        }

        @if (error()) { <div class="error">{{ error() }}</div> }
        }

        <div class="actions">
          @if (deleting(); as d) {
            <app-loading [label]="d.label" [since]="d.since" />
          } @else {
            @if (model.id) { <button type="button" class="danger" (click)="remove_ws()" [disabled]="saving()">{{ model.task ? 'Finish task' : 'Delete' }}</button> }
            @if (dirty()) { <button type="button" class="danger" (click)="remove_ws(true)">Remove anyway (discard changes)</button> }
          }
          <span class="spacer"></span>
          @if (canCancel) { <button type="button" (click)="closed.emit(null)" [disabled]="!!deleting()">Cancel</button> }
          <button type="button" class="primary" (click)="save()" [disabled]="saving() || !!deleting() || loadingWs()">{{ saving() ? 'Saving…' : 'Save' }}</button>
        </div>
      </div>
    </div>

    @if (browsing() !== null) {
      <app-folder-picker [start]="model.roots[browsing()!].path"
        (picked)="picked($event)" (cancel)="browsing.set(null)" />
    }
  `,
  styles: [`
    .ws-loading { padding: 28px 4px; }
    .backdrop { position: fixed; inset: 0; background: #0009; display: grid; place-items: center; z-index: 10; }
    .dialog { width: min(940px, 96vw); display: flex; flex-direction: column; gap: 14px; padding: 18px;
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px; }
    h3 { margin: 0; font-size: 15px; }
    input:not([type=radio]), select { font: inherit; color: var(--text); background: var(--panel-2); border: 1px solid var(--border); border-radius: 6px; padding: 4px 8px; min-width: 0; }
    .row { display: flex; gap: 10px; align-items: center; }
    .row input, .row select { flex: 1; }
    .roots { display: flex; flex-direction: column; gap: 6px; align-items: stretch; }
    .roots > button { align-self: flex-start; }
    .head, .root { display: grid; grid-template-columns: 64px 130px 80px 110px 1fr 32px; gap: 8px; align-items: center; }
    .root select { min-width: 0; text-transform: capitalize; }
    .swatches { display: flex; gap: 6px; }
    .sw { width: 22px; height: 22px; padding: 0; border-radius: 50%; border: 2px solid transparent; outline: 1px solid var(--border); }
    .sw.on { border-color: var(--bg); outline: 2px solid var(--heading); }
    .sw.none { background: var(--panel-2); color: var(--muted); font-size: 12px; line-height: 1; }
    .cm { display: inline-flex; align-items: center; gap: 8px; }
  .cm input { accent-color: var(--accent); }
  .hint { color: var(--muted); font-size: 12px; flex: 1; }
    .head { color: var(--muted); font-size: 12px; }
    .root input[type=radio] { justify-self: center; accent-color: var(--accent); }
    .path { display: flex; gap: 6px; }
    .path input { flex: 1; }
    .actions { display: flex; gap: 8px; }
    .spacer { flex: 1; }
    .primary { border-color: var(--accent); color: var(--accent); }
    .danger:hover { border-color: var(--red); color: var(--red); }
    .error { color: var(--red); white-space: pre-wrap; }
    .task { display: flex; flex-direction: column; gap: 6px; padding: 10px; border: 1px solid var(--border); border-radius: 6px; color: var(--muted); }
    .task label { display: flex; gap: 8px; align-items: center; color: var(--text); }
    .branch { color: var(--green); }
  `],
})
export class WorkspaceEditorComponent implements OnInit {
  private agent = inject(AgentService);
  private cdr = inject(ChangeDetectorRef);
  @Input() workspaceId?: string;
  @Input() canCancel = true;
  /** Emits the saved workspace id, '' when deleted, or null when cancelled. */
  @Output() closed = new EventEmitter<string | null>();

  model: WorkspaceConfig = {
    name: '',
    roots: [
      { label: 'Frontend', alias: 'fe', path: '' },
      { label: 'Backend', alias: 'be', path: '' },
    ],
    primary: 'fe',
    permissionMode: 'default',
  };
  browsing = signal<number | null>(null);
  error = signal('');
  saving = signal(false);
  dirty = signal(false);
  /** Editing: until the saved workspace has loaded (the form would show the defaults). */
  loadingWs = signal(false);
  /** Deleting or finishing a task: what's happening, with a timer (removing worktree folders can take a while). */
  deleting = signal<{ label: string; since: number } | null>(null);
  removeWorktrees = true;
  colorNames = COLOR_NAMES;
  hex = COLOR_HEX;
  emoji = COLOR_EMOJI;
  chipColor = rootColor;
  themes = inject(ThemeService).all;

  ngOnInit() {
    if (this.workspaceId) {
      this.loadingWs.set(true);
      this.agent.getWorkspace(this.workspaceId).subscribe({
        next: (ws) => {
          this.model = { ...ws, roots: ws.roots.map((r) => ({ ...r })), permissionMode: ws.permissionMode ?? 'default' };
          this.loadingWs.set(false);
          this.cdr.markForCheck();
        },
        error: (e) => { this.loadingWs.set(false); this.error.set(e?.error?.error ?? 'Could not load the workspace.'); },
      });
    }
  }

  add() {
    const n = this.model.roots.length + 1;
    this.model.roots.push({ label: `Folder ${n}`, alias: `f${n}`, path: '' });
  }

  remove(i: number) {
    const [gone] = this.model.roots.splice(i, 1);
    if (gone.alias === this.model.primary) this.model.primary = this.model.roots[0].alias;
  }

  /** Keep the "starts in" choice when its alias is renamed. */
  syncPrimary(i: number, alias: string) {
    const others = this.model.roots.filter((_, j) => j !== i).map((r) => r.alias);
    if (!others.includes(this.model.primary)) this.model.primary = alias;
  }

  /** Desktop app: Windows' folder dialog. Browser: RinAgent's own folder browser. */
  async browse(i: number) {
    if (desktop) {
      const path = await desktop.pickFolder(this.model.roots[i].path || undefined);
      if (path) { this.browsing.set(i); this.picked(path); }
      this.cdr.markForCheck();
    } else {
      this.browsing.set(i);
    }
  }

  picked(path: string) {
    const r: WorkspaceRoot = this.model.roots[this.browsing()!];
    r.path = path;
    // Suggest a label from the folder name if the user hasn't typed one.
    if (!r.label || /^Folder \d+$/.test(r.label)) r.label = path.split(/[\\/]/).filter(Boolean).pop() ?? r.label;
    if (!this.model.name) this.model.name = path.split(/[\\/]/).filter(Boolean).pop() ?? '';
    this.browsing.set(null);
  }

  save() {
    this.error.set('');
    this.saving.set(true);
    this.agent.saveWorkspace(this.model).subscribe({
      next: (ws) => this.closed.emit(ws.id!),
      error: (e) => { this.error.set(e?.error?.error ?? 'Save failed'); this.saving.set(false); },
    });
  }

  remove_ws(force = false) {
    if (!this.model.id) return;
    const removing = !!this.model.task && this.removeWorktrees;
    const msg = force
      ? 'Remove the worktrees and DISCARD their uncommitted changes?'
      : removing
        ? `Finish task "${this.model.task!.name}"? The worktree folders are removed; branch ${this.model.task!.branch} is kept.`
        : `Delete workspace "${this.model.name}"? Your folders are not touched.`;
    if (!confirm(msg)) return;
    this.error.set('');
    const n = this.model.roots.length;
    this.deleting.set({
      label: removing ? `Removing the worktree folder${n === 1 ? '' : 's'} (${n} repo${n === 1 ? '' : 's'})` : 'Deleting the workspace',
      since: Date.now(),
    });
    this.agent.deleteWorkspace(this.model.id, { removeWorktrees: removing, force }).subscribe({
      next: () => { this.deleting.set(null); this.closed.emit(''); },
      error: (e) => {
        this.deleting.set(null);
        this.dirty.set(!!e?.error?.dirty);
        this.error.set((e?.error?.error ?? 'Delete failed') + (e?.error?.dirty ? '\nCommit or stash them first, or remove anyway.' : ''));
      },
    });
  }
}
