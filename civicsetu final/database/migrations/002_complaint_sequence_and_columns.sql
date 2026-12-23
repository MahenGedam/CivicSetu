-- ============================================================================
-- Migration 002: Unique Complaint ID Sequence & Ticket Columns (Non-Destructive)
-- ============================================================================

-- 1. Create concurrency-safe sequence for CIV-YYYY-XXXXXX IDs
CREATE SEQUENCE IF NOT EXISTS public.complaint_id_seq
  START WITH 1
  INCREMENT BY 1
  NO MINVALUE
  NO MAXVALUE
  CACHE 1;

-- 2. Add missing columns to tickets safely without dropping existing data
ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS complaint_id TEXT;

ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS reporter_user_id INT REFERENCES public.users(id) ON DELETE SET NULL;

ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS reporter_name TEXT;

ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS reporter_phone TEXT;

ALTER TABLE public.tickets
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 3. Backfill complaint_id for any existing rows that only had id
UPDATE public.tickets
SET complaint_id = id
WHERE complaint_id IS NULL;

-- 4. Enforce unique complaint_id index
CREATE UNIQUE INDEX IF NOT EXISTS uq_tickets_complaint_id
  ON public.tickets (complaint_id)
  WHERE complaint_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_tickets_created_at
  ON public.tickets (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_tickets_reporter_phone
  ON public.tickets (reporter_phone);

-- 5. Advance sequence past any existing CIV-YYYY-NNNNNN rows so IDs are never reused
DO $$
DECLARE
  max_seq BIGINT;
BEGIN
  SELECT COALESCE(
    MAX(
      CASE
        WHEN complaint_id ~ '^CIV-[0-9]{4}-[0-9]+$'
        THEN split_part(complaint_id, '-', 3)::BIGINT
        ELSE 0
      END
    ),
    0
  )
  INTO max_seq
  FROM public.tickets;

  IF max_seq > 0 THEN
    PERFORM setval('public.complaint_id_seq', max_seq, true);
  END IF;
END $$;
