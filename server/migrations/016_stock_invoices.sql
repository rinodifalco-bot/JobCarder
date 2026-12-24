-- Every item that came in belongs to the supplier's invoice it came on, with its warranty and notes, so that a barcode or serial
-- number leads back to the invoice years later.

ALTER TABLE stock_ins ADD COLUMN invoice_date date;                 -- the supplier's warranty runs from this day (else the day it was received)

-- Months of supplier warranty. 0 = none, 1200 = lifetime, empty = not known.
ALTER TABLE parts ADD COLUMN warranty_months integer CHECK (warranty_months BETWEEN 0 AND 1200);   -- as last received, offered the next time

-- stock_moves can't be changed. A warranty or note typed wrong must be, so those are kept here.
CREATE TABLE stock_in_lines (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  in_id            uuid NOT NULL REFERENCES stock_ins(id) ON DELETE CASCADE,
  part_id          uuid NOT NULL REFERENCES parts(id),
  qty              numeric(12,2) NOT NULL CHECK (qty > 0),
  serials          text[],
  warranty_months  integer CHECK (warranty_months BETWEEN 0 AND 1200),
  note             text,
  UNIQUE (in_id, part_id)
);
CREATE INDEX stock_in_lines_part_idx ON stock_in_lines (part_id);
INSERT INTO stock_in_lines (in_id, part_id, qty, serials) SELECT in_id, part_id, qty, serials FROM stock_moves WHERE kind = 'receive' AND in_id IS NOT NULL;

-- Which invoice this one came on.
ALTER TABLE stock_serials ADD COLUMN in_id uuid REFERENCES stock_ins(id);
UPDATE stock_serials s SET in_id = (SELECT m.in_id FROM stock_moves m WHERE m.part_id = s.part_id AND m.kind = 'receive' AND s.serial = ANY(m.serials) ORDER BY m.id DESC LIMIT 1);

-- Photos of the invoice. They are sent as soon as they are taken, before the receipt itself is saved, so in_id can't be a foreign key.
CREATE TABLE stock_in_photos (
  id           uuid PRIMARY KEY,               -- made by the phone, so a retried upload is stored once
  in_id        uuid NOT NULL,
  mime         text NOT NULL,
  size_bytes   integer NOT NULL,
  path         text NOT NULL,
  uploaded_by  uuid REFERENCES users(id),
  uploaded_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_in_photos_in_idx ON stock_in_photos (in_id);
