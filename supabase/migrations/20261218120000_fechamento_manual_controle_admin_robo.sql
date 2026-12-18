-- ============================================================================
-- MQ DESIGNER — Fechamento final do Manual (Etapas 0 a 5 e Secao 7)
-- Controle total do Administrador sobre Fidelizacao Digital, Fila por Perda
-- de Prazo, Agendamento Manual Cadastrado, Reativacao > X dias e Vitrine /
-- Midia / Dashboard do Cliente, tudo conectado ao Robo Gmail + Push PWA.
--
-- 100% ADITIVO E IDEMPOTENTE. Nao remove colunas, policies, RPCs ou dados.
-- Nao altera Caixa, Fechamento Mensal, Agenda, Pendencias, Seguranca,
-- Retencao, Cache Inteligente, Trava Push e Pre-cadastro ja validados.
-- Projeto: pszsegfwnmbyemmmutqg
-- ============================================================================

-- ============================================================================
-- PARTE 0 — HELPERS ADITIVOS
-- ============================================================================

create or replace function public.mq_jsonb_deep_merge(p_base jsonb, p_patch jsonb)
returns jsonb
language sql
immutable
as $$
  select case
    when p_patch is null then coalesce(p_base, '{}'::jsonb)
    when p_base is null then p_patch
    when jsonb_typeof(p_base) = 'object' and jsonb_typeof(p_patch) = 'object' then
      (
        select coalesce(
          jsonb_object_agg(ks.k, public.mq_jsonb_deep_merge(p_base -> ks.k, p_patch -> ks.k)),
          '{}'::jsonb
        )
        from (
          select jsonb_object_keys(p_base) as k
          union
          select jsonb_object_keys(p_patch) as k
        ) ks
      )
    else p_patch
  end
$$;

-- Defaults canonicos (usados na tabela, nas RPCs e no contrato do Google AI Studio).
create or replace function public.mq_default_loyalty_config()
returns jsonb
language sql
immutable
as $$
  select '{
    "is_authorized_for_clients": false,
    "title": "Fidelidade VIP",
    "subtitle": "Acumule atendimentos e ganhe benefícios exclusivos",
    "target_appointments": 5,
    "reward_description": "1 benefício especial definido pelo estúdio",
    "rules_text": "Cada atendimento concluído gera 1 carimbo no seu cartão digital.",
    "stamp_label": "Atendimento",
    "visual_style": "stamps_gold",
    "show_on_client_dashboard": true,
    "show_in_client_settings": true,
    "show_points_history": true,
    "auto_notify_bot_on_earn": true,
    "auto_notify_bot_on_reward": true
  }'::jsonb
$$;

create or replace function public.mq_default_retention_booking_config()
returns jsonb
language sql
immutable
as $$
  select '{
    "missed_deadline_queue": {
      "enabled": true,
      "show_rule_banner_to_client": true,
      "banner_title": "Prazo de cancelamento encerrado",
      "banner_message": "Seu horário anterior saiu do prazo permitido. Escolha abaixo um novo horário pela fila do estúdio.",
      "button_label": "Escolher novo horário na fila",
      "allow_self_rebook_in_queue": true,
      "custom_bot_message": "Seu novo agendamento pela fila de perda de prazo foi confirmado."
    },
    "manual_booking_display": {
      "show_origin_badge_to_client": true,
      "badge_label": "Agendado pelo estúdio",
      "show_late_tolerance_notice": true,
      "custom_notice_text": "Agendamento registrado diretamente pela equipe do estúdio. Confira o horário e a tolerância de atraso.",
      "custom_bot_intro": "Conforme combinamos, registramos o seu agendamento no sistema."
    },
    "reactivation": {
      "inactivity_days_threshold": 30,
      "show_welcome_back_banner_to_client": true,
      "banner_title": "Sentimos sua falta por aqui!",
      "banner_message": "Que tal reservar seu próximo horário e manter suas unhas impecáveis?",
      "cta_button_label": "Agendar retorno",
      "default_bot_subject": "Sentimos sua falta no estúdio Mariane Quintiliano",
      "default_bot_message": "Olá, {nome_cliente}! Já faz um tempinho desde o seu último atendimento. Acesse o portal e escolha o melhor horário para o seu retorno."
    }
  }'::jsonb
$$;

create or replace function public.mq_default_showcase_dashboard_config()
returns jsonb
language sql
immutable
as $$
  select '{
    "showcase": {
      "hero_title": "Mariane Quintiliano",
      "hero_subtitle": "Nail Designer e Estética",
      "announcement_enabled": false,
      "announcement_text": "",
      "show_category_pills": true,
      "show_featured_section": true,
      "show_prices": true,
      "show_duration": true,
      "show_service_description": true,
      "show_media_carousel": true,
      "show_video_media": true,
      "show_public_reviews": true,
      "cta_button_label": "Agendar Atendimento",
      "card_layout": "grid"
    },
    "media": {
      "allow_carousel_autoplay": false,
      "max_photos_per_service_display": 5,
      "show_portfolio_gallery": true,
      "show_media_captions": true
    },
    "client_dashboard": {
      "welcome_title_template": "Olá, {primeiro_nome}!",
      "welcome_subtitle": "Acompanhe seus agendamentos e novidades do estúdio",
      "show_next_appointment_countdown": true,
      "show_quick_shortcuts": true,
      "shortcuts_enabled": {
        "book": true,
        "appointments": true,
        "payments": true,
        "messages": true
      },
      "show_loyalty_card": true,
      "show_pending_reviews_prompt": true,
      "show_studio_rules_card": true,
      "studio_rules_custom_text": "Chegue com tranquilidade e respeite o prazo de cancelamento e tolerância de atraso do estúdio.",
      "sections_order": ["countdown", "shortcuts", "loyalty", "rules", "reactivation"]
    }
  }'::jsonb
$$;

-- ============================================================================
-- PARTE A.1 — CENTRAL DE CONFIGURACAO DA EXPERIENCIA DO CLIENTE
-- ============================================================================

create table if not exists public.client_experience_config (
  id uuid primary key default gen_random_uuid(),
  singleton_key text not null unique default 'default' check (singleton_key = 'default'),
  loyalty_config jsonb not null default public.mq_default_loyalty_config(),
  retention_and_booking_config jsonb not null default public.mq_default_retention_booking_config(),
  showcase_and_dashboard_config jsonb not null default public.mq_default_showcase_dashboard_config(),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.client_experience_config (singleton_key)
values ('default')
on conflict (singleton_key) do nothing;

-- Preenche apenas chaves ausentes sem sobrescrever configuracao ja salva.
update public.client_experience_config
   set loyalty_config = public.mq_jsonb_deep_merge(public.mq_default_loyalty_config(), loyalty_config),
       retention_and_booking_config = public.mq_jsonb_deep_merge(public.mq_default_retention_booking_config(), retention_and_booking_config),
       showcase_and_dashboard_config = public.mq_jsonb_deep_merge(public.mq_default_showcase_dashboard_config(), showcase_and_dashboard_config)
 where singleton_key = 'default';

alter table public.client_experience_config enable row level security;

drop policy if exists client_experience_config_read_all on public.client_experience_config;
create policy client_experience_config_read_all on public.client_experience_config
  for select to anon, authenticated using (true);

drop policy if exists client_experience_config_admin_all on public.client_experience_config;
create policy client_experience_config_admin_all on public.client_experience_config
  for all to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

create or replace function public.get_public_client_experience_config()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_row public.client_experience_config%rowtype;
begin
  select * into v_row from public.client_experience_config where singleton_key = 'default';
  return jsonb_build_object(
    'loyalty_config', public.mq_jsonb_deep_merge(public.mq_default_loyalty_config(), coalesce(v_row.loyalty_config, '{}'::jsonb)),
    'retention_and_booking_config', public.mq_jsonb_deep_merge(public.mq_default_retention_booking_config(), coalesce(v_row.retention_and_booking_config, '{}'::jsonb)),
    'showcase_and_dashboard_config', public.mq_jsonb_deep_merge(public.mq_default_showcase_dashboard_config(), coalesce(v_row.showcase_and_dashboard_config, '{}'::jsonb))
  );
end;
$function$;

create or replace function public.admin_update_client_experience_config(
  p_section text,
  p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_section text := lower(btrim(coalesce(p_section, '')));
  v_payload jsonb := coalesce(p_payload, '{}'::jsonb);
  v_row public.client_experience_config%rowtype;
  v_loyalty jsonb;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem alterar a experiencia do cliente.');
  end if;
  if v_section not in ('loyalty_config', 'retention_and_booking_config', 'showcase_and_dashboard_config', 'all') then
    return jsonb_build_object('ok', false, 'code', 'invalid_section', 'message', 'Secao invalida.');
  end if;
  if jsonb_typeof(v_payload) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'invalid_payload', 'message', 'Envie um objeto JSON.');
  end if;

  insert into public.client_experience_config (singleton_key)
  values ('default')
  on conflict (singleton_key) do nothing;

  select * into v_row from public.client_experience_config where singleton_key = 'default' for update;

  if v_section = 'all' then
    v_row.loyalty_config := public.mq_jsonb_deep_merge(public.mq_default_loyalty_config(),
      public.mq_jsonb_deep_merge(v_row.loyalty_config, coalesce(v_payload -> 'loyalty_config', '{}'::jsonb)));
    v_row.retention_and_booking_config := public.mq_jsonb_deep_merge(public.mq_default_retention_booking_config(),
      public.mq_jsonb_deep_merge(v_row.retention_and_booking_config, coalesce(v_payload -> 'retention_and_booking_config', '{}'::jsonb)));
    v_row.showcase_and_dashboard_config := public.mq_jsonb_deep_merge(public.mq_default_showcase_dashboard_config(),
      public.mq_jsonb_deep_merge(v_row.showcase_and_dashboard_config, coalesce(v_payload -> 'showcase_and_dashboard_config', '{}'::jsonb)));
  elsif v_section = 'loyalty_config' then
    v_row.loyalty_config := public.mq_jsonb_deep_merge(public.mq_jsonb_deep_merge(public.mq_default_loyalty_config(), v_row.loyalty_config), v_payload);
  elsif v_section = 'retention_and_booking_config' then
    v_row.retention_and_booking_config := public.mq_jsonb_deep_merge(public.mq_jsonb_deep_merge(public.mq_default_retention_booking_config(), v_row.retention_and_booking_config), v_payload);
  else
    v_row.showcase_and_dashboard_config := public.mq_jsonb_deep_merge(public.mq_jsonb_deep_merge(public.mq_default_showcase_dashboard_config(), v_row.showcase_and_dashboard_config), v_payload);
  end if;

  -- Normaliza numeros e booleanos essenciais sem descartar campos futuros.
  if (v_row.loyalty_config ->> 'target_appointments') ~ '^\d+$' then
    v_row.loyalty_config := jsonb_set(v_row.loyalty_config, '{target_appointments}',
      to_jsonb(greatest(2, least(20, (v_row.loyalty_config ->> 'target_appointments')::int))));
  else
    v_row.loyalty_config := jsonb_set(v_row.loyalty_config, '{target_appointments}', '5'::jsonb);
  end if;
  if (v_row.retention_and_booking_config -> 'reactivation' ->> 'inactivity_days_threshold') ~ '^\d+$' then
    v_row.retention_and_booking_config := jsonb_set(v_row.retention_and_booking_config, '{reactivation,inactivity_days_threshold}',
      to_jsonb(greatest(1, least(3650, (v_row.retention_and_booking_config -> 'reactivation' ->> 'inactivity_days_threshold')::int))));
  end if;

  update public.client_experience_config
     set loyalty_config = v_row.loyalty_config,
         retention_and_booking_config = v_row.retention_and_booking_config,
         showcase_and_dashboard_config = v_row.showcase_and_dashboard_config,
         updated_by = auth.uid(),
         updated_at = now()
   where singleton_key = 'default';

  v_loyalty := v_row.loyalty_config;

  -- Sincroniza loyalty_programs com a autorizacao do Admin.
  update public.loyalty_programs
     set title = coalesce(nullif(btrim(v_loyalty ->> 'title'), ''), title),
         target_appointments = coalesce((v_loyalty ->> 'target_appointments')::int, target_appointments),
         reward_description = coalesce(nullif(btrim(v_loyalty ->> 'reward_description'), ''), reward_description),
         is_active = coalesce((v_loyalty ->> 'is_authorized_for_clients')::boolean, false),
         updated_at = now()
   where id = (select id from public.loyalty_programs order by updated_at asc limit 1);

  insert into public.audit_logs (user_id, action, resource, details)
  values (auth.uid(), 'admin_update_client_experience_config', 'client_experience_config',
    jsonb_build_object('section', v_section, 'loyalty_authorized', v_loyalty ->> 'is_authorized_for_clients'));

  return jsonb_build_object(
    'ok', true,
    'config', public.get_public_client_experience_config(),
    'loyalty_config', v_row.loyalty_config,
    'retention_and_booking_config', v_row.retention_and_booking_config,
    'showcase_and_dashboard_config', v_row.showcase_and_dashboard_config,
    'updated_by', auth.uid(),
    'updated_at', now()
  );
end;
$function$;

-- ============================================================================
-- PARTE A.2 — ROBO GMAIL E PUSH PWA: NOVOS FLUXOS (SEM REMOVER OS ATUAIS)
-- ============================================================================

alter table public.gmail_push_bot_queue
  drop constraint if exists gmail_push_bot_queue_bot_flow_check;
alter table public.gmail_push_bot_queue
  add constraint gmail_push_bot_queue_bot_flow_check
  check (bot_flow in (
    'first_login_code', 'admin_login_code', 'password_reset_code',
    'booking_confirmed', 'booking_reminder', 'booking_cancelled', 'booking_rescheduled',
    'booking_suspended_late', 'booking_deadline_cancelled',
    'booking_missed_deadline', 'appointment_reminder',
    'renewal_requested', 'renewal_decided',
    'client_reschedule_requested', 'pendency_alert',
    'payment_overdue_reminder', 'payment_receipt', 'booking_completed_deferred',
    'maintenance_reminder', 'attendance_confirmation_24h', 'waitlist_slot_opened',
    'direct_message', 'account_moderation',
    'missed_deadline_queue_booked', 'admin_manual_booking', 'client_reactivation',
    'loyalty_point_earned', 'loyalty_reward_unlocked',
    'review_invitation', 'review_received',
    'inventory_low_stock', 'monthly_goal_reached',
    'admin_invite_accepted', 'account_anonymized'
  ));

create or replace function public.enqueue_gmail_push_bot_event(
  p_bot_flow text,
  p_target_scope text default 'client_user',
  p_recipient_user_id uuid default null,
  p_recipient_email text default null,
  p_recipient_name text default null,
  p_subject text default null,
  p_email_body_text text default null,
  p_email_body_html text default null,
  p_push_title text default null,
  p_push_body text default null,
  p_push_category text default 'general',
  p_action_url text default null,
  p_payload jsonb default '{}'::jsonb,
  p_dedupe_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text := lower(coalesce(auth.role(), ''));
  v_is_admin boolean := false;
  v_flow text := lower(btrim(coalesce(p_bot_flow, '')));
  v_scope text := lower(btrim(coalesce(p_target_scope, 'client_user')));
  v_user uuid := p_recipient_user_id;
  v_email text := nullif(lower(btrim(coalesce(p_recipient_email, ''))), '');
  v_name text := nullif(btrim(coalesce(p_recipient_name, '')), '');
  v_profile public.profiles%rowtype;
  v_settings public.bot_automation_settings%rowtype;
  v_dedupe text := nullif(btrim(coalesce(p_dedupe_key, '')), '');
  v_subject text;
  v_text text;
  v_html text;
  v_push_title text;
  v_push_body text;
  v_id uuid;
  v_existing uuid;
begin
  v_is_admin := case when v_actor is not null then public.is_admin_or_owner() else false end;

  if v_actor is not null then
    if not v_is_admin then
      raise exception using
        errcode = '42501',
        message = 'FORBIDDEN: Clientes não podem enfileirar notificações ou e-mails livres.';
    end if;
  elsif v_role = 'anon' then
    raise exception using
      errcode = '42501',
      message = 'FORBIDDEN: Clientes não podem enfileirar notificações ou e-mails livres.';
  end if;

  if v_flow not in (
    'first_login_code', 'admin_login_code', 'password_reset_code',
    'booking_confirmed', 'booking_reminder', 'booking_cancelled', 'booking_rescheduled',
    'booking_suspended_late', 'booking_deadline_cancelled',
    'booking_missed_deadline', 'appointment_reminder',
    'renewal_requested', 'renewal_decided',
    'client_reschedule_requested', 'pendency_alert',
    'payment_overdue_reminder', 'payment_receipt', 'booking_completed_deferred',
    'maintenance_reminder', 'attendance_confirmation_24h', 'waitlist_slot_opened',
    'direct_message', 'account_moderation',
    'missed_deadline_queue_booked', 'admin_manual_booking', 'client_reactivation',
    'loyalty_point_earned', 'loyalty_reward_unlocked',
    'review_invitation', 'review_received',
    'inventory_low_stock', 'monthly_goal_reached',
    'admin_invite_accepted', 'account_anonymized'
  ) then
    return jsonb_build_object('ok', false, 'code', 'invalid_bot_flow', 'message', 'Fluxo do robo invalido.');
  end if;

  if v_scope not in ('client_user', 'admin_only', 'both') then
    return jsonb_build_object('ok', false, 'code', 'invalid_target_scope', 'message', 'Escopo de destino invalido.');
  end if;

  if not v_is_admin and v_actor is not null then
    if v_scope = 'admin_only' then
      raise exception using
        errcode = '42501',
        message = 'FORBIDDEN: Clientes não podem enfileirar notificações ou e-mails livres.';
    end if;
    if nullif(btrim(coalesce(p_subject, '')), '') is not null
       or nullif(btrim(coalesce(p_email_body_html, '')), '') is not null then
      raise exception using
        errcode = '42501',
        message = 'FORBIDDEN: Clientes não podem enfileirar notificações ou e-mails livres.';
    end if;
  end if;

  select * into v_settings from public.bot_automation_settings order by updated_at desc limit 1;
  if not found then
    insert into public.bot_automation_settings default values returning * into v_settings;
  end if;
  if coalesce(v_settings.bot_enabled, true) = false then
    return jsonb_build_object('ok', true, 'queued', false, 'skipped', true, 'code', 'bot_disabled', 'message', 'Automacao desativada nas configuracoes.');
  end if;

  if v_user is not null then
    select * into v_profile from public.profiles p where p.id = v_user;
    if found then
      v_email := coalesce(v_email, nullif(lower(btrim(coalesce(v_profile.email, ''))), ''));
      v_name := coalesce(v_name, nullif(btrim(coalesce(v_profile.full_name, '')), ''));
    end if;
  end if;

  v_subject := coalesce(nullif(btrim(coalesce(p_subject, '')), ''), 'Mariane Quintiliano - Nail Designer');
  v_text := coalesce(nullif(btrim(coalesce(p_email_body_text, '')), ''), 'Voce recebeu uma atualizacao na sua conta.');
  v_html := case
    when v_is_admin or v_actor is null then nullif(btrim(coalesce(p_email_body_html, '')), '')
    else null
  end;
  v_push_title := coalesce(nullif(btrim(coalesce(p_push_title, '')), ''), v_subject);
  v_push_body := coalesce(nullif(btrim(coalesce(p_push_body, '')), ''), left(v_text, 300));

  insert into public.gmail_push_bot_queue (
    bot_flow, target_scope, recipient_user_id, recipient_email, recipient_name,
    subject, email_body_text, email_body_html,
    push_title, push_body, push_category, action_url, payload, dedupe_key
  ) values (
    v_flow, v_scope, v_user, v_email, v_name,
    v_subject, v_text, v_html,
    v_push_title, v_push_body, lower(btrim(coalesce(p_push_category, 'general'))),
    nullif(btrim(coalesce(p_action_url, '')), ''), coalesce(p_payload, '{}'::jsonb), v_dedupe
  )
  on conflict (dedupe_key) where dedupe_key is not null and status in ('queued', 'processing', 'sent')
  do nothing
  returning id into v_id;

  if v_id is null and v_dedupe is not null then
    select q.id into v_existing
      from public.gmail_push_bot_queue q
     where q.dedupe_key = v_dedupe
       and q.status in ('queued', 'processing', 'sent')
     order by q.created_at desc
     limit 1;
    if v_existing is not null then
      return jsonb_build_object('ok', true, 'queued', false, 'deduplicated', true,
        'queue_id', v_existing, 'bot_flow', v_flow, 'target_scope', v_scope,
        'recipient_user_id', v_user, 'status', 'duplicate');
    end if;
  end if;

  return jsonb_build_object(
    'ok', true, 'queued', true, 'queue_id', v_id, 'bot_flow', v_flow,
    'target_scope', v_scope, 'recipient_user_id', v_user, 'status', 'queued'
  );
end;
$function$;

revoke all on function public.enqueue_gmail_push_bot_event(text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb, text)
  from public, anon;
grant execute on function public.enqueue_gmail_push_bot_event(text, text, uuid, text, text, text, text, text, text, text, text, text, jsonb, text)
  to authenticated, service_role;

-- ============================================================================
-- PARTE A.3 — FIDELIZACAO DIGITAL COM AUTORIZACAO DO ADMIN
-- ============================================================================

create table if not exists public.loyalty_programs (
  id uuid primary key default gen_random_uuid(),
  title text not null default 'Fidelidade VIP',
  target_appointments integer not null default 5 check (target_appointments between 2 and 20),
  reward_description text not null default '1 benefício especial definido pelo estúdio',
  is_active boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into public.loyalty_programs (title, target_appointments, reward_description, is_active)
select
  coalesce(nullif(btrim(c.loyalty_config ->> 'title'), ''), 'Fidelidade VIP'),
  greatest(2, least(20, coalesce((c.loyalty_config ->> 'target_appointments')::int, 5))),
  coalesce(nullif(btrim(c.loyalty_config ->> 'reward_description'), ''), '1 benefício especial definido pelo estúdio'),
  coalesce((c.loyalty_config ->> 'is_authorized_for_clients')::boolean, false)
from public.client_experience_config c
where c.singleton_key = 'default'
  and not exists (select 1 from public.loyalty_programs);

create table if not exists public.loyalty_transactions (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.profiles(id) on delete cascade,
  appointment_id uuid references public.appointments(id) on delete set null,
  points_earned integer not null default 1,
  transaction_type text not null default 'earn' check (transaction_type in ('earn', 'redeem', 'reversal')),
  notes text,
  created_at timestamptz not null default now()
);

create unique index if not exists uq_loyalty_transactions_earn_appointment
  on public.loyalty_transactions (appointment_id)
  where appointment_id is not null and transaction_type = 'earn';

create index if not exists idx_loyalty_transactions_client_created
  on public.loyalty_transactions (client_id, created_at desc);

alter table public.loyalty_programs enable row level security;
alter table public.loyalty_transactions enable row level security;

drop policy if exists loyalty_programs_admin_all on public.loyalty_programs;
create policy loyalty_programs_admin_all on public.loyalty_programs
  for all to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

drop policy if exists loyalty_transactions_admin_all on public.loyalty_transactions;
create policy loyalty_transactions_admin_all on public.loyalty_transactions
  for all to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

drop policy if exists loyalty_transactions_client_select_authorized on public.loyalty_transactions;
create policy loyalty_transactions_client_select_authorized on public.loyalty_transactions
  for select to authenticated
  using (
    client_id = (select auth.uid())
    and coalesce((
      select (c.loyalty_config ->> 'is_authorized_for_clients')::boolean
      from public.client_experience_config c
      where c.singleton_key = 'default'
    ), false)
  );

-- Trigger nao-destrutivo em appointments: credita/estorna pontos e chama o robo.
create or replace function public.mq_trg_appointments_loyalty()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_cfg public.client_experience_config%rowtype;
  v_loyalty jsonb;
  v_authorized boolean := false;
  v_target integer := 5;
  v_earned integer := 0;
  v_reward boolean := false;
  v_client_name text := 'Cliente';
  v_push_title text;
  v_body text;
begin
  select * into v_cfg from public.client_experience_config where singleton_key = 'default';
  v_loyalty := public.mq_jsonb_deep_merge(public.mq_default_loyalty_config(), coalesce(v_cfg.loyalty_config, '{}'::jsonb));
  v_authorized := coalesce((v_loyalty ->> 'is_authorized_for_clients')::boolean, false);
  v_target := greatest(2, least(20, coalesce((v_loyalty ->> 'target_appointments')::int, 5)));

  if tg_op = 'DELETE' then
    if old.appointment_id is not null then
      delete from public.loyalty_transactions
       where appointment_id = old.appointment_id
         and transaction_type = 'earn';
    end if;
    return old;
  end if;

  -- Reversao/estorno quando o atendimento deixa de estar concluido.
  if old.status = 'completed' and new.status <> 'completed' then
    delete from public.loyalty_transactions
     where appointment_id = new.id
       and transaction_type = 'earn';
    return new;
  end if;

  if new.status = 'completed' and new.client_id is not null
     and (old.status is distinct from 'completed') and v_authorized then
    if not exists (
      select 1 from public.loyalty_transactions
       where appointment_id = new.id and transaction_type = 'earn'
    ) then
      insert into public.loyalty_transactions (client_id, appointment_id, points_earned, transaction_type, notes)
      values (new.client_id, new.id, 1, 'earn', 'Atendimento concluido')
      on conflict (appointment_id) where appointment_id is not null and transaction_type = 'earn'
      do nothing;

      select nullif(btrim(p.full_name), '') into v_client_name
        from public.profiles p where p.id = new.client_id;
      v_client_name := coalesce(v_client_name, 'Cliente');

      select coalesce(sum(case when transaction_type in ('earn', 'reversal') then points_earned else 0 end), 0)::int
        into v_earned
        from public.loyalty_transactions
       where client_id = new.client_id;

      v_reward := v_earned > 0 and (v_earned % v_target) = 0;

      if coalesce((v_loyalty ->> 'auto_notify_bot_on_earn')::boolean, true) then
        v_push_title := coalesce(nullif(btrim(v_loyalty ->> 'title'), ''), 'Fidelidade VIP');
        v_body := format('Ola, %s! Voce ganhou 1 carimbo no seu cartao de fidelidade. Total atual: %s de %s.',
          v_client_name, ((v_earned - 1) % v_target) + 1, v_target);
        perform public.enqueue_gmail_push_bot_event(
          'loyalty_point_earned', 'client_user', new.client_id, null, v_client_name,
          v_push_title, v_body, null, v_push_title, left(v_body, 300), 'loyalty',
          '/meus-agendamentos',
          jsonb_build_object('appointment_id', new.id, 'points_earned', 1, 'total_points', v_earned, 'target_appointments', v_target),
          'loyalty_point_earned:' || new.id::text
        );
      end if;

      if v_reward and coalesce((v_loyalty ->> 'auto_notify_bot_on_reward')::boolean, true) then
        v_push_title := 'Recompensa de fidelidade liberada';
        v_body := format('Parabens, %s! Voce completou %s atendimentos e desbloqueou: %s',
          v_client_name, v_target, coalesce(nullif(btrim(v_loyalty ->> 'reward_description'), ''), '1 beneficio especial'));
        perform public.enqueue_gmail_push_bot_event(
          'loyalty_reward_unlocked', 'both', new.client_id, null, v_client_name,
          v_push_title, v_body, null, v_push_title, left(v_body, 300), 'loyalty',
          '/meus-agendamentos',
          jsonb_build_object('appointment_id', new.id, 'total_points', v_earned, 'target_appointments', v_target,
            'reward_description', v_loyalty ->> 'reward_description'),
          'loyalty_reward_unlocked:' || new.client_id::text || ':' || (v_earned / v_target)::text
        );
      end if;
    end if;
  end if;

  return new;
end;
$function$;

drop trigger if exists appointments_loyalty_points on public.appointments;
create trigger appointments_loyalty_points
  after update of status or delete on public.appointments
  for each row execute function public.mq_trg_appointments_loyalty();

create or replace function public.get_my_loyalty_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_cfg public.client_experience_config%rowtype;
  v_config jsonb;
  v_authorized boolean := false;
  v_target integer := 5;
  v_earned integer := 0;
  v_redeemed integer := 0;
  v_available integer := 0;
  v_total integer := 0;
  v_cycle integer := 0;
  v_history jsonb := '[]'::jsonb;
begin
  select * into v_cfg from public.client_experience_config where singleton_key = 'default';
  v_config := public.mq_jsonb_deep_merge(public.mq_default_loyalty_config(), coalesce(v_cfg.loyalty_config, '{}'::jsonb));
  v_authorized := coalesce((v_config ->> 'is_authorized_for_clients')::boolean, false);

  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.', 'authorized', false, 'visible', false);
  end if;

  if not v_authorized then
    return jsonb_build_object('authorized', false, 'visible', false);
  end if;

  v_target := greatest(2, least(20, coalesce((v_config ->> 'target_appointments')::int, 5)));

  select
    coalesce(sum(case when transaction_type in ('earn', 'reversal') then points_earned else 0 end), 0)::int,
    coalesce(count(*) filter (where transaction_type = 'redeem'), 0)::int
    into v_earned, v_redeemed
    from public.loyalty_transactions
   where client_id = v_actor;

  v_earned := greatest(v_earned, 0);
  v_available := greatest((v_earned / v_target) - v_redeemed, 0);
  v_total := greatest(v_earned - (v_redeemed * v_target), 0);
  v_cycle := v_earned % v_target;

  if coalesce((v_config ->> 'show_points_history')::boolean, true) then
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', t.id,
        'appointment_id', t.appointment_id,
        'points_earned', t.points_earned,
        'transaction_type', t.transaction_type,
        'notes', t.notes,
        'created_at', t.created_at
      ) order by t.created_at desc), '[]'::jsonb)
      into v_history
      from (
        select * from public.loyalty_transactions
         where client_id = v_actor
         order by created_at desc
         limit 50
      ) t;
  end if;

  return jsonb_build_object(
    'authorized', true,
    'visible', true,
    'config', v_config,
    'total_points', v_total,
    'current_cycle_points', v_cycle,
    'target_appointments', v_target,
    'available_rewards', v_available,
    'history', v_history
  );
end;
$function$;

create or replace function public.admin_manage_loyalty_program(p_config jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_cfg public.client_experience_config%rowtype;
  v_loyalty jsonb;
  v_program public.loyalty_programs%rowtype;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem gerenciar a fidelidade.');
  end if;
  if p_config is null or jsonb_typeof(p_config) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'invalid_payload', 'message', 'Envie um objeto JSON.');
  end if;

  insert into public.client_experience_config (singleton_key) values ('default')
  on conflict (singleton_key) do nothing;

  select * into v_cfg from public.client_experience_config where singleton_key = 'default' for update;
  v_loyalty := public.mq_jsonb_deep_merge(
    public.mq_jsonb_deep_merge(public.mq_default_loyalty_config(), coalesce(v_cfg.loyalty_config, '{}'::jsonb)),
    p_config
  );
  if (v_loyalty ->> 'target_appointments') ~ '^\d+$' then
    v_loyalty := jsonb_set(v_loyalty, '{target_appointments}', to_jsonb(greatest(2, least(20, (v_loyalty ->> 'target_appointments')::int))));
  else
    v_loyalty := jsonb_set(v_loyalty, '{target_appointments}', '5'::jsonb);
  end if;

  update public.client_experience_config
     set loyalty_config = v_loyalty,
         updated_by = auth.uid(),
         updated_at = now()
   where singleton_key = 'default';

  update public.loyalty_programs
     set title = coalesce(nullif(btrim(v_loyalty ->> 'title'), ''), title),
         target_appointments = (v_loyalty ->> 'target_appointments')::int,
         reward_description = coalesce(nullif(btrim(v_loyalty ->> 'reward_description'), ''), reward_description),
         is_active = coalesce((v_loyalty ->> 'is_authorized_for_clients')::boolean, false),
         updated_at = now()
   where id = (select id from public.loyalty_programs order by updated_at asc limit 1);

  insert into public.loyalty_programs (title, target_appointments, reward_description, is_active)
  select v_loyalty ->> 'title', (v_loyalty ->> 'target_appointments')::int, v_loyalty ->> 'reward_description',
         coalesce((v_loyalty ->> 'is_authorized_for_clients')::boolean, false)
  where not exists (select 1 from public.loyalty_programs);

  select * into v_program from public.loyalty_programs order by updated_at asc limit 1;

  insert into public.audit_logs (user_id, action, resource, details)
  values (auth.uid(), 'admin_manage_loyalty_program', 'loyalty_programs',
    jsonb_build_object('is_authorized_for_clients', v_loyalty ->> 'is_authorized_for_clients', 'target_appointments', v_loyalty ->> 'target_appointments'));

  return jsonb_build_object(
    'ok', true,
    'loyalty_config', v_loyalty,
    'loyalty_program', jsonb_build_object(
      'id', v_program.id, 'title', v_program.title, 'target_appointments', v_program.target_appointments,
      'reward_description', v_program.reward_description, 'is_active', v_program.is_active, 'updated_at', v_program.updated_at
    ),
    'visible_to_clients', coalesce((v_loyalty ->> 'is_authorized_for_clients')::boolean, false)
  );
end;
$function$;

create or replace function public.admin_redeem_client_loyalty_reward(
  p_client_id uuid,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_cfg public.client_experience_config%rowtype;
  v_config jsonb;
  v_target integer := 5;
  v_earned integer := 0;
  v_redeemed integer := 0;
  v_available integer := 0;
  v_name text := 'Cliente';
  v_tx_id uuid;
  v_queue jsonb;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem resgatar recompensas.');
  end if;
  if p_client_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe a cliente.');
  end if;

  select nullif(btrim(p.full_name), '') into v_name from public.profiles p where p.id = p_client_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Cliente nao encontrada.');
  end if;
  v_name := coalesce(v_name, 'Cliente');

  select * into v_cfg from public.client_experience_config where singleton_key = 'default';
  v_config := public.mq_jsonb_deep_merge(public.mq_default_loyalty_config(), coalesce(v_cfg.loyalty_config, '{}'::jsonb));
  v_target := greatest(2, least(20, coalesce((v_config ->> 'target_appointments')::int, 5)));

  select
    coalesce(sum(case when transaction_type in ('earn', 'reversal') then points_earned else 0 end), 0)::int,
    coalesce(count(*) filter (where transaction_type = 'redeem'), 0)::int
    into v_earned, v_redeemed
    from public.loyalty_transactions
   where client_id = p_client_id;

  v_available := greatest((greatest(v_earned, 0) / v_target) - v_redeemed, 0);
  if v_available < 1 then
    return jsonb_build_object('ok', false, 'code', 'no_reward_available', 'message', 'Cliente sem recompensa disponivel.');
  end if;

  insert into public.loyalty_transactions (client_id, appointment_id, points_earned, transaction_type, notes)
  values (p_client_id, null, -v_target, 'redeem', coalesce(nullif(btrim(p_notes), ''), 'Resgate de recompensa de fidelidade'))
  returning id into v_tx_id;

  if coalesce((v_config ->> 'is_authorized_for_clients')::boolean, false)
     and coalesce((v_config ->> 'auto_notify_bot_on_reward')::boolean, true) then
    v_queue := public.enqueue_gmail_push_bot_event(
      'loyalty_reward_unlocked', 'client_user', p_client_id, null, v_name,
      'Recompensa resgatada',
      format('Ola, %s! Sua recompensa de fidelidade foi resgatada pelo estudio: %s',
        v_name, coalesce(nullif(btrim(v_config ->> 'reward_description'), ''), 'beneficio especial')),
      null, 'Recompensa resgatada',
      format('Sua recompensa de fidelidade foi resgatada: %s', coalesce(nullif(btrim(v_config ->> 'reward_description'), ''), 'beneficio especial')),
      'loyalty', '/meus-agendamentos',
      jsonb_build_object('loyalty_transaction_id', v_tx_id, 'client_id', p_client_id, 'points_redeemed', v_target),
      'loyalty_redeem:' || v_tx_id::text
    );
  end if;

  insert into public.audit_logs (user_id, action, resource, details)
  values (auth.uid(), 'admin_redeem_client_loyalty_reward', 'loyalty_transactions',
    jsonb_build_object('client_id', p_client_id, 'transaction_id', v_tx_id, 'points_redeemed', v_target));

  return jsonb_build_object(
    'ok', true,
    'transaction_id', v_tx_id,
    'client_id', p_client_id,
    'points_redeemed', v_target,
    'available_rewards_after', v_available - 1,
    'bot_event', v_queue
  );
end;
$function$;

-- ============================================================================
-- PARTE A.4 — AVALIACOES POS-ATENDIMENTO CONECTADAS AO ROBO
-- ============================================================================

create table if not exists public.reviews (
  id uuid primary key default gen_random_uuid(),
  appointment_id uuid not null unique references public.appointments(id) on delete cascade,
  client_id uuid references public.profiles(id) on delete set null,
  rating integer not null check (rating between 1 and 5),
  comment text,
  is_published boolean not null default true,
  created_at timestamptz not null default now()
);

create index if not exists idx_reviews_published_created on public.reviews (is_published, created_at desc);

alter table public.reviews enable row level security;

drop policy if exists reviews_public_read_published on public.reviews;
create policy reviews_public_read_published on public.reviews
  for select to anon, authenticated using (is_published = true or client_id = (select auth.uid()));

drop policy if exists reviews_admin_all on public.reviews;
create policy reviews_admin_all on public.reviews
  for all to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

create or replace function public.client_submit_review(
  p_appointment_id uuid,
  p_rating integer,
  p_comment text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_appt public.appointments%rowtype;
  v_review public.reviews%rowtype;
  v_name text := 'Cliente';
  v_queue jsonb;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;
  if p_appointment_id is null or p_rating is null or p_rating < 1 or p_rating > 5 then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe o atendimento e uma nota de 1 a 5.');
  end if;

  select * into v_appt from public.appointments a where a.id = p_appointment_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Atendimento nao encontrado.');
  end if;
  if v_appt.client_id is distinct from v_actor then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Este atendimento nao pertence a sua conta.');
  end if;
  if v_appt.status <> 'completed' or v_appt.deleted_at is not null then
    return jsonb_build_object('ok', false, 'code', 'invalid_status', 'message', 'Somente atendimentos concluidos podem ser avaliados.');
  end if;

  insert into public.reviews (appointment_id, client_id, rating, comment, is_published)
  values (p_appointment_id, v_actor, p_rating, nullif(btrim(coalesce(p_comment, '')), ''), true)
  on conflict (appointment_id) do update
    set rating = excluded.rating,
        comment = excluded.comment,
        client_id = excluded.client_id
  returning * into v_review;

  select nullif(btrim(p.full_name), '') into v_name from public.profiles p where p.id = v_actor;
  v_name := coalesce(v_name, 'Cliente');

  v_queue := public.enqueue_gmail_push_bot_event(
    'review_received', 'admin_only', null, null, 'Administracao',
    'Nova avaliacao recebida',
    format('%s avaliou o atendimento com %s/5 estrelas.%s', v_name, p_rating,
      case when nullif(btrim(coalesce(p_comment, '')), '') is not null then ' Comentario: ' || left(btrim(p_comment), 300) else '' end),
    null, 'Nova avaliacao recebida',
    format('%s enviou uma avaliacao de %s/5 estrelas.', v_name, p_rating),
    'reviews', '/admin/avaliacoes',
    jsonb_build_object('review_id', v_review.id, 'appointment_id', p_appointment_id, 'client_id', v_actor,
      'rating', p_rating, 'service_name', coalesce(v_appt.service_snapshot_name, v_appt.service_name)),
    'review_received:' || p_appointment_id::text
  );

  return jsonb_build_object(
    'ok', true,
    'review', jsonb_build_object(
      'id', v_review.id, 'appointment_id', v_review.appointment_id, 'client_id', v_review.client_id,
      'rating', v_review.rating, 'comment', v_review.comment,
      'is_published', v_review.is_published, 'created_at', v_review.created_at
    ),
    'bot_event', v_queue
  );
end;
$function$;

create or replace function public.get_pending_review_appointments()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_show_prompt boolean := true;
  v_cfg public.client_experience_config%rowtype;
  v_items jsonb := '[]'::jsonb;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.', 'items', '[]'::jsonb);
  end if;

  select * into v_cfg from public.client_experience_config where singleton_key = 'default';
  v_show_prompt := coalesce((public.mq_jsonb_deep_merge(public.mq_default_showcase_dashboard_config(),
    coalesce(v_cfg.showcase_and_dashboard_config, '{}'::jsonb)) -> 'client_dashboard' ->> 'show_pending_reviews_prompt')::boolean, true);

  if not v_show_prompt then
    return jsonb_build_object('ok', true, 'enabled', false, 'items', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'appointment_id', a.id,
      'booking_code', a.booking_code,
      'service_name', coalesce(nullif(btrim(a.service_snapshot_name), ''), nullif(btrim(a.service_name), ''), 'Atendimento'),
      'appointment_date', to_char(a.appointment_date, 'YYYY-MM-DD'),
      'completed_at', a.completed_at
    ) order by a.appointment_date desc), '[]'::jsonb)
    into v_items
    from public.appointments a
   where a.client_id = v_actor
     and a.status = 'completed'
     and a.deleted_at is null
     and not exists (select 1 from public.reviews r where r.appointment_id = a.id);

  return jsonb_build_object('ok', true, 'enabled', true, 'items', v_items);
end;
$function$;

create or replace function public.get_public_reviews(p_limit integer default 12)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_cfg public.client_experience_config%rowtype;
  v_show boolean := true;
  v_limit integer := greatest(1, least(50, coalesce(p_limit, 12)));
  v_items jsonb := '[]'::jsonb;
begin
  select * into v_cfg from public.client_experience_config where singleton_key = 'default';
  v_show := coalesce((public.mq_jsonb_deep_merge(public.mq_default_showcase_dashboard_config(),
    coalesce(v_cfg.showcase_and_dashboard_config, '{}'::jsonb)) -> 'showcase' ->> 'show_public_reviews')::boolean, true);

  if not v_show then
    return jsonb_build_object('ok', true, 'enabled', false, 'reviews', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', x.id,
      'rating', x.rating,
      'comment', x.comment,
      'created_at', x.created_at,
      'client_name', x.client_name,
      'service_name', x.service_name
    ) order by x.created_at desc), '[]'::jsonb)
    into v_items
    from (
      select r.id, r.rating, r.comment, r.created_at,
             coalesce(nullif(btrim(pr.full_name), ''), 'Cliente') as client_name,
             coalesce(nullif(btrim(a.service_snapshot_name), ''), nullif(btrim(a.service_name), ''), 'Atendimento') as service_name
        from public.reviews r
        left join public.profiles pr on pr.id = r.client_id
        left join public.appointments a on a.id = r.appointment_id
       where r.is_published = true
       order by r.created_at desc
       limit v_limit
    ) x;

  return jsonb_build_object('ok', true, 'enabled', true, 'reviews', v_items);
end;
$function$;

-- Trigger pos-conclusao: enfileira convite de avaliacao e (quando aplicavel) o
-- convite tambem e controlado por client_dashboard.show_pending_reviews_prompt.
create or replace function public.mq_trg_appointments_review_invitation()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_cfg public.client_experience_config%rowtype;
  v_show boolean := true;
  v_name text := 'Cliente';
  v_queue jsonb;
begin
  if new.status = 'completed' and new.client_id is not null and old.status is distinct from 'completed' then
    select * into v_cfg from public.client_experience_config where singleton_key = 'default';
    v_show := coalesce((public.mq_jsonb_deep_merge(public.mq_default_showcase_dashboard_config(),
      coalesce(v_cfg.showcase_and_dashboard_config, '{}'::jsonb)) -> 'client_dashboard' ->> 'show_pending_reviews_prompt')::boolean, true);
    if v_show then
      select nullif(btrim(p.full_name), '') into v_name from public.profiles p where p.id = new.client_id;
      v_name := coalesce(v_name, 'Cliente');
      v_queue := public.enqueue_gmail_push_bot_event(
        'review_invitation', 'client_user', new.client_id, null, v_name,
        'Como foi seu atendimento?',
        format('Ola, %s! Conte como foi seu atendimento de %s no estudio. Sua avaliacao ajuda muito.',
          v_name, coalesce(nullif(btrim(new.service_snapshot_name), ''), nullif(btrim(new.service_name), ''), 'Atendimento')),
        null, 'Avalie seu atendimento',
        'Conte como foi seu atendimento e deixe sua avaliacao no portal.',
        'reviews', '/meus-agendamentos',
        jsonb_build_object('appointment_id', new.id, 'booking_code', new.booking_code,
          'service_name', coalesce(new.service_snapshot_name, new.service_name)),
        'review_invitation:' || new.id::text
      );
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists appointments_review_invitation on public.appointments;
create trigger appointments_review_invitation
  after update of status on public.appointments
  for each row execute function public.mq_trg_appointments_review_invitation();

-- ============================================================================
-- PARTE A.5 — ESTOQUE CRITICO E METAS MENSAIS CONECTADOS AO ROBO
-- ============================================================================

create table if not exists public.inventory_items (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  sku text,
  unit text not null default 'un',
  current_stock numeric not null default 0,
  min_stock numeric not null default 0,
  is_active boolean not null default true,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.inventory_items(id) on delete cascade,
  movement_type text not null default 'in' check (movement_type in ('in', 'out', 'adjustment')),
  quantity numeric not null default 0,
  notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_inventory_movements_item_created on public.inventory_movements (item_id, created_at desc);

alter table public.inventory_items enable row level security;
alter table public.inventory_movements enable row level security;

drop policy if exists inventory_items_admin_all on public.inventory_items;
create policy inventory_items_admin_all on public.inventory_items
  for all to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

drop policy if exists inventory_movements_admin_all on public.inventory_movements;
create policy inventory_movements_admin_all on public.inventory_movements
  for all to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

create or replace function public.check_inventory_alerts()
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_item record;
  v_low integer := 0;
  v_items jsonb := '[]'::jsonb;
  v_queue jsonb;
begin
  if auth.uid() is not null and not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem ver alertas de estoque.');
  end if;

  for v_item in
    select i.* from public.inventory_items i
     where i.is_active = true and i.current_stock <= i.min_stock
     order by i.name asc
  loop
    v_low := v_low + 1;
    v_items := v_items || jsonb_build_array(jsonb_build_object(
      'id', v_item.id, 'name', v_item.name, 'sku', v_item.sku,
      'current_stock', v_item.current_stock, 'min_stock', v_item.min_stock, 'unit', v_item.unit
    ));

    v_queue := public.enqueue_gmail_push_bot_event(
      'inventory_low_stock', 'admin_only', null, null, 'Administracao',
      'Estoque critico: ' || v_item.name,
      format('O item %s esta com estoque %s %s (minimo %s %s).', v_item.name,
        v_item.current_stock, v_item.unit, v_item.min_stock, v_item.unit),
      null, 'Estoque critico',
      format('%s: %s %s em estoque (minimo %s).', v_item.name, v_item.current_stock, v_item.unit, v_item.min_stock),
      'inventory', '/admin/estoque',
      jsonb_build_object('item_id', v_item.id, 'name', v_item.name, 'sku', v_item.sku,
        'current_stock', v_item.current_stock, 'min_stock', v_item.min_stock, 'unit', v_item.unit),
      'inventory_low_stock:' || v_item.id::text || ':' || to_char(current_date, 'YYYY-MM-DD')
    );
  end loop;

  return jsonb_build_object('ok', true, 'low_stock_count', v_low, 'items', v_items, 'checked_at', now());
end;
$function$;

create or replace function public.mq_trg_inventory_low_stock()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  if new.is_active = true and new.current_stock <= new.min_stock then
    perform public.enqueue_gmail_push_bot_event(
      'inventory_low_stock', 'admin_only', null, null, 'Administracao',
      'Estoque critico: ' || new.name,
      format('O item %s esta com estoque %s %s (minimo %s %s).', new.name,
        new.current_stock, new.unit, new.min_stock, new.unit),
      null, 'Estoque critico',
      format('%s: %s %s em estoque (minimo %s).', new.name, new.current_stock, new.unit, new.min_stock),
      'inventory', '/admin/estoque',
      jsonb_build_object('item_id', new.id, 'name', new.name, 'sku', new.sku,
        'current_stock', new.current_stock, 'min_stock', new.min_stock, 'unit', new.unit),
      'inventory_low_stock:' || new.id::text || ':' || to_char(current_date, 'YYYY-MM-DD')
    );
  end if;
  return new;
end;
$function$;

drop trigger if exists inventory_items_low_stock_alert on public.inventory_items;
create trigger inventory_items_low_stock_alert
  after insert or update of current_stock, min_stock, is_active on public.inventory_items
  for each row execute function public.mq_trg_inventory_low_stock();

create table if not exists public.business_goals (
  month_key text primary key check (month_key ~ '^\d{4}-\d{2}$'),
  revenue_goal numeric(12, 2) not null default 0,
  appointments_goal integer not null default 0,
  notes text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.business_goals enable row level security;

drop policy if exists business_goals_admin_all on public.business_goals;
create policy business_goals_admin_all on public.business_goals
  for all to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

create or replace function public.admin_upsert_business_goal(
  p_year integer,
  p_month integer,
  p_revenue_goal numeric,
  p_appointments_goal integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_key text;
  v_goal public.business_goals%rowtype;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem configurar metas.');
  end if;
  if p_year is null or p_month is null or p_month < 1 or p_month > 12 or p_year < 2000 or p_year > 2100 then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe ano e mes validos.');
  end if;
  if coalesce(p_revenue_goal, -1) < 0 or coalesce(p_appointments_goal, -1) < 0 then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Metas nao podem ser negativas.');
  end if;

  v_key := lpad(p_year::text, 4, '0') || '-' || lpad(p_month::text, 2, '0');

  insert into public.business_goals (month_key, revenue_goal, appointments_goal, updated_at)
  values (v_key, round(coalesce(p_revenue_goal, 0), 2), coalesce(p_appointments_goal, 0), now())
  on conflict (month_key) do update
    set revenue_goal = excluded.revenue_goal,
        appointments_goal = excluded.appointments_goal,
        updated_at = now()
  returning * into v_goal;

  insert into public.audit_logs (user_id, action, resource, details)
  values (auth.uid(), 'admin_upsert_business_goal', 'business_goals',
    jsonb_build_object('month_key', v_key, 'revenue_goal', v_goal.revenue_goal, 'appointments_goal', v_goal.appointments_goal));

  return jsonb_build_object('ok', true, 'goal', jsonb_build_object(
    'month_key', v_goal.month_key, 'year', p_year, 'month', p_month,
    'revenue_goal', v_goal.revenue_goal, 'appointments_goal', v_goal.appointments_goal,
    'notes', v_goal.notes, 'updated_at', v_goal.updated_at
  ));
end;
$function$;

create or replace function public.admin_get_business_goal_progress(
  p_year integer,
  p_month integer
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_tz text := 'America/Porto_Velho';
  v_key text;
  v_goal public.business_goals%rowtype;
  v_start date;
  v_end date;
  v_revenue numeric := 0;
  v_appointments integer := 0;
  v_rev_pct numeric := 0;
  v_appt_pct numeric := 0;
  v_queue jsonb;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem ver metas.');
  end if;
  if p_year is null or p_month is null or p_month < 1 or p_month > 12 then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe ano e mes validos.');
  end if;

  v_key := lpad(p_year::text, 4, '0') || '-' || lpad(p_month::text, 2, '0');
  v_start := make_date(p_year, p_month, 1);
  v_end := (v_start + interval '1 month - 1 day')::date;

  select * into v_goal from public.business_goals where month_key = v_key;

  -- Mesma soma sem duplicidade do Caixa: recebidos de atendimento (payments)
  -- + entradas avulsas (cash_transactions sem espelho de pagamento).
  select
    coalesce((
      select sum(coalesce(p.amount_paid, 0))
        from public.payments p
       where coalesce(p.amount_paid, 0) > 0
         and p.status <> 'refunded'
         and (p.paid_at at time zone v_tz)::date between v_start and v_end
    ), 0)
    + coalesce((
      select sum(coalesce(c.amount, 0))
        from public.cash_transactions c
       where c.type = 'income'
         and c.payment_id is null
         and c.transaction_date between v_start and v_end
    ), 0)
    into v_revenue;

  select count(*)::int into v_appointments
    from public.appointments a
   where a.status = 'completed'
     and a.deleted_at is null
     and a.appointment_date between v_start and v_end;

  if coalesce(v_goal.revenue_goal, 0) > 0 then
    v_rev_pct := round((v_revenue / v_goal.revenue_goal) * 100, 2);
  end if;
  if coalesce(v_goal.appointments_goal, 0) > 0 then
    v_appt_pct := round((v_appointments::numeric / v_goal.appointments_goal) * 100, 2);
  end if;

  if coalesce(v_goal.revenue_goal, 0) > 0 and v_revenue >= v_goal.revenue_goal then
    v_queue := public.enqueue_gmail_push_bot_event(
      'monthly_goal_reached', 'admin_only', null, null, 'Administracao',
      'Meta mensal atingida',
      format('A meta de faturamento de %s foi atingida: R$ %s de R$ %s.', v_key,
        to_char(v_revenue, 'FM999999990D00'), to_char(v_goal.revenue_goal, 'FM999999990D00')),
      null, 'Meta mensal atingida',
      format('%s: R$ %s recebidos (meta R$ %s).', v_key,
        to_char(v_revenue, 'FM999999990D00'), to_char(v_goal.revenue_goal, 'FM999999990D00')),
      'goals', '/admin/financeiro',
      jsonb_build_object('month_key', v_key, 'revenue', v_revenue, 'revenue_goal', v_goal.revenue_goal,
        'revenue_percent', v_rev_pct),
      'monthly_goal_reached:' || v_key || ':revenue'
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'month_key', v_key,
    'year', p_year,
    'month', p_month,
    'period_start', to_char(v_start, 'YYYY-MM-DD'),
    'period_end', to_char(v_end, 'YYYY-MM-DD'),
    'revenue_goal', coalesce(v_goal.revenue_goal, 0),
    'appointments_goal', coalesce(v_goal.appointments_goal, 0),
    'revenue_achieved', round(v_revenue, 2),
    'appointments_achieved', v_appointments,
    'revenue_percent', v_rev_pct,
    'appointments_percent', v_appt_pct,
    'revenue_goal_reached', (coalesce(v_goal.revenue_goal, 0) > 0 and v_revenue >= v_goal.revenue_goal),
    'appointments_goal_reached', (coalesce(v_goal.appointments_goal, 0) > 0 and v_appointments >= v_goal.appointments_goal),
    'bot_event', v_queue
  );
end;
$function$;

-- ============================================================================
-- PARTE A.6 — RECONEXAO CONFIGURAVEL DOS FLUXOS DO MANUAL AO ROBO
-- ============================================================================

-- 6.1 Fila por perda de prazo: trigger aditivo em appointments cobre a RPC
--     book_from_missed_deadline_queue sem alterar a assinatura nem o contrato.
create or replace function public.mq_trg_appointments_missed_queue_bot()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_cfg public.client_experience_config%rowtype;
  v_queue_cfg jsonb;
  v_enabled boolean := true;
  v_msg text;
  v_name text := 'Cliente';
  v_queue jsonb;
begin
  if new.booking_origin = 'missed_deadline_queue' and new.client_id is not null then
    select * into v_cfg from public.client_experience_config where singleton_key = 'default';
    v_queue_cfg := public.mq_jsonb_deep_merge(public.mq_default_retention_booking_config(),
      coalesce(v_cfg.retention_and_booking_config, '{}'::jsonb)) -> 'missed_deadline_queue';
    v_enabled := coalesce((v_queue_cfg ->> 'enabled')::boolean, true);
    if v_enabled then
      select nullif(btrim(p.full_name), '') into v_name from public.profiles p where p.id = new.client_id;
      v_name := coalesce(v_name, 'Cliente');
      v_msg := coalesce(nullif(btrim(v_queue_cfg ->> 'custom_bot_message'), ''),
        'Seu novo agendamento pela fila de perda de prazo foi confirmado.');
      v_queue := public.enqueue_gmail_push_bot_event(
        'missed_deadline_queue_booked', 'both', new.client_id, null, v_name,
        'Novo horario confirmado pela fila',
        format('%s Ola, %s! Novo horario: %s as %s. Codigo: %s.',
          v_msg, v_name, to_char(new.appointment_date, 'DD/MM/YYYY'), to_char(new.start_time, 'HH24:MI'),
          coalesce(new.booking_code, new.id::text)),
        null, 'Novo horario confirmado',
        format('%s %s as %s.', v_msg, to_char(new.appointment_date, 'DD/MM/YYYY'), to_char(new.start_time, 'HH24:MI')),
        'reschedules', '/meus-agendamentos',
        jsonb_build_object('appointment_id', new.id, 'booking_code', new.booking_code,
          'appointment_date', new.appointment_date, 'start_time', new.start_time,
          'service_name', coalesce(new.service_snapshot_name, new.service_name),
          'previous_appointment_id', new.rescheduled_from_id, 'client_id', new.client_id),
        'missed_deadline_queue_booked:' || new.id::text
      );
    end if;
  end if;
  return new;
end;
$function$;

drop trigger if exists appointments_missed_queue_bot on public.appointments;
create trigger appointments_missed_queue_bot
  after insert on public.appointments
  for each row execute function public.mq_trg_appointments_missed_queue_bot();

-- 6.2 Agendamento manual de cliente cadastrado: trigger aditivo dispara o robo
--     lendo manual_booking_display; pre-cadastro (WhatsApp/Instagram) fica
--     intacto com o link unico retornado pela RPC.
create or replace function public.mq_trg_appointments_manual_booking_bot()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_cfg public.client_experience_config%rowtype;
  v_disp jsonb;
  v_intro text;
  v_name text := 'Cliente';
  v_queue jsonb;
begin
  if new.booking_origin = 'admin_for_registered' and new.client_id is not null then
    select * into v_cfg from public.client_experience_config where singleton_key = 'default';
    v_disp := public.mq_jsonb_deep_merge(public.mq_default_retention_booking_config(),
      coalesce(v_cfg.retention_and_booking_config, '{}'::jsonb)) -> 'manual_booking_display';
    select nullif(btrim(p.full_name), '') into v_name from public.profiles p where p.id = new.client_id;
    v_name := coalesce(v_name, 'Cliente');
    v_intro := coalesce(nullif(btrim(v_disp ->> 'custom_bot_intro'), ''),
      'Conforme combinamos, registramos o seu agendamento no sistema.');
    v_queue := public.enqueue_gmail_push_bot_event(
      'admin_manual_booking', 'client_user', new.client_id, null, v_name,
      'Agendamento registrado pelo estudio',
      format('%s Ola, %s! Servico: %s. Data: %s as %s. Valor: R$ %s. Codigo: %s. Tolerancia de atraso: %s minutos.',
        v_intro, v_name, coalesce(new.service_snapshot_name, new.service_name),
        to_char(new.appointment_date, 'DD/MM/YYYY'), to_char(new.start_time, 'HH24:MI'),
        to_char(coalesce(new.price_snapshot, new.price, 0), 'FM999999990D00'),
        coalesce(new.booking_code, new.id::text), coalesce(new.late_tolerance_snapshot_minutes, 15)),
      null, 'Agendamento registrado pelo estudio',
      format('%s %s as %s com %s.', coalesce(new.service_snapshot_name, new.service_name),
        to_char(new.appointment_date, 'DD/MM/YYYY'), to_char(new.start_time, 'HH24:MI'), v_name),
      'booking', '/meus-agendamentos',
      jsonb_build_object('appointment_id', new.id, 'booking_code', new.booking_code,
        'client_id', new.client_id, 'service_name', coalesce(new.service_snapshot_name, new.service_name),
        'appointment_date', new.appointment_date, 'start_time', new.start_time, 'end_time', new.end_time,
        'price', coalesce(new.price_snapshot, new.price, 0),
        'late_tolerance_minutes', coalesce(new.late_tolerance_snapshot_minutes, 15),
        'booking_origin', new.booking_origin),
      'admin_manual_booking:' || new.id::text
    );
  end if;
  return new;
end;
$function$;

drop trigger if exists appointments_manual_booking_bot on public.appointments;
create trigger appointments_manual_booking_bot
  after insert on public.appointments
  for each row execute function public.mq_trg_appointments_manual_booking_bot();

-- 6.3 Reativacao de inativas (> X dias): RPC exclusiva do Admin.
create or replace function public.admin_send_client_reactivation(
  p_client_id uuid,
  p_custom_subject text default null,
  p_custom_message text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_cfg public.client_experience_config%rowtype;
  v_react jsonb;
  v_name text := 'Cliente';
  v_email text;
  v_last date;
  v_inactive integer;
  v_threshold integer := 30;
  v_subject text;
  v_message text;
  v_queue jsonb;
begin
  if not public.is_admin_or_owner() then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas owner ou admin podem enviar reativacao.');
  end if;
  if p_client_id is null then
    return jsonb_build_object('ok', false, 'code', 'invalid_parameters', 'message', 'Informe a cliente.');
  end if;

  select nullif(btrim(p.full_name), ''), nullif(lower(btrim(p.email)), '')
    into v_name, v_email
    from public.profiles p where p.id = p_client_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Cliente nao encontrada.');
  end if;
  v_name := coalesce(v_name, 'Cliente');

  select * into v_cfg from public.client_experience_config where singleton_key = 'default';
  v_react := public.mq_jsonb_deep_merge(public.mq_default_retention_booking_config(),
    coalesce(v_cfg.retention_and_booking_config, '{}'::jsonb)) -> 'reactivation';
  v_threshold := greatest(1, coalesce((v_react ->> 'inactivity_days_threshold')::int, 30));

  select max(a.appointment_date) into v_last
    from public.appointments a
   where a.client_id = p_client_id
     and a.status = 'completed'
     and a.deleted_at is null;
  v_inactive := case when v_last is null then null else (current_date - v_last) end;

  v_subject := coalesce(nullif(btrim(coalesce(p_custom_subject, '')), ''),
    nullif(btrim(v_react ->> 'default_bot_subject'), ''),
    'Sentimos sua falta no estudio Mariane Quintiliano');
  v_message := coalesce(nullif(btrim(coalesce(p_custom_message, '')), ''),
    nullif(btrim(v_react ->> 'default_bot_message'), ''),
    'Olá, {nome_cliente}! Já faz um tempinho desde o seu último atendimento. Acesse o portal e escolha o melhor horário para o seu retorno.');
  v_message := replace(v_message, '{nome_cliente}', v_name);

  v_queue := public.enqueue_gmail_push_bot_event(
    'client_reactivation', 'client_user', p_client_id, v_email, v_name,
    v_subject, v_message, null, v_subject, left(v_message, 300),
    'reactivation', '/agendar',
    jsonb_build_object('client_id', p_client_id, 'client_name', v_name,
      'last_completed_appointment_date', v_last, 'inactive_days', v_inactive,
      'inactivity_days_threshold', v_threshold, 'threshold_reached', coalesce(v_inactive >= v_threshold, false)),
    'client_reactivation:' || p_client_id::text || ':' || to_char(current_date, 'IYYY-IW')
  );

  insert into public.audit_logs (user_id, action, resource, details)
  values (auth.uid(), 'admin_send_client_reactivation', 'gmail_push_bot_queue',
    jsonb_build_object('client_id', p_client_id, 'inactive_days', v_inactive,
      'inactivity_days_threshold', v_threshold, 'queue_id', v_queue ->> 'queue_id'));

  return jsonb_build_object(
    'ok', true,
    'channel', 'gmail_push_bot',
    'queued', coalesce((v_queue ->> 'ok')::boolean, false) and not coalesce((v_queue ->> 'skipped')::boolean, false),
    'deduplicated', coalesce((v_queue ->> 'deduplicated')::boolean, false),
    'queue_id', v_queue ->> 'queue_id',
    'client_id', p_client_id,
    'client_name', v_name,
    'last_completed_appointment_date', v_last,
    'inactive_days', v_inactive,
    'inactivity_days_threshold', v_threshold,
    'threshold_reached', coalesce(v_inactive >= v_threshold, false),
    'bot_flow', 'client_reactivation'
  );
end;
$function$;

-- ============================================================================
-- PARTE A.7 — LGPD: TERMOS, PORTABILIDADE, ANONIMIZACAO E BACKUP DO OWNER
-- ============================================================================

insert into public.terms_versions (version, content, is_current)
select 'v1.0', 'Termos de uso e politica de privacidade (LGPD) do estudio Mariane Quintiliano.', true
where not exists (select 1 from public.terms_versions where is_current = true);

insert into storage.buckets (id, name, public, file_size_limit)
values ('service-media', 'service-media', true, 5242880)
on conflict (id) do nothing;

insert into storage.buckets (id, name, public, file_size_limit)
values ('portfolio-media', 'portfolio-media', true, 5242880)
on conflict (id) do nothing;

create or replace function public.export_user_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile jsonb;
  v_appointments jsonb := '[]'::jsonb;
  v_payments jsonb := '[]'::jsonb;
  v_reviews jsonb := '[]'::jsonb;
  v_loyalty jsonb := '[]'::jsonb;
  v_consents jsonb := '[]'::jsonb;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;

  select jsonb_build_object(
      'id', p.id, 'full_name', p.full_name, 'email', p.email, 'phone', p.phone, 'cpf', p.cpf,
      'role', p.role, 'account_status', p.account_status, 'is_active', p.is_active,
      'created_at', p.created_at, 'updated_at', p.updated_at
    ) into v_profile
    from public.profiles p where p.id = v_actor;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'booking_code', a.booking_code,
      'service_name', coalesce(a.service_snapshot_name, a.service_name),
      'appointment_date', a.appointment_date, 'start_time', a.start_time, 'end_time', a.end_time,
      'status', a.status, 'price', coalesce(a.price_snapshot, a.price), 'payment_status', a.payment_status,
      'created_at', a.created_at
    ) order by a.appointment_date desc), '[]'::jsonb)
    into v_appointments
    from public.appointments a where a.client_id = v_actor;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id, 'appointment_id', p.appointment_id, 'method', p.method, 'status', p.status,
      'amount_paid', p.amount_paid, 'amount_pending', p.amount_pending,
      'paid_at', p.paid_at, 'due_date', p.due_date
    ) order by p.paid_at desc nulls last, p.due_date desc nulls last), '[]'::jsonb)
    into v_payments
    from public.payments p where p.client_id = v_actor;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'appointment_id', r.appointment_id, 'rating', r.rating,
      'comment', r.comment, 'is_published', r.is_published, 'created_at', r.created_at
    ) order by r.created_at desc), '[]'::jsonb)
    into v_reviews
    from public.reviews r where r.client_id = v_actor;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'appointment_id', t.appointment_id, 'points_earned', t.points_earned,
      'transaction_type', t.transaction_type, 'notes', t.notes, 'created_at', t.created_at
    ) order by t.created_at desc), '[]'::jsonb)
    into v_loyalty
    from public.loyalty_transactions t where t.client_id = v_actor;

  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'consent_given', c.consent_given, 'doc_type', c.doc_type,
      'consented_at', c.consented_at
    ) order by c.consented_at desc), '[]'::jsonb)
    into v_consents
    from public.consent_records c where c.user_id = v_actor;

  return jsonb_build_object(
    'ok', true,
    'generated_at', now(),
    'profile', coalesce(v_profile, '{}'::jsonb),
    'appointments', v_appointments,
    'payments', v_payments,
    'reviews', v_reviews,
    'loyalty_transactions', v_loyalty,
    'consent_records', v_consents
  );
end;
$function$;

create or replace function public.anonymize_my_account(p_confirm_text text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_queue jsonb;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;
  if upper(btrim(coalesce(p_confirm_text, ''))) <> 'ANONIMIZAR' then
    return jsonb_build_object('ok', false, 'code', 'invalid_confirmation', 'message', 'Digite ANONIMIZAR para confirmar.');
  end if;

  select * into v_profile from public.profiles p where p.id = v_actor for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'not_found', 'message', 'Perfil nao encontrado.');
  end if;
  if v_profile.role in ('owner', 'admin') then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Contas administrativas nao podem ser anonimizadas por aqui.');
  end if;

  update public.profiles
     set full_name = 'Cliente anonimizado',
         cpf = 'ANONIMIZADO',
         phone = 'ANONIMIZADO',
         email = null,
         is_active = false,
         whatsapp_verified = false,
         updated_at = now()
   where id = v_actor;

  v_queue := public.enqueue_gmail_push_bot_event(
    'account_anonymized', 'admin_only', null, null, 'Administracao',
    'Conta de cliente anonimizada',
    format('A cliente %s solicitou a anonimizacao da conta (LGPD).', v_actor::text),
    null, 'Conta anonimizada',
    'Uma cliente solicitou anonimizacao da conta (LGPD).',
    'lgpd', '/admin/clientes',
    jsonb_build_object('user_id', v_actor),
    'account_anonymized:' || v_actor::text
  );

  insert into public.audit_logs (user_id, action, resource, details)
  values (v_actor, 'anonymize_my_account', 'profiles', jsonb_build_object('anonymized', true));

  return jsonb_build_object('ok', true, 'anonymized', true, 'bot_event', v_queue);
end;
$function$;

create or replace function public.owner_export_operational_backup()
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text;
  v_result jsonb;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;
  select p.role into v_role from public.profiles p where p.id = v_actor;
  if coalesce(v_role, '') <> 'owner' then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'message', 'Apenas o owner pode exportar o backup operacional.');
  end if;

  select jsonb_build_object(
    'ok', true,
    'generated_at', now(),
    'counts', jsonb_build_object(
      'profiles', (select count(*) from public.profiles),
      'appointments', (select count(*) from public.appointments),
      'payments', (select count(*) from public.payments),
      'cash_transactions', (select count(*) from public.cash_transactions),
      'services', (select count(*) from public.services),
      'reviews', (select count(*) from public.reviews),
      'loyalty_transactions', (select count(*) from public.loyalty_transactions),
      'inventory_items', (select count(*) from public.inventory_items),
      'business_goals', (select count(*) from public.business_goals)
    ),
    'client_experience_config', coalesce((select to_jsonb(c) - 'id' from public.client_experience_config c where singleton_key = 'default'), '{}'::jsonb),
    'services', coalesce((select jsonb_agg(to_jsonb(s)) from (select * from public.services order by name limit 500) s), '[]'::jsonb),
    'profiles', coalesce((select jsonb_agg(to_jsonb(p)) from (select id, role, full_name, email, phone, cpf, account_status, is_active, created_at from public.profiles order by created_at limit 2000) p), '[]'::jsonb),
    'appointments', coalesce((select jsonb_agg(to_jsonb(a)) from (select * from public.appointments order by appointment_date desc limit 2000) a), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(to_jsonb(p)) from (select * from public.payments order by paid_at desc nulls last limit 2000) p), '[]'::jsonb),
    'cash_transactions', coalesce((select jsonb_agg(to_jsonb(c)) from (select * from public.cash_transactions order by transaction_date desc limit 2000) c), '[]'::jsonb),
    'reviews', coalesce((select jsonb_agg(to_jsonb(r)) from (select * from public.reviews order by created_at desc limit 2000) r), '[]'::jsonb),
    'loyalty_transactions', coalesce((select jsonb_agg(to_jsonb(t)) from (select * from public.loyalty_transactions order by created_at desc limit 2000) t), '[]'::jsonb),
    'inventory_items', coalesce((select jsonb_agg(to_jsonb(i)) from (select * from public.inventory_items order by name limit 1000) i), '[]'::jsonb),
    'business_goals', coalesce((select jsonb_agg(to_jsonb(g)) from (select * from public.business_goals order by month_key) g), '[]'::jsonb)
  ) into v_result;

  insert into public.audit_logs (user_id, action, resource, details)
  values (v_actor, 'owner_export_operational_backup', 'system', jsonb_build_object('generated_at', now()));

  return v_result;
end;
$function$;

-- ============================================================================
-- PARTE A.8 — CACHE INTELIGENTE: APENAS ADICIONA CHAVES NOVAS
-- ============================================================================

create or replace function public.get_app_data_versions()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_is_admin boolean := false;
  v_result jsonb;
begin
  if v_actor is null then
    return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.');
  end if;

  select * into v_profile from public.profiles p where p.id = v_actor;
  v_is_admin := coalesce(v_profile.role in ('owner', 'admin'), false);

  if v_is_admin then
    select jsonb_build_object(
      'ok', true,
      'role', coalesce(v_profile.role, 'admin'),
      'generated_at', now(),
      'appointments', jsonb_build_object(
        'updated_at', (select max(a.updated_at) from public.appointments a),
        'count', (select count(*) from public.appointments a)
      ),
      'pendencies', jsonb_build_object(
        'updated_at', (select max(p.updated_at) from public.admin_pendencies p),
        'count', (select count(*) from public.admin_pendencies p)
      ),
      'clients', jsonb_build_object(
        'updated_at', (select max(p.updated_at) from public.profiles p where p.role = 'client'),
        'count', (select count(*) from public.profiles p where p.role = 'client')
      ),
      'services', jsonb_build_object(
        'updated_at', (select max(s.updated_at) from public.services s),
        'count', (select count(*) from public.services s)
      ),
      'cash', jsonb_build_object(
        'payments_updated_at', (select max(p.paid_at) from public.payments p),
        'payments_count', (select count(*) from public.payments p),
        'transactions_updated_at', (select max(c.created_at) from public.cash_transactions c),
        'transactions_count', (select count(*) from public.cash_transactions c)
      ),
      'inventory', jsonb_build_object(
        'updated_at', (select max(i.updated_at) from public.inventory_items i),
        'count', (select count(*) from public.inventory_items i),
        'note', 'Dominio de estoque ativo.'
      ),
      'messages', jsonb_build_object(
        'conversations_updated_at', (select max(dc.updated_at) from public.direct_conversations dc),
        'conversations_count', (select count(*) from public.direct_conversations dc),
        'messages_updated_at', (select max(dm.created_at) from public.direct_messages dm),
        'messages_count', (select count(*) from public.direct_messages dm)
      ),
      'notifications', jsonb_build_object(
        'updated_at', (select max(ne.created_at) from public.notification_events ne),
        'count', (select count(*) from public.notification_events ne)
      ),
      'bot_health', jsonb_build_object(
        'updated_at', (
          select max(greatest(
            bh.updated_at,
            coalesce(bh.last_success_at, bh.updated_at),
            coalesce(bh.last_failure_at, bh.updated_at)
          ))
          from public.bot_health_state bh
        ),
        'states_count', (select count(*) from public.bot_health_state bh),
        'queue_updated_at', (select max(q.created_at) from public.gmail_push_bot_queue q),
        'queue_count', (select count(*) from public.gmail_push_bot_queue q)
      ),
      'settings', jsonb_build_object(
        'business_updated_at', (select max(bs.updated_at) from public.business_settings bs),
        'business_count', (select count(*) from public.business_settings bs),
        'bot_updated_at', (select max(bas.updated_at) from public.bot_automation_settings bas),
        'bot_count', (select count(*) from public.bot_automation_settings bas)
      ),
      'loyalty', jsonb_build_object(
        'updated_at', (select max(t.created_at) from public.loyalty_transactions t),
        'count', (select count(*) from public.loyalty_transactions t),
        'programs_updated_at', (select max(lp.updated_at) from public.loyalty_programs lp),
        'programs_count', (select count(*) from public.loyalty_programs lp)
      ),
      'reviews', jsonb_build_object(
        'updated_at', (select max(r.created_at) from public.reviews r),
        'count', (select count(*) from public.reviews r)
      ),
      'goals', jsonb_build_object(
        'updated_at', (select max(g.updated_at) from public.business_goals g),
        'count', (select count(*) from public.business_goals g)
      ),
      'client_experience', jsonb_build_object(
        'updated_at', (select max(c.updated_at) from public.client_experience_config c),
        'count', (select count(*) from public.client_experience_config c)
      )
    ) into v_result;
  else
    select jsonb_build_object(
      'ok', true,
      'role', coalesce(v_profile.role, 'client'),
      'generated_at', now(),
      'my_appointments', jsonb_build_object(
        'updated_at', (select max(a.updated_at) from public.appointments a where a.client_id = v_actor),
        'count', (select count(*) from public.appointments a where a.client_id = v_actor)
      ),
      'my_payments', jsonb_build_object(
        'updated_at', (select max(p.paid_at) from public.payments p where p.client_id = v_actor),
        'count', (select count(*) from public.payments p where p.client_id = v_actor)
      ),
      'my_messages', jsonb_build_object(
        'updated_at', (
          select max(dm.created_at)
          from public.direct_messages dm
          join public.direct_conversations dc on dc.id = dm.conversation_id
          where dc.client_id = v_actor
        ),
        'count', (
          select count(*)
          from public.direct_messages dm
          join public.direct_conversations dc on dc.id = dm.conversation_id
          where dc.client_id = v_actor
        )
      ),
      'my_notifications', jsonb_build_object(
        'updated_at', (
          select max(ne.created_at)
          from public.notification_events ne
          where ne.recipient_user_id = v_actor
             or (ne.recipient_role = 'client' and ne.recipient_user_id is null)
        ),
        'count', (
          select count(*)
          from public.notification_events ne
          where ne.recipient_user_id = v_actor
             or (ne.recipient_role = 'client' and ne.recipient_user_id is null)
        )
      ),
      'services', jsonb_build_object(
        'updated_at', (select max(s.updated_at) from public.services s where s.is_published = true),
        'count', (select count(*) from public.services s where s.is_published = true)
      ),
      'waitlist', jsonb_build_object(
        'updated_at', (select max(w.created_at) from public.waitlist_entries w where w.client_id = v_actor),
        'count', (select count(*) from public.waitlist_entries w where w.client_id = v_actor)
      ),
      'profile', jsonb_build_object(
        'updated_at', (select max(p.updated_at) from public.profiles p where p.id = v_actor),
        'count', (select count(*) from public.profiles p where p.id = v_actor)
      ),
      'loyalty', jsonb_build_object(
        'updated_at', (select max(t.created_at) from public.loyalty_transactions t where t.client_id = v_actor),
        'count', (select count(*) from public.loyalty_transactions t where t.client_id = v_actor)
      ),
      'reviews', jsonb_build_object(
        'updated_at', (select max(r.created_at) from public.reviews r where r.client_id = v_actor),
        'count', (select count(*) from public.reviews r where r.client_id = v_actor)
      ),
      'goals', jsonb_build_object(
        'updated_at', null,
        'count', 0,
        'note', 'Dominio restrito ao administrador.'
      ),
      'client_experience', jsonb_build_object(
        'updated_at', (select max(c.updated_at) from public.client_experience_config c),
        'count', (select count(*) from public.client_experience_config c)
      )
    ) into v_result;
  end if;

  return v_result;
end;
$function$;

revoke all on function public.get_app_data_versions() from public, anon;
grant execute on function public.get_app_data_versions() to authenticated, service_role;

-- ============================================================================
-- PARTE A.9 — REALTIME (ADICIONA TABELAS NOVAS NA PUBLICATION)
-- ============================================================================

alter table public.client_experience_config replica identity full;
alter table public.loyalty_transactions replica identity full;
alter table public.reviews replica identity full;
alter table public.inventory_items replica identity full;
alter table public.business_goals replica identity full;

do $realtime$
declare
  v_table text;
  v_tables text[] := array[
    'client_experience_config',
    'loyalty_transactions',
    'reviews',
    'inventory_items',
    'business_goals'
  ];
begin
  foreach v_table in array v_tables loop
    if exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = v_table and c.relkind = 'r'
    ) then
      if not exists (
        select 1 from pg_publication_tables pt
         where pt.pubname = 'supabase_realtime'
           and pt.schemaname = 'public'
           and pt.tablename = v_table
      ) then
        execute format('alter publication supabase_realtime add table public.%I', v_table);
      end if;
    end if;
  end loop;
end
$realtime$;

-- ============================================================================
-- PARTE A.10 — GRANTS DAS RPCS NOVAS
-- ============================================================================

revoke all on function public.get_public_client_experience_config() from public;
grant execute on function public.get_public_client_experience_config() to anon, authenticated, service_role;

revoke all on function public.admin_update_client_experience_config(text, jsonb) from public, anon;
grant execute on function public.admin_update_client_experience_config(text, jsonb) to authenticated, service_role;

revoke all on function public.get_my_loyalty_summary() from public, anon;
grant execute on function public.get_my_loyalty_summary() to authenticated, service_role;

revoke all on function public.admin_manage_loyalty_program(jsonb) from public, anon;
grant execute on function public.admin_manage_loyalty_program(jsonb) to authenticated, service_role;

revoke all on function public.admin_redeem_client_loyalty_reward(uuid, text) from public, anon;
grant execute on function public.admin_redeem_client_loyalty_reward(uuid, text) to authenticated, service_role;

revoke all on function public.client_submit_review(uuid, integer, text) from public, anon;
grant execute on function public.client_submit_review(uuid, integer, text) to authenticated, service_role;

revoke all on function public.get_pending_review_appointments() from public, anon;
grant execute on function public.get_pending_review_appointments() to authenticated, service_role;

revoke all on function public.get_public_reviews(integer) from public;
grant execute on function public.get_public_reviews(integer) to anon, authenticated, service_role;

revoke all on function public.check_inventory_alerts() from public;
grant execute on function public.check_inventory_alerts() to authenticated, service_role;

revoke all on function public.admin_upsert_business_goal(integer, integer, numeric, integer) from public, anon;
grant execute on function public.admin_upsert_business_goal(integer, integer, numeric, integer) to authenticated, service_role;

revoke all on function public.admin_get_business_goal_progress(integer, integer) from public, anon;
grant execute on function public.admin_get_business_goal_progress(integer, integer) to authenticated, service_role;

revoke all on function public.admin_send_client_reactivation(uuid, text, text) from public, anon;
grant execute on function public.admin_send_client_reactivation(uuid, text, text) to authenticated, service_role;

revoke all on function public.export_user_data() from public, anon;
grant execute on function public.export_user_data() to authenticated, service_role;

revoke all on function public.anonymize_my_account(text) from public, anon;
grant execute on function public.anonymize_my_account(text) to authenticated, service_role;

revoke all on function public.owner_export_operational_backup() from public, anon;
grant execute on function public.owner_export_operational_backup() to authenticated, service_role;

revoke all on function public.mq_jsonb_deep_merge(jsonb, jsonb) from public, anon;
grant execute on function public.mq_jsonb_deep_merge(jsonb, jsonb) to authenticated, service_role;

-- ============================================================================
-- FIM — 100% ADITIVO. Nenhuma tabela, coluna, policy ou RPC existente foi
-- removida. RPCs do Caixa, Agenda, Pendencias, Seguranca, Retencao, Cache,
-- Trava Push e Pre-cadastro permanecem intactas.
-- ============================================================================
