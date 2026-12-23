-- CivicSetu: link existing citizen profiles to Supabase Auth email identities.
-- Non-destructive: preserves existing rows, complaint references and officer accounts.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS auth_user_id UUID;
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_auth_user_id ON public.users(auth_user_id) WHERE auth_user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_users_citizen_email ON public.users(LOWER(email)) WHERE role = 'citizen' AND email IS NOT NULL;
