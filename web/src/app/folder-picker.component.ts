import { IconComponent } from './icon.component';
import { Component, EventEmitter, Input, OnInit, Output, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgentService, FolderListing } from './agent.service';
import { LoadingComponent } from './loading.component';

/** Browses folders on this computer (via the local server) and returns the one the user picks. */
@Component({
  selector: 'app-folder-picker',
  standalone: true,
  imports: [FormsModule, IconComponent, LoadingComponent],
  template: `
    <div class="backdrop" (click)="cancel.emit()">
      <div class="dialog" (click)="$event.stopPropagation()">
        <h3>Choose a folder</h3>
        <form class="pathbar" (ngSubmit)="load(typed)">
          <button type="button" (click)="up()" [disabled]="listing()?.parent === null">↑ Up</button>
          <input class="mono" name="p" [(ngModel)]="typed" placeholder="Type or paste a path, then Enter" />
        </form>
        @if (error()) { <div class="error">{{ error() }}</div> }
        <ul [class.dim]="!!loading()" [attr.aria-busy]="!!loading()">
          @if (loading(); as l) {
            <li class="loading-row"><app-loading [label]="'Opening ' + l.name" [since]="l.since" /></li>
          }
          @if (!listing() && loading()) {
            <!-- first load: nothing to show yet -->
          } @else {
          @for (f of listing()?.folders ?? []; track f.path) {
            <li (click)="load(f.path)" (dblclick)="choose(f.path)">
              <span class="icon"><app-icon [name]="f.isGitRepo ? 'git-branch' : 'folder'" /></span>{{ f.name }}
              @if (f.isGitRepo) { <span class="git">git repo</span> }
            </li>
          } @empty { @if (!loading()) { <li class="muted">No sub-folders</li> } }
          }
        </ul>
        <div class="actions">
          <span class="muted">
            @if (listing()?.path) { @if (listing()?.isGitRepo) { <app-icon name="git-branch" /> git repo · } {{ listing()?.path }} }
          </span>
          <button type="button" (click)="cancel.emit()">Cancel</button>
          <button type="button" class="primary" [disabled]="!listing()?.path" (click)="choose(listing()!.path!)">Use this folder</button>
        </div>
      </div>
    </div>
  `,
  styles: [`
    .backdrop { position: fixed; inset: 0; background: #0009; display: grid; place-items: center; z-index: 20; }
    .dialog { width: min(720px, 92vw); max-height: 80vh; display: flex; flex-direction: column; gap: 10px; padding: 16px;
      background: var(--panel); border: 1px solid var(--border); border-radius: 10px; }
    h3 { margin: 0; font-size: 15px; }
    .pathbar { display: flex; gap: 8px; }
    input { flex: 1; font: inherit; color: var(--text); background: var(--panel-2); border: 1px solid var(--border); border-radius: 6px; padding: 4px 8px; }
    ul { list-style: none; margin: 0; padding: 4px; overflow: auto; flex: 1; min-height: 240px; border: 1px solid var(--border); border-radius: 6px; background: var(--bg); }
    li { padding: 4px 8px; border-radius: 4px; cursor: pointer; display: flex; gap: 8px; align-items: center; }
    li:hover { background: var(--panel-2); }
    ul.dim li:not(.loading-row) { animation: fp-dim .2s ease .2s both; }
    .loading-row { cursor: default; position: sticky; top: 0; background: var(--bg); animation: fp-in .15s ease .2s both; }
    @keyframes fp-in { from { opacity: 0; } to { opacity: 1; } }
    @keyframes fp-dim { to { opacity: .45; } }
    .loading-row:hover { background: var(--bg); }
    .icon { width: 18px; text-align: center; color: var(--green); }
    .git { margin-left: auto; font-size: 11px; color: var(--green); border: 1px solid var(--border); border-radius: 4px; padding: 0 5px; }
    .actions { display: flex; gap: 8px; align-items: center; }
    .actions .muted { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; }
    .primary { border-color: var(--accent); color: var(--accent); }
    .error { color: var(--red); }
    .muted { color: var(--muted); }
  `],
})
export class FolderPickerComponent implements OnInit {
  private agent = inject(AgentService);
  @Input() start = '';
  @Output() picked = new EventEmitter<string>();
  @Output() cancel = new EventEmitter<void>();

  listing = signal<FolderListing | null>(null);
  error = signal('');
  /** While a folder is being listed (network drives and big folders can be slow); the last click wins. */
  loading = signal<{ name: string; since: number } | null>(null);
  private ask = 0;
  typed = '';

  ngOnInit() { this.load(this.start || undefined); }

  load(path?: string) {
    this.error.set('');
    const mine = ++this.ask;
    const name = path ? path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path : 'your folders';
    this.loading.set({ name, since: Date.now() });
    this.agent.folders(path || undefined).subscribe({
      next: (l) => { if (mine !== this.ask) return; this.loading.set(null); this.listing.set(l); this.typed = l.path ?? ''; },
      error: (e) => { if (mine !== this.ask) return; this.loading.set(null); this.error.set(e?.error?.error ?? 'Cannot open that folder'); },
    });
  }

  up() {
    const p = this.listing()?.parent;
    if (p !== null && p !== undefined) this.load(p);
  }

  choose(path: string) { this.picked.emit(path); }
}
