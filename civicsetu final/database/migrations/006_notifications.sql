-- Tell the citizen when their complaint is marked solved. Safe to run repeatedly.
CREATE TABLE IF NOT EXISTS public.notifications (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  ticket_id TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON public.notifications(user_id, id DESC);
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

-- A trigger covers both the main site and the accountability page.
CREATE OR REPLACE FUNCTION public.notify_solved() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.reporter_user_id IS NOT NULL
     AND NEW.status IN ('Pending Verification', 'Resolved')
     AND OLD.status NOT IN ('Pending Verification', 'Resolved', 'Verified Fixed') THEN
    INSERT INTO public.notifications (user_id, ticket_id, message)
    VALUES (NEW.reporter_user_id, NEW.id,
      'Your complaint ' || NEW.id || ' has been solved. Please check and confirm.');
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER trg_notify_solved AFTER UPDATE OF status ON public.tickets
  FOR EACH ROW EXECUTE FUNCTION public.notify_solved();
