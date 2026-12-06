export interface UserRecord {
  id: number;
  phone: string;
  balance: number;
}

export interface OtpRecord {
  phone: string;
  code: string;
  expires_at: number;
}

export interface ListenerRecord {
  id: number;
  name: string;
}

export interface CallRecord {
  id: number;
  caller_id: number;
  listener_id: number;
  status: 'ACTIVE' | 'ENDED';
  started_at: number;
  ended_at: number | null;
  billed_minutes: number;
  total_charged: number;
  end_reason: string | null;
  idempotency_key: string | null;
}

export interface PulseStore {
  usersById: Map<number, UserRecord>;
  userIdByPhone: Map<string, number>;
  otpByPhone: Map<string, OtpRecord>;
  listenersById: Map<number, ListenerRecord>;
  callsById: Map<number, CallRecord>;
  callIdByIdempotencyKey: Map<string, number>;
  nextUserId: number;
  nextListenerId: number;
  nextCallId: number;
}

/**
 * Creates an in-memory store with the required seed data:
 * - Caller +910000000001 starting at ₹0
 * - Listener "Asha"
 */
export function createDb(): PulseStore {
  const store: PulseStore = {
    usersById: new Map(),
    userIdByPhone: new Map(),
    otpByPhone: new Map(),
    listenersById: new Map(),
    callsById: new Map(),
    callIdByIdempotencyKey: new Map(),
    nextUserId: 1,
    nextListenerId: 1,
    nextCallId: 1,
  };

  // Seed required caller (+910000000001 starting at ₹0)
  const callerId = store.nextUserId++;
  store.usersById.set(callerId, { id: callerId, phone: '+910000000001', balance: 0 });
  store.userIdByPhone.set('+910000000001', callerId);

  // Seed required listener ("Asha")
  const listenerId = store.nextListenerId++;
  store.listenersById.set(listenerId, { id: listenerId, name: 'Asha' });

  return store;
}
