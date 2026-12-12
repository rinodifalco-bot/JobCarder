-- Company details for printed job cards and customer pages.
ALTER TABLE companies ADD COLUMN address text;
ALTER TABLE companies ADD COLUMN phone text;
ALTER TABLE companies ADD COLUMN email text;
ALTER TABLE companies ADD COLUMN website text;
ALTER TABLE companies ADD COLUMN vat_number text;
ALTER TABLE companies ADD COLUMN reg_number text;
ALTER TABLE companies ADD COLUMN card_terms text;   -- printed at the foot of the job card
ALTER TABLE companies ADD COLUMN logo bytea;
ALTER TABLE companies ADD COLUMN logo_mime text;
