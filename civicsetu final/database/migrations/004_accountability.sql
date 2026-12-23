CREATE TABLE IF NOT EXISTS public.accountability (
 ticket_id TEXT PRIMARY KEY, deadline BIGINT NOT NULL, level INT NOT NULL DEFAULT 0,
 history JSONB NOT NULL DEFAULT '[]', grp TEXT, photo JSONB, evidence JSONB, resolved_at BIGINT, rating INT);
CREATE TABLE IF NOT EXISTS public.acc_settings (id INT PRIMARY KEY, threshold INT NOT NULL);
INSERT INTO public.acc_settings VALUES (1,100) ON CONFLICT DO NOTHING;
