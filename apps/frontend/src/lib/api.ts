export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(message: string, status: number, code = 'API_ERROR') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export const API_BASE = import.meta.env.VITE_API_URL
  ? `${String(import.meta.env.VITE_API_URL).replace(/\/$/, '')}/api/v1`
  : '/api/v1';

function readCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = document.cookie.match(new RegExp(`(?:^|; )${escaped}=([^;]*)`));
  return match ? decodeURIComponent(match[1] ?? '') : null;
}

let cachedCsrfToken: string | null = null;
let activeHostId: string | null =
  typeof window !== 'undefined' ? window.localStorage.getItem('du_selected_host_id') : null;

export function setCsrfToken(token: string | null): void {
  cachedCsrfToken = token;
}

export function setActiveHostId(hostId: string | null): void {
  const cleaned = hostId?.trim() || null;
  activeHostId = cleaned;
  if (typeof window !== 'undefined') {
    if (cleaned) {
      window.localStorage.setItem('du_selected_host_id', cleaned);
    } else {
      window.localStorage.removeItem('du_selected_host_id');
    }
  }
}

export function getActiveHostId(): string | null {
  return activeHostId;
}

async function ensureCsrfToken(): Promise<string> {
  const fromCookie = readCookie('du_csrf_token');
  if (fromCookie) return fromCookie;
  if (cachedCsrfToken) return cachedCsrfToken;

  const res = await fetch(`${API_BASE}/auth/csrf`, {
    method: 'GET',
    credentials: 'include',
  });
  if (res.ok) {
    const data = (await res.json()) as { csrfToken?: string };
    if (data.csrfToken) {
      cachedCsrfToken = data.csrfToken;
      return data.csrfToken;
    }
  }
  return '';
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const method = (options.method || 'GET').toUpperCase();
  const headers = new Headers(options.headers);

  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (activeHostId && !headers.has('X-Host-Id')) {
    headers.set('X-Host-Id', activeHostId);
  }

  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && path !== '/auth/login') {
    const csrf = await ensureCsrfToken();
    if (csrf) {
      headers.set('X-CSRF-Token', csrf);
    }
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    method,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    let code = 'API_ERROR';
    try {
      const payload = (await res.json()) as {
        error?: { message?: string; code?: string };
      };
      if (payload.error?.message) message = payload.error.message;
      if (payload.error?.code) code = payload.error.code;
    } catch {
      // Ignore JSON parse error
    }
    throw new ApiError(message, res.status, code);
  }

  return (await res.json()) as T;
}
