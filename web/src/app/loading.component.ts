import { Component, Input, OnDestroy, OnInit, computed, signal } from '@angular/core';

/**
 * A loading line: the text shimmers in the theme's accent, an optional real counter ("37 / 120") follows,
 * and after 2 seconds the time it's been going ("4s"), so a slow scan never looks frozen.
 * No made-up percentages: a counter shows only when there's a real one.
 */
@Component({
  selector: 'app-loading',
  standalone: true,
  template: `<span class="ld" role="status" aria-live="polite">
    <span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>
    <span class="txt">{{ label }}</span>
    @if (count) { <span class="count">{{ count }}</span> }
    @if (secs() >= 2) { <span class="secs">{{ secs() }}s</span> }
  </span>`,
  styles: [`
    .ld { display: inline-flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--muted); }
    .txt { background: linear-gradient(90deg, var(--muted) 0%, var(--muted) 35%, var(--accent) 50%, var(--muted) 65%, var(--muted) 100%);
      background-size: 300% 100%; -webkit-background-clip: text; background-clip: text; color: transparent;
      animation: ld-shimmer 2.2s linear infinite; }
    .count, .secs { font-variant-numeric: tabular-nums; }
    .count { color: var(--text); }
    .secs { opacity: .75; }
    .dots { display: inline-flex; gap: 3px; }
    .dots i { width: 4px; height: 4px; border-radius: 50%; background: var(--accent); animation: ld-hop 1.1s ease-in-out infinite; }
    .dots i:nth-child(2) { animation-delay: .15s; } .dots i:nth-child(3) { animation-delay: .3s; }
    @keyframes ld-shimmer { from { background-position: 100% 0; } to { background-position: 0 0; } }
    @keyframes ld-hop { 0%, 60%, 100% { transform: none; opacity: .45; } 30% { transform: translateY(-3px); opacity: 1; } }
  `],
})
export class LoadingComponent implements OnInit, OnDestroy {
  @Input() label = 'Loading';
  /** A real count, e.g. "37 / 120" ('' = none). */
  @Input() count = '';
  /** When it started (ms); defaults to when this line appeared. */
  @Input() since = 0;
  private now = signal(Date.now());
  private started = 0;
  private timer?: ReturnType<typeof setInterval>;
  secs = computed(() => Math.max(0, Math.floor((this.now() - this.started) / 1000)));
  ngOnInit() {
    this.started = this.since || Date.now();
    this.timer = setInterval(() => this.now.set(Date.now()), 1000);
  }
  ngOnDestroy() { clearInterval(this.timer); }
}

/** Placeholder rows that shimmer where a list is about to appear. */
@Component({
  selector: 'app-skeleton',
  standalone: true,
  template: `@for (w of widths; track $index) {
    <div class="sk-row" aria-hidden="true"><span class="sk sk-a"></span><span class="sk" [style.width.%]="w"></span><span class="sk sk-b"></span></div>
  }`,
  styles: [`
    .sk-row { display: flex; align-items: center; gap: 10px; padding: 8px 4px; border-bottom: 1px solid var(--border); }
    .sk { height: 9px; border-radius: 5px; background: linear-gradient(90deg, var(--panel-2) 0%, color-mix(in srgb, var(--accent) 16%, var(--panel-2)) 50%, var(--panel-2) 100%);
      background-size: 300% 100%; animation: sk-shine 1.6s ease-in-out infinite; }
    .sk-a { width: 52px; flex: none; } .sk-b { width: 64px; flex: none; margin-left: auto; }
    @keyframes sk-shine { from { background-position: 100% 0; } to { background-position: 0 0; } }
  `],
})
export class SkeletonComponent {
  /** How many rows. */
  @Input() set rows(n: number) { this.widths = Array.from({ length: n }, (_, i) => [62, 44, 70, 38, 56, 48][i % 6]); }
  widths: number[] = [62, 44, 70, 38];
}
