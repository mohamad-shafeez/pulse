# Design Notes — Pulse

## Key Design Decisions

1. **Debit-on-Connect (instead of Hold-on-Start)**
   When a user starts a call (`POST /calls`), the server checks that they have at least `₹1` and immediately deducts `₹1` for the first minute (`billed_minutes = 1`). I chose this over a separate "hold" ledger because it keeps the wallet state simple, easy to audit, and guarantees nobody can enter a call with `₹0`.

2. **Server as the Single Source of Truth**
   The mobile app never calculates prices or decides when a call should end. Every 15 seconds it simply pings `POST /calls/:id/heartbeat`. The server calculates elapsed seconds from its own `started_at` timestamp, figures out which started minute the call is in (`Math.floor(elapsedSeconds / 60) + 1`), and compares that against `billed_minutes`:
   - If we are still in the same minute (`minutesToBill <= 0`), nothing is charged.
   - If a new minute has started and the user has enough balance, `₹1` is deducted.
   - If a new minute has started and the balance is `₹0`, the server marks the call as `ENDED` (`INSUFFICIENT_BALANCE`) without touching the balance.

3. **Zero-Config In-Memory Store & Double-Tap Protection**
   - I used a synchronous TypeScript in-memory store (`PulseStore` in `backend/src/db.ts`) so anyone reviewing the repo can run `npm install && npm test` on any OS or Node version without C++ build tools or `.env` setup. Because Node executes synchronous code in a single turn without interleaving, two heartbeats cannot race and double-charge.
   - To prevent double-taps on **Call**, the mobile app locks the button immediately with a `useRef` guard and sends an `Idempotency-Key` header. On the backend, `startCall` checks both that key and whether the caller already has an `ACTIVE` call.

4. **Controllable Clock for Fast Tests**
   `createApp(db, getNow)` accepts a clock function (defaulting to `Date.now`). In tests, we pass a fake clock so we can jump forward 15s, 30s, and 61s in a few milliseconds instead of waiting in real time.

---

## One Thing AI Got Wrong That I Fixed by Hand

In the first version of the heartbeat billing code, the AI ended the call immediately whenever `user.balance === 0` after a debit.

That created a real bug: if a caller topped up `₹1` and started a call, their balance went from `₹1` to `₹0` right on connect (paying for Minute 1). Then, just 15 seconds later, the very first heartbeat saw `balance === 0` and disconnected the call at `00:15`—cheating the user out of the remaining 45 seconds they had already paid for.

I fixed this by checking `minutesToBill = startedMinutes - call.billed_minutes` **before** checking the balance. As long as `minutesToBill <= 0`, the caller stays connected through their already-paid minute. Only when the next minute actually begins (`60s+`, so `minutesToBill > 0`) and `user.balance < cost` does the server auto-end the call with no extra debit.
