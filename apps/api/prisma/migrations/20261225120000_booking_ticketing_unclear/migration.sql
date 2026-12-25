-- A ticketing attempt that ended without a clear answer may have booked with the supplier: a
-- booking that then runs out of attempts goes to operations before its refund (ADR-019).
ALTER TABLE "bookings" ADD COLUMN "ticketing_unclear" BOOLEAN NOT NULL DEFAULT false;
