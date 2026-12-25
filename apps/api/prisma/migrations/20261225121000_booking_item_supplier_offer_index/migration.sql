-- Bookings made from any offer of an assisted quote are found by the id its offers share (ADR-104).
CREATE INDEX "booking_items_supplier_offer_id_idx" ON "booking_items"("supplier_offer_id");
