# Pulse — Paid Audio-Call Prototype

> **Assessment:** `KNV-ENG-2026-001` · **Chosen Track:** React Native with Expo (TypeScript) + Node.js / TypeScript

Pulse is a compact paid audio-call app where a caller tops up wallet credits and calls a seeded listener at **₹1 per started minute** (with mocked audio). The **server is the single source of truth** for wallet balance, elapsed duration, and auto-ending calls at `₹0`.

---

## Architecture at a Glance

```text
Mobile App (Expo)                         Backend Server (Express + TS)
─────────────────                         ─────────────────────────────
1. Send Mock OTP  ─── POST /auth/otp/request ───▶ Generates 6-digit dev OTP
2. Verify & Login ─── POST /auth/otp/verify  ───▶ Issues JWT + loads wallet (₹0)
3. Top Up Wallet  ─── POST /wallet/topups    ───▶ Credits balance
4. Tap "Call"     ─── POST /calls            ───▶ Debits ₹1 (Min 1), double-tap safe
5. Every 15s      ─── POST /calls/:id/heartbeat ▶ Checks elapsed time from server clock
                                                   • Same minute  → ₹0 charged
                                                   • New minute   → Debits ₹1
                                                   • Balance ₹0   → Auto-ends call
```

---

## Seeded Test Accounts

Created automatically on server startup (`backend/src/db.ts`):

| Role | Identifier | Starting State |
| :--- | :--- | :--- |
| **Caller** | `+910000000001` | Wallet balance: **₹0** |
| **Listener** | `Asha` | Online, auto-accepts calls (`₹1/min`) |

---

## Quick Start

### 1. Backend (`Node.js + TypeScript`)

```bash
cd backend
npm install
npm test        # Runs all 4 billing & safety tests
npm run dev     # Starts API on http://localhost:4000 (0.0.0.0)
```

### 2. Mobile Client (`React Native + Expo`)

```bash
cd mobile
npm install
npm run web     # Opens in browser (use http://localhost:4000 as Backend URL)
```

> **Testing on a physical phone (Expo Go):** Run `npx expo start`, connect your phone and laptop to the same Wi-Fi, scan the QR code, and set **Backend URL** on the login screen to `http://<YOUR_LAPTOP_LAN_IP>:4000`.

---

## How to Test the Full Flow

1. On the Login screen, tap **Send Mock OTP** for `+910000000001` (the 6-digit code appears on screen and in the backend terminal).
2. Tap **Verify & Continue** — your wallet starts at **₹0**.
3. Tap **+ ₹1** (or **+ ₹2** / **+ ₹5**) to top up your wallet.
4. Tap **Call** next to **Asha**.
5. Watch the **Remaining** and **Billed** counters sync from the server every 15 seconds:
   - At `00:15`, `00:30`, `00:45` → balance stays the same (still Minute 1).
   - At `01:00+` → if you topped up ₹1, the server auto-ends the call at **₹0** with no extra debit; if you topped up ₹2+, it debits ₹1 for Minute 2.

---

## Automated Tests (`backend/tests/billing.test.ts`)

Run `npm test` inside `backend/`:

1. **Same-minute double heartbeat & 61s billing:** Two heartbeats at `15s` and `30s` charge `₹0` extra; at `61s` (Minute 2), total billed is `₹2`.
2. **Auto-end at zero balance:** With `₹1` balance, the call stays `ACTIVE` at `30s` and auto-ends at `61s` (`end_reason: INSUFFICIENT_BALANCE`) with `₹0` balance and no extra debit.
3. **Double-tap protection:** Duplicate `POST /calls` requests with the same `Idempotency-Key` return the existing call without double-charging.
4. **Expired OTP rejection:** Verifying an OTP after the 5-minute TTL returns `401`.

---

## API Reference

| Method | Endpoint | Request Body / Headers | Behavior |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/otp/request` | `{ "phone": "+910000000001" }` | Returns `dev_otp` (5-min TTL) and logs to console |
| `POST` | `/auth/otp/verify` | `{ "phone", "code" }` | Verifies OTP (one-time use) and returns `{ token, user }` |
| `GET` | `/listeners` | `Authorization: Bearer <token>` | Lists available listeners (`Asha`) |
| `GET` | `/wallet` | `Authorization: Bearer <token>` | Returns `{ balance }` |
| `POST` | `/wallet/topups` | `{ "amount": 5 }` | Credits wallet with a positive integer amount |
| `POST` | `/calls` | `{ "listener_id": 1 }`, `Idempotency-Key` | Debits `₹1` on connect; double-tap safe |
| `POST` | `/calls/:id/heartbeat` | `Authorization: Bearer <token>` | Bills new started minutes; auto-ends at `₹0` |
| `POST` | `/calls/:id/end` | `Authorization: Bearer <token>` | Ends active call and returns final summary |

---

## Project Structure

```text
pulse/
├── backend/
│   ├── src/
│   │   ├── db.ts         # In-memory store + seeded caller & listener
│   │   ├── billing.ts    # Start call, per-minute heartbeat math, auto-end
│   │   ├── app.ts        # Express routes & JWT auth middleware
│   │   └── server.ts     # HTTP server entry point (port 4000)
│   └── tests/
│       └── billing.test.ts
├── mobile/
│   ├── App.tsx           # 4-screen Expo UI + 15s heartbeat loop
│   └── src/api.ts        # Typed fetch client
├── README.md
└── NOTES.md
```
