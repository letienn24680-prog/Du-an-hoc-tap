import { supabase } from './supabase';

const RAW_API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() || 'http://localhost:8000';

export const API_BASE_URL = RAW_API_BASE.replace(/\/+$/, '');

export const BACKEND_UNCONFIGURED_MESSAGE =
  'Backend AI chưa được cấu hình URL online (VITE_API_BASE_URL). Vui lòng kết nối server Backend để sử dụng tính năng AI.';

export function isLocalhostUrl(url: string): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed, 'http://localhost');
    const host = (parsed.hostname || '').toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '[::1]';
  } catch {
    return /localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]/i.test(trimmed);
  }
}

export function isBackendOnlineMisconfigured(
  apiBaseUrl: string = API_BASE_URL,
  pageLocation?: { protocol?: string; hostname?: string }
): boolean {
  const loc =
    pageLocation ||
    (typeof window !== 'undefined' && window.location
      ? { protocol: window.location.protocol, hostname: window.location.hostname }
      : undefined);
  if (!loc) return false;
  const protocol = (loc.protocol || '').toLowerCase();
  const hostname = (loc.hostname || '').toLowerCase();
  const isHostedHttps =
    protocol === 'https:' &&
    Boolean(hostname) &&
    hostname !== 'localhost' &&
    hostname !== '127.0.0.1' &&
    hostname !== '0.0.0.0';
  return isHostedHttps && isLocalhostUrl(apiBaseUrl);
}

const activeControllers = new Set<AbortController>();
const trackedObjectUrls = new Set<string>();

export function registerTrackedObjectUrl(url: string): string {
  if (url) trackedObjectUrls.add(url);
  return url;
}

export function revokeAllTrackedObjectUrls(): void {
  trackedObjectUrls.forEach((url) => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore
    }
  });
  trackedObjectUrls.clear();
}

export function abortAllInFlightRequests(): void {
  activeControllers.forEach((ctrl) => {
    try {
      ctrl.abort();
    } catch {
      // Ignore
    }
  });
  activeControllers.clear();
}

export async function getAccessToken(): Promise<string> {
  if (!supabase) return '';
  try {
    const { data } = await supabase.auth.getSession();
    return data.session?.access_token || '';
  } catch {
    return '';
  }
}

export function buildWsUrl(path: string, queryParams: Record<string, string> = {}): string {
  const base = new URL(API_BASE_URL, window.location.origin);
  base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  base.pathname = cleanPath;
  Object.entries(queryParams).forEach(([k, v]) => {
    base.searchParams.set(k, v);
  });
  return base.toString();
}

export class ApiError extends Error {
  status: number;
  payload?: unknown;
  constructor(message: string, status: number, payload?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

async function authHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const token = await getAccessToken();
  const headers: Record<string, string> = { ...(extra || {}) };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function parseErrorResponse(response: Response): Promise<never> {
  let detail = `Lỗi máy chủ (${response.status})`;
  let payload: unknown = undefined;
  try {
    payload = await response.json();
    const obj = payload as Record<string, unknown>;
    if (typeof obj?.detail === 'string') {
      detail = obj.detail;
    } else if (typeof (obj?.detail as Record<string, unknown> | undefined)?.message === 'string') {
      detail = String((obj.detail as Record<string, unknown>).message);
    } else if (typeof obj?.message === 'string') {
      detail = obj.message;
    }
  } catch {
    // Ignore JSON parse failure on error body
  }
  throw new ApiError(detail, response.status, payload);
}

async function requestWithTracking<TResponse>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  externalSignal?: AbortSignal
): Promise<TResponse> {
  if (isBackendOnlineMisconfigured(API_BASE_URL)) {
    throw new ApiError(BACKEND_UNCONFIGURED_MESSAGE, 0);
  }

  const url = `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
  const internalCtrl = new AbortController();
  activeControllers.add(internalCtrl);

  const onExternalAbort = () => internalCtrl.abort();
  if (externalSignal) {
    if (externalSignal.aborted) internalCtrl.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const headers = await authHeaders(
      body !== undefined ? { 'Content-Type': 'application/json' } : undefined
    );
    const response = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: internalCtrl.signal,
    });
    if (!response.ok) {
      await parseErrorResponse(response);
    }
    return (await response.json()) as TResponse;
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError' || err instanceof ApiError) {
      throw err;
    }
    if (isBackendOnlineMisconfigured(API_BASE_URL)) {
      throw new ApiError(BACKEND_UNCONFIGURED_MESSAGE, 0);
    }
    if (err instanceof TypeError) {
      throw new ApiError(
        `Không thể kết nối tới Backend AI (${API_BASE_URL}). Vui lòng kiểm tra server Backend hoặc cấu hình VITE_API_BASE_URL.`,
        0
      );
    }
    throw err;
  } finally {
    activeControllers.delete(internalCtrl);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

export async function apiPost<TResponse, TBody = unknown>(
  path: string,
  body: TBody,
  signal?: AbortSignal
): Promise<TResponse> {
  return requestWithTracking<TResponse>('POST', path, body, signal);
}

export async function apiPut<TResponse, TBody = unknown>(
  path: string,
  body: TBody,
  signal?: AbortSignal
): Promise<TResponse> {
  return requestWithTracking<TResponse>('PUT', path, body, signal);
}

export async function apiGet<TResponse>(path: string, signal?: AbortSignal): Promise<TResponse> {
  return requestWithTracking<TResponse>('GET', path, undefined, signal);
}

export async function apiDelete<TResponse>(path: string, signal?: AbortSignal): Promise<TResponse> {
  return requestWithTracking<TResponse>('DELETE', path, undefined, signal);
}

export async function apiPostFormData<TResponse>(
  path: string,
  formData: FormData,
  signal?: AbortSignal
): Promise<TResponse> {
  if (isBackendOnlineMisconfigured(API_BASE_URL)) {
    throw new ApiError(BACKEND_UNCONFIGURED_MESSAGE, 0);
  }

  const url = `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
  const internalCtrl = new AbortController();
  activeControllers.add(internalCtrl);

  const onExternalAbort = () => internalCtrl.abort();
  if (signal) {
    if (signal.aborted) internalCtrl.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    const headers = await authHeaders();
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: formData,
      signal: internalCtrl.signal,
    });
    if (!response.ok) {
      await parseErrorResponse(response);
    }
    return (await response.json()) as TResponse;
  } catch (err) {
    if ((err as { name?: string })?.name === 'AbortError' || err instanceof ApiError) {
      throw err;
    }
    if (isBackendOnlineMisconfigured(API_BASE_URL)) {
      throw new ApiError(BACKEND_UNCONFIGURED_MESSAGE, 0);
    }
    if (err instanceof TypeError) {
      throw new ApiError(
        `Không thể kết nối tới Backend AI (${API_BASE_URL}). Vui lòng kiểm tra server Backend hoặc cấu hình VITE_API_BASE_URL.`,
        0
      );
    }
    throw err;
  } finally {
    activeControllers.delete(internalCtrl);
    if (signal) {
      signal.removeEventListener('abort', onExternalAbort);
    }
  }
}

/**
 * Flush request using `fetch(..., { keepalive: true })` for visibilitychange / pagehide events.
 */
export async function apiKeepalivePost<TBody = unknown>(path: string, body: TBody): Promise<void> {
  if (isBackendOnlineMisconfigured(API_BASE_URL)) {
    return;
  }
  const url = `${API_BASE_URL}${path.startsWith('/') ? path : `/${path}`}`;
  const headers = await authHeaders({ 'Content-Type': 'application/json' });
  await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    keepalive: true,
  });
}
