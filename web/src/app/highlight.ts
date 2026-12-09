import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import ini from 'highlight.js/lib/languages/ini';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import powershell from 'highlight.js/lib/languages/powershell';
import python from 'highlight.js/lib/languages/python';
import scss from 'highlight.js/lib/languages/scss';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

// Only the languages likely in an Angular + .NET codebase, to keep the bundle small.
const LANGS = { bash, csharp, css, dockerfile, ini, java, javascript, json, markdown, powershell, python, scss, sql, typescript, xml, yaml };
for (const [name, def] of Object.entries(LANGS)) hljs.registerLanguage(name, def);
hljs.registerAliases(['cs', 'c#', 'razor', 'cshtml'], { languageName: 'csharp' });
hljs.registerAliases(['ts', 'tsx'], { languageName: 'typescript' });
hljs.registerAliases(['js', 'jsx', 'mjs', 'cjs'], { languageName: 'javascript' });
hljs.registerAliases(['html', 'htm', 'xaml', 'csproj', 'svg', 'xml'], { languageName: 'xml' });
hljs.registerAliases(['ps1', 'pwsh', 'ps'], { languageName: 'powershell' });
hljs.registerAliases(['sh', 'shell', 'zsh', 'console'], { languageName: 'bash' });
hljs.registerAliases(['yml'], { languageName: 'yaml' });
hljs.registerAliases(['md'], { languageName: 'markdown' });
hljs.registerAliases(['toml', 'editorconfig', 'env'], { languageName: 'ini' });

const BY_EXT: Record<string, string> = {
  cs: 'csharp', csx: 'csharp', cshtml: 'xml', razor: 'xml',
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  html: 'xml', htm: 'xml', xml: 'xml', csproj: 'xml', sln: 'ini', props: 'xml', targets: 'xml', config: 'xml', svg: 'xml', xaml: 'xml', resx: 'xml',
  css: 'css', scss: 'scss', less: 'scss',
  json: 'json', jsonc: 'json', yml: 'yaml', yaml: 'yaml', md: 'markdown',
  sql: 'sql', ps1: 'powershell', psm1: 'powershell', sh: 'bash', bash: 'bash',
  py: 'python', java: 'java', ini: 'ini', toml: 'ini', env: 'ini', editorconfig: 'ini',
};

/** Picks a language from a file path, e.g. "be:Controllers/MemberController.cs" → csharp. */
export function languageForPath(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const name = path.split(/[\\/:]/).pop()!.toLowerCase();
  if (name === 'dockerfile') return 'dockerfile';
  const ext = name.includes('.') ? name.split('.').pop()! : '';
  return BY_EXT[ext];
}

function escape(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Highlights a code block. Unknown or missing language: guesses for short snippets, else plain escaped text. */
export function highlightCode(code: string, lang?: string): string {
  try {
    if (lang && hljs.getLanguage(lang)) return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    if (!lang && code.length < 20_000) return hljs.highlightAuto(code, Object.keys(LANGS)).value;
  } catch { /* fall through */ }
  return escape(code);
}

/** Highlights one line of a diff (diffs are coloured line by line). */
export function highlightLine(line: string, lang?: string): string {
  if (!lang || !hljs.getLanguage(lang)) return escape(line);
  try {
    return hljs.highlight(line, { language: lang, ignoreIllegals: true }).value;
  } catch {
    return escape(line);
  }
}

/**
 * Highlights a whole block and returns it split into lines, closing and re-opening any span that crosses
 * a line break, so multi-line comments and strings stay coloured on every line.
 */
export function highlightLines(code: string, lang?: string): string[] {
  const html = lang && hljs.getLanguage(lang) ? highlightCode(code, lang) : escape(code);
  const lines: string[] = [];
  const open: string[] = [];
  let cur = '';
  for (const m of html.matchAll(/(<span[^>]*>)|(<\/span>)|(\n)|([^<\n]+)/g)) {
    if (m[1]) { open.push(m[1]); cur += m[1]; }
    else if (m[2]) { open.pop(); cur += m[2]; }
    else if (m[3]) { lines.push(cur + '</span>'.repeat(open.length)); cur = open.join(''); }
    else cur += m[4];
  }
  lines.push(cur);
  return lines;
}
