-- Workshop bible: what was actually wrong and what fixed it, so past fixes can be searched.
ALTER TABLE job_cards ADD COLUMN fault_found text;   -- diagnosis, e.g. "DC jack cracked on the board"
ALTER TABLE job_cards ADD COLUMN resolution text;    -- the fix, e.g. "Replaced DC jack, reflowed"
CREATE INDEX job_cards_item_make_idx ON job_cards (lower(item_make)) WHERE item_make IS NOT NULL;
