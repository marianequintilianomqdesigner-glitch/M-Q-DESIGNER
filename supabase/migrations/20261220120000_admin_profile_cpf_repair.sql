-- Repara a edicao do perfil de staff sem alterar a RPC usada por clientes.
-- A coluna profiles.cpf e NOT NULL; CPF vazio preserva o valor atual.

CREATE OR REPLACE FUNCTION public.is_valid_cpf(p_cpf text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
DECLARE
  v_clean text;
  v_sum integer;
  v_rem integer;
  v_dv integer;
  i integer;
BEGIN
  v_clean := regexp_replace(COALESCE(p_cpf, ''), '[^0-9]', '', 'g');
  IF length(v_clean) <> 11 OR v_clean ~ '^(.)\1{10}$' THEN RETURN false; END IF;
  v_sum := 0;
  FOR i IN 1..9 LOOP
    v_sum := v_sum + substr(v_clean, i, 1)::integer * (11 - i);
  END LOOP;
  v_rem := v_sum % 11;
  v_dv := CASE WHEN v_rem < 2 THEN 0 ELSE 11 - v_rem END;
  IF v_dv <> substr(v_clean, 10, 1)::integer THEN RETURN false; END IF;
  v_sum := 0;
  FOR i IN 1..10 LOOP
    v_sum := v_sum + substr(v_clean, i, 1)::integer * (12 - i);
  END LOOP;
  v_rem := v_sum % 11;
  v_dv := CASE WHEN v_rem < 2 THEN 0 ELSE 11 - v_rem END;
  RETURN v_dv = substr(v_clean, 11, 1)::integer;
END;
$$;

GRANT EXECUTE ON FUNCTION public.is_valid_cpf(text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.admin_update_own_profile(
  p_full_name text DEFAULT NULL,
  p_phone text DEFAULT NULL,
  p_cpf text DEFAULT NULL,
  p_email text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_current public.profiles%ROWTYPE;
  v_updated public.profiles%ROWTYPE;
  v_old_digits text;
  v_clean_cpf text;
  v_cpf_to_save text;
BEGIN
  IF v_uid IS NULL OR NOT public.is_admin_or_owner() THEN
    RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_current FROM public.profiles WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND OR v_current.role NOT IN ('admin', 'owner') THEN
    RAISE EXCEPTION 'Acesso negado.' USING ERRCODE = '42501';
  END IF;

  v_cpf_to_save := v_current.cpf;
  IF p_cpf IS NOT NULL AND btrim(p_cpf) <> ''
     AND left(upper(btrim(p_cpf)), 4) <> 'BAN-' THEN
    v_clean_cpf := regexp_replace(p_cpf, '[^0-9]', '', 'g');
    v_old_digits := regexp_replace(COALESCE(v_current.cpf, ''), '[^0-9]', '', 'g');
    IF v_clean_cpf <> v_old_digits THEN
      IF NOT public.is_valid_cpf(v_clean_cpf) THEN
        RAISE EXCEPTION 'CPF invalido. Verifique os 11 digitos e os digitos verificadores.' USING ERRCODE = '22023';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id <> v_uid AND left(COALESCE(p.cpf, ''), 4) <> 'BAN-'
          AND regexp_replace(COALESCE(p.cpf, ''), '[^0-9]', '', 'g') = v_clean_cpf
      ) THEN
        RAISE EXCEPTION 'Este CPF ja esta cadastrado em outra conta.' USING ERRCODE = 'P0001';
      END IF;
      v_cpf_to_save := substr(v_clean_cpf,1,3)||'.'||substr(v_clean_cpf,4,3)||'.'||substr(v_clean_cpf,7,3)||'-'||substr(v_clean_cpf,10,2);
    END IF;
  END IF;

  UPDATE public.profiles SET
    full_name = CASE WHEN p_full_name IS NULL THEN full_name ELSE btrim(p_full_name) END,
    phone = CASE WHEN p_phone IS NULL THEN phone ELSE p_phone END,
    cpf = v_cpf_to_save,
    email = CASE WHEN p_email IS NULL THEN email ELSE lower(btrim(p_email)) END,
    updated_at = now()
  WHERE id = v_uid RETURNING * INTO v_updated;

  INSERT INTO public.audit_logs(user_id, action, resource, details)
  VALUES (v_uid, 'admin_own_profile_updated', 'profiles',
    jsonb_build_object('profile_id', v_uid, 'cpf_changed', v_cpf_to_save IS DISTINCT FROM v_current.cpf));
  RETURN jsonb_build_object('success', true, 'profile', to_jsonb(v_updated));
END;
$$;

REVOKE ALL ON FUNCTION public.admin_update_own_profile(text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_own_profile(text, text, text, text) TO authenticated, service_role;
NOTIFY pgrst, 'reload schema';
