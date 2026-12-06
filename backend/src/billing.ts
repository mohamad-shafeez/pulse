import type { CallRecord, PulseStore } from './db';

export const RATE_PER_MINUTE = 1; // ₹1 per started minute

/**
 * Returns the 1-indexed started minute for a given elapsed duration in seconds.
 * 0s..59s   -> minute 1 (₹1)
 * 60s..119s -> minute 2 (₹2)
 * 61s       -> minute 2 (₹2)
 */
export function getStartedMinutes(elapsedSeconds: number): number {
  return Math.floor(Math.max(0, elapsedSeconds) / 60) + 1;
}

/**
 * Starts a call using the debit-on-connect model:
 * - Protects against double taps via idempotency_key + active-call check.
 * - Requires at least ₹1 and immediately debits minute 1 synchronously.
 */
export function startCall(
  db: PulseStore,
  callerId: number,
  listenerId: number,
  idempotencyKey?: string,
  nowMs = Date.now()
) {
  const user = db.usersById.get(callerId);
  if (!user) {
    throw new Error('USER_NOT_FOUND');
  }

  // 1. Double-tap safety by idempotency key
  if (idempotencyKey) {
    const existingId = db.callIdByIdempotencyKey.get(idempotencyKey);
    if (existingId !== undefined) {
      const existingCall = db.callsById.get(existingId)!;
      const elapsedSeconds = Math.max(
        0,
        Math.floor(((existingCall.ended_at ?? nowMs) - existingCall.started_at) / 1000)
      );
      return {
        call: { ...existingCall },
        remainingBalance: user.balance,
        elapsedSeconds,
        deduplicated: true,
      };
    }
  }

  // 2. Prevent multiple concurrent ACTIVE calls for the same caller
  for (const existingCall of db.callsById.values()) {
    if (existingCall.caller_id === callerId && existingCall.status === 'ACTIVE') {
      const elapsedSeconds = Math.max(
        0,
        Math.floor((nowMs - existingCall.started_at) / 1000)
      );
      return {
        call: { ...existingCall },
        remainingBalance: user.balance,
        elapsedSeconds,
        deduplicated: true,
      };
    }
  }

  // 3. Ensure listener exists
  if (!db.listenersById.has(listenerId)) {
    throw new Error('LISTENER_NOT_FOUND');
  }

  // 4. Debit minute 1 on connect (balance must be >= ₹1)
  if (user.balance < RATE_PER_MINUTE) {
    throw new Error('INSUFFICIENT_BALANCE');
  }

  user.balance -= RATE_PER_MINUTE;

  const callId = db.nextCallId++;
  const call: CallRecord = {
    id: callId,
    caller_id: callerId,
    listener_id: listenerId,
    status: 'ACTIVE',
    started_at: nowMs,
    ended_at: null,
    billed_minutes: 1,
    total_charged: RATE_PER_MINUTE,
    end_reason: null,
    idempotency_key: idempotencyKey ?? null,
  };

  db.callsById.set(callId, call);
  if (idempotencyKey) {
    db.callIdByIdempotencyKey.set(idempotencyKey, callId);
  }

  return {
    call: { ...call },
    remainingBalance: user.balance,
    elapsedSeconds: 0,
    deduplicated: false,
  };
}

/**
 * Processes a ~15s client heartbeat synchronously (atomic in Node's single-threaded loop).
 * - Multiple heartbeats in the same minute charge ₹0.
 * - When a new minute starts and balance is insufficient (₹0), the call
 *   auto-ends with NO extra debit.
 */
export function processHeartbeat(
  db: PulseStore,
  callId: number,
  callerId: number,
  nowMs = Date.now()
) {
  const call = db.callsById.get(callId);
  if (!call || call.caller_id !== callerId) {
    throw new Error('CALL_NOT_FOUND');
  }

  const user = db.usersById.get(callerId)!;

  // Already ended -> return final state without touching balance
  if (call.status === 'ENDED') {
    const elapsedSeconds = Math.max(
      0,
      Math.floor(((call.ended_at ?? nowMs) - call.started_at) / 1000)
    );
    return {
      call: { ...call },
      elapsedSeconds,
      remainingBalance: user.balance,
      chargedThisBeat: 0,
    };
  }

  const elapsedSeconds = Math.max(0, Math.floor((nowMs - call.started_at) / 1000));
  const startedMinutes = getStartedMinutes(elapsedSeconds);
  const minutesToBill = startedMinutes - call.billed_minutes;

  // Still within an already-billed minute -> charge ₹0
  if (minutesToBill <= 0) {
    return {
      call: { ...call },
      elapsedSeconds,
      remainingBalance: user.balance,
      chargedThisBeat: 0,
    };
  }

  // Bill as many of the newly started minutes as the wallet can cover
  const affordable = Math.min(
    minutesToBill,
    Math.floor(user.balance / RATE_PER_MINUTE)
  );
  const cost = affordable * RATE_PER_MINUTE;

  if (affordable > 0) {
    user.balance -= cost;
    call.billed_minutes += affordable;
    call.total_charged += cost;
  }

  // Could not cover every started minute -> auto-end at the end of the last
  // PAID minute (no free seconds, no extra debit)
  if (affordable < minutesToBill) {
    call.status = 'ENDED';
    call.ended_at = call.started_at + call.billed_minutes * 60_000;
    call.end_reason = 'INSUFFICIENT_BALANCE';

    return {
      call: { ...call },
      elapsedSeconds: Math.floor((call.ended_at - call.started_at) / 1000),
      remainingBalance: user.balance,
      chargedThisBeat: cost,
    };
  }

  return {
    call: { ...call },
    elapsedSeconds,
    remainingBalance: user.balance,
    chargedThisBeat: cost,
  };
}

/**
 * Ends an active call manually (idempotent if already ended).
 */
export function endCall(
  db: PulseStore,
  callId: number,
  callerId: number,
  nowMs = Date.now()
) {
  const call = db.callsById.get(callId);
  if (!call || call.caller_id !== callerId) {
    throw new Error('CALL_NOT_FOUND');
  }

  if (call.status === 'ACTIVE') {
    // Settle any started-but-unbilled minute before hanging up
    // (may itself auto-end the call if the wallet can't cover it)
    processHeartbeat(db, callId, callerId, nowMs);
  }

  if (call.status === 'ACTIVE') {
    call.status = 'ENDED';
    call.ended_at = nowMs;
    call.end_reason = 'USER_ENDED';
  }

  const user = db.usersById.get(callerId)!;
  const elapsedSeconds = Math.max(
    0,
    Math.floor(((call.ended_at ?? nowMs) - call.started_at) / 1000)
  );

  return {
    call: { ...call },
    elapsedSeconds,
    remainingBalance: user.balance,
  };
}