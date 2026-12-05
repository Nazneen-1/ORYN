import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  cancelHold,
  confirmHold,
  createWorkshop,
  listWorkshops,
  placeHold,
} from "../lib/api";
import { clearConfirmKey, getOrCreateConfirmKey } from "../lib/idempotency";
import { getSupabaseClient } from "../lib/supabase";
import { formatCountdown, getRemainingSeconds } from "../lib/time";
import type { Hold, WorkshopAvailability } from "../types/booking";

interface WorkshopsViewProps {
  onNavigateMyBookings: () => void;
}

export function WorkshopsView({ onNavigateMyBookings }: WorkshopsViewProps) {
  const [workshops, setWorkshops] = useState<WorkshopAvailability[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Create workshop form state
  const [name, setName] = useState("");
  const [capacityInput, setCapacityInput] = useState("10");
  const [creating, setCreating] = useState(false);

  // Per-workshop seat input state
  const [seatInputs, setSeatInputs] = useState<Record<string, string>>({});
  const [holdingWorkshopId, setHoldingWorkshopId] = useState<string | null>(null);

  // Latest placed hold feedback banner
  const [recentHold, setRecentHold] = useState<{
    hold: Hold;
    workshopName: string;
  } | null>(null);
  const [holdActionLoading, setHoldActionLoading] = useState(false);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const fetchWorkshops = useCallback(async () => {
    try {
      setError(null);
      const supabase = getSupabaseClient();
      const data = await listWorkshops(supabase);
      setWorkshops(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load workshops.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchWorkshops();
  }, [fetchWorkshops]);

  // Live 1-second tick when an active hold banner is displayed
  useEffect(() => {
    if (!recentHold) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [recentHold]);

  // Refresh availability when the banner hold expires
  useEffect(() => {
    if (!recentHold) return;
    const remaining = getRemainingSeconds(recentHold.hold.expires_at, nowMs);
    if (remaining === 0) {
      setRecentHold(null);
      setBannerMessage("Hold expired. Its places have been returned to inventory.");
      void fetchWorkshops();
    }
  }, [recentHold, nowMs, fetchWorkshops]);

  async function handleCreateWorkshop(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBannerMessage(null);

    const trimmedName = name.trim();
    const parsedCapacity = Number(capacityInput);
    if (!trimmedName) {
      setError("Workshop name is required.");
      return;
    }
    if (!Number.isInteger(parsedCapacity) || parsedCapacity <= 0) {
      setError("Capacity must be a positive whole number.");
      return;
    }

    setCreating(true);
    try {
      const supabase = getSupabaseClient();
      await createWorkshop(supabase, trimmedName, parsedCapacity);
      setName("");
      setCapacityInput("10");
      await fetchWorkshops();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create workshop.");
    } finally {
      setCreating(false);
    }
  }

  async function handlePlaceHold(workshop: WorkshopAvailability) {
    setError(null);
    setBannerMessage(null);

    const rawValue = seatInputs[workshop.id] ?? "1";
    const seats = Number(rawValue);
    if (!Number.isInteger(seats) || seats <= 0) {
      setError("Please enter a positive whole number of places to hold.");
      return;
    }

    setHoldingWorkshopId(workshop.id);
    try {
      const supabase = getSupabaseClient();
      const hold = await placeHold(supabase, workshop.id, seats, 120);
      setNowMs(Date.now());
      setRecentHold({ hold, workshopName: workshop.name });
      await fetchWorkshops();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not place hold.");
      await fetchWorkshops();
    } finally {
      setHoldingWorkshopId(null);
    }
  }

  async function handleConfirmRecentHold() {
    if (!recentHold) return;
    setError(null);
    setHoldActionLoading(true);
    try {
      const supabase = getSupabaseClient();
      const key = getOrCreateConfirmKey(recentHold.hold.id);
      await confirmHold(supabase, recentHold.hold.id, key);
      clearConfirmKey(recentHold.hold.id);
      setBannerMessage(
        `Confirmed ${recentHold.hold.seats} ${
          recentHold.hold.seats === 1 ? "place" : "places"
        } for "${recentHold.workshopName}".`
      );
      setRecentHold(null);
      await fetchWorkshops();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to confirm hold.");
      await fetchWorkshops();
    } finally {
      setHoldActionLoading(false);
    }
  }

  async function handleCancelRecentHold() {
    if (!recentHold) return;
    setError(null);
    setHoldActionLoading(true);
    try {
      const supabase = getSupabaseClient();
      await cancelHold(supabase, recentHold.hold.id);
      setBannerMessage(
        `Released hold on ${recentHold.hold.seats} ${
          recentHold.hold.seats === 1 ? "place" : "places"
        } for "${recentHold.workshopName}".`
      );
      setRecentHold(null);
      await fetchWorkshops();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to cancel hold.");
      await fetchWorkshops();
    } finally {
      setHoldActionLoading(false);
    }
  }

  return (
    <div className="space-y-8">
      {/* Create Workshop */}
      <section className="rounded-2xl border border-zinc-200/80 bg-white p-6 shadow-2xs">
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-zinc-950">
              Create a workshop
            </h2>
            <p className="text-sm text-zinc-500">
              Publish a limited-capacity session with a fixed number of places.
            </p>
          </div>
        </div>

        <form
          onSubmit={handleCreateWorkshop}
          className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-12"
        >
          <div className="sm:col-span-7">
            <label
              htmlFor="workshop-name"
              className="block text-xs font-medium uppercase tracking-wider text-zinc-500"
            >
              Workshop name
            </label>
            <input
              id="workshop-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Distributed Systems Architecture"
              className="mt-1.5 w-full rounded-xl border border-zinc-200 px-3.5 py-2.5 text-sm text-zinc-900 outline-none transition focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10"
            />
          </div>

          <div className="sm:col-span-3">
            <label
              htmlFor="workshop-capacity"
              className="block text-xs font-medium uppercase tracking-wider text-zinc-500"
            >
              Capacity
            </label>
            <input
              id="workshop-capacity"
              type="number"
              min={1}
              step={1}
              required
              value={capacityInput}
              onChange={(e) => setCapacityInput(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-zinc-200 px-3.5 py-2.5 text-sm text-zinc-900 outline-none transition focus:border-zinc-900 focus:ring-2 focus:ring-zinc-900/10"
            />
          </div>

          <div className="flex items-end sm:col-span-2">
            <button
              type="submit"
              disabled={creating}
              className="w-full rounded-xl bg-zinc-950 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {creating ? "Creating..." : "Create"}
            </button>
          </div>
        </form>
      </section>

      {/* Active Hold Feedback Banner */}
      {recentHold && (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/80 p-5">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="flex items-center gap-2.5">
                <span className="inline-flex items-center rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800">
                  HOLD ACTIVE
                </span>
                <span className="font-mono text-sm font-semibold text-amber-950">
                  {formatCountdown(
                    getRemainingSeconds(recentHold.hold.expires_at, nowMs)
                  )}
                </span>
              </div>
              <p className="mt-1.5 text-sm text-zinc-800">
                Holding{" "}
                <span className="font-semibold">
                  {recentHold.hold.seats}{" "}
                  {recentHold.hold.seats === 1 ? "place" : "places"}
                </span>{" "}
                in <span className="font-semibold">{recentHold.workshopName}</span>.
                Confirm before the timer expires to lock in your booking.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={holdActionLoading}
                onClick={handleConfirmRecentHold}
                className="rounded-xl bg-zinc-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50"
              >
                {holdActionLoading ? "Working..." : "Confirm booking"}
              </button>
              <button
                type="button"
                disabled={holdActionLoading}
                onClick={handleCancelRecentHold}
                className="rounded-xl border border-zinc-300 bg-white px-3.5 py-2 text-sm font-medium text-zinc-700 transition hover:bg-zinc-50 disabled:opacity-50"
              >
                Release
              </button>
              <button
                type="button"
                onClick={onNavigateMyBookings}
                className="px-2 py-2 text-sm font-medium text-zinc-700 underline underline-offset-4 hover:text-zinc-950"
              >
                My Bookings
              </button>
            </div>
          </div>
        </div>
      )}

      {bannerMessage && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {bannerMessage}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      {/* Available Workshops */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-zinc-950">
              Available workshops
            </h2>
            <p className="text-sm text-zinc-500">
              Live availability updates as places are held, confirmed, or released.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void fetchWorkshops()}
            className="rounded-xl border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50"
          >
            Refresh
          </button>
        </div>

        {loading ? (
          <div className="rounded-2xl border border-zinc-200/80 bg-white p-8 text-center text-sm text-zinc-500">
            Loading workshops...
          </div>
        ) : workshops.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-zinc-300 bg-white p-10 text-center">
            <p className="text-sm font-medium text-zinc-800">No workshops yet</p>
            <p className="mt-1 text-sm text-zinc-500">
              Create the first workshop above to open bookings.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {workshops.map((workshop) => {
              const occupied = workshop.active_holds + workshop.confirmed_bookings;
              const fillPct = Math.min(
                100,
                Math.round((occupied / workshop.capacity) * 100)
              );
              const isSoldOut = workshop.available <= 0;
              const currentSeats = seatInputs[workshop.id] ?? "1";
              const isPlacing = holdingWorkshopId === workshop.id;

              return (
                <article
                  key={workshop.id}
                  className="flex flex-col justify-between rounded-2xl border border-zinc-200/80 bg-white p-6 shadow-2xs transition hover:border-zinc-300"
                >
                  <div>
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="text-base font-semibold text-zinc-950">
                        {workshop.name}
                      </h3>
                      <span
                        className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${
                          isSoldOut
                            ? "bg-zinc-100 text-zinc-500"
                            : "bg-emerald-50 text-emerald-700"
                        }`}
                      >
                        {isSoldOut
                          ? "Full"
                          : `${workshop.available} of ${workshop.capacity} open`}
                      </span>
                    </div>

                    <div className="mt-4">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100">
                        <div
                          className="h-full rounded-full bg-zinc-900 transition-all duration-300"
                          style={{ width: `${fillPct}%` }}
                        />
                      </div>
                      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-zinc-500">
                        <span>{workshop.available} available</span>
                        <span>{workshop.active_holds} held</span>
                        <span>{workshop.confirmed_bookings} confirmed</span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-6 flex items-center gap-2.5 border-t border-zinc-100 pt-4">
                    <label
                      htmlFor={`seats-${workshop.id}`}
                      className="sr-only"
                    >
                      Places to hold
                    </label>
                    <input
                      id={`seats-${workshop.id}`}
                      type="number"
                      min={1}
                      max={Math.max(1, workshop.available)}
                      step={1}
                      disabled={isSoldOut || isPlacing}
                      value={currentSeats}
                      onChange={(e) =>
                        setSeatInputs((prev) => ({
                          ...prev,
                          [workshop.id]: e.target.value,
                        }))
                      }
                      className="w-20 rounded-xl border border-zinc-200 px-3 py-2 text-sm text-zinc-900 outline-none focus:border-zinc-900 disabled:bg-zinc-50 disabled:text-zinc-400"
                    />
                    <button
                      type="button"
                      disabled={isSoldOut || isPlacing}
                      onClick={() => void handlePlaceHold(workshop)}
                      className="flex-1 rounded-xl bg-zinc-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-500"
                    >
                      {isPlacing
                        ? "Placing hold..."
                        : isSoldOut
                        ? "No places left"
                        : "Hold for 2 min"}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
