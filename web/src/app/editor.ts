/**
 * "Open in editor". Two ways in:
 *  - link: editors like VS Code register a link type (vscode://file/<path>:<line>) with the system, so the page
 *    opens them directly, at the line, in the window you already have open. Nothing on the server.
 *  - server: Visual Studio and WebStorm have no such link, so RinAgent's server starts them (see server/src/editors.ts).
 */
export type EditorId = 'vscode' | 'vscode-insiders' | 'cursor' | 'windsurf' | 'visualstudio' | 'webstorm';
/** The "Open files in" setting: one editor, ask each time (remembering per repo if you tick the box), or off. */
export type EditorSetting = EditorId | 'ask' | 'off';

export const EDITORS: { id: EditorId; name: string; via: 'link' | 'server'; note?: string }[] = [
  { id: 'vscode', name: 'VS Code', via: 'link' },
  { id: 'visualstudio', name: 'Visual Studio', via: 'server', note: 'uses the window with this solution open' },
  { id: 'webstorm', name: 'WebStorm', via: 'server' },
  { id: 'cursor', name: 'Cursor', via: 'link' },
  { id: 'windsurf', name: 'Windsurf', via: 'link' },
  { id: 'vscode-insiders', name: 'VS Code Insiders', via: 'link' },
];
export const EDITOR_SETTINGS: EditorSetting[] = ['ask', ...EDITORS.map((e) => e.id), 'off'];
export const editorName = (id: string) => EDITORS.find((e) => e.id === id)?.name ?? id;

/** Link that opens `file` (absolute path) at `line` in the chosen editor. */
export function editorUrl(editor: EditorId, file: string, line?: number): string | null {
  if (!file || EDITORS.find((e) => e.id === editor)?.via !== 'link') return null;
  let p = file.replace(/\\/g, '/');
  if (!p.startsWith('/')) p = '/' + p; // D:/x → /D:/x
  const encoded = encodeURI(p).replace(/#/g, '%23').replace(/\?/g, '%3F');
  return `${editor}://file${encoded}${line && line > 0 ? `:${line}` : ''}`;
}

/** Opens the link without leaving the page (the browser or the desktop app hands it to the editor). */
export function openInEditor(editor: EditorId, file: string, line?: number) {
  const url = editorUrl(editor, file, line);
  if (!url) return;
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/** Joins a repo folder and a path inside it (forward or back slashes, as the folder uses). */
export function joinPath(root: string, rel: string): string {
  const sep = root.includes('\\') ? '\\' : '/';
  return root.replace(/[\\/]+$/, '') + sep + rel.replace(/[\\/]/g, sep);
}

/** Line number of the first changed line in a unified diff (in the file as it is now), or undefined. */
export function firstChangedLine(patch: string | undefined): number | undefined {
  if (!patch) return undefined;
  let newNo = 0, inHunk = false;
  for (const raw of patch.split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (h) { newNo = +h[1]; inHunk = true; continue; }
    if (!inHunk) continue;
    if (raw.startsWith('+') || raw.startsWith('-')) return Math.max(1, newNo);
    if (raw.startsWith(' ')) newNo++;
  }
  return undefined;
}
