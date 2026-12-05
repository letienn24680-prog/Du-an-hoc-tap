// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { tusUploadCalls } = vi.hoisted(() => ({
  tusUploadCalls: [] as Array<{ file: File; options: Record<string, unknown> }>,
}));

vi.mock('tus-js-client', () => {
  class MockTusUpload {
    file: File;
    options: Record<string, unknown>;
    constructor(file: File, options: Record<string, unknown>) {
      this.file = file;
      this.options = options;
      tusUploadCalls.push({ file, options });
    }
    findPreviousUploads() {
      return Promise.resolve([]);
    }
    resumeFromPreviousUpload() {}
    start() {
      const onProgress = this.options.onProgress as
        | ((uploaded: number, total: number) => void)
        | undefined;
      const onSuccess = this.options.onSuccess as (() => void) | undefined;
      onProgress?.(500, 1000);
      onProgress?.(1000, 1000);
      onSuccess?.();
    }
  }
  return { Upload: MockTusUpload };
});

import {
  hasProcessingTextbooks,
  MyTextbooksLibrary,
} from '../features/textbook/MyTextbooksLibrary';
import {
  buildSafeStoragePath,
  formatVietnameseUploadError,
  MAX_PDF_BYTES,
  TextbookUploadZone,
  uploadFileResumableViaTus,
  uploadTextbookRecordToCloud,
  validatePdfUploadFile,
} from '../features/textbook/TextbookUploadZone';

function makePdfFile(name = 'Toán 12 - Kết nối tri thức.pdf', content = '%PDF-1.7\n1 0 obj\n<<>>\nendobj\n') {
  return new File([content], name, { type: 'application/pdf' });
}

describe('TextbookUploadZone guards & cloud orchestrator', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('builds strictly ASCII UUID storage paths without Vietnamese diacritics or spaces', () => {
    const path = buildSafeStoragePath('user-123', '550e8400-e29b-41d4-a716-446655440000');
    expect(path).toBe('user-123/550e8400-e29b-41d4-a716-446655440000.pdf');
    expect(path).not.toMatch(/[\u0080-\uffff\s]/);
  });

  it('validates real PDF files: blocks non-.pdf, wrong MIME, fake header, and >50MB files', async () => {
    const docx = new File(['PK\x03\x04dummy'], 'bai-giang.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    expect((await validatePdfUploadFile(docx)).valid).toBe(false);

    const renamedDocx = new File(['PK\x03\x04not a pdf'], 'Toán 12.pdf', {
      type: 'application/pdf',
    });
    const headerCheck = await validatePdfUploadFile(renamedDocx);
    expect(headerCheck.valid).toBe(false);
    expect(headerCheck.error).toContain('%PDF-');

    const fakeLargePdf = {
      name: 'Sach-qua-nang.pdf',
      type: 'application/pdf',
      size: MAX_PDF_BYTES + 1,
      slice: () => new Blob(['%PDF-']),
    } as unknown as File;
    const sizeCheck = await validatePdfUploadFile(fakeLargePdf);
    expect(sizeCheck.valid).toBe(false);
    expect(sizeCheck.error).toContain('50MB');

    const validPdf = makePdfFile();
    expect((await validatePdfUploadFile(validPdf)).valid).toBe(true);
  });

  it('detects duplicate (user_id, file_sha256) before calling Storage upload', async () => {
    const uploadMock = vi.fn();
    const removeMock = vi.fn();
    const insertMock = vi.fn();

    const maybeSingleMock = vi.fn().mockResolvedValue({
      data: { id: 'existing-book-99', title: 'Toán 12 - Kết nối tri thức', storage_path: 'u/abc.pdf' },
      error: null,
    });
    const eqShaMock = vi.fn().mockReturnValue({ maybeSingle: maybeSingleMock });
    const eqUserMock = vi.fn().mockReturnValue({ eq: eqShaMock });
    const selectMock = vi.fn().mockReturnValue({ eq: eqUserMock });

    const sb = {
      from: vi.fn().mockReturnValue({ select: selectMock, insert: insertMock }),
      storage: {
        from: vi.fn().mockReturnValue({ upload: uploadMock, remove: removeMock }),
      },
    };

    const result = await uploadTextbookRecordToCloud({
      sb,
      userId: 'user-1',
      file: makePdfFile(),
      subject: 'Toán',
      bookSeries: 'Kết nối tri thức',
      grade: '12',
    });

    expect(result.status).toBe('duplicate');
    if (result.status === 'duplicate') {
      expect(result.textbookId).toBe('existing-book-99');
      expect(result.message).toContain('Cuốn sách này đã có trong tài khoản của bạn');
    }
    expect(uploadMock).not.toHaveBeenCalled();
    expect(insertMock).not.toHaveBeenCalled();
  });

  it('removes orphan Storage file immediately if Postgres insert fails', async () => {
    const maybeSingleMock = vi.fn().mockResolvedValue({ data: null, error: null });
    const eqShaMock = vi.fn().mockReturnValue({ maybeSingle: maybeSingleMock });
    const eqUserMock = vi.fn().mockReturnValue({ eq: eqShaMock });
    const selectMock = vi.fn().mockReturnValue({ eq: eqUserMock });

    const insertMock = vi.fn().mockResolvedValue({
      data: null,
      error: { message: 'insert failed due to constraint' },
    });

    const uploadMock = vi.fn().mockResolvedValue({ data: { path: 'ok' }, error: null });
    const removeMock = vi.fn().mockResolvedValue({ data: [], error: null });

    const sb = {
      from: vi.fn().mockReturnValue({ select: selectMock, insert: insertMock }),
      storage: {
        from: vi.fn().mockReturnValue({ upload: uploadMock, remove: removeMock }),
      },
    };

    await expect(
      uploadTextbookRecordToCloud({
        sb,
        userId: 'user-abc',
        file: makePdfFile('Toán 12 - Kết nối tri thức.pdf'),
        subject: 'Toán',
        bookSeries: 'Kết nối tri thức',
        grade: '12',
      })
    ).rejects.toThrow('insert failed due to constraint');

    expect(uploadMock).toHaveBeenCalledTimes(1);
    const uploadedStoragePath = uploadMock.mock.calls[0][0] as string;
    expect(uploadedStoragePath).toMatch(/^user-abc\/[a-zA-Z0-9_-]+\.pdf$/);
    expect(insertMock.mock.calls[0][0].original_filename).toBe('Toán 12 - Kết nối tri thức.pdf');
    expect(removeMock).toHaveBeenCalledWith([uploadedStoragePath]);
  });

  it('clears input.value after selection so re-selecting the same file works, and prevents drag flicker', () => {
    const onBookReady = vi.fn();
    render(
      React.createElement(TextbookUploadZone, {
        userId: 'user-ui-1',
        onBookReady,
      })
    );

    const dropzone = screen.getByTestId('pdf-dropzone');
    const fileInput = screen.getByTestId('pdf-file-input') as HTMLInputElement;
    const childButton = screen.getByRole('button', { name: /Chọn file PDF từ máy/i });

    // Simulate dragging over dropzone and crossing over inner child button
    fireEvent.dragEnter(dropzone);
    expect(dropzone.getAttribute('data-dragging')).toBe('true');

    // Child enters before parent leaves in browser drag lifecycle
    fireEvent.dragEnter(childButton);
    fireEvent.dragLeave(dropzone, { relatedTarget: childButton });
    expect(dropzone.getAttribute('data-dragging')).toBe('true');

    // Leaving the outer dropzone resets dragging state
    fireEvent.dragLeave(childButton, { relatedTarget: document.body });
    fireEvent.dragLeave(dropzone, { relatedTarget: document.body });
    expect(dropzone.getAttribute('data-dragging')).toBe('false');

    // Simulate choosing a file -> e.target.value resets to ''
    const badFile = new File(['not pdf'], 'bad.txt', { type: 'text/plain' });
    fireEvent.change(fileInput, { target: { files: [badFile] } });
    expect(fileInput.value).toBe('');
  });

  it('detects processing books for 4s polling in MyTextbooksLibrary', () => {
    expect(hasProcessingTextbooks([])).toBe(false);
    expect(hasProcessingTextbooks([{ index_status: 'done' }, { index_status: 'ready' }])).toBe(
      false
    );
    expect(
      hasProcessingTextbooks([{ index_status: 'done' }, { index_status: 'processing' }])
    ).toBe(true);

    const onOpenBook = vi.fn();
    render(
      React.createElement(MyTextbooksLibrary, {
        userId: 'user-lib-1',
        onOpenBook,
      })
    );
    expect(
      screen.getByText(/Sách giáo khoa của tài khoản này/i)
    ).toBeTruthy();
  });

  it('uses TUS 6MB chunked resumable upload with real progress (no 82% stall) and Vietnamese error mapping', async () => {
    tusUploadCalls.length = 0;
    const progressEvents: number[] = [];

    const mockSb = {
      auth: {
        getSession: vi.fn().mockResolvedValue({
          data: { session: { access_token: 'jwt-user-token-123' } },
          error: null,
        }),
      },
    };

    await uploadFileResumableViaTus({
      sb: mockSb,
      file: makePdfFile(),
      storagePath: 'user-1/book-uuid.pdf',
      endpointBaseUrl: 'https://demo.supabase.co',
      anonKey: 'anon-key-xyz',
      onUploadProgress: (pct) => progressEvents.push(pct),
    });

    expect(tusUploadCalls).toHaveLength(1);
    const { options } = tusUploadCalls[0];
    expect(options.endpoint).toBe('https://demo.supabase.co/storage/v1/upload/resumable');
    expect(options.chunkSize).toBe(6 * 1024 * 1024);
    expect(options.retryDelays).toEqual([0, 1000, 3000, 5000]);
    expect(options.headers).toEqual({
      authorization: 'Bearer jwt-user-token-123',
      apikey: 'anon-key-xyz',
      'x-upsert': 'false',
    });
    expect(options.metadata).toEqual({
      bucketName: 'textbooks',
      objectName: 'user-1/book-uuid.pdf',
      contentType: 'application/pdf',
      cacheControl: '3600',
    });
    expect(progressEvents).toEqual([50, 100]);

    expect(formatVietnameseUploadError(new Error('Bucket not found'))).toContain('supabase_schema.sql');
    expect(formatVietnameseUploadError(new Error('413 Payload Too Large'))).toContain('50MB');
    expect(formatVietnameseUploadError(new Error('Failed to fetch'))).toContain('Thử lại');
  });

  it('renders Thử lại button when a queued upload item fails validation or upload', async () => {
    render(
      React.createElement(TextbookUploadZone, {
        userId: 'user-retry-1',
        onBookReady: vi.fn(),
      })
    );

    const fileInput = screen.getByTestId('pdf-file-input') as HTMLInputElement;
    const badFile = new File(['not pdf'], 'bad.txt', { type: 'text/plain' });
    fireEvent.change(fileInput, { target: { files: [badFile] } });

    const retryBtn = await screen.findByRole('button', { name: /Thử lại/i });
    expect(retryBtn).toBeTruthy();
  });
});
