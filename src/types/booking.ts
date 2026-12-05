export type HoldStatus = "ACTIVE" | "CONFIRMED" | "CANCELLED" | "EXPIRED";
export type BookingStatus = "CONFIRMED" | "CANCELLED";

export interface Workshop {
  id: string;
  name: string;
  capacity: number;
  created_by: string;
  created_at: string;
}

export interface WorkshopAvailability extends Workshop {
  active_holds: number;
  confirmed_bookings: number;
  available: number;
}

export interface Hold {
  id: string;
  workshop_id: string;
  user_id: string;
  seats: number;
  status: HoldStatus;
  expires_at: string;
  created_at: string;
  updated_at: string;
}

export interface HoldWithWorkshop extends Hold {
  workshop_name: string;
}

export interface Booking {
  id: string;
  hold_id: string;
  workshop_id: string;
  user_id: string;
  seats: number;
  status: BookingStatus;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
}

export interface BookingWithWorkshop extends Booking {
  workshop_name: string;
}

export interface MyBookingsData {
  holds: HoldWithWorkshop[];
  bookings: BookingWithWorkshop[];
}
