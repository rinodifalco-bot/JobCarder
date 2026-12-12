-- Stage 1b: customers with sites and contacts, parts catalogue and job kits, editable job types, office notes.

CREATE TABLE customer_sites (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id    uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name           text NOT NULL,                 -- 'Head office', 'Branch: Bellville'
  address        text,
  contact_name   text,
  contact_phone  text,
  notes          text,                          -- access instructions, alarm codes go elsewhere
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customer_sites_customer_idx ON customer_sites (customer_id);

CREATE TABLE customer_contacts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id  uuid NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name         text NOT NULL,
  role         text,                            -- 'Accounts', 'IT manager'
  phone        text,
  email        text,
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customer_contacts_customer_idx ON customer_contacts (customer_id);

ALTER TABLE customers ADD COLUMN notes text;
ALTER TABLE customers ADD COLUMN vat_number text;
ALTER TABLE customers ADD COLUMN active boolean NOT NULL DEFAULT true;

ALTER TABLE job_cards ADD COLUMN site_id uuid REFERENCES customer_sites(id);

-- Parts catalogue, shared by both companies unless company_id is set.
CREATE TABLE parts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      text REFERENCES companies(id),
  code            text,
  name            text NOT NULL,
  category        text,                         -- 'Cable', 'Connectors', 'CCTV'
  unit            text,                         -- 'm', 'each', 'box'
  cost_price      numeric(12,2),
  sell_price      numeric(12,2),
  accounting_ref  text,                         -- future Omnibooks item id
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX parts_code_idx ON parts (lower(code)) WHERE code IS NOT NULL;
CREATE INDEX parts_name_idx ON parts (lower(name));

CREATE TABLE job_kits (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  description text,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE job_kit_items (
  kit_id   uuid NOT NULL REFERENCES job_kits(id) ON DELETE CASCADE,
  part_id  uuid NOT NULL REFERENCES parts(id),
  qty      numeric(12,2) NOT NULL CHECK (qty > 0),
  PRIMARY KEY (kit_id, part_id)
);

ALTER TABLE job_parts ADD COLUMN part_id uuid REFERENCES parts(id);

CREATE TABLE job_types (
  id      serial PRIMARY KEY,
  name    text NOT NULL UNIQUE,
  sort    integer NOT NULL DEFAULT 0,
  active  boolean NOT NULL DEFAULT true
);
INSERT INTO job_types (name, sort) VALUES
  ('Network install', 10), ('Network fault', 20), ('CCTV', 30), ('Wi-Fi', 40), ('Telephony / PABX', 50),
  ('Fibre / connectivity', 60), ('Contract visit', 70), ('Workshop repair', 80), ('Other', 90);

-- Office notes: internal ones are never shown to the customer.
ALTER TABLE job_notes ADD COLUMN internal boolean NOT NULL DEFAULT false;

-- Existing customers with an address get it as their main site.
INSERT INTO customer_sites (customer_id, name, address, contact_name, contact_phone)
SELECT id, 'Main site', address, contact_name, phone FROM customers WHERE COALESCE(address, '') <> '';
