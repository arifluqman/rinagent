import { Pipe, PipeTransform } from '@angular/core';
import { Marked } from 'marked';
import { markedHighlight } from 'marked-highlight';
import { highlightCode } from './highlight';

/** GitHub-style heading slug: "3. Set up a workspace" → "3-set-up-a-workspace". */
export function slug(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s/g, '-');
}

// Chat replies keep single line breaks (Claude often writes line-per-item); documents use normal markdown rules.
// Code blocks get syntax colours (```ts, ```csharp …; unlabelled short blocks are auto-detected).
const highlighter = () => markedHighlight({ langPrefix: 'hljs language-', highlight: (code, lang) => highlightCode(code, lang || undefined) });
const chat = new Marked(highlighter(), { gfm: true, breaks: true });
const doc = new Marked(highlighter(), { gfm: true, breaks: false });

/**
 * Turns markdown (headings, lists, `code`, tables, code blocks) into HTML.
 * Use with [innerHTML], which Angular sanitizes, so scripts and event handlers are stripped.
 * Usage: {{ text | markdown }} for chat, {{ text | markdown: 'doc' }} for documents.
 */
@Pipe({ name: 'markdown', standalone: true })
export class MarkdownPipe implements PipeTransform {
  transform(text: string | null | undefined, mode: 'chat' | 'doc' = 'chat'): string {
    if (!text) return '';
    return (mode === 'doc' ? doc : chat).parse(text, { async: false }) as string;
  }
}

/**
 * Angular's sanitizer removes heading ids, so in-page links like [Tasks](#8-work-on-a-task) are handled here:
 * call from a (click) handler on the container.
 */
export function followAnchor(ev: MouseEvent, container: HTMLElement): void {
  const a = (ev.target as HTMLElement).closest('a');
  const href = a?.getAttribute('href');
  if (!href?.startsWith('#')) return;
  ev.preventDefault();
  const target = decodeURIComponent(href.slice(1));
  const heading = Array.from(container.querySelectorAll('h1, h2, h3, h4')).find((h) => slug(h.textContent ?? '') === target);
  heading?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}
