-- ORYN: Grant service_role table privileges for test cleanup & remove leftover [TEST] % data.
-- Deletes in foreign-key-safe order (bookings -> holds -> workshops -> orphaned test users)
-- because bookings.hold_id and workshops.created_by use ON DELETE RESTRICT.

BEGIN;

GRANT ALL ON public.workshops TO service_role;
GRANT ALL ON public.holds TO service_role;
GRANT ALL ON public.bookings TO service_role;

DELETE FROM public.bookings
WHERE workshop_id IN (
  SELECT id FROM public.workshops WHERE name LIKE '[TEST] %'
);

DELETE FROM public.holds
WHERE workshop_id IN (
  SELECT id FROM public.workshops WHERE name LIKE '[TEST] %'
);

DELETE FROM public.workshops
WHERE name LIKE '[TEST] %';

DELETE FROM auth.users
WHERE email LIKE 'oryn-test-%@example.com';

COMMIT;
