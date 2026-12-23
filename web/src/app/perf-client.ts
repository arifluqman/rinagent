/** Sends one of the page's own timings to the performance log (fire and forget; never gets in the way). */
export function reportTiming(kind: string, ms: number, detail?: string) {
  if (!(ms >= 0) || !isFinite(ms)) return;
  try {
    void fetch('/api/perf/client', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
      body: JSON.stringify({ kind, ms: Math.round(ms), ...(detail ? { detail } : {}) }),
    }).catch(() => {});
  } catch { /* ignore */ }
}
