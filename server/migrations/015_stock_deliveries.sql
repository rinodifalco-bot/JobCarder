-- Delivery notes for goods sold from the storeroom. Like a delivery to a supplier, each is a card of kind 'delivery' that reaches the
-- driver's phone through the normal sync. It belongs to what was taken out (stock_out_id) instead of a workshop job (parent_id).
-- Its signature is the proof of delivery (POD).
ALTER TABLE job_cards ADD COLUMN stock_out_id uuid REFERENCES stock_outs(id);
ALTER TABLE job_cards DROP CONSTRAINT job_cards_delivery_check;
ALTER TABLE job_cards ADD CONSTRAINT job_cards_delivery_check CHECK (
  CASE WHEN kind = 'delivery' THEN delivery_type IS NOT NULL AND num_nonnulls(parent_id, stock_out_id) = 1
       ELSE num_nonnulls(parent_id, stock_out_id, delivery_type) = 0 END);
CREATE INDEX job_cards_stock_out_idx ON job_cards (stock_out_id) WHERE stock_out_id IS NOT NULL;
-- One delivery note at a time for the same goods.
CREATE UNIQUE INDEX job_cards_one_note_idx ON job_cards (stock_out_id) WHERE stock_out_id IS NOT NULL AND status <> 'cancelled';

-- What the customer signs for, kept as it was.
CREATE TABLE delivery_lines (
  delivery_id  uuid NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
  out_line_id  uuid NOT NULL REFERENCES stock_out_lines(id),
  name         text NOT NULL,
  unit         text,
  qty          numeric(12,2) NOT NULL CHECK (qty > 0),
  serials      text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (delivery_id, out_line_id)
);
