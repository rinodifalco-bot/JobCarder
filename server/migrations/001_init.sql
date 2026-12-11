-- JobCarder initial schema.
-- Design rules:
--  * The server is the single source of truth. Phones hold copies.
--  * Technician work arrives as "ops" with a client-generated id, so a retried
--    upload is applied once and never lost or doubled.
--  * Every change to a job card writes a change_log row per affected user, so a
--    phone can ask "what changed for me since cursor N" and never miss a card.
--  * Accounting (Omnibooks) is not linked in V1; accounting_ref/accounting_status
--    and customers.accounting_ref are reserved for that integration.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE companies (
  id            text PRIMARY KEY,               -- 'lanlink', 'goconnect'
  name          text NOT NULL,
  job_prefix    text NOT NULL UNIQUE,           -- 'LL', 'GC'
  next_job_no   integer NOT NULL DEFAULT 1,
  brand_color   text NOT NULL DEFAULT '#0b5cad',
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL UNIQUE,
  name           text NOT NULL,
  phone          text,
  password_hash  text NOT NULL,
  role           text NOT NULL CHECK (role IN ('admin', 'office', 'tech')),
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Which companies a user works for (techs may work for both).
CREATE TABLE user_companies (
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id  text NOT NULL REFERENCES companies(id),
  PRIMARY KEY (user_id, company_id)
);

CREATE TABLE customers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      text NOT NULL REFERENCES companies(id),
  name            text NOT NULL,
  contact_name    text,
  phone           text,
  email           text,
  address         text,
  accounting_ref  text,                         -- future Omnibooks customer id
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX customers_name_idx ON customers (company_id, lower(name));

CREATE TABLE devices (
  id             uuid PRIMARY KEY,              -- generated on the phone
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label          text,
  user_agent     text,
  last_seen_at   timestamptz,
  last_cursor    bigint NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX devices_user_idx ON devices (user_id);

CREATE TABLE job_cards (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         text NOT NULL REFERENCES companies(id),
  job_no             text NOT NULL UNIQUE,      -- 'LL-1042'
  kind               text NOT NULL DEFAULT 'onsite' CHECK (kind IN ('onsite', 'workshop')),
  customer_id        uuid REFERENCES customers(id),
  customer_name      text NOT NULL,             -- snapshot, so the card reads the same later
  site_address       text,
  contact_name       text,
  contact_phone      text,
  job_type           text,
  description        text NOT NULL,
  priority           text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  due_at             timestamptz,
  assigned_to        uuid REFERENCES users(id),
  status             text NOT NULL DEFAULT 'draft'
                     CHECK (status IN ('draft', 'sent', 'received', 'opened', 'started', 'done', 'signed', 'cancelled')),
  version            integer NOT NULL DEFAULT 1,
  -- milestones (client time of the action, as done on the phone)
  sent_at            timestamptz,
  received_at        timestamptz,
  opened_at          timestamptz,
  started_at         timestamptz,
  done_at            timestamptz,
  signed_at          timestamptz,
  signed_by_name     text,
  -- workshop booking-in (V2): item brought into the office, repaired in-house or sent out
  item_description   text,
  item_serial        text,
  repair_route       text CHECK (repair_route IN ('inhouse', 'outsourced')),
  repair_vendor      text,
  -- accounting (future Omnibooks link)
  accounting_ref     text,
  accounting_status  text NOT NULL DEFAULT 'none' CHECK (accounting_status IN ('none', 'ready', 'sent', 'invoiced')),
  created_by         uuid REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_cards_assigned_idx ON job_cards (assigned_to, status);
CREATE INDEX job_cards_company_idx ON job_cards (company_id, status, due_at);

CREATE TABLE job_parts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id      uuid NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
  name        text NOT NULL,
  part_code   text,
  qty         numeric(12,2) NOT NULL CHECK (qty > 0),
  unit        text,
  added_by    uuid REFERENCES users(id),
  added_at    timestamptz NOT NULL,
  removed_at  timestamptz
);
CREATE INDEX job_parts_job_idx ON job_parts (job_id);

CREATE TABLE job_notes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id      uuid NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
  body        text NOT NULL,
  author_id   uuid REFERENCES users(id),
  written_at  timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_notes_job_idx ON job_notes (job_id);

-- Photos and signatures. Files live on disk under DATA_DIR/files; the row holds the path.
CREATE TABLE attachments (
  id           uuid PRIMARY KEY,                -- generated on the phone (= idempotent upload)
  job_id       uuid NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('photo', 'signature')),
  tag          text,                            -- Before / During / After / Damage found
  mime         text NOT NULL,
  size_bytes   integer NOT NULL,
  path         text NOT NULL,
  taken_at     timestamptz NOT NULL,
  uploaded_by  uuid REFERENCES users(id),
  received_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX attachments_job_idx ON attachments (job_id);

-- Human-readable history shown as "sync history" in the office.
CREATE TABLE job_events (
  id           bigserial PRIMARY KEY,
  job_id       uuid NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
  kind         text NOT NULL,
  summary      text NOT NULL,
  actor_id     uuid REFERENCES users(id),
  device_id    uuid,
  client_time  timestamptz NOT NULL,            -- when it happened (on the phone)
  server_time  timestamptz NOT NULL DEFAULT now(), -- when it reached the office
  data         jsonb
);
CREATE INDEX job_events_job_idx ON job_events (job_id, id);

-- Delivery receipts: a phone confirms it has stored a given version of a card.
CREATE TABLE card_receipts (
  job_id       uuid NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
  device_id    uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  version      integer NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (job_id, device_id)
);

-- Idempotency: each technician op is applied once.
CREATE TABLE applied_ops (
  op_id       uuid PRIMARY KEY,
  device_id   uuid NOT NULL,
  user_id     uuid NOT NULL,
  job_id      uuid NOT NULL,
  kind        text NOT NULL,
  applied_at  timestamptz NOT NULL DEFAULT now(),
  outcome     text NOT NULL                     -- 'applied' | 'rejected:<reason>'
);

-- Pull feed: one row per (change, user who should hear about it).
CREATE TABLE change_log (
  seq         bigserial PRIMARY KEY,
  job_id      uuid NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  changed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX change_log_user_idx ON change_log (user_id, seq);

-- Customer signing links (sent by SMS / email).
CREATE TABLE sign_links (
  token       text PRIMARY KEY,
  job_id      uuid NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);

INSERT INTO companies (id, name, job_prefix, next_job_no, brand_color) VALUES
  ('lanlink',   'LAN Link Networking',        'LL', 1001, '#0b5cad'),
  ('goconnect', 'Go Connect Communications',  'GC', 1001, '#e0590b');
