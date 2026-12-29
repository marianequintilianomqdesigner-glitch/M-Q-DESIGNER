-- =====================================================================
-- Push PWA 100% real: ZERO permissao por Gmail + vitrine com destaque 1o
-- =====================================================================
-- 1) get_client_code_delivery_policy: nunca libera por Gmail. Sem
--    assinatura Push valida neste aparelho, exige a ativacao do Push.
--    O e-mail transacional continua sendo enviado em paralelo pelo
--    backend (codigos e redefinicao de senha), mas NAO destrava acesso.
-- 2) verify_device_push_ready: ready passa a depender SOMENTE do Push
--    registrado (sai o acoplamento com gmail_ready/bot de e-mail).
-- 3) set_my_ios_channel_preference: aceita apenas 'pwa_push'.
-- 4) get_public_showcase_catalog e client_list_showcase_services_fast:
--    servicos publicados com is_featured = true PRIMEIRO, depois
--    sort_order (display_order) e nome.
-- Idempotente: somente CREATE OR REPLACE de funcoes existentes.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1) Politica de entrega de codigo: Push obrigatorio, sem fallback Gmail
-- ---------------------------------------------------------------------
create or replace function public.get_client_code_delivery_policy(
  p_user_id uuid,
  p_device_fingerprint text,
  p_browser_supports_push boolean
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_fp text := btrim(coalesce(p_device_fingerprint, ''));
  v_role text;
  v_audience text := 'client';
  v_push_ready boolean := false;
  v_channels text[] := array[]::text[];
  v_reason text;
begin
  select p.role into v_role from public.profiles p where p.id = p_user_id;
  if v_role in ('owner','admin') then v_audience := 'admin'; end if;

  if p_user_id is not null and v_fp <> '' then
    v_push_ready := exists (
      select 1 from public.push_subscriptions ps
       where ps.user_id = p_user_id
         and ps.device_fingerprint = v_fp
         and ps.is_enabled = true
         and ps.audience_role = v_audience
    );
  end if;

  -- Permissao de notificacao e 100% Push PWA real. O Gmail segue apenas
  -- como canal transacional de backend (envio paralelo do codigo),
  -- nunca como autorizacao de acesso.
  if v_push_ready then
    v_channels := array['push_pwa','gmail'];
    v_reason := 'push_ready';
  else
    v_channels := array['push_pwa'];
    v_reason := 'push_subscription_required';
  end if;

  return jsonb_build_object(
    'ok', true,
    'browser_supports_push', coalesce(p_browser_supports_push, false),
    'push_ready', v_push_ready,
    'delivery_channels', to_jsonb(v_channels),
    'primary_channel', 'push_pwa',
    'requires_push_install_to_proceed', not v_push_ready,
    'reason', v_reason,
    'audience_role', v_audience
  );
end;
$function$;

-- ---------------------------------------------------------------------
-- 2) Prontidao do aparelho: somente Push (sem gmail_ready)
-- ---------------------------------------------------------------------
create or replace function public.verify_device_push_ready(
  p_device_fingerprint text,
  p_endpoint text default null::text
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_fp text := btrim(coalesce(p_device_fingerprint, ''));
  v_ep text := nullif(btrim(coalesce(p_endpoint, '')), '');
  v_audience_role text := 'client';
  v_push_registered boolean := false;
  v_device_fingerprint text := v_fp;
  v_email_configured boolean := false;
  v_bot_enabled boolean := true;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'ready', false, 'push_registered', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;
  select * into v_profile from public.profiles p where p.id = v_actor;
  if v_profile.role in ('owner', 'admin') then v_audience_role := 'admin'; else v_audience_role := 'client'; end if;
  if v_fp <> '' or v_ep is not null then
    select ps.device_fingerprint into v_device_fingerprint
    from public.push_subscriptions ps
    where ps.user_id = v_actor and ps.is_enabled = true and ps.audience_role = v_audience_role
      and ((v_fp <> '' and ps.device_fingerprint = v_fp) or (v_ep is not null and ps.endpoint = v_ep))
    order by ps.verified_at desc nulls last, ps.last_seen_at desc
    limit 1;
    v_push_registered := found;
    if not v_push_registered or v_device_fingerprint is null then v_device_fingerprint := v_fp; end if;
  end if;
  select coalesce((select bs.bot_enabled from public.bot_automation_settings bs order by bs.updated_at desc limit 1), true) into v_bot_enabled;
  v_email_configured := nullif(btrim(coalesce(v_profile.email, '')), '') is not null;
  return jsonb_build_object('ok', true, 'ready', v_push_registered, 'push_registered', v_push_registered, 'audience_role', v_audience_role, 'device_fingerprint', v_device_fingerprint, 'bot_enabled', coalesce(v_bot_enabled, true), 'email_configured', v_email_configured);
end;
$function$;

-- ---------------------------------------------------------------------
-- 3) Canal iOS: somente Push PWA instalado
-- ---------------------------------------------------------------------
create or replace function public.set_my_ios_channel_preference(p_channel text)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_channel text := lower(btrim(coalesce(p_channel, '')));
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'É necessário estar autenticado.');
  end if;
  if v_channel <> 'pwa_push' then
    return jsonb_build_object('ok', false, 'code', 'invalid_channel', 'message', 'Canal inválido. Use pwa_push.');
  end if;
  update public.profiles set ios_preferred_channel = v_channel, ios_channel_chosen_at = now(), updated_at = now() where id = v_actor;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Perfil não encontrado.');
  end if;
  return jsonb_build_object('saved', true, 'ios_preferred_channel', v_channel);
end;
$function$;

-- ---------------------------------------------------------------------
-- 4a) Vitrine publica: destaque primeiro (is_featured desc, sort_order)
-- ---------------------------------------------------------------------
create or replace function public.get_public_showcase_catalog()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_categories jsonb := '[]'::jsonb;
  v_services jsonb := '[]'::jsonb;
  v_featured jsonb := '[]'::jsonb;
  v_exp jsonb := '{}'::jsonb;
  v_media jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'name', c.name, 'slug', c.slug,
           'sort_order', coalesce(c.sort_order, 0), 'is_active', coalesce(c.is_active, true)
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
           'media', coalesce(
             (select jsonb_agg(jsonb_build_object(
                       'id', m.id, 'media_url', m.media_url, 'media_type', m.media_type,
                       'sort_order', coalesce(m.sort_order, 0)
                     ) order by coalesce(m.sort_order, 0))
                from public.service_media m where m.service_id = s.id), '[]'::jsonb),
           'updated_at', s.updated_at
         ) order by coalesce(s.is_featured, false) desc, coalesce(s.sort_order, 0), s.name), '[]'::jsonb)
    into v_services
    from public.services s
   where coalesce(s.is_published, true) = true;

  -- EXCLUSIVAMENTE is_published = true AND is_featured = true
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

-- ---------------------------------------------------------------------
-- 4b) Vitrine rapida: destaque primeiro (is_featured desc, sort_order)
-- ---------------------------------------------------------------------
create or replace function public.client_list_showcase_services_fast()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $function$
declare
  v_items jsonb;
  v_count integer;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id,
    'name', s.name,
    'description', s.description,
    'price', s.price,
    'duration_minutes', s.duration_minutes,
    'image_url', s.image_url,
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
      sv.id,
      sv.name,
      sv.description,
      sv.price,
      sv.duration_minutes,
      (select sm.media_url from public.service_media sm
        where sm.service_id = sv.id
        order by sm.sort_order asc nulls last, sm.created_at asc
        limit 1) as image_url,
      c.name as category_name,
      sv.is_featured,
      sv.sort_order,
      sv.updated_at
    from public.services sv
    left join public.service_categories c on c.id = sv.category_id
    where sv.is_published = true
      and (c.id is null or c.is_active is distinct from false)
    order by coalesce(sv.is_featured, false) desc, coalesce(sv.sort_order, 0) asc, sv.name asc
  ) s;

  return jsonb_build_object(
    'items', v_items,
    'total', v_count,
    'server_time', now()
  );
end $function$;

notify pgrst, 'reload schema';
