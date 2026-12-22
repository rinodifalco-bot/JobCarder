-- Suppliers with their address and phone number, and deliveries / collections done by a driver or technician.

CREATE TABLE suppliers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),   -- shared by both companies
  name          text NOT NULL,
  contact_name  text,
  phone         text,
  email         text,
  address       text,
  notes         text,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX suppliers_name_idx ON suppliers (lower(name));

-- Everyone items were sent to before, and the old "Outside repair shops" dropdown list, become suppliers.
INSERT INTO suppliers (name, active)
SELECT DISTINCT ON (lower(trim(value))) trim(value), active FROM pick_lists WHERE list = 'repair_vendor' AND trim(value) <> ''
ORDER BY lower(trim(value)), active DESC;
INSERT INTO suppliers (name)
SELECT DISTINCT ON (lower(trim(repair_vendor))) trim(repair_vendor) FROM job_cards WHERE trim(repair_vendor) <> ''
ORDER BY lower(trim(repair_vendor)), created_at DESC
ON CONFLICT DO NOTHING;

-- A driver signs in to the phone app and only sees deliveries and collections.
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'office', 'tech', 'driver'));

-- A delivery is a card of its own, linked to the workshop job, so it reaches the phone (and comes back) through the same
-- sync as every other card. customer_name, contact and site_address hold the supplier's details as they were at the time;
-- item_* hold what went along; signed_by_name is whoever signed for the item.
ALTER TABLE job_cards DROP CONSTRAINT job_cards_kind_check;
ALTER TABLE job_cards ADD CONSTRAINT job_cards_kind_check CHECK (kind IN ('onsite', 'workshop', 'delivery'));
ALTER TABLE job_cards ADD COLUMN parent_id uuid REFERENCES job_cards(id) ON DELETE CASCADE;
ALTER TABLE job_cards ADD COLUMN delivery_type text CHECK (delivery_type IN ('deliver', 'collect'));
ALTER TABLE job_cards ADD COLUMN supplier_id uuid REFERENCES suppliers(id);
ALTER TABLE job_cards ADD COLUMN requested_by uuid REFERENCES users(id);
ALTER TABLE job_cards ADD COLUMN status_before text;          -- the item's workshop status, put back if the delivery is cancelled
ALTER TABLE job_cards ADD CONSTRAINT job_cards_delivery_check CHECK ((kind = 'delivery') = (parent_id IS NOT NULL AND delivery_type IS NOT NULL));
CREATE INDEX job_cards_parent_idx ON job_cards (parent_id) WHERE parent_id IS NOT NULL;

UPDATE job_cards j SET supplier_id = s.id FROM suppliers s WHERE lower(trim(j.repair_vendor)) = lower(s.name);
