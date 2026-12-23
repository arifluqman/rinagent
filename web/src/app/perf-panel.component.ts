import { Component, EventEmitter, OnInit, Output, inject, signal } from '@angular/core';
import { DrawerComponent } from './panels.component';
import { MarkdownPipe } from './markdown.pipe';
import { AgentService } from './agent.service';
import { LoadingComponent } from './loading.component';
import { IconComponent } from './icon.component';

/**
 * The performance log as a report: where the time went in recent replies (Claude's own time, as in the console,
 * against RinAgent's), slow requests, page timings. Copy it or save it to send; timings and counts only.
 */
@Component({
  selector: 'app-perf-panel',
  standalone: true,
  imports: [DrawerComponent, MarkdownPipe, LoadingComponent, IconComponent],
  template: `
    <app-drawer title="Performance" (closed)="closed.emit()">
      <div class="bar">
        <div class="seg" role="radiogroup" aria-label="Period">
          @for (h of periods; track h.h) {
            <button role="radio" [attr.aria-checked]="hours() === h.h" [class.on]="hours() === h.h" (click)="hours.set(h.h); load()">{{ h.label }}</button>
          }
        </div>
        <span class="spacer"></span>
        <button (click)="copy()" [disabled]="!text()"><app-icon name="file-text" /> {{ copied() ? 'Copied' : 'Copy report' }}</button>
        <button (click)="save()" [disabled]="!text()"><app-icon name="file" /> Save as file</button>
        <button (click)="load()"><app-icon name="refresh-cw" /> Refresh</button>
      </div>
      <p class="intro">Claude's own time is the same as in the Claude Code console; the report shows what RinAgent adds
        around it. It holds timings and counts only (no prompts, code or file paths), so it's safe to paste into a chat.
        It's also kept in <code>logs/perf.jsonl</code> next to <code>workspaces.json</code>.</p>
      <div class="compare">
        @if (comparing(); as c) {
          <app-loading label="Running the same tiny prompt in the console, then RinAgent's way" [since]="c" />
        } @else {
          <button (click)="compare()" [disabled]="!agent.active()"><app-icon name="git-compare" /> Side-by-side check</button>
          <span class="muted">Runs one tiny prompt ("Reply with only the word OK", Haiku) with your Claude Code console and with
            RinAgent's way, in this workspace's main folder, and compares start-up and response times. About 20–40 s; costs
            well under a cent.</span>
        }
        @if (compareError()) { <span class="err">{{ compareError() }}</span> }
      </div>
      @if (text(); as t) {
        <div class="md report" [innerHTML]="t | markdown: 'doc'"></div>
        <div class="foot"><button class="danger" (click)="clear()">Clear the log</button></div>
      } @else {
        <app-loading label="Loading the report" />
      }
    </app-drawer>
  `,
  styles: [`
    .bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
    .spacer { flex: 1; }
    .bar button { display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; }
    .seg { display: inline-flex; border: 1px solid var(--border); border-radius: 7px; overflow: hidden; }
    .seg button { border: none; border-radius: 0; padding: 3px 10px; background: none; color: var(--muted); }
    .seg button + button { border-left: 1px solid var(--border); }
    .seg button.on { background: color-mix(in srgb, var(--accent) 18%, transparent); color: var(--text); }
    .intro { font-size: 12.5px; color: var(--muted); margin: 0 0 10px; max-width: 760px; line-height: 1.5; }
    .compare { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; padding: 10px 12px; border: 1px solid var(--border); border-radius: 8px; margin-bottom: 14px; max-width: 820px; }
    .compare button { display: inline-flex; align-items: center; gap: 5px; flex: none; }
    .compare .muted { font-size: 12px; color: var(--muted); flex: 1; min-width: 260px; line-height: 1.45; }
    .err { color: var(--red); font-size: 12.5px; }
    .report { max-width: 1000px; font-size: 13px; }
    .report :is(table) { font-size: 12.5px; }
    .foot { margin-top: 16px; }
  `],
})
export class PerfPanelComponent implements OnInit {
  agent = inject(AgentService);
  @Output() closed = new EventEmitter<void>();
  periods = [{ h: 1, label: 'Last hour' }, { h: 24, label: '24 hours' }, { h: 168, label: '7 days' }];
  hours = signal(24);
  text = signal('');
  copied = signal(false);
  comparing = signal(0);
  compareError = signal('');

  ngOnInit() { this.load(); }

  load() {
    this.text.set('');
    fetch(`/api/perf/report?hours=${this.hours()}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((t) => this.text.set(t), (e) => this.text.set(`Couldn't load the report: ${e.message}`));
  }
  async copy() {
    try { await navigator.clipboard.writeText(this.text()); this.copied.set(true); setTimeout(() => this.copied.set(false), 2000); } catch { /* ignore */ }
  }
  save() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([this.text()], { type: 'text/markdown' }));
    a.download = `rinagent-performance-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.md`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  async compare() {
    const id = this.agent.currentWorkspaceId();
    if (!id) return;
    this.compareError.set('');
    this.comparing.set(Date.now());
    try {
      const r = await fetch('/api/perf/compare', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ workspaceId: id }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error ?? `HTTP ${r.status}`);
    } catch (e) { this.compareError.set(`The check didn't finish: ${e instanceof Error ? e.message : String(e)}`); }
    this.comparing.set(0);
    this.load();
  }
  async clear() {
    if (!confirm('Clear the performance log? (The file logs/perf.jsonl is kept.)')) return;
    await fetch('/api/perf', { method: 'DELETE' }).catch(() => {});
    this.load();
  }
}
