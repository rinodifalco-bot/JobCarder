-- Per-person permissions and an append-only audit log.

-- NULL = use the defaults for the person's role. Otherwise the exact list of what they may do.
ALTER TABLE users ADD COLUMN permissions text[];
ALTER TABLE users ADD COLUMN title text;            -- shown in the team list, e.g. 'Capturer', 'Accounts'

-- Job cards are never really deleted: they are hidden, and the audit log says who did it.
ALTER TABLE job_cards ADD COLUMN deleted_at timestamptz;
ALTER TABLE job_cards ADD COLUMN deleted_by uuid REFERENCES users(id);

CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  user_id     uuid,                    -- no FK: the log must survive anything
  user_name   text,
  action      text NOT NULL,           -- 'card.edit', 'customer.create', 'login.failed'
  entity      text,                    -- 'job_card', 'customer', 'user', ...
  entity_id   text,
  label       text,                    -- human name of the thing, e.g. 'LL-1042' or a customer name
  summary     text NOT NULL,
  changes     jsonb,                   -- {"field": {"from": ..., "to": ...}}
  ip          text,
  status      integer
);
CREATE INDEX audit_log_at_idx ON audit_log (at DESC);
CREATE INDEX audit_log_entity_idx ON audit_log (entity, entity_id);
CREATE INDEX audit_log_user_idx ON audit_log (user_id, at DESC);

-- Append-only: rows can't be changed or removed through the app's database user.
CREATE FUNCTION audit_log_readonly() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only';
END $$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_readonly();
