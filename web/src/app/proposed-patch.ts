import { createTwoFilesPatch } from 'diff';

const cache = new WeakMap<object, string | null>();

/**
 * Builds a unified diff for a change Claude is asking to make, from the tool's input:
 * Edit (old_string → new_string), MultiEdit (several edits) or Write (new content).
 * Line numbers are relative to the snippet, since the full file isn't known here.
 */
export function proposedPatch(input: any): string | null {
  if (!input || typeof input !== 'object') return null;
  if (cache.has(input)) return cache.get(input)!;
  const name = String(input.file_path ?? 'file');
  let patch: string | null = null;
  const diff = (a: string, b: string) => createTwoFilesPatch(name, name, a, b, '', '', { context: 3 });
  if (typeof input.old_string === 'string' && typeof input.new_string === 'string') {
    patch = diff(input.old_string, input.new_string);
  } else if (Array.isArray(input.edits)) {
    patch = input.edits
      .filter((e: any) => typeof e?.old_string === 'string' && typeof e?.new_string === 'string')
      .map((e: any) => diff(e.old_string, e.new_string))
      .join('\n');
  } else if (typeof input.content === 'string' && input.file_path) {
    patch = diff('', input.content);
  }
  cache.set(input, patch || null);
  return patch || null;
}
