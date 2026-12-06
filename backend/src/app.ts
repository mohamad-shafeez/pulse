import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import jwt from 'jsonwebtoken';
import type { PulseStore } from './db';
import { startCall, processHeartbeat, endCall } from './billing';

const JWT_SECRET = process.env.JWT_SECRET || 'pulse-dev-secret';
const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes

interface AuthRequest extends Request {
  userId?: number;
}

export function createApp(
  db: PulseStore,
  getNow: () => number = () => Date.now()
) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  function requireAuth(req: AuthRequest, res: Response, next: NextFunction) {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Missing auth token' });
      return;
    }

    try {
      const token = header.slice(7);
      const payload = jwt.verify(token, JWT_SECRET) as { userId: number };
      if (!db.usersById.has(payload.userId)) {
        res.status(401).json({ error: 'User no longer exists' });
        return;
      }
      req.userId = payload.userId;
      next();
    } catch {
      res.status(401).json({ error: 'Invalid or expired token' });
    }
  }

  app.get('/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // 1. Request mock OTP
  app.post('/auth/otp/request', (req: Request, res: Response) => {
    const phone = String(req.body?.phone || '').trim();
    if (!phone) {
      res.status(400).json({ error: 'phone is required' });
      return;
    }

    const code = String(Math.floor(100000 + Math.random() * 900000));
    const expiresAt = getNow() + OTP_TTL_MS;

    db.otpByPhone.set(phone, { phone, code, expires_at: expiresAt });

    console.log(`[DEV SMS] OTP for ${phone}: ${code}`);
    res.json({
      message: 'OTP sent (mock)',
      dev_otp: code,
      expires_in_seconds: OTP_TTL_MS / 1000,
    });
  });

  // 2. Verify OTP and issue JWT
  app.post('/auth/otp/verify', (req: Request, res: Response) => {
    const phone = String(req.body?.phone || '').trim();
    const code = String(req.body?.code || '').trim();

    if (!phone || !code) {
      res.status(400).json({ error: 'phone and code are required' });
      return;
    }

    const row = db.otpByPhone.get(phone);
    if (!row || row.code !== code || getNow() > row.expires_at) {
      res.status(401).json({ error: 'Invalid or expired OTP' });
      return;
    }

    // One-time use: delete OTP after verification
    db.otpByPhone.delete(phone);

    let userId = db.userIdByPhone.get(phone);
    if (userId === undefined) {
      userId = db.nextUserId++;
      db.usersById.set(userId, { id: userId, phone, balance: 0 });
      db.userIdByPhone.set(phone, userId);
    }

    const user = db.usersById.get(userId)!;
    const token = jwt.sign({ userId: user.id }, JWT_SECRET, {
      expiresIn: '24h',
    });

    res.json({ token, user: { ...user } });
  });

  // 3. List seeded listeners
  app.get('/listeners', requireAuth, (_req: AuthRequest, res: Response) => {
    const listeners = Array.from(db.listenersById.values());
    res.json({ listeners });
  });

  // 4. Get caller wallet balance
  app.get('/wallet', requireAuth, (req: AuthRequest, res: Response) => {
    const user = db.usersById.get(req.userId!);
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }
    res.json({ balance: user.balance });
  });

  // 5. Mock wallet top-up
  app.post('/wallet/topups', requireAuth, (req: AuthRequest, res: Response) => {
    const amount = Number(req.body?.amount);
    if (!Number.isInteger(amount) || amount <= 0) {
      res.status(400).json({ error: 'amount must be a positive integer' });
      return;
    }

    const user = db.usersById.get(req.userId!);
    if (!user) {
      res.status(404).json({ error: 'User not found' });
      return;
    }

    user.balance += amount;
    res.json({ balance: user.balance, credited: amount });
  });

  // 6. Start a call (safe against double tap)
  app.post('/calls', requireAuth, (req: AuthRequest, res: Response) => {
    const listenerId = Number(req.body?.listener_id);
    const rawHeaderKey = req.headers['idempotency-key'];
    const headerKey = Array.isArray(rawHeaderKey) ? rawHeaderKey[0] : rawHeaderKey;
    const bodyKey =
      typeof req.body?.idempotency_key === 'string'
        ? req.body.idempotency_key
        : undefined;
    const idempotencyKey = headerKey || bodyKey;

    if (!Number.isInteger(listenerId)) {
      res.status(400).json({ error: 'listener_id is required' });
      return;
    }

    try {
      const result = startCall(
        db,
        req.userId!,
        listenerId,
        idempotencyKey,
        getNow()
      );
      res.status(result.deduplicated ? 200 : 201).json({
        call: result.call,
        status: result.call.status,
        elapsed_seconds: result.elapsedSeconds,
        remaining_balance: result.remainingBalance,
        total_charged: result.call.total_charged,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'UNKNOWN';
      if (message === 'LISTENER_NOT_FOUND') {
        res.status(404).json({ error: 'Listener not found' });
      } else if (message === 'INSUFFICIENT_BALANCE') {
        res.status(402).json({ error: 'Insufficient balance. Please top up first.' });
      } else {
        res.status(500).json({ error: 'Failed to start call' });
      }
    }
  });

  // 7. Call heartbeat (~15s from client)
  app.post(
    '/calls/:id/heartbeat',
    requireAuth,
    (req: AuthRequest, res: Response) => {
      const callId = Number(req.params.id);
      if (!Number.isInteger(callId)) {
        res.status(400).json({ error: 'Invalid call id' });
        return;
      }

      try {
        const result = processHeartbeat(db, callId, req.userId!, getNow());
        res.json({
          call: result.call,
          status: result.call.status,
          elapsed_seconds: result.elapsedSeconds,
          remaining_balance: result.remainingBalance,
          charged_this_beat: result.chargedThisBeat,
          total_charged: result.call.total_charged,
        });
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'UNKNOWN';
        if (message === 'CALL_NOT_FOUND') {
          res.status(404).json({ error: 'Call not found' });
        } else {
          res.status(500).json({ error: 'Heartbeat failed' });
        }
      }
    }
  );

  // 8. End call
  app.post('/calls/:id/end', requireAuth, (req: AuthRequest, res: Response) => {
    const callId = Number(req.params.id);
    if (!Number.isInteger(callId)) {
      res.status(400).json({ error: 'Invalid call id' });
      return;
    }

    try {
      const result = endCall(db, callId, req.userId!, getNow());
      res.json({
        call: result.call,
        status: result.call.status,
        elapsed_seconds: result.elapsedSeconds,
        remaining_balance: result.remainingBalance,
        total_charged: result.call.total_charged,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'UNKNOWN';
      if (message === 'CALL_NOT_FOUND') {
        res.status(404).json({ error: 'Call not found' });
      } else {
        res.status(500).json({ error: 'Failed to end call' });
      }
    }
  });

  return app;
}
