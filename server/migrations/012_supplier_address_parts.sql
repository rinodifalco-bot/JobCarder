-- The supplier's address in parts. suppliers.address stays the whole address on one line, made from the parts;
-- addresses saved before this have no parts until someone edits them.
ALTER TABLE suppliers ADD COLUMN building text;
ALTER TABLE suppliers ADD COLUMN street_no text;
ALTER TABLE suppliers ADD COLUMN street text;
ALTER TABLE suppliers ADD COLUMN suburb text;
ALTER TABLE suppliers ADD COLUMN town text;
ALTER TABLE suppliers ADD COLUMN postal_code text;

-- What Waze and Google Maps search for: the address without the unit or building, which they often can't find.
ALTER TABLE job_cards ADD COLUMN map_address text;
