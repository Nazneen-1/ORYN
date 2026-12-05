# ORYN
**Ideas Into Experiences.**

[![Live Demo](https://img.shields.io/badge/Live_Demo-oryn--ideas--into--experiences.vercel.app-000000?style=for-the-badge&logo=vercel&logoColor=white)](https://oryn-ideas-into-experiences.vercel.app/)

A limited-capacity workshop booking platform where seat holds, TTL expirations, idempotent confirmations, ownership checks, and inventory reconciliation are enforced inside PostgreSQL transactions and RLS policies.

## Stack
React • TypeScript • Vite • Tailwind CSS • Supabase (PostgreSQL + Auth) • Vitest • Vercel

## Guarantees
- **G1 — No oversell:** `place_hold` locks the workshop row (`SELECT ... FOR UPDATE`) before checking capacity.
- **G2 — Auto-expiring holds:** Lapsed holds expire lazily via database `TIMESTAMPTZ` and `NOW()`.
- **G3 — Idempotent confirm:** `UNIQUE (user_id, idempotency_key)` returns the original booking on retries.
- **G4 — Owners only:** Direct table writes are revoked; RPCs and RLS enforce `auth.uid()`.
- **G5 — Exact reconciliation:** Availability is computed dynamically (`capacity - active_holds - confirmed_bookings`).

## Quickstart
1. Run `supabase/migrations/001_init.sql` in your Supabase SQL Editor.
2. Copy `.env.example` to `.env` and add `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`.
3. Install, run, and test:
```bash
npm install
npm run dev
npx vitest run
```
