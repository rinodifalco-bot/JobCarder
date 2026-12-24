-- What a supplier calls an item on their invoice. Filled in when goods are received, so the next invoice from them is matched by itself.
CREATE TABLE invoice_names (
  supplier    text NOT NULL,          -- both in lower case; supplier may be empty
  name        text NOT NULL,
  part_id     uuid NOT NULL REFERENCES parts(id) ON DELETE CASCADE,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (supplier, name)
);
