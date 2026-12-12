-- Workshop booking-in: equipment brought into the office, repaired in-house or sent out, then collected.
ALTER TABLE job_cards ADD COLUMN item_make text;
ALTER TABLE job_cards ADD COLUMN item_model text;
ALTER TABLE job_cards ADD COLUMN item_accessories text;   -- 'charger, bag'
ALTER TABLE job_cards ADD COLUMN item_condition text;     -- condition when booked in (scratches, cracked screen)
ALTER TABLE job_cards ADD COLUMN item_password text;      -- device password if the customer gave one (shown to office only)
ALTER TABLE job_cards ADD COLUMN workshop_status text
  CHECK (workshop_status IN ('booked_in', 'diagnosing', 'awaiting_parts', 'in_repair', 'sent_out', 'back_from_vendor', 'ready', 'collected'));
ALTER TABLE job_cards ADD COLUMN vendor_ref text;         -- the repair shop's reference / RMA number
ALTER TABLE job_cards ADD COLUMN booked_in_at timestamptz;
ALTER TABLE job_cards ADD COLUMN sent_out_at timestamptz;
ALTER TABLE job_cards ADD COLUMN returned_at timestamptz;
ALTER TABLE job_cards ADD COLUMN ready_at timestamptz;
ALTER TABLE job_cards ADD COLUMN collected_at timestamptz;
ALTER TABLE job_cards ADD COLUMN collected_by_name text;
ALTER TABLE job_cards ADD COLUMN labels_printed integer NOT NULL DEFAULT 0;
CREATE INDEX job_cards_workshop_idx ON job_cards (workshop_status) WHERE kind = 'workshop';

-- Label size for the Zebra printer, per company (millimetres).
ALTER TABLE companies ADD COLUMN label_width_mm integer NOT NULL DEFAULT 50;
ALTER TABLE companies ADD COLUMN label_height_mm integer NOT NULL DEFAULT 25;
