-- Push mobile multi-device + fotos completas da vitrine (2026-12-30)
-- 100% idempotente: nao apaga tabelas nem dados, apenas:
--  1) amplia o CHECK de device_type (valores simples de plataforma inclusos);
--  2) bind_push_subscription_isolated com device_type derivado do user_agent
--     (mesma assinatura e mesmo retorno, multiplos aparelhos por usuario);
--  3) get_public_showcase_catalog com image_url + images + gallery_urls por servico;
--  4) client_list_showcase_services_fast com media[] + images[] + gallery_urls[] por item.
-- Servicos em destaque continuam ordenados primeiro nas duas RPCs.

-- ============================================================
-- 1) push_subscriptions.device_type aceita android/ios/mobile/web/desktop
-- ============================================================
DO $$
DECLARE
  v_con text;
BEGIN
  SELECT conname INTO v_con
    FROM pg_constraint
   WHERE conrelid = 'public.push_subscriptions'::regclass
     AND contype = 'c'
     AND pg_get_constraintdef(oid) ILIKE '%device_type%';
  IF v_con IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.push_subscriptions DROP CONSTRAINT %I', v_con);
  END IF;
END $$;

ALTER TABLE public.push_subscriptions
  ADD CONSTRAINT push_subscriptions_device_type_check
  CHECK (device_type = ANY (ARRAY[
    'android', 'ios', 'desktop', 'mobile', 'web',
    'mobile_android', 'mobile_ios', 'tablet', 'unknown', 'browser',
    'chrome_browser', 'safari_browser', 'firefox_browser', 'edge_browser'
  ]));

-- ============================================================
-- 2) bind_push_subscription_isolated (mesma assinatura/retorno)
--    - Multiplos aparelhos simultaneos por usuario (conflito por
--      user_id + fingerprint derivado do endpoint+usuario);
--    - Isolamento: remove apenas vinculos do MESMO endpoint de
--      outros usuarios; demais aparelhos do usuario sao preservados;
--    - device_type/label derivados do user_agent (Android/iPhone/Desktop).
-- ============================================================
CREATE OR REPLACE FUNCTION public.bind_push_subscription_isolated(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_user_agent text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_actor uuid := auth.uid();
  v_endpoint text := btrim(coalesce(p_endpoint, ''));
  v_ua text := lower(coalesce(p_user_agent, ''));
  v_role text;
  v_audience text;
  v_type text;
  v_label text;
  v_fingerprint text;
  v_row public.push_subscriptions%rowtype;
begin
  if v_actor is null then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;
  if v_endpoint = '' or btrim(coalesce(p_p256dh, '')) = '' or btrim(coalesce(p_auth, '')) = '' then
    raise exception 'Dados da inscricao de push incompletos.' using errcode = '22023';
  end if;

  select p.role into v_role from public.profiles p where p.id = v_actor;
  v_audience := case when v_role in ('owner', 'admin') then 'admin' else 'client' end;

  v_type := case
    when v_ua like '%android%' then 'mobile_android'
    when v_ua like '%ipad%' then 'tablet'
    when v_ua like '%iphone%' then 'mobile_ios'
    when v_ua like '%mobile%' then 'mobile_ios'
    else 'desktop'
  end;
  v_label := case v_type
    when 'mobile_android' then 'Celular Android'
    when 'mobile_ios' then 'Celular iPhone'
    when 'tablet' then 'Tablet'
    else 'Computador'
  end;

  delete from public.push_subscriptions ps
   where btrim(ps.endpoint) = v_endpoint
     and ps.user_id <> v_actor;

  v_fingerprint := 'bind-' || substr(md5(v_endpoint || ':' || v_actor::text), 1, 40);

  insert into public.push_subscriptions (
    user_id, device_fingerprint, device_type, device_label, endpoint, p256dh, auth,
    preferences, sound_enabled, permission_state, user_agent, is_enabled,
    audience_role, verified_at, last_seen_at
  ) values (
    v_actor, v_fingerprint, v_type, v_label, v_endpoint, btrim(p_p256dh), btrim(p_auth),
    '{}'::jsonb, true, 'granted', nullif(btrim(coalesce(p_user_agent, '')), ''),
    true, v_audience, now(), now()
  )
  on conflict (user_id, device_fingerprint) do update
    set device_type = excluded.device_type,
        device_label = excluded.device_label,
        endpoint = excluded.endpoint,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        user_agent = excluded.user_agent,
        is_enabled = true,
        audience_role = excluded.audience_role,
        verified_at = now(),
        last_seen_at = now(),
        updated_at = now()
  returning * into v_row;

  return jsonb_build_object(
    'ok', true,
    'registered', true,
    'id', v_row.id,
    'subscription_id', v_row.id,
    'user_id', v_row.user_id,
    'audience_role', v_row.audience_role,
    'device_type', v_row.device_type,
    'endpoint', v_row.endpoint
  );
end;
$function$;

-- ============================================================
-- 3) get_public_showcase_catalog: TODAS as fotos por servico
--    media[] (existente) + image_url (capa) + images[] + gallery_urls[]
--    Campos novos sao aditivos; clientes atuais seguem compativeis.
-- ============================================================
CREATE OR REPLACE FUNCTION public.get_public_showcase_catalog()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_categories jsonb := '[]'::jsonb;
  v_services jsonb := '[]'::jsonb;
  v_featured jsonb := '[]'::jsonb;
  v_exp jsonb := '{}'::jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', c.id,
    'name', c.name,
    'slug', c.slug,
    'sort_order', coalesce(c.sort_order, 0),
    'is_active', coalesce(c.is_active, true)
  ) order by coalesce(c.sort_order, 0), c.name), '[]'::jsonb)
    into v_categories
    from public.service_categories c
   where coalesce(c.is_active, true) = true;

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id,
    'category_id', s.category_id,
    'name', s.name,
    'description', s.description,
    'price', s.price,
    'duration_minutes', s.duration_minutes,
    'buffer_minutes', coalesce(s.buffer_minutes, 0),
    'sort_order', coalesce(s.sort_order, 0),
    'is_published', coalesce(s.is_published, true),
    'is_featured', coalesce(s.is_featured, false),
    'maintenance_interval_days', s.maintenance_interval_days,
    'allowed_periods', coalesce(s.allowed_periods, array['morning','afternoon','night']::text[]),
    'media', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'media_url', m.media_url, 'media_type', m.media_type, 'sort_order', coalesce(m.sort_order, 0)) order by coalesce(m.sort_order, 0), m.created_at asc, m.id asc) from public.service_media m where m.service_id = s.id), '[]'::jsonb),
    'image_url', (select m2.media_url from public.service_media m2 where m2.service_id = s.id order by coalesce(m2.sort_order, 0), m2.created_at asc, m2.id asc limit 1),
    'images', coalesce((select jsonb_agg(m3.media_url order by coalesce(m3.sort_order, 0), m3.created_at asc, m3.id asc) from public.service_media m3 where m3.service_id = s.id), '[]'::jsonb),
    'gallery_urls', coalesce((select jsonb_agg(m4.media_url order by coalesce(m4.sort_order, 0), m4.created_at asc, m4.id asc) from public.service_media m4 where m4.service_id = s.id), '[]'::jsonb),
    'updated_at', s.updated_at
  ) order by coalesce(s.is_featured, false) desc, coalesce(s.sort_order, 0), s.name), '[]'::jsonb)
    into v_services
    from public.services s
   where coalesce(s.is_published, true) = true;

  select coalesce(jsonb_agg(e order by coalesce((e->>'sort_order')::int, 0)), '[]'::jsonb)
    into v_featured
    from jsonb_array_elements(v_services) e
   where (e->>'is_published')::boolean = true
     and coalesce((e->>'is_featured')::boolean, false) = true;

  v_exp := coalesce(public.get_public_client_experience_config(), '{}'::jsonb);

  return jsonb_build_object(
    'categories', v_categories,
    'services', v_services,
    'featured_services', v_featured,
    'featured_count', jsonb_array_length(v_featured),
    'services_count', jsonb_array_length(v_services),
    'experience_config', v_exp,
    'contact_links', public.get_public_studio_contact_links()
  );
end;
$function$;

-- ============================================================
-- 4) client_list_showcase_services_fast: TODAS as fotos por item
--    media[] + images[] + gallery_urls[] alem da capa image_url.
-- ============================================================
CREATE OR REPLACE FUNCTION public.client_list_showcase_services_fast()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
declare
  v_items jsonb;
  v_count integer;
begin
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id,
      'name', s.name,
      'description', s.description,
      'price', s.price,
      'duration_minutes', s.duration_minutes,
      'image_url', s.image_url,
      'media', coalesce((select jsonb_agg(jsonb_build_object('id', sm.id, 'media_url', sm.media_url, 'media_type', sm.media_type, 'sort_order', coalesce(sm.sort_order, 0)) order by coalesce(sm.sort_order, 0), sm.created_at asc, sm.id asc) from public.service_media sm where sm.service_id = s.id), '[]'::jsonb),
      'images', coalesce((select jsonb_agg(sm2.media_url order by coalesce(sm2.sort_order, 0), sm2.created_at asc, sm2.id asc) from public.service_media sm2 where sm2.service_id = s.id), '[]'::jsonb),
      'gallery_urls', coalesce((select jsonb_agg(sm3.media_url order by coalesce(sm3.sort_order, 0), sm3.created_at asc, sm3.id asc) from public.service_media sm3 where sm3.service_id = s.id), '[]'::jsonb),
      'category_name', s.category_name,
      'badge', s.is_featured,
      'is_featured', s.is_featured,
      'sort_order', s.sort_order,
      'updated_at', s.updated_at
    ) order by coalesce(s.is_featured, false) desc, coalesce(s.sort_order, 0) asc, s.name asc), '[]'::jsonb),
    count(*)::integer
  into v_items, v_count
  from (
    select
      sv.id, sv.name, sv.description, sv.price, sv.duration_minutes,
      (select sm.media_url from public.service_media sm where sm.service_id = sv.id order by sm.sort_order asc nulls last, sm.created_at asc limit 1) as image_url,
      c.name as category_name, sv.is_featured, sv.sort_order, sv.updated_at
    from public.services sv
    left join public.service_categories c on c.id = sv.category_id
    where sv.is_published = true
      and (c.id is null or c.is_active is distinct from false)
    order by coalesce(sv.is_featured, false) desc, coalesce(sv.sort_order, 0) asc, sv.name asc
  ) s;

  return jsonb_build_object('items', v_items, 'total', v_count, 'server_time', now());
end;
$function$;

NOTIFY pgrst, 'reload schema';
