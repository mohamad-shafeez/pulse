export interface User {
  id: number;
  phone: string;
  balance: number;
}

export interface Listener {
  id: number;
  name: string;
}

export interface CallState {
  call: {
    id: number;
    status: 'ACTIVE' | 'ENDED';
    billed_minutes: number;
    total_charged: number;
    end_reason: string | null;
  };
  status: 'ACTIVE' | 'ENDED';
  elapsed_seconds: number;
  remaining_balance: number;
  total_charged: number;
  charged_this_beat?: number;
}

async function apiFetch<T>(
  baseUrl: string,
  path: string,
  options: RequestInit = {},
  token?: string
): Promise<T> {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${cleanBase}${path}`, { ...options, headers });
  const data = await res.json().catch(() => ({}));

  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export function requestOtp(baseUrl: string, phone: string) {
  return apiFetch<{ message: string; dev_otp: string; expires_in_seconds: number }>(
    baseUrl,
    '/auth/otp/request',
    { method: 'POST', body: JSON.stringify({ phone }) }
  );
}

export function verifyOtp(baseUrl: string, phone: string, code: string) {
  return apiFetch<{ token: string; user: User }>(baseUrl, '/auth/otp/verify', {
    method: 'POST',
    body: JSON.stringify({ phone, code }),
  });
}

export function getWallet(baseUrl: string, token: string) {
  return apiFetch<{ balance: number }>(baseUrl, '/wallet', {}, token);
}

export function topUpWallet(baseUrl: string, token: string, amount: number) {
  return apiFetch<{ balance: number; credited: number }>(
    baseUrl,
    '/wallet/topups',
    { method: 'POST', body: JSON.stringify({ amount }) },
    token
  );
}

export function getListeners(baseUrl: string, token: string) {
  return apiFetch<{ listeners: Listener[] }>(baseUrl, '/listeners', {}, token);
}

export function startCallApi(
  baseUrl: string,
  token: string,
  listenerId: number,
  idempotencyKey: string
) {
  return apiFetch<CallState>(
    baseUrl,
    '/calls',
    {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({ listener_id: listenerId }),
    },
    token
  );
}

export function sendHeartbeatApi(baseUrl: string, token: string, callId: number) {
  return apiFetch<CallState>(
    baseUrl,
    `/calls/${callId}/heartbeat`,
    { method: 'POST' },
    token
  );
}

export function endCallApi(baseUrl: string, token: string, callId: number) {
  return apiFetch<CallState>(
    baseUrl,
    `/calls/${callId}/end`,
    { method: 'POST' },
    token
  );
}
