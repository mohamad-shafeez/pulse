import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createDb } from '../src/db';
import { createApp } from '../src/app';

async function setupTest(initialNow = 1_700_000_000_000) {
  let fakeNow = initialNow;
  const db = createDb();
  const app = createApp(db, () => fakeNow);

  const otpReq = await request(app)
    .post('/auth/otp/request')
    .send({ phone: '+910000000001' })
    .expect(200);

  const verify = await request(app)
    .post('/auth/otp/verify')
    .send({ phone: '+910000000001', code: otpReq.body.dev_otp })
    .expect(200);

  const token = verify.body.token as string;
  const listeners = await request(app)
    .get('/listeners')
    .set('Authorization', `Bearer ${token}`)
    .expect(200);

  const ashaId = listeners.body.listeners[0].id as number;

  return {
    app,
    token,
    ashaId,
    advanceSeconds: (seconds: number) => {
      fakeNow += seconds * 1000;
    },
  };
}

describe('Pulse Billing & Call Engine', () => {
  it('REQUIRED 1: double heartbeat in the same minute results in only one charge, and 61s bills ₹2', async () => {
    const { app, token, ashaId, advanceSeconds } = await setupTest();

    const initialWallet = await request(app)
      .get('/wallet')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(initialWallet.body.balance).toBe(0);

    await request(app)
      .post('/wallet/topups')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 5 })
      .expect(200);

    const startRes = await request(app)
      .post('/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({ listener_id: ashaId })
      .expect(201);

    const callId = startRes.body.call.id;
    expect(startRes.body.remaining_balance).toBe(4);
    expect(startRes.body.total_charged).toBe(1);

    // Heartbeat 1 at 15s (same minute -> ₹0 charged)
    advanceSeconds(15);
    const hb1 = await request(app)
      .post(`/calls/${callId}/heartbeat`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(hb1.body.remaining_balance).toBe(4);
    expect(hb1.body.charged_this_beat).toBe(0);
    expect(hb1.body.total_charged).toBe(1);

    // Heartbeat 2 at 30s (same minute -> ₹0 charged)
    advanceSeconds(15);
    const hb2 = await request(app)
      .post(`/calls/${callId}/heartbeat`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(hb2.body.remaining_balance).toBe(4);
    expect(hb2.body.charged_this_beat).toBe(0);
    expect(hb2.body.total_charged).toBe(1);

    // Heartbeat 3 at 61s -> minute 2 started -> ₹1 charged (₹2 total, ₹3 left)
    advanceSeconds(31);
    const hb3 = await request(app)
      .post(`/calls/${callId}/heartbeat`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(hb3.body.status).toBe('ACTIVE');
    expect(hb3.body.elapsed_seconds).toBe(61);
    expect(hb3.body.remaining_balance).toBe(3);
    expect(hb3.body.charged_this_beat).toBe(1);
    expect(hb3.body.total_charged).toBe(2);
  });

  it('REQUIRED 2: call auto-ends at zero balance with no extra debit', async () => {
    const { app, token, ashaId, advanceSeconds } = await setupTest();

    await request(app)
      .post('/wallet/topups')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 1 })
      .expect(200);

    const startRes = await request(app)
      .post('/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({ listener_id: ashaId })
      .expect(201);

    const callId = startRes.body.call.id;
    expect(startRes.body.remaining_balance).toBe(0);

    // At 30s -> caller paid for minute 1, so call remains ACTIVE
    advanceSeconds(30);
    const midBeat = await request(app)
      .post(`/calls/${callId}/heartbeat`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(midBeat.body.status).toBe('ACTIVE');
    expect(midBeat.body.remaining_balance).toBe(0);

    // At 61s -> minute 2 starts, balance is ₹0 -> auto-end with NO extra debit
    advanceSeconds(31);
    const endBeat = await request(app)
      .post(`/calls/${callId}/heartbeat`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(endBeat.body.status).toBe('ENDED');
    expect(endBeat.body.call.end_reason).toBe('INSUFFICIENT_BALANCE');
    expect(endBeat.body.remaining_balance).toBe(0);
    expect(endBeat.body.charged_this_beat).toBe(0);
    expect(endBeat.body.total_charged).toBe(1);

    const walletAfter = await request(app)
      .get('/wallet')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(walletAfter.body.balance).toBe(0);
  });

  it('prevents double-tap from creating two calls or double-charging', async () => {
    const { app, token, ashaId } = await setupTest();

    await request(app)
      .post('/wallet/topups')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 5 })
      .expect(200);

    const first = await request(app)
      .post('/calls')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'double-tap-key-1')
      .send({ listener_id: ashaId })
      .expect(201);

    const second = await request(app)
      .post('/calls')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'double-tap-key-1')
      .send({ listener_id: ashaId })
      .expect(200);

    expect(second.body.call.id).toBe(first.body.call.id);
    expect(second.body.remaining_balance).toBe(4);
  });

  it('rejects expired OTPs after 5-minute TTL', async () => {
    let fakeNow = 1_700_000_000_000;
    const db = createDb();
    const app = createApp(db, () => fakeNow);

    const otpReq = await request(app)
      .post('/auth/otp/request')
      .send({ phone: '+910000000001' })
      .expect(200);

    fakeNow += 6 * 60 * 1000;

    await request(app)
      .post('/auth/otp/verify')
      .send({ phone: '+910000000001', code: otpReq.body.dev_otp })
      .expect(401);
  });

  it('bills the started minute when the user hangs up at 61s with no heartbeat in between', async () => {
    const { app, token, ashaId, advanceSeconds } = await setupTest();

    await request(app)
      .post('/wallet/topups')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: 5 })
      .expect(200);

    const start = await request(app)
      .post('/calls')
      .set('Authorization', `Bearer ${token}`)
      .send({ listener_id: ashaId })
      .expect(201);

    advanceSeconds(61);
    const end = await request(app)
      .post(`/calls/${start.body.call.id}/end`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(end.body.status).toBe('ENDED');
    expect(end.body.total_charged).toBe(2);
    expect(end.body.remaining_balance).toBe(3);
  });
});
