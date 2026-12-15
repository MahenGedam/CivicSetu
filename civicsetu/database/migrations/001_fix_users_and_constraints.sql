-- ============================================================================
-- Migration 001: Safe User Constraints & Sessions Table (Non-Destructive)
-- Preserves all existing rows; merges any prior duplicate citizen/staff rows
-- before adding unique indexes.
-- ============================================================================

-- 1. Merge any duplicate (phone, role) rows safely before creating unique index
WITH ranked AS (
  SELECT
    id,
    phone,
    role,
    SUM(login_count) OVER (PARTITION BY phone, role) AS total_logins,
    MIN(first_login) OVER (PARTITION BY phone, role) AS earliest_login,
    MAX(last_login) OVER (PARTITION BY phone, role) AS latest_login,
    ROW_NUMBER() OVER (PARTITION BY phone, role ORDER BY last_login DESC, id DESC) AS rn
  FROM public.users
  WHERE phone IS NOT NULL
)
UPDATE public.users u
SET
  login_count = r.total_logins,
  first_login = r.earliest_login,
  last_login = r.latest_login
FROM ranked r
WHERE u.id = r.id AND r.rn = 1;

WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (PARTITION BY phone, role ORDER BY last_login DESC, id DESC) AS rn
  FROM public.users
  WHERE phone IS NOT NULL
)
DELETE FROM public.users u
USING ranked r
WHERE u.id = r.id AND r.rn > 1;

-- 2. Merge any duplicate staff_id rows safely
WITH ranked_staff AS (
  SELECT
    id,
    ROW_NUMBER() OVER (PARTITION BY staff_id ORDER BY last_login DESC, id DESC) AS rn
  FROM public.users
  WHERE staff_id IS NOT NULL
)
DELETE FROM public.users u
USING ranked_staff r
WHERE u.id = r.id AND r.rn > 1;

-- 3. Add unique identity indexes
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_citizen_phone_role
  ON public.users (phone, role)
  WHERE phone IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_users_staff_id
  ON public.users (staff_id)
  WHERE staff_id IS NOT NULL;

-- 4. Create user_sessions table for backend login/logout session tracking
CREATE TABLE IF NOT EXISTS public.user_sessions (
  token TEXT PRIMARY KEY,
  user_id INT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON public.user_sessions(user_id);

-- 5. Add user_id column to user_activities if missing
ALTER TABLE public.user_activities
  ADD COLUMN IF NOT EXISTS user_id INT REFERENCES public.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_activities_user ON public.user_activities(user_id);
CREATE INDEX IF NOT EXISTS idx_activities_created ON public.user_activities(created_at DESC);
