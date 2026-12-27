import type {
  Bootstrap,
  PairResponse,
  PlaybackSession,
  RecordingListing,
  StatusPayload,
} from './types';

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 0, code = 'ERROR') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** Normalise a user-entered gateway address. Returns '' when invalid. */
export function normalizeGatewayUrl(raw: string): string {
  let value = String(raw || '').trim();
  if (!value) return '';
  if (!/^https?:\/\//i.test(value)) value = `http://${value}`;
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (!url.hostname) return '';
    return `${url.protocol}//${url.host}`;
  } catch {
    return '';
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  auth?: boolean;
  timeoutMs?: number;
}

export class GatewayClient {
  baseUrl = '';
  token = '';

  configure(baseUrl: string, token: string): void {
    this.baseUrl = normalizeGatewayUrl(baseUrl);
    this.token = token;
  }

  url(path: string): string {
    if (/^https?:\/\//i.test(path)) return path;
    const suffix = path.startsWith('/') ? path : `/${path}`;
    return `${this.baseUrl}${suffix}`;
  }

  /** Media URL with the token in the query string (for <img> tags, etc.). */
  mediaUrl(path: string): string {
    const absolute = this.url(path);
    if (!this.token) return absolute;
    const sep = absolute.includes('?') ? '&' : '?';
    return `${absolute}${sep}token=${encodeURIComponent(this.token)}`;
  }

  async request<T>(path: string, options: RequestOptions = {}): Promise<T> {
    const method = options.method || 'GET';
    const timeoutMs = options.timeoutMs ?? 12000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const headers: Record<string, string> = {};
    if (options.auth !== false && this.token) headers.Authorization = `Bearer ${this.token}`;
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';

    let res: Response;
    try {
      res = await fetch(this.url(path), {
        method,
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        throw new ApiError('The gateway did not respond in time. Check that it is still running.', 0, 'TIMEOUT');
      }
      throw new ApiError('Could not reach the gateway. Check the address and Wi-Fi connection.', 0, 'NETWORK');
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    const obj = (data || {}) as { error?: string; code?: string };
    if (!res.ok) {
      throw new ApiError(obj.error || `Gateway returned HTTP ${res.status}`, res.status, obj.code || 'HTTP_ERROR');
    }
    return data as T;
  }

  async health(): Promise<{ ok: boolean; name: string; version: string; demo: boolean; configured: boolean }> {
    return this.request('/api/health', { auth: false, timeoutMs: 5000 });
  }

  async pair(gatewayUrl: string, code: string, deviceName = 'LG webOS TV'): Promise<PairResponse> {
    const normalized = normalizeGatewayUrl(gatewayUrl);
    if (!normalized) throw new ApiError('Enter a valid gateway address, for example http://192.168.1.20:8787', 0, 'BAD_URL');
    this.baseUrl = normalized;
    const res = await this.request<PairResponse>('/api/pair', {
      method: 'POST',
      auth: false,
      body: { code, deviceName },
      timeoutMs: 9000,
    });
    this.token = res.token;
    return res;
  }

  async bootstrap(): Promise<Bootstrap> {
    return this.request('/api/bootstrap', { timeoutMs: 12000 });
  }

  async status(): Promise<StatusPayload> {
    return this.request('/api/status', { timeoutMs: 8000 });
  }

  async recordings(channel: number, date: string): Promise<RecordingListing> {
    return this.request(`/api/playback/recordings?channel=${channel}&date=${encodeURIComponent(date)}`, {
      timeoutMs: 30000,
    });
  }

  async createSession(channel: number, start: string, end: string): Promise<PlaybackSession> {
    return this.request('/api/playback/sessions', {
      method: 'POST',
      body: { channel, start, end },
      timeoutMs: 30000,
    });
  }

  async getSession(id: string): Promise<PlaybackSession> {
    return this.request(`/api/playback/sessions/${encodeURIComponent(id)}`, { timeoutMs: 10000 });
  }

  async stopSession(id: string): Promise<void> {
    try {
      await this.request(`/api/playback/sessions/${encodeURIComponent(id)}`, { method: 'DELETE', timeoutMs: 5000 });
    } catch {
      // best effort cleanup
    }
  }

  async restartTunnel(): Promise<StatusPayload> {
    return this.request('/api/tunnel/restart', { method: 'POST', timeoutMs: 8000 });
  }

  async refreshMetadata(): Promise<StatusPayload> {
    return this.request('/api/tunnel/metadata', { method: 'POST', timeoutMs: 20000 });
  }

  async updateCamera(channel: number, patch: { name?: string; floor?: string }): Promise<unknown> {
    return this.request(`/api/cameras/${channel}`, { method: 'PUT', body: patch, timeoutMs: 8000 });
  }
}
