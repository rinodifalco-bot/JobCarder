-- Admin-editable dropdown lists, and warranty on job cards.

CREATE TABLE pick_lists (
  id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list    text NOT NULL,          -- 'item_type', 'item_make', 'accessory', 'condition', 'repair_vendor', 'cancel_reason'
  value   text NOT NULL,
  sort    integer NOT NULL DEFAULT 100,
  active  boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX pick_lists_value_idx ON pick_lists (list, lower(value));

INSERT INTO pick_lists (list, value, sort)
SELECT 'item_type', v, n * 10 FROM unnest(ARRAY['Laptop', 'Desktop PC', 'Router', 'Switch', 'Access point', 'Fibre ONT', 'Radio / wireless link', 'NVR / DVR', 'IP camera', 'UPS', 'Printer', 'IP phone', 'Server', 'Other']) WITH ORDINALITY AS t(v, n);
INSERT INTO pick_lists (list, value, sort)
SELECT 'item_make', v, n * 10 FROM unnest(ARRAY['MikroTik', 'Ubiquiti', 'TP-Link', 'Cisco', 'Huawei', 'Cambium', 'Hikvision', 'Dahua', 'HP', 'Dell', 'Lenovo', 'Asus', 'Acer', 'Apple', 'Samsung', 'Yealink', 'Grandstream', 'APC', 'Mecer']) WITH ORDINALITY AS t(v, n);
INSERT INTO pick_lists (list, value, sort)
SELECT 'accessory', v, n * 10 FROM unnest(ARRAY['Charger', 'Power supply', 'Power cable', 'Bag', 'Mouse', 'Network cable', 'Antennas', 'Remote', 'Hard drive', 'Original box']) WITH ORDINALITY AS t(v, n);
INSERT INTO pick_lists (list, value, sort)
SELECT 'condition', v, n * 10 FROM unnest(ARRAY['Good, no visible damage', 'Scratched', 'Dented', 'Cracked screen', 'Cracked casing', 'Missing screws', 'Missing keys', 'Water damage', 'Burn marks', 'Seal broken / opened before']) WITH ORDINALITY AS t(v, n);
INSERT INTO pick_lists (list, value, sort)
SELECT 'cancel_reason', v, n * 10 FROM unnest(ARRAY['Customer cancelled', 'Duplicate job card', 'Done under another job', 'Customer not available', 'Quote not accepted']) WITH ORDINALITY AS t(v, n);

-- NULL = not asked / unknown.
ALTER TABLE job_cards ADD COLUMN under_warranty boolean;
ALTER TABLE job_cards ADD COLUMN warranty_notes text;   -- supplier, invoice number, expiry date
