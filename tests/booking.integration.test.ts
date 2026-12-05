import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  cancelBooking,
  cancelHold,
  confirmHold,
  createWorkshop,
  getMyBookings,
  listWorkshops,
  placeHold,
} from "../src/lib/api";
import type { WorkshopAvailability } from "../src/types/booking";

dotenv.config({ path: ".env.test" });
dotenv.config({ path: ".env" });

const supabaseUrl = process.env.VITE_SUPABASE_URL?.trim();
const supabaseAnonKey = process.env.VITE_SUPABASE_ANON_KEY?.trim();
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

function requireEnv(): {
  url: string;
  anonKey: string;
  serviceKey: string;
} {
  const missing: string[] = [];
  if (!supabaseUrl) missing.push("VITE_SUPABASE_URL");
  if (!supabaseAnonKey) missing.push("VITE_SUPABASE_ANON_KEY");
  if (!serviceRoleKey) missing.push("SUPABASE_SERVICE_ROLE_KEY");
  if (missing.length > 0) {
    throw new Error(
      `Cannot run real Supabase integration tests. Missing env vars: ${missing.join(
        ", "
      )}. Copy .env.example to .env (or .env.test) and apply supabase/migrations/001_init.sql first.`
    );
  }
  return {
    url: supabaseUrl!,
    anonKey: supabaseAnonKey!,
    serviceKey: serviceRoleKey!,
  };
}

async function createAuthenticatedUserClient(
  admin: SupabaseClient,
  url: string,
  anonKey: string,
  tag: string
): Promise<{ client: SupabaseClient; userId: string }> {
  const email = `oryn-test-${tag}-${crypto.randomUUID().slice(0, 8)}@example.com`;
  const password = `OrynTest!${crypto.randomUUID()}`;

  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  if (createError || !created.user) {
    throw new Error(`Failed to create test user: ${createError?.message}`);
  }

  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password,
  });
  if (signInError) {
    throw new Error(`Failed to sign in test user: ${signInError.message}`);
  }

  return { client, userId: created.user.id };
}

function assertBooksReconcile(w: WorkshopAvailability): void {
  expect(w.active_holds).toBeGreaterThanOrEqual(0);
  expect(w.confirmed_bookings).toBeGreaterThanOrEqual(0);
  expect(w.available).toBeGreaterThanOrEqual(0);
  expect(w.active_holds + w.confirmed_bookings).toBeLessThanOrEqual(w.capacity);
  expect(w.available).toBe(w.capacity - w.active_holds - w.confirmed_bookings);
}

async function cleanupTestWorkshops(
  admin: SupabaseClient,
  workshopIds: string[]
): Promise<void> {
  if (workshopIds.length === 0) return;
  const { error: bookingsError } = await admin
    .from("bookings")
    .delete()
    .in("workshop_id", workshopIds);
  if (bookingsError) {
    throw new Error(`Failed to clean test bookings: ${bookingsError.message}`);
  }

  const { error: holdsError } = await admin
    .from("holds")
    .delete()
    .in("workshop_id", workshopIds);
  if (holdsError) {
    throw new Error(`Failed to clean test holds: ${holdsError.message}`);
  }

  const { error: workshopsError } = await admin
    .from("workshops")
    .delete()
    .in("id", workshopIds);
  if (workshopsError) {
    throw new Error(`Failed to clean test workshops: ${workshopsError.message}`);
  }
}

describe("ORYN Booking Guarantees (Real Supabase PostgreSQL)", () => {
  let adminClient: SupabaseClient;
  let anonClient: SupabaseClient;
  let userA: SupabaseClient;
  let userB: SupabaseClient;
  let userAId: string;
  let userBId: string;
  const createdWorkshopIds: string[] = [];

  beforeAll(async () => {
    const env = requireEnv();

    adminClient = createClient(env.url, env.serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    anonClient = createClient(env.url, env.anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Clean up any orphaned [TEST] % workshops left behind by interrupted runs.
    const { data: orphanedWorkshops, error: orphanError } = await adminClient
      .from("workshops")
      .select("id")
      .like("name", "[TEST] %");
    if (orphanError) {
      throw new Error(
        `Failed to query orphaned test workshops: ${orphanError.message}`
      );
    }
    if (orphanedWorkshops && orphanedWorkshops.length > 0) {
      await cleanupTestWorkshops(
        adminClient,
        orphanedWorkshops.map((w) => w.id)
      );
    }

    const a = await createAuthenticatedUserClient(
      adminClient,
      env.url,
      env.anonKey,
      "user-a"
    );
    const b = await createAuthenticatedUserClient(
      adminClient,
      env.url,
      env.anonKey,
      "user-b"
    );
    userA = a.client;
    userAId = a.userId;
    userB = b.client;
    userBId = b.userId;
  });

  afterAll(async () => {
    if (!adminClient) return;
    await cleanupTestWorkshops(adminClient, createdWorkshopIds);
    if (userAId) {
      const { error } = await adminClient.auth.admin.deleteUser(userAId);
      if (error) throw new Error(`Failed to delete test user A: ${error.message}`);
    }
    if (userBId) {
      const { error } = await adminClient.auth.admin.deleteUser(userBId);
      if (error) throw new Error(`Failed to delete test user B: ${error.message}`);
    }
  });

  async function makeWorkshop(name: string, capacity: number) {
    const workshop = await createWorkshop(userA, `[TEST] ${name}`, capacity);
    createdWorkshopIds.push(workshop.id);
    expect(workshop.created_by).toBe(userAId);
    return workshop;
  }

  async function getWorkshop(client: SupabaseClient, workshopId: string) {
    const list = await listWorkshops(client);
    const found = list.find((w) => w.id === workshopId);
    expect(found).toBeDefined();
    assertBooksReconcile(found!);
    return found!;
  }

  it("G1: never oversells when two users race for the final seat", async () => {
    const workshop = await makeWorkshop("Final Seat Race", 1);

    const results = await Promise.allSettled([
      placeHold(userA, workshop.id, 1, 120),
      placeHold(userB, workshop.id, 1, 120),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const snapshot = await getWorkshop(userA, workshop.id);
    expect(snapshot.active_holds).toBe(1);
    expect(snapshot.available).toBe(0);
  });

  it("G1: handles 15 simultaneous hold requests without exceeding capacity", async () => {
    const capacity = 5;
    const workshop = await makeWorkshop("Concurrent Burst", capacity);

    const attempts = Array.from({ length: 15 }, (_, idx) =>
      placeHold(idx % 2 === 0 ? userA : userB, workshop.id, 1, 120)
    );

    const results = await Promise.allSettled(attempts);
    const succeeded = results.filter((r) => r.status === "fulfilled");
    const failed = results.filter((r) => r.status === "rejected");

    expect(succeeded).toHaveLength(capacity);
    expect(failed).toHaveLength(10);

    const snapshot = await getWorkshop(userA, workshop.id);
    expect(snapshot.active_holds).toBe(capacity);
    expect(snapshot.confirmed_bookings).toBe(0);
    expect(snapshot.available).toBe(0);
  });

  it("G2: automatically releases hold seats after TTL expires", async () => {
    const workshop = await makeWorkshop("TTL Expiry", 2);

    const hold = await placeHold(userA, workshop.id, 2, 2);
    const duringHold = await getWorkshop(userB, workshop.id);
    expect(duringHold.active_holds).toBe(2);
    expect(duringHold.available).toBe(0);

    // Wait for PostgreSQL NOW() to pass expires_at
    await new Promise((resolve) => setTimeout(resolve, 2600));

    const afterExpiry = await getWorkshop(userB, workshop.id);
    expect(afterExpiry.active_holds).toBe(0);
    expect(afterExpiry.available).toBe(2);

    // Confirming the expired hold must fail
    await expect(
      confirmHold(userA, hold.id, `expired-${crypto.randomUUID()}`)
    ).rejects.toThrow(/expired/i);

    // Another user can now claim the released seats
    const nextHold = await placeHold(userB, workshop.id, 2, 120);
    expect(nextHold.seats).toBe(2);
    const afterRebook = await getWorkshop(userB, workshop.id);
    expect(afterRebook.active_holds).toBe(2);
    expect(afterRebook.available).toBe(0);
  });

  it("G3: confirm is idempotent for sequential and concurrent retries, even past original TTL", async () => {
    const workshop = await makeWorkshop("Idempotent Confirm", 3);
    const hold = await placeHold(userA, workshop.id, 2, 2);
    const key = `confirm-${crypto.randomUUID()}`;

    // Concurrent identical confirm requests racing at once
    const [first, second] = await Promise.all([
      confirmHold(userA, hold.id, key),
      confirmHold(userA, hold.id, key),
    ]);

    expect(first.id).toBe(second.id);
    expect(first.hold_id).toBe(hold.id);
    expect(first.status).toBe("CONFIRMED");

    // Wait past the original 2s hold TTL and retry with the same key
    await new Promise((resolve) => setTimeout(resolve, 2400));
    const lateRetry = await confirmHold(userA, hold.id, key);
    expect(lateRetry.id).toBe(first.id);

    // Reusing the same idempotency key on a DIFFERENT hold must be rejected
    const hold2 = await placeHold(userA, workshop.id, 1, 120);
    await expect(confirmHold(userA, hold2.id, key)).rejects.toThrow(
      /different hold|idempotency/i
    );

    const snapshot = await getWorkshop(userA, workshop.id);
    expect(snapshot.confirmed_bookings).toBe(2);
    expect(snapshot.active_holds).toBe(1);
    expect(snapshot.available).toBe(0);
  });

  it("G4: enforces server-side ownership and authentication", async () => {
    const workshop = await makeWorkshop("Ownership Check", 4);
    const holdA = await placeHold(userA, workshop.id, 1, 120);

    // User B cannot confirm or cancel User A's hold
    await expect(
      confirmHold(userB, holdA.id, `steal-${crypto.randomUUID()}`)
    ).rejects.toThrow(/forbidden|own/i);
    await expect(cancelHold(userB, holdA.id)).rejects.toThrow(/forbidden|own/i);

    // User A confirms their hold
    const bookingA = await confirmHold(
      userA,
      holdA.id,
      `own-${crypto.randomUUID()}`
    );

    // User B cannot cancel User A's booking
    await expect(cancelBooking(userB, bookingA.id)).rejects.toThrow(
      /forbidden|own/i
    );

    // Unauthenticated client cannot call protected RPCs
    await expect(listWorkshops(anonClient)).rejects.toThrow(
      /permission denied|authentication/i
    );
    await expect(placeHold(anonClient, workshop.id, 1, 120)).rejects.toThrow(
      /permission denied|authentication/i
    );
  });

  it("G5: reconciles inventory across holds, confirms, hold cancels, and booking cancels", async () => {
    const workshop = await makeWorkshop("Full Lifecycle", 6);

    // 1. Hold 2 seats + 3 seats
    const hold1 = await placeHold(userA, workshop.id, 2, 120);
    const hold2 = await placeHold(userB, workshop.id, 3, 120);
    let snap = await getWorkshop(userA, workshop.id);
    expect(snap.active_holds).toBe(5);
    expect(snap.confirmed_bookings).toBe(0);
    expect(snap.available).toBe(1);

    // 2. Cancel hold1 -> 2 seats released
    await cancelHold(userA, hold1.id);
    snap = await getWorkshop(userA, workshop.id);
    expect(snap.active_holds).toBe(3);
    expect(snap.confirmed_bookings).toBe(0);
    expect(snap.available).toBe(3);

    // Double-cancelling hold1 is rejected without altering counts
    await expect(cancelHold(userA, hold1.id)).rejects.toThrow(/cannot be cancelled/i);
    snap = await getWorkshop(userA, workshop.id);
    expect(snap.available).toBe(3);

    // 3. Confirm hold2 -> 3 seats move from active_holds to confirmed_bookings
    const booking2 = await confirmHold(
      userB,
      hold2.id,
      `lifecycle-${crypto.randomUUID()}`
    );
    snap = await getWorkshop(userB, workshop.id);
    expect(snap.active_holds).toBe(0);
    expect(snap.confirmed_bookings).toBe(3);
    expect(snap.available).toBe(3);

    // 4. Cancel booking2 -> 3 seats released back to inventory
    const cancelled = await cancelBooking(userB, booking2.id);
    expect(cancelled.status).toBe("CANCELLED");
    snap = await getWorkshop(userB, workshop.id);
    expect(snap.active_holds).toBe(0);
    expect(snap.confirmed_bookings).toBe(0);
    expect(snap.available).toBe(6);

    // Double-cancelling booking2 is rejected
    await expect(cancelBooking(userB, booking2.id)).rejects.toThrow(
      /already cancelled/i
    );

    // My Bookings reflects only each user's own records
    const myA = await getMyBookings(userA);
    const myB = await getMyBookings(userB);
    expect(myA.holds.some((h) => h.id === hold1.id && h.status === "CANCELLED")).toBe(
      true
    );
    expect(myA.bookings.some((b) => b.id === booking2.id)).toBe(false);
    expect(
      myB.bookings.some((b) => b.id === booking2.id && b.status === "CANCELLED")
    ).toBe(true);
  });

  it("rejects invalid inputs cleanly", async () => {
    await expect(createWorkshop(userA, "   ", 5)).rejects.toThrow(/name/i);
    await expect(createWorkshop(userA, "[TEST] Zero", 0)).rejects.toThrow(
      /positive/i
    );
    await expect(createWorkshop(userA, "[TEST] Negative", -3)).rejects.toThrow(
      /positive/i
    );

    const workshop = await makeWorkshop("Validation", 2);
    await expect(placeHold(userA, workshop.id, 0, 120)).rejects.toThrow(
      /positive/i
    );
    await expect(placeHold(userA, workshop.id, -1, 120)).rejects.toThrow(
      /positive/i
    );
    await expect(placeHold(userA, workshop.id, 3, 120)).rejects.toThrow(
      /not enough seats/i
    );

    const hold = await placeHold(userA, workshop.id, 1, 120);
    await expect(confirmHold(userA, hold.id, "   ")).rejects.toThrow(
      /idempotency/i
    );
  });
});
