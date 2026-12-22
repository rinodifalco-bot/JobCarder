-- Stock control for the one storeroom both companies share. Every item that comes in, goes out, comes back or is counted is a
-- row in stock_moves; what is on the shelf is the sum of those rows. JobCarder knows where items are. Omnibooks keeps values and invoices.

ALTER TABLE parts ADD COLUMN shelf text;
ALTER TABLE parts ADD COLUMN min_qty numeric(12,2) CHECK (min_qty >= 0);        -- reorder when this many or fewer are left
ALTER TABLE parts ADD COLUMN serialised boolean NOT NULL DEFAULT false;         -- each one's serial number is scanned in and out

-- Barcodes that mean this part: the maker's (there may be several) and our own printed ones (JC100001).
CREATE SEQUENCE stock_barcode_seq START 100001;
CREATE TABLE part_barcodes (
  code        text PRIMARY KEY,                -- stored in upper case, without the leading 0 of a 13-digit code (see normCode)
  part_id     uuid NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  own         boolean NOT NULL DEFAULT false,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX part_barcodes_part_idx ON part_barcodes (part_id);

-- Goods received from a supplier.
CREATE SEQUENCE stock_in_seq START 1001;
CREATE TABLE stock_ins (
  id             uuid PRIMARY KEY,             -- made by the screen, so pressing Save twice saves once
  ref_no         text NOT NULL UNIQUE DEFAULT 'IN-' || nextval('stock_in_seq'),
  supplier_id    uuid REFERENCES suppliers(id),
  supplier_name  text,
  reference      text,                         -- the supplier's delivery note or invoice number
  note           text,
  received_by    uuid REFERENCES users(id),
  received_at    timestamptz NOT NULL DEFAULT now()
);

-- Goods taken out of the storeroom. company_id says who pays for it, because the stock itself is shared.
CREATE SEQUENCE stock_out_seq START 1001;
CREATE TABLE stock_outs (
  id             uuid PRIMARY KEY,             -- made by the screen, as above
  ref_no         text NOT NULL UNIQUE DEFAULT 'ST-' || nextval('stock_out_seq'),
  company_id     text NOT NULL REFERENCES companies(id),
  destination    text NOT NULL CHECK (destination IN ('job', 'sale', 'vehicle', 'office')),
  job_id         uuid REFERENCES job_cards(id),
  customer_id    uuid REFERENCES customers(id),
  customer_name  text,
  quote_no       text,                         -- sales take goods before there is an invoice
  file_no        text,
  for_user       uuid REFERENCES users(id),    -- vehicle: whose
  note           text,
  taken_by       uuid NOT NULL REFERENCES users(id),
  taken_at       timestamptz NOT NULL DEFAULT now(),
  invoice_no     text,                         -- from Omnibooks, filled in by accounts
  invoiced_at    timestamptz,
  invoiced_by    uuid REFERENCES users(id),
  CHECK (destination <> 'job' OR job_id IS NOT NULL),
  CHECK (destination <> 'sale' OR (customer_name IS NOT NULL AND COALESCE(quote_no, file_no) IS NOT NULL)),
  CHECK (destination <> 'vehicle' OR for_user IS NOT NULL)
);
CREATE INDEX stock_outs_taken_idx ON stock_outs (taken_at DESC);
CREATE INDEX stock_outs_job_idx ON stock_outs (job_id) WHERE job_id IS NOT NULL;

CREATE TABLE stock_out_lines (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  out_id        uuid NOT NULL REFERENCES stock_outs(id) ON DELETE CASCADE,
  part_id       uuid NOT NULL REFERENCES parts(id),
  name          text NOT NULL,                 -- as it was called at the time
  unit          text,
  qty           numeric(12,2) NOT NULL CHECK (qty > 0),
  returned_qty  numeric(12,2) NOT NULL DEFAULT 0 CHECK (returned_qty >= 0 AND returned_qty <= qty),
  job_part_id   uuid REFERENCES job_parts(id) ON DELETE SET NULL,   -- the line it became on the job card
  UNIQUE (out_id, part_id)
);
CREATE INDEX stock_out_lines_part_idx ON stock_out_lines (part_id);
CREATE INDEX stock_out_lines_job_part_idx ON stock_out_lines (job_part_id) WHERE job_part_id IS NOT NULL;

CREATE TABLE stock_serials (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  part_id      uuid NOT NULL REFERENCES parts(id),
  serial       text NOT NULL,                  -- upper case
  status       text NOT NULL CHECK (status IN ('in', 'out', 'missing')),   -- missing = not found at a count
  out_line_id  uuid REFERENCES stock_out_lines(id) ON DELETE SET NULL,     -- out: where it went
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (part_id, serial)
);
CREATE INDEX stock_serials_serial_idx ON stock_serials (serial);
CREATE INDEX stock_serials_line_idx ON stock_serials (out_line_id) WHERE out_line_id IS NOT NULL;

CREATE TABLE stock_moves (
  id           bigserial PRIMARY KEY,
  part_id      uuid NOT NULL REFERENCES parts(id),
  kind         text NOT NULL CHECK (kind IN ('count', 'receive', 'take', 'return')),
  qty          numeric(12,2) NOT NULL,         -- what it added to the shelf; negative when taken. A count adds the difference.
  counted      numeric(12,2),                  -- count: how many there were
  serials      text[],
  in_id        uuid REFERENCES stock_ins(id),
  out_line_id  uuid REFERENCES stock_out_lines(id),
  note         text,
  user_id      uuid REFERENCES users(id),
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stock_moves_part_idx ON stock_moves (part_id, id DESC);

-- A mistake is put right with a new count or return, never by changing history.
CREATE FUNCTION stock_moves_readonly() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'stock_moves is append-only';
END $$;
CREATE TRIGGER stock_moves_no_update BEFORE UPDATE OR DELETE ON stock_moves FOR EACH ROW EXECUTE FUNCTION stock_moves_readonly();

-- A shared computer with PIN sign-in is either a workshop bench or the storeroom.
ALTER TABLE benches ADD COLUMN kind text NOT NULL DEFAULT 'workshop' CHECK (kind IN ('workshop', 'storeroom'));
