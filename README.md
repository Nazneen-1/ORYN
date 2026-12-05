# ORYN

**Ideas Into Experiences.**

ORYN is a limited-capacity workshop booking platform built to satisfy the Snovasys hiring challenge. All seat reservations, hold expirations, idempotent confirmations, ownership checks, and inventory reconciliation are enforced inside PostgreSQL transactions and row-level security policies.

---

## Tech Stack

- **Frontend:** React, TypeScript, Vite, Tailwind CSS
- **Auth & Database:** Supabase Auth + Supabase PostgreSQL
- **Concurrency & Business Logic:** PostgreSQL `SECURITY DEFINER` RPC functions + RLS
- **Testing:** Vitest (integration & concurrency suite against real Supabase PostgreSQL)
- **Deployment:** Vercel

---

## Guarantees Implemented

| Guarantee | How ORYN Enforces It |
|---|---|
| **G1 — No oversell, ever** | `place_hold` acquires an exclusive row lock (`SELECT ... FOR UPDATE`) on the target `workshops` row inside a PostgreSQL transaction before computing available seats and inserting the hold, backed by `CHECK (capacity > 0)` and `CHECK (seats > 0)`. |
| **G2 — Holds release themselves** | All time comparisons use database `TIMESTAMPTZ` and PostgreSQL `NOW()`. Reads (`list_workshops`, `get_my_bookings`) and writes (`place_hold`) lazily transition lapsed holds to `EXPIRED` (`FOR UPDATE SKIP LOCKED` on reads), and availability queries always filter `status = 'ACTIVE' AND expires_at > NOW()`. |
| **G3 — Confirm is idempotent** | `bookings` enforces `UNIQUE (user_id, idempotency_key)`. Inside `confirm_hold`, after locking `workshops` and `holds` (`FOR UPDATE`) and verifying ownership, `(user_id, idempotency_key)` is checked before inspecting hold status/expiry—so sequential or concurrent retries return the original booking, while reusing the key for a different hold is rejected. |
| **G4 — Owners only** | Direct table writes from client roles are revoked. All RPCs derive the caller exclusively from `auth.uid()` and reject non-owners (`42501`), while RLS `SELECT` policies restrict `holds` and `bookings` to `user_id = auth.uid()`. |
| **G5 — Books reconcile** | No mutable availability counter is stored. `available = capacity - active_holds - confirmed_bookings` is calculated directly from `holds` and `bookings` under the workshop row lock. |

---

## Project Structure

```text
supabase/migrations/001_init.sql   # Schema, constraints, RLS, and RPC functions
src/types/booking.ts               # Domain types
src/lib/supabase.ts                # Supabase client initialization
src/lib/api.ts                     # Typed wrappers for PostgreSQL RPCs
src/lib/idempotency.ts             # Client-side confirm idempotency key persistence
src/lib/time.ts                    # Countdown and timestamp helpers
src/hooks/useAuth.ts               # Supabase Auth session hook
src/components/AuthView.tsx        # Sign up / Login screen
src/components/WorkshopsView.tsx   # Workshop creation, live listing, and hold flow
src/components/MyBookingsView.tsx  # User holds (with TTL countdown) and bookings
tests/booking.integration.test.ts  # Real Supabase PostgreSQL concurrency & guarantee tests
```

---

## Local Setup

### 1. Prerequisites & Clone

- Node.js 20+
- A Supabase project (PostgreSQL + Auth enabled)

```bash
git clone <your-repo-url>
cd ORYN
```

### 2. Apply the Database Migration

Open your Supabase Dashboard $\rightarrow$ **SQL Editor** (or use Supabase CLI) and execute:

```text
supabase/migrations/001_init.sql
```

This creates `public.workshops`, `public.holds`, `public.bookings`, enables RLS, revokes direct client mutations, and installs all 7 PostgreSQL RPC functions (`create_workshop`, `list_workshops`, `place_hold`, `confirm_hold`, `cancel_hold`, `cancel_booking`, `get_my_bookings`).

> **Note for Reviewers & Self-Hosters (Supabase Auth):** Disable **Confirm email** under **Authentication $\rightarrow$ Providers $\rightarrow$ Email** in your Supabase Dashboard for instant sign-up testing without an email verification link. When email confirmation is enabled, ORYN displays a confirmation notice prompting the user to check their email before logging in.

### 3. Configure Environment Variables

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Fill in:

- `VITE_SUPABASE_URL` — Project URL from Supabase Settings $\rightarrow$ API
- `VITE_SUPABASE_ANON_KEY` — `anon` public key from Supabase Settings $\rightarrow$ API
- `SUPABASE_SERVICE_ROLE_KEY` — `service_role` key (used **only** by the Vitest suite to provision and clean up temporary test users; never shipped in the frontend)

### 4. Install Dependencies & Run Dev Server

```bash
npm install
npm run dev
```

---

## Running Tests & Build Checks

Typecheck and production build:

```bash
npm run typecheck
npm run build
```

Run the real Supabase PostgreSQL integration & concurrency test suite (requires `.env` or `.env.test` with the keys above and `001_init.sql` applied):

```bash
npx vitest run
```

---

## Deploying to Vercel

1. Push the private repository to GitHub.
2. Import the repository in **Vercel** (Framework Preset: **Vite**).
3. Add Environment Variables in Vercel Project Settings:
   - `VITE_SUPABASE_URL`
   - `VITE_SUPABASE_ANON_KEY`
   *(Do **not** add `SUPABASE_SERVICE_ROLE_KEY` to Vercel frontend env vars.)*
4. Deploy. `vercel.json` is configured for SPA routing.
