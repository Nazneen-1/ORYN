import type { SupabaseClient } from "@supabase/supabase-js";
import type {
  Booking,
  Hold,
  MyBookingsData,
  Workshop,
  WorkshopAvailability,
} from "../types/booking";

export class ApiError extends Error {
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.name = "ApiError";
    this.code = code;
  }
}

function throwIfError(error: { message: string; code?: string } | null): void {
  if (error) {
    throw new ApiError(error.message, error.code);
  }
}

export async function listWorkshops(
  supabase: SupabaseClient
): Promise<WorkshopAvailability[]> {
  const { data, error } = await supabase.rpc("list_workshops");
  throwIfError(error);
  return (data ?? []) as WorkshopAvailability[];
}

export async function createWorkshop(
  supabase: SupabaseClient,
  name: string,
  capacity: number
): Promise<Workshop> {
  const { data, error } = await supabase.rpc("create_workshop", {
    p_name: name,
    p_capacity: capacity,
  });
  throwIfError(error);
  return data as Workshop;
}

export async function placeHold(
  supabase: SupabaseClient,
  workshopId: string,
  seats: number,
  ttlSeconds = 120
): Promise<Hold> {
  const { data, error } = await supabase.rpc("place_hold", {
    p_workshop_id: workshopId,
    p_seats: seats,
    p_ttl_seconds: ttlSeconds,
  });
  throwIfError(error);
  return data as Hold;
}

export async function confirmHold(
  supabase: SupabaseClient,
  holdId: string,
  idempotencyKey: string
): Promise<Booking> {
  const { data, error } = await supabase.rpc("confirm_hold", {
    p_hold_id: holdId,
    p_idempotency_key: idempotencyKey,
  });
  throwIfError(error);
  return data as Booking;
}

export async function cancelHold(
  supabase: SupabaseClient,
  holdId: string
): Promise<Hold> {
  const { data, error } = await supabase.rpc("cancel_hold", {
    p_hold_id: holdId,
  });
  throwIfError(error);
  return data as Hold;
}

export async function cancelBooking(
  supabase: SupabaseClient,
  bookingId: string
): Promise<Booking> {
  const { data, error } = await supabase.rpc("cancel_booking", {
    p_booking_id: bookingId,
  });
  throwIfError(error);
  return data as Booking;
}

export async function getMyBookings(
  supabase: SupabaseClient
): Promise<MyBookingsData> {
  const { data, error } = await supabase.rpc("get_my_bookings");
  throwIfError(error);
  return (data ?? { holds: [], bookings: [] }) as MyBookingsData;
}
