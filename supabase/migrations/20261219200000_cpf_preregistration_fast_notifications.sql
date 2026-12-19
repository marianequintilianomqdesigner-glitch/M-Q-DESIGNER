-- Correcoes aditivas e idempotentes para CPF, carregamento de pre-cadastros e signup.
-- Usa os nomes reais confirmados no esquema de producao.

CREATE OR REPLACE FUNCTION public.is_valid_cpf(p_cpf text)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SET search_path = '' AS $$
DECLARE v_clean text; v_sum integer; v_rem integer; v_dv integer; i integer;
BEGIN
  v_clean := regexp_replace(coalesce(p_cpf, ''), '[^0-9]', '', 'g');
  IF length(v_clean) <> 11 OR v_clean = repeat(substr(v_clean, 1, 1), 11) THEN RETURN false; END IF;
  v_sum := 0;
  FOR i IN 1..9 LOOP v_sum := v_sum + substr(v_clean, i, 1)::integer * (11-i); END LOOP;
  v_rem := v_sum % 11; v_dv := CASE WHEN v_rem < 2 THEN 0 ELSE 11-v_rem END;
  IF v_dv <> substr(v_clean, 10, 1)::integer THEN RETURN false; END IF;
  v_sum := 0;
  FOR i IN 1..10 LOOP v_sum := v_sum + substr(v_clean, i, 1)::integer * (12-i); END LOOP;
  v_rem := v_sum % 11; v_dv := CASE WHEN v_rem < 2 THEN 0 ELSE 11-v_rem END;
  RETURN v_dv = substr(v_clean, 11, 1)::integer;
END; $$;
GRANT EXECUTE ON FUNCTION public.is_valid_cpf(text) TO anon, authenticated, service_role;

-- Corrige RPC de edicao: checksum oficial, CPF unchanged nao bloqueia edicoes,
-- preserva a mascara brasileira existente e verifica duplicidade canonica.
CREATE OR REPLACE FUNCTION public.update_my_account_identity(
  p_cpf text DEFAULT NULL, p_phone text DEFAULT NULL, p_full_name text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_actor uuid := auth.uid(); v_profile public.profiles%rowtype;
  v_cpf_digits text; v_phone_digits text; v_new_cpf text; v_new_phone text; v_new_name text;
  v_cpf_changed boolean := false;
BEGIN
  IF v_actor IS NULL THEN RAISE EXCEPTION 'E necessario estar autenticado.' USING errcode='42501'; END IF;
  SELECT * INTO v_profile FROM public.profiles WHERE id=v_actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Perfil nao encontrado.' USING errcode='P0002'; END IF;
  IF p_cpf IS NOT NULL THEN
    v_cpf_digits := regexp_replace(coalesce(p_cpf,''), '[^0-9]', '', 'g');
    IF v_cpf_digits = regexp_replace(coalesce(v_profile.cpf,''), '[^0-9]', '', 'g') THEN
      v_cpf_changed := false;
    ELSIF v_cpf_digits = '' AND v_profile.role IN ('owner','admin') THEN
      v_new_cpf := NULL; v_cpf_changed := true;
    ELSE
      IF NOT public.is_valid_cpf(v_cpf_digits) THEN RAISE EXCEPTION 'CPF invalido. Verifique os 11 digitos e os digitos verificadores.' USING errcode='22023'; END IF;
      v_new_cpf := substr(v_cpf_digits,1,3)||'.'||substr(v_cpf_digits,4,3)||'.'||substr(v_cpf_digits,7,3)||'-'||substr(v_cpf_digits,10,2);
      v_cpf_changed := true;
    END IF;
  END IF;
  IF v_cpf_changed AND v_new_cpf IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id<>v_actor AND left(coalesce(p.cpf,''),4)<>'BAN-' AND regexp_replace(coalesce(p.cpf,''),'[^0-9]','','g')=v_cpf_digits
  ) THEN RAISE EXCEPTION 'Este CPF ja esta cadastrado em outra conta.' USING errcode='P0001'; END IF;
  IF p_phone IS NOT NULL THEN
    v_phone_digits := regexp_replace(coalesce(p_phone,''),'[^0-9]','','g');
    IF v_phone_digits='' OR length(v_phone_digits)<10 OR length(v_phone_digits)>15 THEN RAISE EXCEPTION 'Informe um telefone valido com 10 a 15 digitos.' USING errcode='22023'; END IF;
    v_new_phone := p_phone;
    IF EXISTS (SELECT 1 FROM public.profiles p WHERE p.id<>v_actor AND right(regexp_replace(coalesce(p.phone,''),'[^0-9]','','g'),11)=right(v_phone_digits,11)) THEN RAISE EXCEPTION 'Este telefone ja esta cadastrado em outra conta.' USING errcode='P0001'; END IF;
  END IF;
  IF p_full_name IS NOT NULL AND btrim(p_full_name)<>'' THEN v_new_name:=btrim(p_full_name); END IF;
  IF v_profile.role='client' AND v_cpf_changed AND v_new_cpf IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.identity_restrictions r WHERE r.restriction_type='banned' AND r.cpf_hash=public.hash_identity_value('cpf',v_cpf_digits)
  ) THEN RAISE EXCEPTION 'Este CPF esta bloqueado por restricao de seguranca.' USING errcode='42501'; END IF;
  UPDATE public.profiles SET cpf=CASE WHEN v_cpf_changed THEN v_new_cpf ELSE cpf END,
    phone=coalesce(v_new_phone,phone), full_name=coalesce(v_new_name,full_name), updated_at=now()
    WHERE id=v_actor RETURNING * INTO v_profile;
  INSERT INTO public.audit_logs(user_id,action,resource,details) VALUES(v_actor,'account_identity_updated','profiles',jsonb_build_object('profile_id',v_actor,'cpf_updated',v_cpf_changed,'phone_updated',v_new_phone IS NOT NULL,'full_name_updated',v_new_name IS NOT NULL));
  RETURN jsonb_build_object('ok',true,'id',v_profile.id,'full_name',v_profile.full_name,'email',v_profile.email,'cpf',v_profile.cpf,'phone',v_profile.phone,'role',v_profile.role);
EXCEPTION WHEN unique_violation THEN RAISE EXCEPTION 'Este CPF ou telefone ja esta cadastrado em outra conta.' USING errcode='23505';
END; $$;

CREATE INDEX IF NOT EXISTS pre_registered_clients_created_desc_idx ON public.pre_registered_clients(created_at DESC);
CREATE INDEX IF NOT EXISTS pre_registration_tokens_pre_client_expiry_idx ON public.pre_registration_tokens(pre_registered_client_id, expires_at DESC);
CREATE INDEX IF NOT EXISTS profiles_role_status_created_idx ON public.profiles(role, account_status, created_at DESC);
CREATE INDEX IF NOT EXISTS appointments_client_status_idx ON public.appointments(client_id,status);
CREATE INDEX IF NOT EXISTS appointments_pre_client_status_idx ON public.appointments(pre_registered_client_id,status);
CREATE INDEX IF NOT EXISTS payments_appointment_idx ON public.payments(appointment_id);
CREATE INDEX IF NOT EXISTS gmail_push_bot_queue_status_created_idx ON public.gmail_push_bot_queue(status,created_at ASC);

CREATE OR REPLACE FUNCTION public.admin_list_pre_registered_clients_fast()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_result jsonb;
BEGIN
  IF NOT public.is_admin_or_owner() AND coalesce(current_setting('request.jwt.claim.role',true),'') <> 'service_role' THEN RAISE EXCEPTION 'Acesso negado.' USING errcode='42501'; END IF;
  WITH token_latest AS (
    SELECT DISTINCT ON (t.pre_registered_client_id) t.pre_registered_client_id,t.encrypted_token,t.expires_at,t.used_at,t.status
    FROM public.pre_registration_tokens t ORDER BY t.pre_registered_client_id,t.created_at DESC
  ), appt_counts AS (
    SELECT a.pre_registered_client_id,
      count(*) FILTER (WHERE a.status IN ('pending','confirmed','suspended','in_progress'))::integer active_count,
      count(*)::integer total_count
    FROM public.appointments a WHERE a.pre_registered_client_id IS NOT NULL GROUP BY a.pre_registered_client_id
  ), records AS (
    SELECT pc.*, coalesce(ac.active_count,0) active_appointments_count,
      coalesce(ac.total_count,0) total_appointments_count, tl.encrypted_token latest_token,
      tl.expires_at latest_token_expires_at, tl.used_at latest_token_used_at
    FROM public.pre_registered_clients pc LEFT JOIN appt_counts ac ON ac.pre_registered_client_id=pc.id
    LEFT JOIN token_latest tl ON tl.pre_registered_client_id=pc.id ORDER BY pc.created_at DESC
  )
  SELECT jsonb_build_object('items',coalesce(jsonb_agg(to_jsonb(records) ORDER BY records.created_at DESC),'[]'::jsonb),
      'total',count(*)::integer,'server_time',now()) INTO v_result FROM records;
  RETURN v_result;
END; $$;
REVOKE ALL ON FUNCTION public.admin_list_pre_registered_clients_fast() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_pre_registered_clients_fast() TO authenticated,service_role;

-- Disparo best-effort de cadastro normal. Eventos da conversao usam o mesmo
-- client_id como chave de deduplicacao e podem ser promovidos sem duplicar.
CREATE OR REPLACE FUNCTION public.notify_client_signup_after_profile_insert()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_signup_origin text; v_admin record;
BEGIN
  IF NEW.role='client' THEN
    -- A origem fica em app_metadata antes da criação do perfil de auth.
    -- Assim, conversões de link nao geram antes um evento generico.
    SELECT coalesce(u.raw_app_meta_data->>'signup_origin','normal') INTO v_signup_origin
      FROM auth.users u WHERE u.id=NEW.id;
    IF coalesce(v_signup_origin,'normal') <> 'preregistration_link' THEN
    BEGIN
      INSERT INTO public.notification_events(recipient_role,event_type,title,message,metadata,category,related_entity_type,related_entity_id)
      VALUES('admin','client_signup_normal','Novo cadastro de cliente',NEW.full_name||' realizou um novo cadastro na plataforma.',
        jsonb_build_object('client_id',NEW.id,'origin','normal'),'general','profile',NEW.id)
      ON CONFLICT DO NOTHING;
      FOR v_admin IN SELECT id,email,full_name FROM public.profiles WHERE role IN ('owner','admin') AND coalesce(is_active,true) LOOP
        BEGIN
          PERFORM public.enqueue_gmail_push_bot_event(
            'direct_message','admin_only',v_admin.id,v_admin.email,v_admin.full_name,
            'Novo cadastro de cliente','Novo cadastro de cliente (Cadastro normal): '||NEW.full_name||' realizou um novo cadastro na plataforma.',NULL,
            'Novo cadastro de cliente','Novo cadastro de cliente (Cadastro normal): '||NEW.full_name,
            'client_signup','/admin',jsonb_build_object('client_id',NEW.id,'origin','normal'),'client_signup:'||NEW.id::text
          );
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END LOOP;
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    END IF;
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS profiles_notify_client_signup ON public.profiles;
CREATE TRIGGER profiles_notify_client_signup AFTER INSERT ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.notify_client_signup_after_profile_insert();

ANALYZE public.profiles;
ANALYZE public.pre_registered_clients;
ANALYZE public.pre_registration_tokens;
ANALYZE public.appointments;
ANALYZE public.payments;
ANALYZE public.admin_pendencies;
ANALYZE public.gmail_push_bot_queue;
NOTIFY pgrst, 'reload schema';

-- Marca conversoes no link com texto operacional e entrega para Gmail/Push.
CREATE OR REPLACE FUNCTION public.deliver_preregistration_conversion_notification()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_admin record; v_client_name text; v_count integer;
BEGIN
  IF NEW.event_type='pre_registration_converted_and_deleted' THEN
    v_client_name:=coalesce(nullif(NEW.metadata->>'pre_client_name',''),nullif(split_part(NEW.message,' concluiu',1),''),'Cliente');
    v_count:=coalesce(nullif(NEW.metadata->>'migrated_appointments','')::integer,0);
    UPDATE public.notification_events SET title='Cadastro concluido via link unico',
      message=v_client_name||' concluiu o cadastro usando o link unico de pre-cadastro e o pre-cadastro foi excluido automaticamente.'||CASE WHEN v_count>0 THEN ' Agendamentos migrados: '||v_count||'.' ELSE '' END,
      metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('origin','preregistration_link','pre_client_deleted',true) WHERE id=NEW.id;
    FOR v_admin IN SELECT id,email,full_name FROM public.profiles WHERE role IN('owner','admin') AND coalesce(is_active,true) LOOP
      BEGIN
        PERFORM public.enqueue_gmail_push_bot_event('direct_message','admin_only',v_admin.id,v_admin.email,v_admin.full_name,
          'Cadastro concluido via link unico',v_client_name||' concluiu o cadastro usando o link unico de pre-cadastro e o pre-cadastro foi excluido automaticamente.'||CASE WHEN v_count>0 THEN ' Agendamentos migrados: '||v_count||'.' ELSE '' END,
          NULL,'Cadastro concluido via link unico',v_client_name||' concluiu o cadastro pelo link unico. O pre-cadastro foi excluido automaticamente.',
          'client_signup','/admin',coalesce(NEW.metadata,'{}'::jsonb)||jsonb_build_object('origin','preregistration_link','pre_client_deleted',true),
          'client_signup:'||(NEW.metadata->>'profile_id'));
      EXCEPTION WHEN OTHERS THEN NULL;
      END;
    END LOOP;
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS notification_events_prereg_conversion_delivery ON public.notification_events;
CREATE TRIGGER notification_events_prereg_conversion_delivery AFTER INSERT ON public.notification_events
FOR EACH ROW EXECUTE FUNCTION public.deliver_preregistration_conversion_notification();

-- Snapshot transacional antes de o claim excluir o pré-cadastro.
CREATE OR REPLACE FUNCTION public.archive_pre_registered_client_on_token_conversion()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_pre public.pre_registered_clients%rowtype;
BEGIN
  IF OLD.status='active' AND NEW.status='used' AND OLD.pre_registered_client_id IS NOT NULL AND NEW.pre_registered_client_id IS NULL THEN
    SELECT * INTO v_pre FROM public.pre_registered_clients WHERE id=OLD.pre_registered_client_id;
    IF FOUND THEN
      INSERT INTO public.system_archives(archive_category,source_table,source_record_id,owner_user_id,client_display_label,is_anonymized,title,subtitle,original_status,archive_reason,reference_date,payload,archived_by)
      VALUES('converted_pre_registered_client','pre_registered_clients',v_pre.id,NEW.used_by_user_id,v_pre.first_name,false,'Pre-cadastro convertido','Conversao via link unico',v_pre.status,'Cadastro concluido via link unico',now(),
        jsonb_build_object('pre_client_id',v_pre.id,'first_name',v_pre.first_name,'phone',v_pre.phone,'contact_channel',v_pre.contact_channel,'created_at',v_pre.created_at,'converted_profile_id',NEW.used_by_user_id,'token_id',NEW.id,'conversion_snapshot',true),NEW.used_by_user_id)
      ON CONFLICT(source_table,source_record_id,archive_category) DO NOTHING;
    END IF;
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS pre_registration_token_archive_conversion ON public.pre_registration_tokens;
CREATE TRIGGER pre_registration_token_archive_conversion BEFORE UPDATE OF status,pre_registered_client_id
ON public.pre_registration_tokens FOR EACH ROW EXECUTE FUNCTION public.archive_pre_registered_client_on_token_conversion();

CREATE OR REPLACE FUNCTION public.admin_list_notifications_fast(p_limit integer DEFAULT 40)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_items jsonb; v_unread integer;
BEGIN
  IF NOT public.is_admin_or_owner() AND coalesce(current_setting('request.jwt.claim.role',true),'')<>'service_role' THEN RAISE EXCEPTION 'Acesso negado.' USING errcode='42501'; END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC),'[]'::jsonb) INTO v_items
  FROM (SELECT n.* FROM public.notification_events n WHERE n.recipient_role IN('admin','all') OR n.recipient_user_id=auth.uid() ORDER BY n.created_at DESC LIMIT greatest(1,least(coalesce(p_limit,40),200))) x;
  SELECT count(*)::integer INTO v_unread FROM public.notification_events n WHERE NOT n.is_read AND (n.recipient_role IN('admin','all') OR n.recipient_user_id=auth.uid());
  RETURN jsonb_build_object('items',v_items,'unread_count',v_unread);
END; $$;
CREATE OR REPLACE FUNCTION public.admin_mark_notifications_read(p_notification_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE v_count integer;
BEGIN
  IF NOT public.is_admin_or_owner() AND coalesce(current_setting('request.jwt.claim.role',true),'')<>'service_role' THEN RAISE EXCEPTION 'Acesso negado.' USING errcode='42501'; END IF;
  IF p_notification_id IS NULL THEN UPDATE public.notification_events SET is_read=true WHERE NOT is_read AND recipient_role IN('admin','all');
  ELSE UPDATE public.notification_events SET is_read=true WHERE id=p_notification_id AND recipient_role IN('admin','all'); END IF;
  GET DIAGNOSTICS v_count=ROW_COUNT;
  RETURN jsonb_build_object('updated',v_count,'notification_id',p_notification_id,'marked_all',p_notification_id IS NULL);
END; $$;
REVOKE ALL ON FUNCTION public.admin_list_notifications_fast(integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_list_notifications_fast(integer) TO authenticated,service_role;
REVOKE ALL ON FUNCTION public.admin_mark_notifications_read(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_mark_notifications_read(uuid) TO authenticated,service_role;
NOTIFY pgrst,'reload schema';
