/** Minimal API client. Same-origin by default; mirrors frontend/config.js `apiFetch`. */

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(message: string, status: number, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/+$/, '') ?? '';

export function apiURL(path: string): string {
  return /^https?:\/\//i.test(path) ? path : API_BASE + path;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  keepalive?: boolean;
  timeoutMs?: number;
}

export async function request<T = unknown>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, signal, keepalive, timeoutMs } = options;
  const controller = new AbortController();
  const signals: AbortSignal[] = [controller.signal];
  if (signal) signals.push(signal);
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (timeoutMs) timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(apiURL(path), {
      method,
      signal: AbortSignal.any ? AbortSignal.any(signals) : controller.signal,
      keepalive,
      credentials: API_BASE ? 'include' : 'same-origin',
      headers: body === undefined ? { Accept: 'application/json' } : { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      throw new ApiError((data.error as string) || '加载失败，请稍后重试', response.status, data);
    }
    return data as T;
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    if (error instanceof ApiError) throw error;
    throw new ApiError('网络错误，请重试', 0);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
