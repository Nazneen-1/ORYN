# ORYN — AI Prompts & Engineering Log

This log records genuine issues, incorrect assumptions, and fixes made during the development of **ORYN**.

---

## Entry 1 — Stack Selection & Auth Architecture Alignment
- **Date:** 2026-12-05
- **What was asked:** Analyse the challenge requirements and recommend the simplest suitable stack and architecture for ORYN.
- **What the AI produced:** Initially recommended Next.js App Router + raw `pg` + Neon PostgreSQL with custom `crypto.scrypt` password hashing and HMAC-signed session cookies.
- **What was wrong:** It did not align with the approved Supabase-centric stack (React + TypeScript + Vite + Supabase Auth + Supabase PostgreSQL RPCs), and it introduced custom session/cookie plumbing instead of using Supabase Auth + database-side `auth.uid()` and RLS.
- **What was changed:** Switched the entire architecture to React + TypeScript + Vite + Tailwind CSS backed by Supabase Auth and `SECURITY DEFINER` PostgreSQL RPC functions that read `auth.uid()` directly inside the database.
- **Commit:** `23b9e70`

---

## Entry 2 — Idempotency Check Ordering Under Concurrent Confirm Races (G3)
- **Date:** 2026-12-05
- **What was asked:** Design the `confirm_hold` transaction so concurrent identical confirmation retries never create duplicate bookings and never falsely reject a valid retry.
- **What the AI produced:** Initially proposed checking `(user_id, idempotency_key)` before acquiring `FOR UPDATE` locks and relying on catching unique constraint error `23505` if two identical requests raced.
- **What was wrong:** Under two concurrent `confirm_hold` calls for the same hold and key, Request B could pass the pre-lock check before Request A committed, block on the row lock, then wake up after Request A committed `holds.status = 'CONFIRMED'` and fail the `status = 'ACTIVE'` check (or hit `23505`) instead of returning the committed booking cleanly.
- **What was changed:** In `public.confirm_hold` (`supabase/migrations/001_init.sql`), after acquiring `FOR UPDATE` locks on `workshops` and `holds` and verifying ownership (`v_hold.user_id = v_user_id`), the function queries `public.bookings` for `(v_user_id, v_key)` **before** checking hold status or expiry—returning the existing booking if `hold_id` matches and rejecting with `23505` if the key belongs to a different hold.
- **Commit:** `23b9e70`

---

## Entry 3 — Avoiding Deadlocks in Lazy Expiry on Read (G2)
- **Date:** 2026-12-05
- **What was asked:** Implement lazy hold expiry inside read RPCs (`list_workshops` and `get_my_bookings`) without introducing lock contention or deadlocks with concurrent `place_hold` / `confirm_hold` transactions.
- **What the AI produced:** First drafted an unconditional `UPDATE public.holds SET status = 'EXPIRED' WHERE status = 'ACTIVE' AND expires_at <= NOW()` inside `list_workshops()`.
- **What was wrong:** Updating `holds` rows across multiple workshops in arbitrary order without holding the parent `workshops` row lock can contend with or deadlock against concurrent write transactions locking `workshops -> holds`.
- **What was changed:** Updated `list_workshops()` and `get_my_bookings()` in `supabase/migrations/001_init.sql` to select lapsed holds using `FOR UPDATE SKIP LOCKED` before setting `status = 'EXPIRED'`, while still computing `active_holds` with `expires_at > NOW()` so reads never block writers and never count expired holds.
- **Commit:** `23b9e70`

---

## Entry 4 — TypeScript Environment Type Definitions (`ImportMeta.env` & `process.env`)
- **Date:** 2026-12-05
- **What was asked:** Run `npm run typecheck` across `src/` and `tests/`.
- **What the AI produced:** Wrote `src/lib/supabase.ts` using `import.meta.env` and `tests/booking.integration.test.ts` using `process.env` without adding Vite client types or Node types.
- **What was wrong:** `tsc --noEmit` failed with `TS2339: Property 'env' does not exist on type 'ImportMeta'` and `TS2580: Cannot find name 'process'`.
- **What was changed:** Added `src/vite-env.d.ts` (`/// <reference types="vite/client" />`) and installed `@types/node` as a devDependency so strict TypeScript checking passes across both app and test code.
- **Commits:** `79c686e`, `66171c0`

---

## Entry 5 — Client-Side Idempotency Key Reuse Across Confirm Retries (G3)
- **Date:** 2026-12-05
- **What was asked:** Wire the Confirm action in `WorkshopsView` and `MyBookingsView` to `confirm_hold`.
- **What the AI produced:** Considered generating a fresh `crypto.randomUUID()` inside the button click handler on each click.
- **What was wrong:** Generating a new UUID on every click breaks client-side retry idempotency: if a request fails mid-flight or the user retries on the same hold, a fresh UUID causes the server to treat the retry as a new attempt rather than an idempotent retry.
- **What was changed:** Created `src/lib/idempotency.ts` (`getOrCreateConfirmKey(holdId)` and `clearConfirmKey(holdId)` backed by `sessionStorage`) so every confirmation attempt and retry for a given `holdId` sends the exact same `idempotency_key` until confirmation succeeds.
- **Commit:** `06d5d3f`

---

## Entry 6 — Live Supabase Authorization Rejection Layer for `anon` RPC Calls (G4)
- **Date:** 2026-12-05
- **What was asked:** Verify `001_init.sql` against live Supabase PostgreSQL by running the Vitest integration suite (`npx vitest run`).
- **What the AI produced:** In `tests/booking.integration.test.ts`, the unauthenticated RPC test asserted that calling `listWorkshops(anonClient)` and `placeHold(anonClient, ...)` would fail with `/authentication/i`, assuming PostgreSQL would enter the PL/pgSQL body and hit `IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'`.
- **What was wrong:** Because `001_init.sql` revokes `EXECUTE` on all booking RPCs from `PUBLIC` and `anon`, PostgreSQL rejected the `anon` client at the privilege layer before entering the function body, returning `permission denied for function list_workshops`.
- **What was changed:** Preserved the strict `REVOKE ALL ... FROM PUBLIC, anon` database grants and updated the test assertion in `tests/booking.integration.test.ts` to match `/permission denied|authentication/i`. Re-ran `npx vitest run` against live Supabase and verified all 7 integration tests passed.
- **Commit:** `6427047`

---

## Entry 7 — Silent `service_role` Cleanup Failure & Foreign-Key Delete Ordering
- **Date:** 2026-12-05
- **What was asked:** Harden `tests/booking.integration.test.ts` with a `beforeAll` cleanup for orphaned `[TEST] %` workshops and provide SQL to delete leftover test data from Supabase.
- **What the AI produced:** Initially omitted explicit `GRANT ALL ... TO service_role` in `001_init.sql` (assuming `service_role` inherited table grants automatically) and did not check `{ error }` on `adminClient` deletes in `afterAll`.
- **What was wrong:** `afterAll` silently failed with `permission denied for table workshops`, leaving `[TEST] %` workshops behind—which in turn blocked `deleteUser` via `workshops.created_by REFERENCES auth.users(id) ON DELETE RESTRICT`. Additionally, `bookings.hold_id` uses `ON DELETE RESTRICT`, so deleting `workshops` before `bookings` fails on foreign keys.
- **What was changed:** Added explicit `GRANT ALL ON public.workshops/holds/bookings TO service_role;` in `supabase/migrations/001_init.sql`, created `supabase/cleanup_test_data.sql` deleting in FK-safe order (`bookings` -> `holds` -> `workshops` -> test users), and added error-checked `cleanupTestWorkshops` in both `beforeAll` and `afterAll` in `tests/booking.integration.test.ts`.
- **Commit:** `781ea3f`
