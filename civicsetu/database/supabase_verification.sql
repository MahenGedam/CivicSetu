-- ============================================================================
-- CivicSetu Supabase Verification SQL
-- Run each query in Supabase SQL Editor AFTER running schema.sql & migrations
-- ============================================================================

-- A. Verify users table (all registered citizens/officers with real names & phones)
SELECT
    id,
    name,
    role,
    phone,
    staff_id,
    login_count,
    first_login,
    last_login
FROM public.users
ORDER BY id DESC;

-- B1. Verify complaints / tickets table (ordered by id DESC)
SELECT
    id,
    complaint_id,
    summary,
    department,
    priority,
    status,
    reporter_name,
    reporter_phone,
    created_at
FROM public.tickets
ORDER BY id DESC;

-- B2. Verify complaints / tickets chronologically (newest first via created_at)
SELECT
    complaint_id,
    id,
    summary,
    department,
    priority,
    status,
    reporter_name,
    created_at
FROM public.tickets
ORDER BY created_at DESC;

-- C. Verify login, logout, and complaint activities
SELECT
    id,
    user_id,
    user_name,
    user_role,
    phone,
    staff_id,
    ticket_id,
    action,
    details,
    created_at
FROM public.user_activities
ORDER BY created_at DESC
LIMIT 50;

-- D. Verify ZERO duplicate complaint IDs (Expected: 0 rows returned)
SELECT
    complaint_id,
    COUNT(*) AS total
FROM public.tickets
GROUP BY complaint_id
HAVING COUNT(*) > 1;

-- E. Verify ZERO duplicate citizen records by (phone, role) (Expected: 0 rows returned)
SELECT
    phone,
    role,
    COUNT(*) AS total
FROM public.users
WHERE phone IS NOT NULL
GROUP BY phone, role
HAVING COUNT(*) > 1;

-- F. Verify ZERO duplicate officer records by staff_id (Expected: 0 rows returned)
SELECT
    staff_id,
    COUNT(*) AS total
FROM public.users
WHERE staff_id IS NOT NULL
GROUP BY staff_id
HAVING COUNT(*) > 1;

-- G. Check active & revoked sessions
SELECT
    left(token, 12) || '...' AS token_preview,
    user_id,
    role,
    created_at,
    expires_at,
    revoked_at
FROM public.user_sessions
ORDER BY created_at DESC
LIMIT 20;

-- H. Check complaint_id_seq current value
SELECT last_value, is_called FROM public.complaint_id_seq;
