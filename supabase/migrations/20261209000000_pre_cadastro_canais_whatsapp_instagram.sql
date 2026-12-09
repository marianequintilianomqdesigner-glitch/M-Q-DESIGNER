-- ============================================================================
-- M&Q DESIGNER — Pré-cadastro com dois canais: WhatsApp e Instagram
--
-- Regras:
--   • contact_channel = 'whatsapp'  -> telefone obrigatório (>= 10 dígitos)
--   • contact_channel = 'instagram' -> somente o primeiro nome, phone = NULL
--
-- Nada é duplicado: reaproveita public.pre_registered_clients, public.appointments
-- e public.pre_registration_tokens. Não cria tabelas novas.
--
-- Replayável: IF NOT EXISTS / DO $$ / CREATE OR REPLACE / DROP ... IF EXISTS.
-- Depende de: 20261207030000_etapa3_agendamentos.sql
--             20261208000000_etapa4_motor_agendamentos.sql
--             20261208010000_reconcilia_pre_cadastro_rpcs.sql
--             20261208030000_corrige_status_pendente.sql
-- ============================================================================

-- ============================================================================
-- 1. TABELA public.pre_registered_clients
-- ============================================================================

-- 1.1 Coluna do canal (registros antigos viram WhatsApp)
alter table public.pre_registered_clients
  add column if not exists contact_channel text not null default 'whatsapp';

-- 1.2 Telefone passa a ser opcional (Instagram não tem telefone)
alter table public.pre_registered_clients
  alter column phone drop not null;

-- 1.3 Remove constraints antigas que obrigavam telefone para todos os registros.
--     Percorre o catálogo para não depender do nome usado em versões anteriores.
do $migration$
declare
  v_conname text;
begin
  for v_conname in
    select con.conname
    from pg_constraint con
    join pg_class c on c.oid = con.conrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'pre_registered_clients'
      and con.contype = 'c'
      and con.conname <> 'pre_registered_clients_channel_phone_check'
      and pg_get_constraintdef(con.oid) ilike '%phone%'
  loop
    execute format(
      'alter table public.pre_registered_clients drop constraint %I',
      v_conname
    );
  end loop;
end
$migration$;

-- 1.4 Constraint única do canal x telefone
alter table public.pre_registered_clients
  drop constraint if exists pre_registered_clients_channel_phone_check;

alter table public.pre_registered_clients
  add constraint pre_registered_clients_channel_phone_check check (
    (contact_channel = 'whatsapp'
      and phone is not null
      and length(regexp_replace(phone, '\D', '', 'g')) >= 10)
    or (contact_channel = 'instagram' and phone is null)
  );

comment on column public.pre_registered_clients.contact_channel is
  'Canal de origem do pré-cadastro: whatsapp (com telefone) ou instagram (somente primeiro nome).';

-- 1.5 Índices de listagem do painel
create index if not exists pre_registered_clients_queue_idx
  on public.pre_registered_clients (status, contact_channel, created_at desc);

-- O índice antigo de telefone único só faz sentido para WhatsApp.
drop index if exists public.pre_registered_clients_pending_phone_uidx;

create unique index if not exists pre_registered_clients_pending_phone_uidx
  on public.pre_registered_clients ((regexp_replace(phone, '\D', '', 'g')))
  where claimed_user_id is null
    and contact_channel = 'whatsapp'
    and phone is not null;

create index if not exists pre_registered_clients_created_by_idx
  on public.pre_registered_clients (created_by, created_at desc);

-- ============================================================================
-- 2. GRANTS E RLS (staff apenas; token só via Service Role)
-- ============================================================================
grant select, insert, update, delete on table public.pre_registered_clients
  to authenticated;
grant all on table public.pre_registered_clients to service_role;

-- Token nunca é acessível por anon/authenticated (somente Service Role).
revoke all on table public.pre_registration_tokens from anon, authenticated;
grant all on table public.pre_registration_tokens to service_role;

-- ============================================================================
-- 3. PRÉ-CADASTRO AVULSO (aba Clientes)
-- ============================================================================
create or replace function public.admin_create_pre_registered_client(
  p_first_name text,
  p_contact_channel text default 'whatsapp',
  p_phone text default null
)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_channel text := lower(btrim(coalesce(p_contact_channel, 'whatsapp')));
  v_name text := btrim(coalesce(p_first_name, ''));
  v_phone text;
  v_digits text;
  v_row public.pre_registered_clients%rowtype;
begin
  -- Service Role (auth.uid() nulo) também pode chamar; usuária comum não.
  if v_actor is not null and not public.is_owner_or_admin() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem criar pré-cadastros.'
    );
  end if;

  if v_channel not in ('whatsapp', 'instagram') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Canal inválido. Use whatsapp ou instagram.'
    );
  end if;

  if v_name = '' or char_length(v_name) > 120 then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe o primeiro nome da cliente.'
    );
  end if;

  if v_channel = 'whatsapp' then
    v_digits := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');

    if length(v_digits) < 10 or length(v_digits) > 15 then
      return jsonb_build_object(
        'ok', false, 'code', 'invalid_phone',
        'message', 'Informe o WhatsApp com DDD (10 a 15 dígitos).'
      );
    end if;

    v_phone := btrim(coalesce(p_phone, ''));
  else
    -- Instagram: salva apenas o primeiro nome.
    v_phone := null;
  end if;

  begin
    insert into public.pre_registered_clients (
      first_name, phone, contact_channel, created_by
    ) values (
      v_name, v_phone, v_channel, v_actor
    )
    returning * into v_row;
  exception
    when unique_violation then
      return jsonb_build_object(
        'ok', false, 'code', 'duplicate_phone',
        'message', 'Já existe um pré-cadastro pendente com este WhatsApp.'
      );
  end;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'pre_registration_created',
    'Pré-cadastro criado',
    format('Pré-cadastro de %s criado pelo canal %s.', v_row.first_name, v_row.contact_channel),
    jsonb_build_object(
      'pre_client_id', v_row.id,
      'contact_channel', v_row.contact_channel
    )
  );

  return jsonb_build_object(
    'id', v_row.id,
    'first_name', v_row.first_name,
    'phone', v_row.phone,
    'contact_channel', v_row.contact_channel,
    'status', v_row.status
  );
end;
$function$;

revoke execute on function public.admin_create_pre_registered_client(text, text, text)
  from public, anon;
grant execute on function public.admin_create_pre_registered_client(text, text, text)
  to authenticated, service_role;

comment on function public.admin_create_pre_registered_client(text, text, text) is
  'Cria pré-cadastro avulso. Instagram grava somente o primeiro nome (phone NULL); WhatsApp exige telefone com 10 a 15 dígitos.';

-- ============================================================================
-- 4. AGENDAMENTO MANUAL COM PRÉ-CADASTRO (cliente, pré-cadastro ou na hora)
-- ============================================================================
-- Assinatura exigida pelo painel. A versão antiga de 10 parâmetros
-- (p_client_id, p_pre_registered_client_id, p_service_name, ...) continua
-- existindo para não quebrar api/admin/services.ts.
create or replace function public.admin_create_appointment(
  p_service_id uuid,
  p_appointment_date date,
  p_start_time time,
  p_period text,
  p_client_id uuid default null,
  p_pre_client_id uuid default null,
  p_new_pre_first_name text default null,
  p_new_pre_phone text default null,
  p_new_pre_contact_channel text default 'whatsapp'
)
returns jsonb
language plpgsql
security definer
set search_path = 'public'
as $function$
declare
  v_actor uuid := auth.uid();
  v_service public.services%rowtype;
  v_client_type text;
  v_channel text;
  v_name text;
  v_phone text;
  v_pre_id uuid;
  v_digits text;
  v_service_name text;
  v_price numeric;
  v_duration integer;
  v_end time;
  v_slot jsonb;
  v_period text;
  v_origin text;
  v_booking_code text;
  v_id uuid;
  v_tolerance integer;
  v_studio text;
begin
  if v_actor is not null and not public.is_owner_or_admin() then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Apenas owner ou admin podem criar agendamentos pelo painel.'
    );
  end if;

  if p_service_id is null or p_appointment_date is null or p_start_time is null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe o serviço, a data e o horário.'
    );
  end if;

  if p_client_id is not null and p_pre_client_id is not null then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Informe cliente cadastrada OU pré-cadastro, nunca os dois.'
    );
  end if;

  select * into v_service
  from public.services s
  where s.id = p_service_id;

  if not found then
    return jsonb_build_object(
      'ok', false, 'code', 'service_not_found',
      'message', 'Serviço não encontrado.'
    );
  end if;

  if p_client_id is not null then
    select p.full_name, p.phone
    into v_name, v_phone
    from public.profiles p
    where p.id = p_client_id;

    if not found then
      return jsonb_build_object(
        'ok', false, 'code', 'client_not_found',
        'message', 'Cliente não encontrada.'
      );
    end if;

    v_client_type := 'registered';
    v_channel := 'whatsapp';
    v_origin := 'admin_for_registered';

  elsif p_pre_client_id is not null then
    select pc.first_name, pc.phone, coalesce(pc.contact_channel, 'whatsapp')
    into v_name, v_phone, v_channel
    from public.pre_registered_clients pc
    where pc.id = p_pre_client_id
      and pc.claimed_user_id is null;

    if not found then
      return jsonb_build_object(
        'ok', false, 'code', 'pre_client_not_found',
        'message', 'Pré-cadastro não encontrado ou já ativado.'
      );
    end if;

    v_pre_id := p_pre_client_id;
    v_client_type := 'pre_registered';
    v_origin := 'admin_for_preregistered';

  else
    -- Criação do pré-cadastro na hora (aba Agenda).
    v_channel := lower(btrim(coalesce(p_new_pre_contact_channel, 'whatsapp')));

    if v_channel not in ('whatsapp', 'instagram') then
      return jsonb_build_object(
        'ok', false, 'code', 'invalid_parameters',
        'message', 'Canal inválido. Use whatsapp ou instagram.'
      );
    end if;

    v_name := btrim(coalesce(p_new_pre_first_name, ''));

    if v_name = '' or char_length(v_name) > 120 then
      return jsonb_build_object(
        'ok', false, 'code', 'invalid_parameters',
        'message', 'Informe o primeiro nome da cliente.'
      );
    end if;

    if v_channel = 'whatsapp' then
      v_digits := regexp_replace(coalesce(p_new_pre_phone, ''), '\D', '', 'g');

      if length(v_digits) < 10 or length(v_digits) > 15 then
        return jsonb_build_object(
          'ok', false, 'code', 'invalid_phone',
          'message', 'Informe o WhatsApp com DDD (10 a 15 dígitos).'
        );
      end if;

      v_phone := btrim(coalesce(p_new_pre_phone, ''));
    else
      -- Instagram: qualquer telefone enviado é ignorado.
      v_phone := null;
    end if;

    begin
      insert into public.pre_registered_clients (
        first_name, phone, contact_channel, created_by
      ) values (
        v_name, v_phone, v_channel, v_actor
      )
      returning id into v_pre_id;
    exception
      when unique_violation then
        return jsonb_build_object(
          'ok', false, 'code', 'duplicate_phone',
          'message', 'Já existe um pré-cadastro pendente com este WhatsApp.'
        );
    end;

    v_client_type := 'pre_registered';
    v_origin := 'admin_for_preregistered';
  end if;

  v_service_name := coalesce(nullif(btrim(coalesce(v_service.name, '')), ''), 'Serviço');
  v_price := round(coalesce(v_service.price, 0), 2);
  v_duration := greatest(15, coalesce(v_service.duration_minutes, 60));

  v_end := p_start_time + (v_duration || ' minutes')::interval;

  if v_end <= p_start_time then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_time',
      'message', 'O horário de término deve ser maior que o início.'
    );
  end if;

  v_period := nullif(btrim(coalesce(p_period, '')), '');

  if v_period is not null and v_period not in ('morning', 'afternoon', 'night') then
    return jsonb_build_object(
      'ok', false, 'code', 'invalid_parameters',
      'message', 'Período inválido. Use morning, afternoon ou night.'
    );
  end if;

  perform pg_advisory_xact_lock(
    hashtext('mq_appointments:' || p_appointment_date::text)
  );

  v_slot := public.mq_slot_check(
    p_appointment_date, p_start_time, v_end, p_service_id, null
  );

  if not coalesce((v_slot ->> 'ok')::boolean, false) then
    return jsonb_build_object(
      'ok', false,
      'code', v_slot ->> 'code',
      'message', case v_slot ->> 'code'
        when 'invalid_date' then 'Não é possível agendar em uma data passada.'
        when 'past_time' then 'Escolha um horário futuro para hoje.'
        when 'outside_availability' then 'Horário fora dos períodos de atendimento.'
        when 'blocked' then 'Este horário está bloqueado na agenda.'
        when 'slot_taken' then 'Já existe um atendimento ativo neste horário.'
        else 'Horário indisponível.'
      end
    );
  end if;

  v_period := coalesce(
    v_period,
    nullif(v_slot ->> 'period', ''),
    public.derive_period(p_start_time)
  );

  select coalesce(bs.late_tolerance_minutes, 15), bs.phone_whatsapp
  into v_tolerance, v_studio
  from public.business_settings bs
  order by bs.updated_at desc
  limit 1;

  v_tolerance := coalesce(v_tolerance, 15);
  v_booking_code := public.generate_booking_code();

  perform set_config(
    'mq.audit_reason',
    case when v_client_type = 'registered'
      then 'Agendamento manual criado pelo painel'
      else 'Agendamento manual com pré-cadastro criado pelo painel'
    end,
    true
  );

  insert into public.appointments (
    client_id, pre_registered_client_id, service_id, service_name,
    service_snapshot_name, price, price_snapshot, duration_minutes,
    scheduled_date, appointment_date, start_time, end_time, period, status,
    booking_origin, booking_code, late_tolerance_snapshot_minutes
  ) values (
    p_client_id, v_pre_id, p_service_id, v_service_name,
    v_service_name, v_price, v_price, v_duration,
    p_appointment_date, p_appointment_date, p_start_time, v_end, v_period,
    'confirmed', v_origin, v_booking_code, v_tolerance
  )
  returning id into v_id;

  insert into public.notification_events (
    recipient_role, event_type, title, message, metadata
  ) values (
    'admin',
    'appointment_created_by_admin',
    case when v_client_type = 'registered'
      then 'Agendamento criado pelo painel'
      else 'Agendamento criado para pré-cadastro'
    end,
    format(
      '%s (%s) foi agendada para %s às %s (%s).',
      v_name,
      v_channel,
      to_char(p_appointment_date, 'DD/MM/YYYY'),
      to_char(p_start_time, 'HH24:MI'),
      v_service_name
    ),
    jsonb_build_object(
      'appointment_id', v_id,
      'booking_code', v_booking_code,
      'client_id', p_client_id,
      'pre_client_id', v_pre_id,
      'client_type', v_client_type,
      'contact_channel', v_channel,
      'booking_origin', v_origin
    )
  );

  return jsonb_build_object(
    'appointment_id', v_id,
    'booking_code', v_booking_code,
    'client_type', v_client_type,
    'contact_channel', v_channel,
    'client_name', v_name,
    'client_phone', v_phone,
    'pre_client_id', v_pre_id,
    'service_name', v_service_name,
    'price', v_price,
    'appointment_date', p_appointment_date,
    'start_time', p_start_time,
    'end_time', v_end,
    'period', v_period,
    'late_tolerance_minutes', v_tolerance,
    'studio_whatsapp', v_studio
  );
exception
  when unique_violation then
    if sqlerrm ilike '%pre_registered_clients_pending_phone_uidx%' then
      return jsonb_build_object(
        'ok', false, 'code', 'duplicate_phone',
        'message', 'Já existe um pré-cadastro pendente com este WhatsApp.'
      );
    end if;

    return jsonb_build_object(
      'ok', false, 'code', 'slot_taken',
      'message', 'Já existe um atendimento ativo neste horário.'
    );
end;
$function$;

revoke execute on function public.admin_create_appointment(
  uuid, date, time, text, uuid, uuid, text, text, text
) from public, anon;
grant execute on function public.admin_create_appointment(
  uuid, date, time, text, uuid, uuid, text, text, text
) to authenticated, service_role;

comment on function public.admin_create_appointment(
  uuid, date, time, text, uuid, uuid, text, text, text
) is
  'Cria agendamento manual para cliente cadastrada, pré-cadastro existente ou pré-cadastro novo (WhatsApp com telefone / Instagram só com primeiro nome).';

-- ============================================================================
-- 5. CONCLUSÃO DO CADASTRO (claim) PARA INSTAGRAM
-- ============================================================================
-- claim_pre_registered_account já lê o pré-cadastro apenas por id e não usa
-- phone, então funciona igual para Instagram (phone NULL). Nada muda na
-- assinatura. O vínculo (link_pre_registered_to_profile) continua apagando o
-- pré-cadastro ao concluir e o token cai por ON DELETE CASCADE, o que torna a
-- invalidação irreversível. Somente Service Role/authenticated podem executar.
revoke execute on function public.claim_pre_registered_account(text, uuid)
  from public, anon;
grant execute on function public.claim_pre_registered_account(text, uuid)
  to authenticated, service_role;
