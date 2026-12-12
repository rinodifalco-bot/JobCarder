-- Workshop bench: a shared PC or tablet in the workshop where staff sign in with a PIN and work on job cards
-- without a phone. Time spent on a job is logged and feeds the costing.

-- A computer set up as a bench by the office. Revoking it signs it out for good.
CREATE TABLE benches (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name         text NOT NULL,
  created_by   uuid REFERENCES users(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at   timestamptz
);

-- Quick sign-in at a bench. Locked for a while after too many wrong tries.
ALTER TABLE users ADD COLUMN pin_hash text;
ALTER TABLE users ADD COLUMN pin_failures integer NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN pin_locked_until timestamptz;

-- Time worked on a job. ended_at NULL = the timer is running.
CREATE TABLE job_time (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id      uuid NOT NULL REFERENCES job_cards(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id),
  started_at  timestamptz NOT NULL,
  ended_at    timestamptz,
  note        text,
  source      text NOT NULL DEFAULT 'timer' CHECK (source IN ('timer', 'manual')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE INDEX job_time_job_idx ON job_time (job_id);
-- One running timer per person.
CREATE UNIQUE INDEX job_time_running_idx ON job_time (user_id) WHERE ended_at IS NULL;
