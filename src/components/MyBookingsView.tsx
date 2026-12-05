import { useCallback, useEffect, useState } from "react";
import {
  cancelBooking,
  cancelHold,
  confirmHold,
  getMyBookings,
} from "../lib/api";
import { clearConfirmKey, getOrCreateConfirmKey } from "../lib/idempotency";
import { getSupabaseClient } from "../lib/supabase";
import {
  formatCountdown,
  formatTimestamp,
  getRemainingSeconds,
} from "../lib/time";
import type { MyBookingsData } from "../types/booking";

export function MyBookingsView() {
  const [data, setData] = useState<MyBookingsData>({ holds: [], bookings: [] });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const fetchMyBookings = useCallback(async () => {
    try {
      setError(null);
      const supabase = getSupabaseClient();
      const result = await getMyBookings(supabase);
      setData(result);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load your bookings."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchMyBookings();
  }, [fetchMyBookings]);

  const hasActiveHold = data.holds.some((h) => h.status === "ACTIVE");

  useEffect(() => {
    if (!hasActiveHold) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasActiveHold]);

  // Automatically sync when any active hold hits 00:00
  useEffect(() => {
    const justExpired = data.holds.some(
      (h) => h.status === "ACTIVE" && getRemainingSeconds(h.expires_at, nowMs) === 0
    );
    if (justExpired) {
      void fetchMyBookings();
    }
  }, [data.holds, nowMs, fetchMyBookings]);

  async function handleConfirmHold(holdId: string) {
    setError(null);
    setNotice(null);
    setBusyId(holdId);
    try {
      const supabase = getSupabaseClient();
      const key = getOrCreateConfirmKey(holdId);
      await confirmHold(supabase, holdId, key);
      clearConfirmKey(holdId);
      setNotice("Hold confirmed into a booking.");
      await fetchMyBookings();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to confirm hold.");
      await fetchMyBookings();
    } finally {
      setBusyId(null);
    }
  }

  async function handleCancelHold(holdId: string) {
    setError(null);
    setNotice(null);
    setBusyId(holdId);
    try {
      const supabase = getSupabaseClient();
      await cancelHold(supabase, holdId);
      setNotice("Hold cancelled and places returned to inventory.");
      await fetchMyBookings();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel hold.");
      await fetchMyBookings();
    } finally {
      setBusyId(null);
    }
  }

  async function handleCancelBooking(bookingId: string) {
    setError(null);
    setNotice(null);
    setBusyId(bookingId);
    try {
      const supabase = getSupabaseClient();
      await cancelBooking(supabase, bookingId);
      setNotice("Booking cancelled and places returned to inventory.");
      await fetchMyBookings();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel booking.");
      await fetchMyBookings();
    } finally {
      setBusyId(null);
    }
  }

  if (loading) {
    return (
      <div className="rounded-2xl border border-zinc-200/80 bg-white p-8 text-center text-sm text-zinc-500">
        Loading your holds and bookings...
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-base font-semibold text-zinc-950">My Bookings</h2>
          <p className="text-sm text-zinc-500">
            Manage your active seat holds and confirmed workshop bookings.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void fetchMyBookings()}
          className="rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50"
        >
          Refresh
        </button>
      </div>

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Holds */}
      <section className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
          Holds
        </h3>
        {data.holds.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-zinc-300 bg-white p-8 text-center text-sm text-zinc-500">
            You have not placed any holds yet.
          </div>
        ) : (
          <div className="space-y-3">
            {data.holds.map((hold) => {
              const remaining = getRemainingSeconds(hold.expires_at, nowMs);
              const isActive = hold.status === "ACTIVE" && remaining > 0;
              const isBusy = busyId === hold.id;

              const badgeStyle =
                hold.status === "ACTIVE"
                  ? "bg-amber-50 text-amber-800 border-amber-200"
                  : hold.status === "CONFIRMED"
                  ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                  : "bg-zinc-100 text-zinc-600 border-zinc-200";

              return (
                <div
                  key={hold.id}
                  className="flex flex-col gap-4 rounded-2xl border border-zinc-200/80 bg-white p-5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="text-sm font-semibold text-zinc-950">
                        {hold.workshop_name}
                      </span>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${badgeStyle}`}
                      >
                        {hold.status}
                      </span>
                      {isActive && (
                        <span className="font-mono text-xs font-semibold text-amber-900">
                          Expires in {formatCountdown(remaining)}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-zinc-500">
                      {hold.seats} {hold.seats === 1 ? "place" : "places"} • Created{" "}
                      {formatTimestamp(hold.created_at)}
                    </p>
                  </div>

                  {isActive && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleConfirmHold(hold.id)}
                        className="rounded-xl bg-zinc-950 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50"
                      >
                        {isBusy ? "Working..." : "Confirm"}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleCancelHold(hold.id)}
                        className="rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50"
                      >
                        Cancel
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Bookings */}
      <section className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
          Bookings
        </h3>
        {data.bookings.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-zinc-300 bg-white p-8 text-center text-sm text-zinc-500">
            No bookings yet. Confirm an active hold to receive a booking.
          </div>
        ) : (
          <div className="space-y-3">
            {data.bookings.map((booking) => {
              const isConfirmed = booking.status === "CONFIRMED";
              const isBusy = busyId === booking.id;

              return (
                <div
                  key={booking.id}
                  className="flex flex-col gap-4 rounded-2xl border border-zinc-200/80 bg-white p-5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <span className="text-sm font-semibold text-zinc-950">
                        {booking.workshop_name}
                      </span>
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                          isConfirmed
                            ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                            : "border-zinc-200 bg-zinc-100 text-zinc-600"
                        }`}
                      >
                        {booking.status}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-zinc-500">
                      {booking.seats} {booking.seats === 1 ? "place" : "places"} •
                      Booked {formatTimestamp(booking.created_at)}
                    </p>
                  </div>

                  {isConfirmed && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleCancelBooking(booking.id)}
                      className="self-start rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50 sm:self-auto"
                    >
                      {isBusy ? "Cancelling..." : "Cancel booking"}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
