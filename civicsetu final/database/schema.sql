-- ============================================================================
-- CivicSetu PostgreSQL Schema (Non-Destructive / Idempotent)
-- Compatible with Supabase PostgreSQL 15+ and Local PostgreSQL 14+
-- ============================================================================

-- 1. Concurrency-safe sequence for unique complaint IDs (CIV-2026-000001, ...)
CREATE SEQUENCE IF NOT EXISTS public.complaint_id_seq
  START WITH 1
  INCREMENT BY 1
  NO MINVALUE
  NO MAXVALUE
  CACHE 1;

-- 2. Users table (Citizens, Field Officers, Senior Officers)
CREATE TABLE IF NOT EXISTS public.users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  phone TEXT,
  staff_id TEXT,
  login_count INT NOT NULL DEFAULT 1,
  first_login TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_login TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_users_valid_name CHECK (
    char_length(trim(name)) >= 2
    AND lower(trim(name)) NOT IN ('citizen', 'guest', 'user', 'unknown', 'anonymous', 'null', 'undefined')
  ),
  CONSTRAINT chk_users_valid_role CHECK (role IN ('citizen', 'officer', 'senior'))
);

-- Unique identity constraints (prevents duplicate citizen or staff accounts)
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_citizen_phone_role
  ON public.users (phone, role)
  WHERE phone IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_staff_id
  ON public.users (staff_id)
  WHERE staff_id IS NOT NULL;

-- 3. Authenticated backend sessions
CREATE TABLE IF NOT EXISTS public.user_sessions (
  token TEXT PRIMARY KEY,
  user_id INT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON public.user_sessions(user_id);

-- 4. User activities audit trail (LOGIN, LOGOUT, COMPLAINT_REGISTERED, etc.)
CREATE TABLE IF NOT EXISTS public.user_activities (
  id SERIAL PRIMARY KEY,
  user_id INT REFERENCES public.users(id) ON DELETE SET NULL,
  user_name TEXT NOT NULL,
  user_role TEXT NOT NULL,
  staff_id TEXT,
  phone TEXT,
  ticket_id TEXT,
  action TEXT NOT NULL,
  details TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. Tickets / Complaints table (preserves all existing CivicSetu columns)
CREATE TABLE IF NOT EXISTS public.tickets (
  id TEXT PRIMARY KEY,
  complaint_id TEXT UNIQUE,
  hash TEXT NOT NULL,
  summary TEXT NOT NULL,
  original_text TEXT NOT NULL,
  department TEXT NOT NULL,
  officer TEXT NOT NULL,
  ward TEXT NOT NULL,
  priority TEXT NOT NULL,
  status TEXT NOT NULL,
  corroborations INT NOT NULL DEFAULT 1,
  sla_total_sec INT NOT NULL DEFAULT 43200,
  orig_sla INT,
  level INT NOT NULL DEFAULT 0,
  breaches INT NOT NULL DEFAULT 0,
  created_at_epoch BIGINT NOT NULL,
  resolved_at_epoch BIGINT,
  assigned_at_epoch BIGINT,
  res_at_epoch BIGINT,
  escalated BOOLEAN NOT NULL DEFAULT FALSE,
  accepted BOOLEAN NOT NULL DEFAULT FALSE,
  started BOOLEAN NOT NULL DEFAULT FALSE,
  strikes INT NOT NULL DEFAULT 0,
  reopens INT NOT NULL DEFAULT 0,
  score INT,
  note TEXT,
  res_notes TEXT,
  before_label TEXT,
  after_label TEXT,
  timeline JSONB NOT NULL DEFAULT '[]'::jsonb,
  proofs JSONB NOT NULL DEFAULT '[]'::jsonb,
  res_proof JSONB,
  res_proofs JSONB,
  res_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  gps JSONB,
  ext_req JSONB,
  reporter_user_id INT REFERENCES public.users(id) ON DELETE SET NULL,
  reporter_name TEXT,
  reporter_phone TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6. SHA-256 Audit Ledger
CREATE TABLE IF NOT EXISTS public.ledger_entries (
  id SERIAL PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  ref TEXT NOT NULL,
  time_label TEXT NOT NULL,
  event TEXT NOT NULL,
  tone TEXT NOT NULL DEFAULT 'emerald',
  hash TEXT,
  ts BIGINT NOT NULL
);

-- 7. Human Review Queue
CREATE TABLE IF NOT EXISTS public.review_queue (
  id SERIAL PRIMARY KEY,
  text TEXT NOT NULL,
  why TEXT NOT NULL,
  time_label TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Admin-configured SLA Rules
CREATE TABLE IF NOT EXISTS public.sla_rules (
  priority TEXT PRIMARY KEY,
  hours INT NOT NULL
);

INSERT INTO public.sla_rules (priority, hours) VALUES
  ('Critical', 4),
  ('High', 12),
  ('Medium', 24)
ON CONFLICT (priority) DO NOTHING;

-- Helpful indexes
CREATE INDEX IF NOT EXISTS idx_activities_created ON public.user_activities(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activities_user ON public.user_activities(user_id);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON public.tickets(status);
CREATE INDEX IF NOT EXISTS idx_tickets_created_at ON public.tickets(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tickets_reporter_phone ON public.tickets(reporter_phone);
CREATE INDEX IF NOT EXISTS idx_ledger_ts ON public.ledger_entries(ts DESC);
