-- ORYN: Ideas Into Experiences.
-- Initial database schema, constraints, RLS policies, and transactional RPCs.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ============================================================================
-- 1. Tables
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.workshops (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL CHECK (char_length(btrim(name)) > 0),
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  created_by UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.holds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workshop_id UUID NOT NULL REFERENCES public.workshops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  seats INTEGER NOT NULL CHECK (seats > 0),
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CONFIRMED', 'CANCELLED', 'EXPIRED')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_holds_workshop_status_expires
  ON public.holds (workshop_id, status, expires_at);

CREATE INDEX IF NOT EXISTS idx_holds_user_created
  ON public.holds (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.bookings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  hold_id UUID NOT NULL UNIQUE REFERENCES public.holds(id) ON DELETE RESTRICT,
  workshop_id UUID NOT NULL REFERENCES public.workshops(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  seats INTEGER NOT NULL CHECK (seats > 0),
  status TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('CONFIRMED', 'CANCELLED')),
  idempotency_key TEXT NOT NULL CHECK (char_length(btrim(idempotency_key)) > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_bookings_user_idempotency UNIQUE (user_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_bookings_workshop_status
  ON public.bookings (workshop_id, status);

CREATE INDEX IF NOT EXISTS idx_bookings_user_created
  ON public.bookings (user_id, created_at DESC);

-- ============================================================================
-- 2. Row-Level Security (RLS)
-- ============================================================================

ALTER TABLE public.workshops ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;

-- Revoke direct table mutations from client roles; all writes flow through RPCs.
REVOKE ALL ON public.workshops FROM anon, authenticated;
REVOKE ALL ON public.holds FROM anon, authenticated;
REVOKE ALL ON public.bookings FROM anon, authenticated;

GRANT SELECT ON public.workshops TO authenticated;
GRANT SELECT ON public.holds TO authenticated;
GRANT SELECT ON public.bookings TO authenticated;

GRANT ALL ON public.workshops TO service_role;
GRANT ALL ON public.holds TO service_role;
GRANT ALL ON public.bookings TO service_role;

DROP POLICY IF EXISTS workshops_select_authenticated ON public.workshops;
CREATE POLICY workshops_select_authenticated
  ON public.workshops
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS holds_select_own ON public.holds;
CREATE POLICY holds_select_own
  ON public.holds
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

DROP POLICY IF EXISTS bookings_select_own ON public.bookings;
CREATE POLICY bookings_select_own
  ON public.bookings
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

-- ============================================================================
-- 3. Transactional RPC Functions
-- ============================================================================

-- Create a workshop owned by the authenticated caller.
CREATE OR REPLACE FUNCTION public.create_workshop(
  p_name TEXT,
  p_capacity INTEGER
)
RETURNS public.workshops
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_name TEXT;
  v_workshop public.workshops;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  v_name := btrim(coalesce(p_name, ''));
  IF v_name = '' THEN
    RAISE EXCEPTION 'Workshop name is required' USING ERRCODE = '22023';
  END IF;

  IF p_capacity IS NULL OR p_capacity <= 0 THEN
    RAISE EXCEPTION 'Capacity must be a positive integer' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.workshops (name, capacity, created_by)
  VALUES (v_name, p_capacity, v_user_id)
  RETURNING * INTO v_workshop;

  RETURN v_workshop;
END;
$$;

-- List all workshops with live reconciled availability (G2 & G5).
CREATE OR REPLACE FUNCTION public.list_workshops()
RETURNS TABLE (
  id UUID,
  name TEXT,
  capacity INTEGER,
  created_by UUID,
  created_at TIMESTAMPTZ,
  active_holds INTEGER,
  confirmed_bookings INTEGER,
  available INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  -- Lazily expire any lapsed holds without blocking concurrent workshop locks.
  UPDATE public.holds
  SET status = 'EXPIRED', updated_at = NOW()
  WHERE public.holds.id IN (
    SELECT h.id
    FROM public.holds h
    WHERE h.status = 'ACTIVE' AND h.expires_at <= NOW()
    FOR UPDATE SKIP LOCKED
  );

  RETURN QUERY
  SELECT
    w.id,
    w.name,
    w.capacity,
    w.created_by,
    w.created_at,
    COALESCE((
      SELECT SUM(h.seats)::INTEGER
      FROM public.holds h
      WHERE h.workshop_id = w.id
        AND h.status = 'ACTIVE'
        AND h.expires_at > NOW()
    ), 0) AS active_holds,
    COALESCE((
      SELECT SUM(b.seats)::INTEGER
      FROM public.bookings b
      WHERE b.workshop_id = w.id
        AND b.status = 'CONFIRMED'
    ), 0) AS confirmed_bookings,
    (
      w.capacity
      - COALESCE((
          SELECT SUM(h.seats)::INTEGER
          FROM public.holds h
          WHERE h.workshop_id = w.id
            AND h.status = 'ACTIVE'
            AND h.expires_at > NOW()
        ), 0)
      - COALESCE((
          SELECT SUM(b.seats)::INTEGER
          FROM public.bookings b
          WHERE b.workshop_id = w.id
            AND b.status = 'CONFIRMED'
        ), 0)
    )::INTEGER AS available
  FROM public.workshops w
  ORDER BY w.created_at DESC;
END;
$$;

-- Place a temporary hold on 1..N seats using a workshop row lock (G1, G2, G5).
CREATE OR REPLACE FUNCTION public.place_hold(
  p_workshop_id UUID,
  p_seats INTEGER,
  p_ttl_seconds INTEGER DEFAULT 120
)
RETURNS public.holds
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_capacity INTEGER;
  v_active_holds INTEGER;
  v_confirmed_bookings INTEGER;
  v_available INTEGER;
  v_hold public.holds;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_workshop_id IS NULL THEN
    RAISE EXCEPTION 'Workshop ID is required' USING ERRCODE = '22023';
  END IF;

  IF p_seats IS NULL OR p_seats <= 0 THEN
    RAISE EXCEPTION 'Seats must be a positive integer' USING ERRCODE = '22023';
  END IF;

  IF p_ttl_seconds IS NULL OR p_ttl_seconds < 1 OR p_ttl_seconds > 300 THEN
    RAISE EXCEPTION 'Hold TTL must be between 1 and 300 seconds' USING ERRCODE = '22023';
  END IF;

  -- G1: Acquire exclusive row lock on the workshop to serialize seat allocations.
  SELECT w.capacity
  INTO v_capacity
  FROM public.workshops w
  WHERE w.id = p_workshop_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workshop not found' USING ERRCODE = 'P0002';
  END IF;

  -- G2: Lazily expire lapsed holds for this workshop inside the locked transaction.
  UPDATE public.holds
  SET status = 'EXPIRED', updated_at = NOW()
  WHERE workshop_id = p_workshop_id
    AND status = 'ACTIVE'
    AND expires_at <= NOW();

  -- G5: Reconcile availability directly from active holds and confirmed bookings.
  SELECT COALESCE(SUM(h.seats)::INTEGER, 0)
  INTO v_active_holds
  FROM public.holds h
  WHERE h.workshop_id = p_workshop_id
    AND h.status = 'ACTIVE'
    AND h.expires_at > NOW();

  SELECT COALESCE(SUM(b.seats)::INTEGER, 0)
  INTO v_confirmed_bookings
  FROM public.bookings b
  WHERE b.workshop_id = p_workshop_id
    AND b.status = 'CONFIRMED';

  v_available := v_capacity - v_active_holds - v_confirmed_bookings;

  IF p_seats > v_available THEN
    RAISE EXCEPTION 'Not enough seats available (requested %, available %)', p_seats, v_available
      USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.holds (workshop_id, user_id, seats, status, expires_at)
  VALUES (
    p_workshop_id,
    v_user_id,
    p_seats,
    'ACTIVE',
    NOW() + make_interval(secs => p_ttl_seconds)
  )
  RETURNING * INTO v_hold;

  RETURN v_hold;
END;
$$;

-- Idempotently confirm an active hold into a booking (G2, G3, G4).
CREATE OR REPLACE FUNCTION public.confirm_hold(
  p_hold_id UUID,
  p_idempotency_key TEXT
)
RETURNS public.bookings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_key TEXT;
  v_workshop_id UUID;
  v_hold public.holds;
  v_existing_booking public.bookings;
  v_booking public.bookings;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  v_key := btrim(coalesce(p_idempotency_key, ''));
  IF p_hold_id IS NULL OR v_key = '' THEN
    RAISE EXCEPTION 'Hold ID and idempotency key are required' USING ERRCODE = '22023';
  END IF;

  SELECT h.workshop_id
  INTO v_workshop_id
  FROM public.holds h
  WHERE h.id = p_hold_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hold not found' USING ERRCODE = 'P0002';
  END IF;

  -- Acquire locks in global order: workshops -> holds.
  PERFORM 1
  FROM public.workshops w
  WHERE w.id = v_workshop_id
  FOR UPDATE;

  SELECT *
  INTO v_hold
  FROM public.holds h
  WHERE h.id = p_hold_id
  FOR UPDATE;

  -- G4: Server-side ownership verification.
  IF v_hold.user_id <> v_user_id THEN
    RAISE EXCEPTION 'Forbidden: you do not own this hold' USING ERRCODE = '42501';
  END IF;

  -- G3: Check idempotency key AFTER acquiring locks and BEFORE checking hold status.
  SELECT *
  INTO v_existing_booking
  FROM public.bookings b
  WHERE b.user_id = v_user_id
    AND b.idempotency_key = v_key;

  IF FOUND THEN
    IF v_existing_booking.hold_id = p_hold_id THEN
      RETURN v_existing_booking;
    ELSE
      RAISE EXCEPTION 'Idempotency key already used for a different hold'
        USING ERRCODE = '23505';
    END IF;
  END IF;

  -- Check hold expiry and status.
  IF v_hold.status = 'ACTIVE' AND v_hold.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Hold has expired' USING ERRCODE = 'P0001';
  END IF;

  IF v_hold.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Hold cannot be confirmed (status: %)', v_hold.status
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.holds
  SET status = 'CONFIRMED', updated_at = NOW()
  WHERE id = p_hold_id;

  INSERT INTO public.bookings (
    hold_id,
    workshop_id,
    user_id,
    seats,
    status,
    idempotency_key
  )
  VALUES (
    v_hold.id,
    v_hold.workshop_id,
    v_user_id,
    v_hold.seats,
    'CONFIRMED',
    v_key
  )
  RETURNING * INTO v_booking;

  RETURN v_booking;
END;
$$;

-- Cancel an active hold owned by the caller (G4, G5).
CREATE OR REPLACE FUNCTION public.cancel_hold(
  p_hold_id UUID
)
RETURNS public.holds
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_workshop_id UUID;
  v_hold public.holds;
  v_updated public.holds;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_hold_id IS NULL THEN
    RAISE EXCEPTION 'Hold ID is required' USING ERRCODE = '22023';
  END IF;

  SELECT h.workshop_id
  INTO v_workshop_id
  FROM public.holds h
  WHERE h.id = p_hold_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hold not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
  FROM public.workshops w
  WHERE w.id = v_workshop_id
  FOR UPDATE;

  SELECT *
  INTO v_hold
  FROM public.holds h
  WHERE h.id = p_hold_id
  FOR UPDATE;

  IF v_hold.user_id <> v_user_id THEN
    RAISE EXCEPTION 'Forbidden: you do not own this hold' USING ERRCODE = '42501';
  END IF;

  IF v_hold.status = 'ACTIVE' AND v_hold.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Hold has already expired' USING ERRCODE = 'P0001';
  END IF;

  IF v_hold.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'Hold cannot be cancelled (status: %)', v_hold.status
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.holds
  SET status = 'CANCELLED', updated_at = NOW()
  WHERE id = p_hold_id
  RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

-- Cancel a confirmed booking owned by the caller (G4, G5).
CREATE OR REPLACE FUNCTION public.cancel_booking(
  p_booking_id UUID
)
RETURNS public.bookings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_workshop_id UUID;
  v_booking public.bookings;
  v_updated public.bookings;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_booking_id IS NULL THEN
    RAISE EXCEPTION 'Booking ID is required' USING ERRCODE = '22023';
  END IF;

  SELECT b.workshop_id
  INTO v_workshop_id
  FROM public.bookings b
  WHERE b.id = p_booking_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Booking not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM 1
  FROM public.workshops w
  WHERE w.id = v_workshop_id
  FOR UPDATE;

  SELECT *
  INTO v_booking
  FROM public.bookings b
  WHERE b.id = p_booking_id
  FOR UPDATE;

  IF v_booking.user_id <> v_user_id THEN
    RAISE EXCEPTION 'Forbidden: you do not own this booking' USING ERRCODE = '42501';
  END IF;

  IF v_booking.status <> 'CONFIRMED' THEN
    RAISE EXCEPTION 'Booking is already cancelled' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.bookings
  SET status = 'CANCELLED', updated_at = NOW()
  WHERE id = p_booking_id
  RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

-- Fetch authenticated user's own holds and bookings, lazily expiring lapsed holds.
CREATE OR REPLACE FUNCTION public.get_my_bookings()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id UUID;
  v_holds JSONB;
  v_bookings JSONB;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.holds
  SET status = 'EXPIRED', updated_at = NOW()
  WHERE public.holds.id IN (
    SELECT h.id
    FROM public.holds h
    WHERE h.user_id = v_user_id
      AND h.status = 'ACTIVE'
      AND h.expires_at <= NOW()
    FOR UPDATE SKIP LOCKED
  );

  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.created_at DESC), '[]'::jsonb)
  INTO v_holds
  FROM (
    SELECT
      h.id,
      h.workshop_id,
      w.name AS workshop_name,
      h.user_id,
      h.seats,
      CASE
        WHEN h.status = 'ACTIVE' AND h.expires_at <= NOW() THEN 'EXPIRED'
        ELSE h.status
      END AS status,
      h.expires_at,
      h.created_at,
      h.updated_at
    FROM public.holds h
    JOIN public.workshops w ON w.id = h.workshop_id
    WHERE h.user_id = v_user_id
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t) ORDER BY t.created_at DESC), '[]'::jsonb)
  INTO v_bookings
  FROM (
    SELECT
      b.id,
      b.hold_id,
      b.workshop_id,
      w.name AS workshop_name,
      b.user_id,
      b.seats,
      b.status,
      b.idempotency_key,
      b.created_at,
      b.updated_at
    FROM public.bookings b
    JOIN public.workshops w ON w.id = b.workshop_id
    WHERE b.user_id = v_user_id
  ) t;

  RETURN jsonb_build_object(
    'holds', v_holds,
    'bookings', v_bookings
  );
END;
$$;

-- Restrict RPC execution to authenticated users only.
REVOKE ALL ON FUNCTION public.create_workshop(TEXT, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.list_workshops() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.place_hold(UUID, INTEGER, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.confirm_hold(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cancel_hold(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.cancel_booking(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_bookings() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.create_workshop(TEXT, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_workshops() TO authenticated;
GRANT EXECUTE ON FUNCTION public.place_hold(UUID, INTEGER, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_hold(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_hold(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_booking(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_bookings() TO authenticated;
