import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { AgentService, CommitDetail, CommitLog, CommitRow, RepoLogInfo } from './agent.service';
import { DiffViewComponent } from './diff-view.component';
import { firstChangedLine, joinPath } from './editor';
import { OpenerService } from './opener.service';
import { ThemeService } from './theme.service';

/** "3m ago", "5h ago", "4d ago", then the date. */
export function when(seconds: number, now = Date.now()) {
  const s = Math.max(0, Math.round(now / 1000 - seconds));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  if (s < 7 * 86400) return `${Math.floor(s / 86400)}d ago`;
  const d = new Date(seconds * 1000);
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) });
}

/** The Changes panel's Commits view: recent commits of every repo's current branch, newest first. */
@Component({
  selector: 'app-commit-log',
  standalone: true,
  imports: [DiffViewComponent],
  template: `
    <div class="repos">
      @for (r of repos(); track r.alias) {
        <span class="repo">
          <b [style.color]="agent.aliasColors()[r.alias]">{{ r.label }}</b>
          @if (r.error) { <span class="err">{{ r.error }}</span> }
          @else if (r.branch) {
            <span class="mono">⎇ {{ r.branch }}</span>
            @if (!r.upstream) { <span class="muted" title="git push -u creates it">· not on the remote yet</span> }
            @else if (unpushed()[r.alias]) { <span class="muted">· {{ unpushed()[r.alias] }}{{ more() ? '+' : '' }} not pushed to {{ r.upstream }}</span> }
            @else { <span class="muted">· up to date with {{ r.upstream }}</span> }
          } @else { <span class="muted">no commits yet</span> }
        </span>
      }
    </div>
    @if (error()) { <div class="err">{{ error() }}</div> }
    @for (c of commits(); track c.alias + c.sha) {
      @let key = c.alias + c.sha;
      <div class="commit" [class.open]="openKey() === key">
        <button class="row" (click)="toggle(c)" [attr.aria-expanded]="openKey() === key">
          <span class="dot" [style.background]="agent.aliasColors()[c.alias]" [title]="label(c.alias)"></span>
          <span class="sha mono">{{ c.short }}</span>
          <span class="subject">{{ c.subject }}</span>
          @for (ref of c.refs; track ref) { <span class="ref mono">{{ ref }}</span> }
          @if (c.claude) { <span class="claude" title="Made while Claude was running a reply">✻</span> }
          @if (c.pushed === false) { <span class="np" title="Only on this computer so far">not pushed</span> }
          @if (c.merge) { <span class="muted">merge</span> }
          <span class="meta">{{ c.author }} · {{ when(c.time) }}</span>
        </button>
        @if (openKey() === key) {
          <div class="detail">
            @if (!detail()) { <div class="muted">Loading…</div> }
            @else {
              @if (bodyText(); as b) { <pre class="body">{{ b }}</pre> }
              @if (detail()!.parents > 1) { <div class="muted">A merge: showing what it brought into {{ c.refs[0] || 'the branch' }}.</div> }
              @if (detail()!.trimmed) { <div class="muted">Some files are too large to show here; open them in your editor.</div> }
              @for (f of detail()!.files; track f.path) {
                <div class="file">
                  <div class="head" (click)="toggleFile(f.path)">
                    <span class="caret">{{ openFiles().has(f.path) ? '▾' : '▸' }}</span>
                    <span class="status" [attr.data-s]="f.status">{{ f.status }}</span>
                    <span class="path mono" [title]="f.oldPath ? f.oldPath + ' → ' + f.path : f.path">{{ f.path }}</span>
                    <span class="add">+{{ f.added }}</span><span class="del">−{{ f.removed }}</span>
                    @if (theme.editor() !== 'off' && f.status !== 'deleted') {
                      <button class="open" (click)="$event.stopPropagation(); openFile(c.alias, f.path, f.patch)"
                        title="Open the file as it is now, in your editor">Open</button>
                    }
                  </div>
                  @if (openFiles().has(f.path)) {
                    <app-diff-view [patch]="f.patch" [path]="f.path" [openPath]="f.status === 'deleted' ? undefined : abs(c.alias, f.path)" />
                  }
                </div>
              } @empty { <div class="muted">No file changes.</div> }
            }
          </div>
        }
      </div>
    } @empty {
      @if (!loading() && !error()) { <div class="muted">No commits yet.</div> }
    }
    @if (loading()) { <div class="muted">Loading…</div> }
    @else if (more()) { <button class="more" (click)="load(true)">Show older commits</button> }
  `,
  styles: [`
    .repos { display: flex; flex-wrap: wrap; gap: 6px 18px; margin-bottom: 12px; font-size: 13px; }
    .repo { display: flex; gap: 6px; align-items: baseline; flex-wrap: wrap; }
    .commit { border-bottom: 1px solid var(--border); }
    .row { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; border: none; border-radius: 0;
      background: transparent; padding: 7px 4px; font-size: 13px; }
    .row:hover, .commit.open .row { background: var(--panel-2); }
    .dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
    .sha { color: var(--muted); font-size: 12px; flex: none; }
    .subject { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text); }
    .ref { font-size: 11px; padding: 0 6px; border-radius: 9px; border: 1px solid var(--border); color: var(--accent); white-space: nowrap; }
    .claude { color: var(--accent); }
    .np { font-size: 11px; padding: 0 6px; border-radius: 9px; color: var(--yellow); border: 1px solid color-mix(in srgb, var(--yellow) 45%, var(--border)); white-space: nowrap; }
    .meta { color: var(--muted); font-size: 12px; white-space: nowrap; flex: none; }
    .detail { padding: 6px 4px 12px 20px; }
    .body { white-space: pre-wrap; font-size: 12.5px; color: var(--text); margin: 0 0 10px; font-family: inherit; }
    .file { border: 1px solid var(--border); border-radius: 6px; margin-bottom: 6px; overflow: hidden; }
    .head { display: flex; gap: 8px; align-items: center; padding: 5px 10px; cursor: pointer; background: var(--panel-2); }
    .caret { width: 12px; color: var(--muted); }
    .path { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .status { font-size: 11px; padding: 0 6px; border-radius: 4px; border: 1px solid var(--border); color: var(--yellow); }
    .status[data-s="added"] { color: var(--green); } .status[data-s="deleted"] { color: var(--red); }
    .add { color: var(--green); } .del { color: var(--red); }
    .open { padding: 0 8px; font-size: 12px; }
    .more { margin-top: 12px; }
    .muted { color: var(--muted); font-size: 12px; }
    .err { color: var(--red); white-space: pre-wrap; font-size: 12.5px; }
  `],
})
export class CommitLogComponent implements OnInit {
  agent = inject(AgentService);
  theme = inject(ThemeService);
  private opener = inject(OpenerService);
  when = when;

  commits = signal<CommitRow[]>([]);
  repos = signal<RepoLogInfo[]>([]);
  more = signal(false);
  loading = signal(false);
  error = signal('');
  private skip: Record<string, number> = {};
  /** Commits not pushed yet, per repo (among those loaded). */
  unpushed = computed(() => {
    const n: Record<string, number> = {};
    for (const c of this.commits()) if (c.pushed === false) n[c.alias] = (n[c.alias] ?? 0) + 1;
    return n;
  });

  openKey = signal('');
  detail = signal<CommitDetail | null>(null);
  openFiles = signal(new Set<string>());

  ngOnInit() { this.load(); }

  /** First page (or, with `older`, the next one). */
  load(older = false) {
    this.loading.set(true);
    this.error.set('');
    this.agent.commitLog(older ? this.skip : {}).subscribe({
      next: (log: CommitLog) => {
        this.skip = log.skip;
        this.repos.set(log.repos);
        this.commits.set(older ? [...this.commits(), ...log.commits] : log.commits);
        this.more.set(log.more);
        this.loading.set(false);
      },
      error: (e) => { this.error.set(e?.error?.error ?? 'Could not read the commits.'); this.loading.set(false); },
    });
  }
  reload() { this.openKey.set(''); this.load(); }

  toggle(c: CommitRow) {
    const key = c.alias + c.sha;
    if (this.openKey() === key) { this.openKey.set(''); return; }
    this.openKey.set(key);
    this.detail.set(null);
    this.agent.commitDetail(c.alias, c.sha).subscribe({
      next: (d) => {
        if (this.openKey() !== key) return;
        this.detail.set(d);
        this.openFiles.set(new Set(d.files.length <= 5 ? d.files.map((f) => f.path) : []));
      },
      error: (e) => { if (this.openKey() === key) this.detail.set({ sha: c.sha, body: e?.error?.error ?? 'Could not read this commit.', parents: 1, files: [], trimmed: false }); },
    });
  }
  toggleFile(p: string) {
    const s = new Set(this.openFiles());
    s.has(p) ? s.delete(p) : s.add(p);
    this.openFiles.set(s);
  }
  /** The message beyond its first line (the subject is already on the row). */
  bodyText = computed(() => {
    const d = this.detail();
    if (!d) return '';
    const lines = d.body.split('\n');
    return lines.slice(1).join('\n').trim();
  });

  label(alias: string) { return this.repos().find((r) => r.alias === alias)?.label ?? alias; }
  private rootPath(alias: string) { return this.agent.roots().find((r) => r.alias === alias)?.path ?? ''; }
  abs(alias: string, rel: string) { return joinPath(this.rootPath(alias), rel); }
  openFile(alias: string, rel: string, patch: string) { this.opener.open(this.abs(alias, rel), firstChangedLine(patch)); }
}
