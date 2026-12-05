import { describe, expect, it } from 'vitest';
import {
  computeClampedCanvasRect,
  MAX_UPLOAD_BYTES,
  normalizeVietnameseText,
  validateUploadedFile,
} from '../features/textbook/pdfUtils';

describe('Textbook PDF & file utilities', () => {
  it('normalizes NFD Vietnamese text to NFC and collapses extra spaces', () => {
    const nfd = 'Tie\u0302\u0301ng   Vie\u0323\u0302t   ho\u0300a   bi\u0300nh';
    const normalized = normalizeVietnameseText(nfd);
    expect(normalized).toBe('Tiếng Việt hòa bình');
    expect(normalized).toBe(normalized.normalize('NFC'));
  });

  it('scales Retina & zoom crop coordinates accurately and clamps within canvas bounds', () => {
    // 2x Retina canvas (1200x1600) displayed at 600x800 CSS px
    const rect = computeClampedCanvasRect(
      { x: -10, y: 100, width: 700, height: 200 },
      600,
      800,
      1200,
      1600
    );
    expect(rect.x).toBe(0);
    expect(rect.y).toBe(200);
    expect(rect.width).toBe(1200);
    expect(rect.height).toBe(400);
  });

  it('validates file magic header and 50MB limit', async () => {
    const validPdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
    const validPdf = new File([validPdfBytes], 'sgk.pdf', { type: 'application/pdf' });
    expect((await validateUploadedFile(validPdf)).valid).toBe(true);

    const fakePdf = new File(['hello world not a pdf'], 'fake.pdf', { type: 'application/pdf' });
    expect((await validateUploadedFile(fakePdf)).valid).toBe(false);

    const oversized = {
      size: MAX_UPLOAD_BYTES + 1,
      type: 'application/pdf',
      name: 'huge.pdf',
      slice: () => new Blob([validPdfBytes]),
    } as unknown as File;
    const sizeCheck = await validateUploadedFile(oversized);
    expect(sizeCheck.valid).toBe(false);
    expect(sizeCheck.error).toContain('50 MB');
  });
});
