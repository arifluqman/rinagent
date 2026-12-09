/** A picture to send with a message: base64 data (no "data:" prefix) and its type. */
export interface PromptImage { mediaType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string }

const TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
/** Claude scales anything bigger down to about this on the long side, so sending more only costs upload time. */
const MAX_SIDE = 1568;
/** Claude's per-image limit is 5 MB; stay a little under it. */
const MAX_BYTES = 3.75 * 1024 * 1024;
export const MAX_IMAGES = 8;

export function imageUrl(i: PromptImage) { return `data:${i.mediaType};base64,${i.data}`; }

/**
 * Turns a pasted, dropped or picked file into something Claude accepts: small pictures are sent as they are,
 * big ones are scaled down (PNG keeps screenshot text sharp; JPEG if the PNG would still be too large).
 * Returns null for files that aren't pictures.
 */
export async function toPromptImage(file: Blob): Promise<PromptImage | null> {
  if (!file.type.startsWith('image/')) return null;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return null;
  const { width, height } = bitmap;
  if (TYPES.includes(file.type) && Math.max(width, height) <= MAX_SIDE && file.size <= MAX_BYTES) {
    bitmap.close();
    return { mediaType: file.type as PromptImage['mediaType'], data: await base64(file) };
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  let blob = await toBlob(canvas, 'image/png');
  if (!blob || blob.size > MAX_BYTES) {
    ctx.globalCompositeOperation = 'destination-over'; // JPEG has no transparency: put it on white
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    blob = await toBlob(canvas, 'image/jpeg', 0.88);
  }
  if (!blob) return null;
  return { mediaType: blob.type as PromptImage['mediaType'], data: await base64(blob) };
}

function toBlob(c: HTMLCanvasElement, type: string, q?: number) {
  return new Promise<Blob | null>((resolve) => c.toBlob(resolve, type, q));
}

function base64(b: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(b);
  });
}
