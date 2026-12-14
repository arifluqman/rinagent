import { Component, Input, inject } from '@angular/core';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import { ICONS, IconName } from './icons';

/**
 * A Lucide icon at text size, drawn in the text colour (so themes colour it).
 * Decorative by default (hidden from screen readers); give it a `label` when it stands alone.
 */
@Component({
  selector: 'app-icon',
  standalone: true,
  template: `<span class="ic" [innerHTML]="svg" [attr.role]="label ? 'img' : null" [attr.aria-label]="label || null" [attr.aria-hidden]="label ? null : 'true'"></span>`,
  styles: [`
    :host { display: inline-flex; flex: none; line-height: 0; vertical-align: -0.15em; }
    .ic { display: inline-flex; }
    .ic ::ng-deep svg { width: var(--icon-size, 1.05em); height: var(--icon-size, 1.05em); }
  `],
})
export class IconComponent {
  private sanitizer = inject(DomSanitizer);
  svg: SafeHtml = '';
  @Input() label = '';
  /** Line weight; Lucide's default is 2. */
  @Input() stroke = 2;
  @Input({ required: true }) set name(n: IconName) {
    const body = ICONS[n] ?? ICONS['file'];
    // The shapes are our own constants (icons.ts), never user input, so they can skip Angular's sanitizer.
    this.svg = this.sanitizer.bypassSecurityTrustHtml(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${this.stroke}" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`,
    );
  }
}

/** The icon for one of Claude's tools (approval cards, folded steps). */
export function toolIcon(tool: string): IconName {
  if (tool.startsWith('mcp__')) return 'wrench';
  switch (tool) {
    case 'Bash': case 'BashOutput': case 'KillShell': case 'PowerShell': return 'square-terminal';
    case 'Edit': case 'MultiEdit': return 'pencil';
    case 'Write': return 'file-plus';
    case 'Read': return 'eye';
    case 'Grep': return 'search';
    case 'Glob': case 'LS': return 'folder-search';
    case 'WebFetch': case 'WebSearch': return 'globe';
    case 'TodoWrite': return 'list-todo';
    case 'Task': case 'Agent': return 'bot';
    case 'NotebookEdit': return 'notebook-pen';
    case 'AskUserQuestion': return 'message-circle-question';
    default: return 'wrench';
  }
}

/** The icon for a file, by its extension. */
export function fileIcon(path: string): IconName {
  const ext = (/\.([^./\\]+)$/.exec(path)?.[1] ?? '').toLowerCase();
  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'cs', 'java', 'py', 'go', 'rs', 'cpp', 'c', 'h', 'php', 'rb', 'kt', 'swift', 'ps1', 'sh', 'vb', 'fs'].includes(ext)) return 'file-code';
  if (['html', 'htm', 'cshtml', 'razor', 'xml', 'svg', 'vue', 'aspx'].includes(ext)) return 'code-xml';
  if (['css', 'scss', 'sass', 'less'].includes(ext)) return 'palette';
  if (['json', 'jsonc'].includes(ext)) return 'file-json';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp'].includes(ext)) return 'file-image';
  if (['md', 'txt', 'rst', 'log'].includes(ext)) return 'file-text';
  if (['sql'].includes(ext)) return 'database';
  if (['yml', 'yaml', 'toml', 'ini', 'config', 'env', 'csproj', 'sln', 'props', 'targets', 'editorconfig', 'lock'].includes(ext) || /(^|[\\/])\.[^\\/]+$/.test(path)) return 'file-cog';
  return 'file';
}

/** The icon beside "modified", "added" and so on. */
export function statusIcon(status: string): IconName {
  switch (status) {
    case 'added': case 'untracked': return 'circle-plus';
    case 'deleted': return 'circle-minus';
    case 'renamed': return 'arrow-right-left';
    default: return 'circle-dot';
  }
}
