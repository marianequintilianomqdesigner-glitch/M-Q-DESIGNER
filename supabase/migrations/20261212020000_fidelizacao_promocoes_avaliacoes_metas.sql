-- ============================================================================
-- Migration Opcional Idempotente: Fidelização, Promoções, Avaliações e Metas
-- Plataforma: Mariane Quintiliano — Nail Designer
-- Nota: O backend já persiste automaticamente com segurança via audit_logs;
-- estas tabelas opcionais complementam o schema caso queira consultá-las em SQL.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.appointment_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  appointment_id UUID NOT NULL UNIQUE REFERENCES public.appointments(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  service_name TEXT NOT NULL DEFAULT 'Atendimento',
  scheduled_date DATE,
  rating SMALLINT NOT NULL CHECK (rating >= 1 AND rating <= 5),
  testimonial TEXT,
  is_published BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.loyalty_programs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  is_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  title TEXT NOT NULL DEFAULT 'Cartão Fidelidade Digital',
  stamps_required SMALLINT NOT NULL DEFAULT 5 CHECK (stamps_required >= 2 AND stamps_required <= 20),
  reward_description TEXT NOT NULL,
  audience_mode TEXT NOT NULL DEFAULT 'disabled' CHECK (audience_mode IN ('disabled', 'all', 'vip_frequent', 'custom')),
  vip_min_completed_appointments INTEGER NOT NULL DEFAULT 3,
  vip_min_total_spent NUMERIC(10, 2) NOT NULL DEFAULT 300,
  allowed_client_ids UUID[] NOT NULL DEFAULT '{}',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.promotional_campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  coupon_code TEXT NOT NULL DEFAULT '',
  discount_type TEXT NOT NULL DEFAULT 'percent' CHECK (discount_type IN ('percent', 'fixed', 'gift')),
  discount_value NUMERIC(10, 2) NOT NULL DEFAULT 0,
  benefit_label TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  starts_at DATE,
  ends_at DATE,
  usage_limit INTEGER,
  used_count INTEGER NOT NULL DEFAULT 0,
  audience_mode TEXT NOT NULL DEFAULT 'disabled' CHECK (audience_mode IN ('disabled', 'all', 'vip_frequent', 'custom')),
  vip_min_completed_appointments INTEGER NOT NULL DEFAULT 3,
  vip_min_total_spent NUMERIC(10, 2) NOT NULL DEFAULT 300,
  allowed_client_ids UUID[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.business_goals (
  month_key TEXT PRIMARY KEY CHECK (month_key ~ '^\d{4}-\d{2}$'),
  revenue_goal NUMERIC(12, 2) NOT NULL DEFAULT 0,
  appointments_goal INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.appointment_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.loyalty_programs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.promotional_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_goals ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'appointment_reviews' AND policyname = 'appointment_reviews_owner_read'
  ) THEN
    CREATE POLICY appointment_reviews_owner_read ON public.appointment_reviews
      FOR SELECT USING (auth.uid() = client_id OR public.is_admin_or_owner());
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'appointment_reviews' AND policyname = 'appointment_reviews_client_insert'
  ) THEN
    CREATE POLICY appointment_reviews_client_insert ON public.appointment_reviews
      FOR INSERT WITH CHECK (auth.uid() = client_id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'loyalty_programs' AND policyname = 'loyalty_programs_admin_only'
  ) THEN
    CREATE POLICY loyalty_programs_admin_only ON public.loyalty_programs
      FOR ALL USING (public.is_admin_or_owner()) WITH CHECK (public.is_admin_or_owner());
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'promotional_campaigns' AND policyname = 'promotional_campaigns_admin_only'
  ) THEN
    CREATE POLICY promotional_campaigns_admin_only ON public.promotional_campaigns
      FOR ALL USING (public.is_admin_or_owner()) WITH CHECK (public.is_admin_or_owner());
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'business_goals' AND policyname = 'business_goals_admin_only'
  ) THEN
    CREATE POLICY business_goals_admin_only ON public.business_goals
      FOR ALL USING (public.is_admin_or_owner()) WITH CHECK (public.is_admin_or_owner());
  END IF;
END $$;
