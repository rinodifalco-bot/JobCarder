-- Labour rates, costing ("tally up") of finished jobs, and the hand-over to accounts.

CREATE TABLE labour_rates (
  id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name    text NOT NULL,
  rate    numeric(10,2) NOT NULL CHECK (rate >= 0),   -- rand per hour, excluding VAT
  sort    integer NOT NULL DEFAULT 100,
  active  boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX labour_rates_name_idx ON labour_rates (lower(name));
INSERT INTO labour_rates (name, rate, sort) VALUES ('Cabling technician', 300, 10), ('Senior technician', 1000, 20);

-- Each person's usual grade, used to fill in labour lines.
ALTER TABLE users ADD COLUMN labour_rate_id uuid REFERENCES labour_rates(id);

-- Price per unit (excl. VAT) charged for a part on this job. Copied from the catalogue when added, editable in costing.
ALTER TABLE job_parts ADD COLUMN unit_price numeric(12,2) CHECK (unit_price >= 0);

-- Labour and other charges (call-out, travel) on a job.
CREATE TABLE job_cost_lines (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id      uuid NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('labour', 'other')),
  description text NOT NULL,
  user_id     uuid REFERENCES users(id),             -- labour: who did the work
  rate_id     uuid REFERENCES labour_rates(id),      -- labour: which grade
  qty         numeric(10,2) NOT NULL CHECK (qty > 0), -- hours, or quantity
  unit_price  numeric(12,2) NOT NULL CHECK (unit_price >= 0), -- rate at the time (a later rate change doesn't alter old jobs)
  sort        integer NOT NULL DEFAULT 0,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_cost_lines_job_idx ON job_cost_lines (job_id);

ALTER TABLE companies ADD COLUMN vat_rate numeric(5,2) NOT NULL DEFAULT 15;

-- accounting_status: none -> ready (being costed) -> sent (waiting for accounts) -> invoiced (captured in Omnibooks)
ALTER TABLE job_cards ADD COLUMN costed_at timestamptz;
ALTER TABLE job_cards ADD COLUMN costed_by uuid REFERENCES users(id);
ALTER TABLE job_cards ADD COLUMN accounts_sent_at timestamptz;
ALTER TABLE job_cards ADD COLUMN accounts_sent_by uuid REFERENCES users(id);
ALTER TABLE job_cards ADD COLUMN accounts_done_at timestamptz;
ALTER TABLE job_cards ADD COLUMN accounts_done_by uuid REFERENCES users(id);
ALTER TABLE job_cards ADD COLUMN costing_note text;     -- for accounts, e.g. "Bill to head office"
ALTER TABLE job_cards ADD COLUMN costing_total numeric(12,2);   -- incl. VAT, kept when sent to accounts
CREATE INDEX job_cards_accounting_idx ON job_cards (accounting_status) WHERE accounting_status <> 'none';
