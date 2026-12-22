-- Keeping the customer up to date, and following up with the supplier.
ALTER TABLE job_cards ADD COLUMN contact_email text;
ALTER TABLE job_cards ADD COLUMN customer_updated_at timestamptz;   -- the last message or call to the customer

-- While the item is at a supplier. Cleared and set again each time it is sent out; what was said stays in job_events.
ALTER TABLE job_cards ADD COLUMN vendor_due date;                   -- when the supplier expects to be done
ALTER TABLE job_cards ADD COLUMN vendor_followup date;              -- when to ask again
ALTER TABLE job_cards ADD COLUMN vendor_status text;                -- what the supplier last told us
ALTER TABLE job_cards ADD COLUMN vendor_replied_at timestamptz;

ALTER TABLE companies ADD COLUMN update_after_days integer NOT NULL DEFAULT 3;   -- working days without an update to the customer

INSERT INTO pick_lists (list, value, sort)
SELECT 'supplier_status', v, n * 10 FROM unnest(ARRAY['Received, not looked at yet', 'Diagnosing', 'Quote sent, waiting for our approval', 'Waiting for parts', 'In repair', 'Ready to collect', 'Can''t be repaired']) WITH ORDINALITY AS t(v, n);
