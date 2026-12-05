import * as pdfjsLib from 'pdfjs-dist';

// Configure PDF.js worker using local module URL (never an external CDN that can 404 or mismatch versions)
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

export { pdfjsLib };

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB

export interface FileValidationResult {
  valid: boolean;
  kind?: 'pdf' | 'image';
  error?: string;
}

/**
 * Normalize Vietnamese text extracted from legacy PDF fonts:
 * merge detached combining diacritics, NFD -> NFC, and collapse whitespace.
 */
export function normalizeVietnameseText(raw: string): string {
  return (raw || '')
    .replace(/\u00a0/g, ' ')
    .replace(/\s+([\u0300-\u036f])/g, '$1')
    .normalize('NFC')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function readBlobHeadBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(new Error('Không thể đọc header tệp.'));
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * Validate uploaded file size (max 50MB), MIME type, and magic header bytes.
 */
export async function validateUploadedFile(file: File): Promise<FileValidationResult> {
  if (file.size <= 0) {
    return { valid: false, error: 'Tệp rỗng, không thể đọc.' };
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    return {
      valid: false,
      error: `Dung lượng tệp (${mb} MB) vượt quá giới hạn tối đa 50 MB.`,
    };
  }

  const headSlice = file.slice(0, 12);
  const bytes = await readBlobHeadBytes(headSlice);

  // PDF magic bytes: %PDF- (0x25 0x50 0x44 0x46 0x2D)
  const isPdfMagic =
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d;

  if (isPdfMagic && (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf') || !file.type)) {
    return { valid: true, kind: 'pdf' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  const isPng =
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47;

  // JPEG: FF D8 FF
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;

  // WebP: RIFF....WEBP
  const isWebp =
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50;

  if ((isPng || isJpeg || isWebp) && (!file.type || file.type.startsWith('image/'))) {
    return { valid: true, kind: 'image' };
  }

  return {
    valid: false,
    error: 'Định dạng tệp không hợp lệ. Chỉ chấp nhận file PDF (.pdf) hoặc ảnh PNG/JPEG/WebP đúng chuẩn.',
  };
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Compute pixel-accurate clamped crop coordinates accounting for Retina DPR & PDF zoom scale.
 */
export function computeClampedCanvasRect(
  selectionRect: CropRect,
  displayWidth: number,
  displayHeight: number,
  canvasPixelWidth: number,
  canvasPixelHeight: number
): CropRect {
  if (displayWidth <= 0 || displayHeight <= 0 || canvasPixelWidth <= 0 || canvasPixelHeight <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 };
  }

  const scaleX = canvasPixelWidth / displayWidth;
  const scaleY = canvasPixelHeight / displayHeight;

  const rawX = Math.round(selectionRect.x * scaleX);
  const rawY = Math.round(selectionRect.y * scaleY);
  const rawW = Math.round(selectionRect.width * scaleX);
  const rawH = Math.round(selectionRect.height * scaleY);

  const clampedX = Math.max(0, Math.min(canvasPixelWidth - 1, rawX));
  const clampedY = Math.max(0, Math.min(canvasPixelHeight - 1, rawY));
  const clampedW = Math.max(1, Math.min(canvasPixelWidth - clampedX, rawW));
  const clampedH = Math.max(1, Math.min(canvasPixelHeight - clampedY, rawH));

  return { x: clampedX, y: clampedY, width: clampedW, height: clampedH };
}

/**
 * Crop a region from the rendered PDF canvas into compressed JPEG Base64.
 */
export function cropCanvasRegion(
  sourceCanvas: HTMLCanvasElement,
  selectionRect: CropRect,
  displayWidth: number,
  displayHeight: number
): string | null {
  const pixelRect = computeClampedCanvasRect(
    selectionRect,
    displayWidth,
    displayHeight,
    sourceCanvas.width,
    sourceCanvas.height
  );

  if (pixelRect.width < 12 || pixelRect.height < 12) {
    return null;
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = pixelRect.width;
  outCanvas.height = pixelRect.height;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) return null;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, outCanvas.width, outCanvas.height);
  ctx.drawImage(
    sourceCanvas,
    pixelRect.x,
    pixelRect.y,
    pixelRect.width,
    pixelRect.height,
    0,
    0,
    pixelRect.width,
    pixelRect.height
  );

  return outCanvas.toDataURL('image/jpeg', 0.88);
}

/**
 * Convert an image File or Clipboard Blob into a compressed JPEG/WebP data URL.
 */
export function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Không thể đọc ảnh.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Compute deterministic SHA-256 hex digest of a file buffer in browser via WebCrypto.
 */
export async function computeFileSha256(buffer: ArrayBuffer): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    // Fallback deterministic non-crypto fingerprint only if subtle is unavailable
    const view = new Uint8Array(buffer);
    let h = 2166136261;
    for (let i = 0; i < view.length; i += Math.max(1, Math.floor(view.length / 4096))) {
      h ^= view[i];
      h = Math.imul(h, 16777619);
    }
    return `fallback_${view.length}_${(h >>> 0).toString(16)}`;
  }
  const digest = await subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Render a single PDF page to a compressed JPEG Data URL at target width (default 1200px).
 */
export async function renderPageToJpegBase64(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  pageNumber: number,
  targetWidth = 1200,
  quality = 0.82
): Promise<string> {
  const page = await pdfDoc.getPage(pageNumber);
  const baseViewport = page.getViewport({ scale: 1 });
  const scale = targetWidth / Math.max(1, baseViewport.width);
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport }).promise;
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  canvas.width = 0;
  canvas.height = 0;
  return dataUrl;
}
