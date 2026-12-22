-- Convites de administradores: bloqueio preventivo de e-mail, ciclo de vida
-- (cancelamento automatico por expiracao + arquivamento apos 24h) e genero
-- inteligente pelo nome. 100% idempotente. A tabela real de convites e
-- public.admin_invitations (reutilizada desde a missao anterior).
-- NOTA de mapeamento: onde a missao cita public.admin_invites, leia-se
-- public.admin_invitations (email = invited_email, full_name = invited_name).

-- ============================================================
-- PARTE A: inferencia de genero + colunas gender
-- ============================================================
create or replace function public.infer_gender_from_name(p_full_name text)
returns text
language plpgsql
immutable
set search_path = public
as $function$
declare
  v_norm text;
  v_first text;
  v_m constant text[] := array[
    'weslei','wesley','ueslei','weslley','wilker','lucas','mateus','matheus','nicolas','jonas','elias','isaias','josias','tobias','thomas','tomas','luan','kaua','caua','ruan','ryan','bryan','jean','yuri','igor','davi','gabriel','rafael','miguel','samuel','daniel','pedro','joao','jose','carlos','paulo','marcos','marcelo','marcio','gustavo','rodrigo','ricardo','eduardo','fernando','felipe','tiago','thiago','bruno','caio','diego','douglas','fabio','flavio','guilherme','henrique','leonardo','leandro','murilo','otavio','renan','renato','robson','sandro','sergio','vinicius','andre','alexandre','antonio','augusto','bernardo','cesar','cristiano','danilo','edson','emerson','estevao','evandro','everton','francisco','frederico','geovane','gilberto','giovani','heitor','hugo','icaro','ivan','jair','jefferson','jhonatan','jonathan','jorge','julio','junior','kleber','levi','lorenzo','luciano','luis','luiz','manoel','manuel','mauricio','mauro','moises','nathan','nelson','nilton','noah','osvaldo','patrick','raul','reginaldo','rian','roberto','rogerio','ronaldo','romulo','saulo','sebastiao','sidney','silvio','tadeu','tales','thales','valdir','valter','vanderlei','vicente','wagner','wallace','walter','wanderley','wellington','wendel','wendell','william','willian','wilson','arthur','artur','vitor','victor','alan','allan','alex','anderson','adriano','alessandro','elvis','erick','eric','fabricio','fagner','felippe','helio','israel','janderson','kelvin','kevin','marlon','maycon','maicon','michael','michel','pablo','ramon','richard','rodolfo','romario','yago','iago'
  ];
  v_f constant text[] := array[
    'mariane','beatriz','raquel','isabel','ester','esther','ruth','rute','nair','ingrid','carol','caroline','karoline','michele','michelle','nicole','simone','tatiane','cristiane','daiane','dayane','eliane','fabiane','franciele','gabriele','gabrielle','gisele','giselle','graciele','helen','hellen','irene','iris','ivone','jacqueline','jaqueline','janete','jennifer','joyce','karen','karin','kelly','lais','lilian','lis','liz','lorrane','lorrany','lorraine','luciane','maite','marines','marisol','marlene','monique','nadine','natali','natalie','noemi','poliane','rayane','rejane','rosane','roseli','rosemeire','salete','solange','suelen','sueli','suely','tais','thais','tamires','thamires','yasmin','yasmim','vivian','viviane','alice','aline','amabile','ariele','ariane','cibele','clarice','cleide','daniele','danielle','denise','elaine','elise','emily','emilly','evelyn','evelin','eunice','gleice','graziele','ingryd','isabele','isabelle','isabely','izabel','janine','josiane','juliane','karine','ketlyn','ketlen','larisse','leide','letice','lidiane','lislaine','lourdes','luane','lucilene','madalene','marcele','marcelle','marge','marli','marly','mayumi','meire','mirian','miriam','naomi','nathalie','neide','nilce','olga','paty','rachel','regiane','rosiane','sabrine','sheila','silvane','stefany','stephany','suellen','tati','tayane','vanesse','veridiane','mariana','ana','maria'
  ];
begin
  v_norm := lower(btrim(coalesce(p_full_name, '')));
  v_norm := translate(v_norm, 'áàâãäéèêëíìîïóòôõöúùûüçýÿñ', 'aaaaaeeeeiiiiooooouuuucyyn');
  v_norm := regexp_replace(v_norm, '[^a-z ]', ' ', 'g');
  v_norm := btrim(regexp_replace(v_norm, '\s+', ' ', 'g'));
  v_first := split_part(v_norm, ' ', 1);

  if v_first = any (v_m) then
    return 'M';
  end if;

  if v_first = any (v_f) then
    return 'F';
  end if;

  if v_first like '%a' then
    return 'F';
  end if;

  if v_first like '%os' or v_first like '%on' or v_first like '%or'
     or v_first like '%el' or v_first like '%eu' or v_first like '%er'
     or v_first like '%ei' or v_first like '%ey' or v_first like '%us'
     or v_first like '%io' or v_first like '%ao' or v_first like '%o' then
    return 'M';
  end if;

  if v_first like '%ane' or v_first like '%ene' or v_first like '%ine'
     or v_first like '%elle' or v_first like '%ele' or v_first like '%ice'
     or v_first like '%ise' or v_first like '%ete' or v_first like '%lly'
     or v_first like '%ly' then
    return 'F';
  end if;

  return 'F';
end;
$function$;

revoke all on function public.infer_gender_from_name(text) from public;
grant execute on function public.infer_gender_from_name(text) to anon, authenticated, service_role;

alter table public.profiles
  add column if not exists gender text check (gender is null or gender in ('M', 'F'));

alter table public.admin_invitations
  add column if not exists invited_gender text check (invited_gender is null or invited_gender in ('M', 'F')),
  add column if not exists auto_cancelled boolean not null default false,
  add column if not exists cancelled_at timestamptz,
  add column if not exists cancellation_reason text,
  add column if not exists archived_at timestamptz,
  add column if not exists archive_record_id uuid,
  add column if not exists updated_at timestamptz not null default now();

do $do$
begin
  if not exists (
    select 1 from pg_constraint con
     where con.conname = 'admin_invitations_archive_record_fk'
  ) then
    alter table public.admin_invitations
      add constraint admin_invitations_archive_record_fk
      foreign key (archive_record_id) references public.system_archives(id) on delete set null;
  end if;
end;
$do$;

-- ============================================================
-- PARTE B: constraints de status/categoria + indices
-- ============================================================
alter table public.admin_invitations
  drop constraint if exists admin_invitations_status_check;
alter table public.admin_invitations
  add constraint admin_invitations_status_check
  check (status in ('pending', 'accepted', 'cancelled', 'revoked', 'expired'));

alter table public.system_archives
  drop constraint if exists system_archives_archive_category_check;
alter table public.system_archives
  add constraint system_archives_archive_category_check
  check (archive_category in (
    'appointment_completed', 'appointment_cancelled', 'appointment_deleted',
    'deleted_appointment', 'completed_appointment', 'cancelled_appointment',
    'client_account_deleted', 'payment_record', 'system_record',
    'deleted_pre_registered_client', 'deleted_pre_registered_appointment',
    'banned_client_history', 'banned_client_appointment',
    'converted_pre_registered_client', 'deleted_history_by_admin',
    'admin_invites'
  ));

create index if not exists idx_admin_invites_active_list
  on public.admin_invitations (archived_at, created_at desc) where archived_at is null;
create index if not exists idx_admin_invites_expiry_pending
  on public.admin_invitations (expires_at) where status = 'pending';
create index if not exists idx_admin_invites_archive_scan
  on public.admin_invitations (status, archived_at);

-- ============================================================
-- PARTE C: sync_and_archive_admin_invites (cancelamento + arquivo 24h)
-- ============================================================
create or replace function public.sync_and_archive_admin_invites()
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_auto integer := 0;
  v_arch integer := 0;
  v_inv public.admin_invitations%rowtype;
  v_archive_id uuid;
  v_final_status text;
  v_reason text;
  v_ref timestamptz;
  v_snapshot jsonb;
begin
  -- PASSO 1a: pendentes expirados nao aceitos viram cancelled automatico
  with upd as (
    update public.admin_invitations ai
       set status = 'cancelled',
           auto_cancelled = true,
           cancelled_at = ai.expires_at,
           revoked_at = coalesce(ai.revoked_at, ai.expires_at),
           cancellation_reason = 'Cancelado automaticamente por expiracao do prazo',
           updated_at = now()
     where ai.status = 'pending' and ai.expires_at <= now()
    returning ai.id
  )
  select count(*) into v_auto from upd;

  -- PASSO 1b: legados 'expired' normalizados para 'cancelled'
  with upd as (
    update public.admin_invitations ai
       set status = 'cancelled',
           auto_cancelled = true,
           cancelled_at = coalesce(ai.cancelled_at, ai.expires_at),
           cancellation_reason = coalesce(ai.cancellation_reason, 'Cancelado automaticamente por expiracao do prazo'),
           updated_at = now()
     where ai.status = 'expired'
    returning ai.id
  )
  select v_auto + count(*) into v_auto from upd;

  -- PASSO 2: arquivamento automatico apos 24h (aceite ou cancelamento)
  for v_inv in
    select * from public.admin_invitations ai
     where ai.archived_at is null and (
       (ai.status = 'accepted'
        and coalesce(ai.accepted_at, ai.updated_at) <= now() - interval '24 hours')
       or (ai.status in ('cancelled', 'revoked', 'expired')
        and coalesce(ai.cancelled_at, ai.revoked_at, ai.expires_at, ai.updated_at) <= now() - interval '24 hours')
     )
     order by coalesce(ai.accepted_at, ai.cancelled_at, ai.revoked_at, ai.expires_at, ai.created_at)
  loop
    select sa.id into v_archive_id
      from public.system_archives sa
     where sa.source_table = 'admin_invitations'
       and sa.source_record_id = v_inv.id
       and sa.archive_category = 'admin_invites'
     limit 1;

    if v_archive_id is null then
      v_final_status := case
        when v_inv.status = 'accepted' then 'accepted'
        when coalesce(v_inv.auto_cancelled, false) then 'cancelled_expired'
        else 'cancelled_manual' end;
      v_reason := case
        when v_inv.status = 'accepted'
          then 'Convite aceito e arquivado automaticamente apos 24 horas'
        else coalesce(v_inv.cancellation_reason,
          case when v_inv.status = 'revoked'
            then 'Cancelado manualmente pela administracao'
            else 'Cancelado automaticamente por expiracao do prazo' end) end;
      v_ref := case
        when v_inv.status = 'accepted' then coalesce(v_inv.accepted_at, v_inv.updated_at)
        else coalesce(v_inv.cancelled_at, v_inv.revoked_at, v_inv.expires_at, v_inv.updated_at) end;
      v_snapshot := jsonb_build_object(
        'invite_id', v_inv.id,
        'invite_code', v_inv.invite_code,
        'invited_name', v_inv.full_name,
        'invited_email', v_inv.email,
        'invited_phone', case when v_inv.phone ~ '^000000' then null else v_inv.phone end,
        'invited_gender', coalesce(v_inv.invited_gender, public.infer_gender_from_name(v_inv.full_name)),
        'resolved_gender', coalesce(v_inv.invited_gender, public.infer_gender_from_name(v_inv.full_name)),
        'access_level', v_inv.access_level,
        'permissions', v_inv.permissions,
        'final_status', v_final_status,
        'auto_cancelled', coalesce(v_inv.auto_cancelled, false),
        'cancellation_reason', v_inv.cancellation_reason,
        'invited_by', v_inv.invited_by,
        'accepted_by', v_inv.accepted_by,
        'created_at', v_inv.created_at,
        'expires_at', v_inv.expires_at,
        'accepted_at', v_inv.accepted_at,
        'cancelled_at', v_inv.cancelled_at,
        'revoked_at', v_inv.revoked_at,
        'last_sent_at', v_inv.last_sent_at,
        'archived_at', now()
      );
      begin
        insert into public.system_archives (
          archive_category, source_table, source_record_id, owner_user_id,
          client_display_label, is_anonymized, title, subtitle,
          original_status, archive_reason, reference_date, payload
        ) values (
          'admin_invites', 'admin_invitations', v_inv.id, v_inv.accepted_by,
          v_inv.email, false,
          'Convite de administrador ' || coalesce(v_inv.invite_code, ''),
          v_inv.full_name, v_inv.status, v_reason, v_ref, v_snapshot
        )
        returning id into v_archive_id;
      exception when unique_violation then
        select sa.id into v_archive_id
          from public.system_archives sa
         where sa.source_table = 'admin_invitations'
           and sa.source_record_id = v_inv.id
           and sa.archive_category = 'admin_invites'
         limit 1;
      end;
    end if;

    update public.admin_invitations ai
       set archived_at = now(),
           archive_record_id = v_archive_id,
           updated_at = now()
     where ai.id = v_inv.id and ai.archived_at is null;

    v_arch := v_arch + 1;
  end loop;

  return jsonb_build_object(
    'auto_cancelled_count', v_auto,
    'archived_count', v_arch,
    'synced_at', now()
  );
end;
$function$;

revoke all on function public.sync_and_archive_admin_invites() from public, anon;
grant execute on function public.sync_and_archive_admin_invites() to authenticated, service_role;

-- ============================================================
-- PARTE D: admin_check_team_invite_email (pre-validacao instantanea)
-- ============================================================
create or replace function public.admin_check_team_invite_email(p_email text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_blocked_message constant text := 'Nao e permitido enviar convite de administrador para um e-mail ja cadastrado como cliente. Informe outro e-mail.';
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_profile_id uuid;
  v_role text;
  v_profile_name text;
  v_is_client boolean;
  v_pending_active integer := 0;
  v_pending_any integer := 0;
  v_any_invite integer := 0;
  v_accepted_any boolean := false;
  v_last_sent timestamptz;
  v_pending_expires timestamptz;
  v_pending_code text;
  v_duplicates_json jsonb := '[]'::jsonb;
begin
  if v_email = '' or v_email not like '%@%' then
    return jsonb_build_object(
      'ok', false, 'is_blocked', true, 'can_invite', false,
      'message', 'Informe um e-mail valido para continuar.',
      'normalized_email', v_email, 'profile_role', null,
      'is_client_email', false, 'initial_status', 'invalid_email',
      'next_action', jsonb_build_object('action', 'none', 'label', 'Corrigir o e-mail', 'url', null),
      'duplicates', '[]'::jsonb
    );
  end if;

  select p.id, p.role, p.full_name into v_profile_id, v_role, v_profile_name
    from public.profiles p
   where lower(btrim(coalesce(p.email, ''))) = v_email
   order by case p.role when 'owner' then 0 when 'admin' then 1 else 2 end
   limit 1;

  v_is_client := coalesce(v_role, '') = 'client'
    or exists (
      select 1 from auth.users au
      where lower(btrim(coalesce(au.email, ''))) = v_email
        and au.id not in (select p.id from public.profiles p where p.id = au.id)
    );

  if v_is_client then
    return jsonb_build_object(
      'ok', false, 'is_blocked', true, 'can_invite', false,
      'message', v_blocked_message,
      'normalized_email', v_email,
      'profile_role', coalesce(v_role, 'client'),
      'is_client_email', true,
      'initial_status', 'blocked_client_email',
      'next_action', jsonb_build_object('action', 'none', 'label', 'Usar outro e-mail', 'url', null),
      'duplicates', '[]'::jsonb,
      'blocked_profile', true,
      'existing_profile_id', v_profile_id,
      'existing_profile_name', v_profile_name
    );
  end if;

  if v_role in ('owner', 'admin') then
    return jsonb_build_object(
      'ok', false, 'is_blocked', true, 'can_invite', false,
      'message', 'Este e-mail ja esta cadastrado como equipe. Para liberar um novo convite, use outro e-mail.',
      'normalized_email', v_email, 'profile_role', v_role,
      'is_client_email', false, 'initial_status', 'existing_team_profile',
      'next_action', jsonb_build_object('action', 'none', 'label', 'E-mail ja cadastrado como equipe', 'url', null),
      'duplicates', '[]'::jsonb,
      'existing_profile_id', v_profile_id,
      'existing_profile_name', v_profile_name
    );
  end if;

  select
    coalesce(count(*) filter (where ai.status = 'pending' and ai.expires_at > now()), 0),
    coalesce(count(*) filter (where ai.status = 'pending'), 0),
    coalesce(count(*), 0),
    coalesce(bool_or(ai.status = 'accepted'), false),
    max(ai.last_sent_at),
    max(ai.expires_at) filter (where ai.status = 'pending' and ai.expires_at > now()),
    (array_agg(ai.invite_code order by ai.created_at desc)
      filter (where ai.status = 'pending' and ai.expires_at > now()))[1]
  into v_pending_active, v_pending_any, v_any_invite, v_accepted_any,
       v_last_sent, v_pending_expires, v_pending_code
  from public.admin_invitations ai
  where lower(btrim(ai.email)) = v_email;

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'invite_code', d.invite_code, 'status', d.status,
             'expires_at', d.expires_at, 'created_at', d.created_at,
             'access_level', d.access_level
           ) order by d.created_at desc), '[]'::jsonb)
    into v_duplicates_json
    from public.admin_invitations d
   where lower(btrim(d.email)) = v_email;

  if v_pending_active > 0 then
    return jsonb_build_object(
      'ok', false, 'is_blocked', true, 'can_invite', true,
      'message', 'Ja existe um convite pendente ativo para este e-mail' || coalesce(' (codigo ' || v_pending_code || ')', '') || '. Voce pode reenviar ou editar o convite existente em vez de criar um novo.',
      'normalized_email', v_email, 'profile_role', v_role,
      'is_client_email', false,
      'initial_status', 'blocked_pending_duplicate',
      'has_pending_invite', true,
      'pending_invite_count', v_pending_active,
      'pending_expires_at', v_pending_expires,
      'pending_invite_code', v_pending_code,
      'last_sent_at', v_last_sent,
      'duplicates', v_duplicates_json,
      'next_action', jsonb_build_object('action', 'resend_invite', 'label', 'Reenviar convite', 'url', null)
    );
  end if;

  if v_accepted_any then
    return jsonb_build_object(
      'ok', false, 'is_blocked', true, 'can_invite', false,
      'message', 'Este e-mail ja aceitou um convite de administrador anteriormente. Use outro e-mail para um novo membro da equipe.',
      'normalized_email', v_email, 'profile_role', v_role,
      'is_client_email', false,
      'initial_status', 'blocked_accepted_duplicate',
      'has_pending_invite', false,
      'pending_invite_count', 0,
      'last_sent_at', v_last_sent,
      'duplicates', v_duplicates_json,
      'next_action', jsonb_build_object('action', 'none', 'label', 'E-mail ja cadastrado como administrador', 'url', null)
    );
  end if;

  if v_any_invite > 0 then
    return jsonb_build_object(
      'ok', true, 'is_blocked', false, 'can_invite', true,
      'message', 'Este e-mail pode receber um novo convite: os convites anteriores ja estao encerrados (cancelados, expirados ou revogados).',
      'normalized_email', v_email, 'profile_role', v_role,
      'is_client_email', false,
      'initial_status', 'cancelled_or_expired_only',
      'has_pending_invite', false,
      'pending_invite_count', 0,
      'last_sent_at', v_last_sent,
      'duplicates', v_duplicates_json,
      'next_action', jsonb_build_object('action', 'create_invite', 'label', 'Criar convite', 'url', null)
    );
  end if;

  return jsonb_build_object(
    'ok', true, 'is_blocked', false, 'can_invite', true,
    'message', 'E-mail liberado. Pode criar o convite de administrador.',
    'normalized_email', v_email, 'profile_role', v_role,
    'is_client_email', false,
    'initial_status', 'clean',
    'has_pending_invite', false,
    'pending_invite_count', 0,
    'last_sent_at', null,
    'duplicates', '[]'::jsonb,
    'next_action', jsonb_build_object('action', 'create_invite', 'label', 'Criar convite', 'url', null)
  );
end;
$function$;

revoke all on function public.admin_check_team_invite_email(text) from public, anon;
grant execute on function public.admin_check_team_invite_email(text) to service_role;

-- ============================================================
-- PARTE E1: get_fast_boot_context com genero resolvido
-- ============================================================
create or replace function public.get_fast_boot_context()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile jsonb := null;
  v_role text;
  v_is_staff boolean := false;
  v_exp jsonb := '{}'::jsonb;
  v_contact jsonb := '{}'::jsonb;
  v_unread integer := 0;
  v_full_permissions jsonb := '{"dashboard":true,"appointments":true,"pendencies":true,"clients":true,"services_showcase":true,"finance_cash":true,"loyalty_flow":true,"notifications":true,"reviews":true,"backup":true,"settings_team":true}'::jsonb;
begin
  if v_actor is not null then
    select jsonb_build_object(
      'id', p.id, 'role', p.role, 'full_name', p.full_name, 'email', p.email,
      'cpf', p.cpf, 'phone', p.phone, 'access_code_verified', p.access_code_verified,
      'account_status', p.account_status, 'is_active', p.is_active,
      'blocked_until', p.blocked_until, 'blocked_clause_code', p.blocked_clause_code,
      'ios_preferred_channel', p.ios_preferred_channel,
      'gender', p.gender,
      'resolved_gender', coalesce(p.gender, public.infer_gender_from_name(p.full_name)),
      'role_label', case
        when p.role = 'owner' then case when coalesce(p.gender, public.infer_gender_from_name(p.full_name)) = 'F' then 'Proprietaria' else 'Proprietario' end
        when p.role = 'admin' then case when coalesce(p.gender, public.infer_gender_from_name(p.full_name)) = 'F' then 'Administradora' else 'Administrador' end
        else null end,
      'admin_access_level', case when p.role = 'owner' then 'owner' when p.role = 'admin' then coalesce(p.admin_access_level, 'full') else null end,
      'admin_permissions', case when p.role = 'owner' then v_full_permissions when p.role = 'admin' and coalesce(p.admin_access_level, 'full') = 'full' then v_full_permissions when p.role = 'admin' then coalesce(p.admin_permissions, '{}'::jsonb) else '{}'::jsonb end
    ), p.role
    into v_profile, v_role
    from public.profiles p
    where p.id = v_actor
    limit 1;
    v_is_staff := coalesce(v_role in ('owner', 'admin'), false);
  end if;
  v_exp := coalesce(public.get_public_client_experience_config(), '{}'::jsonb);
  v_contact := coalesce(public.get_public_studio_contact_links(), '{}'::jsonb);
  if v_actor is not null and v_role is not null then
    select count(*) into v_unread
    from public.notification_events n
    left join public.notification_user_states st
      on st.notification_id = n.id and st.user_id = v_actor
    where (case when v_is_staff then (n.recipient_role in ('admin', 'all') or n.recipient_user_id = v_actor) else (n.recipient_user_id = v_actor or n.recipient_role = 'all') end)
      and coalesce(st.is_read, false) = false;
  end if;
  return jsonb_build_object(
    'ok', true,
    'authenticated', (v_actor is not null),
    'role', v_role,
    'is_staff', v_is_staff,
    'profile', v_profile,
    'experience_config', v_exp,
    'contact_links', jsonb_build_object(
      'studio_name', v_contact ->> 'studio_name',
      'whatsapp_official_link', v_contact ->> 'whatsapp_official_link',
      'instagram_official_url', v_contact ->> 'instagram_official_url',
      'phone_whatsapp', v_contact ->> 'phone_whatsapp'
    ),
    'unread_notifications_count', v_unread,
    'timezone', 'America/Porto_Velho',
    'server_time', now(),
    'server_clock', public.get_server_clock_context()
  );
end;
$function$;

-- ============================================================
-- PARTE E2: admin_list_team_and_invites_fast (ciclo + genero)
-- ============================================================
create or replace function public.admin_list_team_and_invites_fast(p_actor_id uuid default null::uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor_id uuid := coalesce(auth.uid(), p_actor_id);
  v_actor public.profiles%rowtype;
  v_can_team boolean := false;
  v_team jsonb;
  v_invites jsonb;
begin
  if p_actor_id is not null and auth.uid() is not null and p_actor_id is distinct from auth.uid() then
    raise exception 'Ator divergente da sessao administrativa.' using errcode = '42501';
  end if;
  if v_actor_id is null then
    raise exception 'A sessao administrativa expirou. Entre novamente.' using errcode = '28000';
  end if;
  select * into v_actor from public.profiles p
   where p.id = v_actor_id and coalesce(p.is_active, true) = true and p.account_status = 'active';
  if not found or v_actor.role not in ('owner', 'admin') then
    raise exception 'Somente a equipe administrativa pode ver a equipe.' using errcode = '42501';
  end if;
  v_can_team := v_actor.role = 'owner'
    or coalesce(v_actor.admin_access_level, 'full') = 'full'
    or coalesce((v_actor.admin_permissions ->> 'settings_team') = 'true', false);
  if not v_can_team then
    raise exception 'Voce nao possui permissao para gerenciar a equipe.' using errcode = '42501';
  end if;

  perform public.sync_and_archive_admin_invites();

  select coalesce(jsonb_agg(row_to_json(t)::jsonb order by t.created_at), '[]'::jsonb)
    into v_team
    from (
      select p.id, p.full_name, p.email, p.phone, p.role, p.admin_access_level,
             p.admin_permissions, p.is_active, p.account_status, p.created_at,
             p.gender,
             coalesce(p.gender, public.infer_gender_from_name(p.full_name)) as resolved_gender,
             case when p.role = 'owner'
                  then case when coalesce(p.gender, public.infer_gender_from_name(p.full_name)) = 'F' then 'Proprietaria' else 'Proprietario' end
                  else case when coalesce(p.gender, public.infer_gender_from_name(p.full_name)) = 'F' then 'Administradora' else 'Administrador' end
             end as role_label
        from public.profiles p
       where p.role in ('owner', 'admin')
       order by case when p.role = 'owner' then 0 else 1 end, p.created_at
    ) t;

  select coalesce(jsonb_agg(to_jsonb(i) order by i.created_at desc), '[]'::jsonb)
    into v_invites
    from (
      select ai.id, ai.invite_code, ai.full_name as invited_name, ai.email as invited_email,
             ai.phone as invited_phone, ai.access_level, ai.permissions, ai.status,
             ai.expires_at, ai.created_at, ai.accepted_at, ai.revoked_at, ai.last_sent_at,
             ai.accepted_by, ai.invited_by,
             ai.invited_gender,
             coalesce(ai.invited_gender, public.infer_gender_from_name(ai.full_name)) as resolved_gender,
             case when coalesce(ai.invited_gender, public.infer_gender_from_name(ai.full_name)) = 'F' then 'Administradora' else 'Administrador' end as role_label,
             ai.auto_cancelled, ai.cancelled_at, ai.cancellation_reason, ai.archived_at
        from public.admin_invitations ai
       where ai.archived_at is null
       order by ai.created_at desc
       limit 200
    ) i;

  return jsonb_build_object('team', v_team, 'invites', v_invites);
end;
$function$;

-- ============================================================
-- PARTE E3: admin_create_team_invite (pre-validacao rigida + genero)
-- ============================================================
create or replace function public.admin_create_team_invite(
  p_actor_id uuid,
  p_invited_name text,
  p_invited_email text,
  p_invited_phone text,
  p_access_level text,
  p_permissions jsonb,
  p_expires_in_hours integer default 48
)
returns jsonb
language plpgsql
security definer
set search_path = public, 'extensions'
as $function$
declare
  v_blocked_message constant text := 'Nao e permitido enviar convite de administrador para um e-mail ja cadastrado como cliente. Informe outro e-mail.';
  v_actor_id uuid := coalesce(auth.uid(), p_actor_id);
  v_actor public.profiles%rowtype;
  v_can_team boolean := false;
  v_name text := btrim(coalesce(p_invited_name, ''));
  v_email text := lower(btrim(coalesce(p_invited_email, '')));
  v_phone_digits text := regexp_replace(coalesce(p_invited_phone, ''), '\D', '', 'g');
  v_level text := lower(btrim(coalesce(p_access_level, 'custom')));
  v_permissions jsonb;
  v_hours integer := greatest(1, least(coalesce(p_expires_in_hours, 48), 168));
  v_token text;
  v_code_num bigint;
  v_code text;
  v_invite public.admin_invitations%rowtype;
  v_check jsonb;
  v_gender text;
begin
  if p_actor_id is not null and auth.uid() is not null and p_actor_id is distinct from auth.uid() then
    raise exception 'Ator divergente da sessao administrativa.' using errcode = '42501';
  end if;
  if v_actor_id is null then
    raise exception 'A sessao administrativa expirou. Entre novamente.' using errcode = '28000';
  end if;
  select * into v_actor from public.profiles p
   where p.id = v_actor_id and coalesce(p.is_active, true) = true and p.account_status = 'active';
  if not found or v_actor.role not in ('owner', 'admin') then
    raise exception 'Somente a equipe administrativa pode criar convites.' using errcode = '42501';
  end if;
  v_can_team := v_actor.role = 'owner'
    or coalesce(v_actor.admin_access_level, 'full') = 'full'
    or coalesce((v_actor.admin_permissions ->> 'settings_team') = 'true', false);
  if not v_can_team then
    raise exception 'Voce nao possui permissao para gerenciar a equipe.' using errcode = '42501';
  end if;

  -- Ciclo de vida primeiro: expira pendentes vencidos antes de validar.
  perform public.sync_and_archive_admin_invites();

  if length(v_name) < 3 then
    raise exception 'Informe o nome completo da pessoa convidada.' using errcode = '22023';
  end if;
  if v_name ~ '[<>\n\r]' then
    raise exception 'Nome invalido. Remova caracteres especiais.' using errcode = '22023';
  end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Informe um e-mail valido para o convite.' using errcode = '22023';
  end if;
  if v_phone_digits <> '' and length(v_phone_digits) not in (10, 11) then
    raise exception 'Telefone invalido. Use DDD mais numero (10 ou 11 digitos).' using errcode = '22023';
  end if;

  -- BLOQUEIO PREVENTIVO RIGIDO (somente por e-mail): reusa a pre-validacao.
  v_check := public.admin_check_team_invite_email(v_email);
  if coalesce((v_check ->> 'is_client_email')::boolean, false) then
    raise exception '%', v_blocked_message using errcode = '22023';
  end if;
  if coalesce(v_check ->> 'initial_status', '') = 'blocked_pending_duplicate' then
    raise exception 'Ja existe um convite pendente ativo para este e-mail (codigo %). Reenvie ou edite o convite existente em vez de criar um novo.', coalesce(v_check ->> 'pending_invite_code', '') using errcode = '23505';
  end if;
  if coalesce(v_check ->> 'initial_status', '') = 'blocked_accepted_duplicate' then
    raise exception 'Este e-mail ja aceitou um convite de administrador anteriormente. Use outro e-mail para um novo membro da equipe.' using errcode = '23505';
  end if;
  if coalesce(v_check ->> 'initial_status', '') = 'existing_team_profile' then
    raise exception 'Este e-mail ja possui acesso administrativo ativo.' using errcode = '23505';
  end if;

  if v_level = 'custom' then
    v_permissions := public.normalize_admin_permissions('custom', p_permissions);
    if v_actor.role = 'admin' and coalesce(v_actor.admin_access_level, 'full') = 'custom' then
      if exists (
        select 1 from jsonb_object_keys(v_permissions) as k(key)
         where (v_permissions ->> k.key) = 'true'
           and not coalesce((v_actor.admin_permissions ->> k.key) = 'true', false)
      ) then
        raise exception 'Voce nao pode conceder modulos que nao possui.' using errcode = '42501';
      end if;
    end if;
  elsif v_level = 'full' then
    if v_actor.role <> 'owner' then
      raise exception 'Acesso total e reservado a Proprietaria.' using errcode = '42501';
    end if;
    v_permissions := public.normalize_admin_permissions('full', null);
  else
    raise exception 'Nivel de acesso invalido. Escolha acesso total ou personalizado.' using errcode = '22023';
  end if;

  v_gender := public.infer_gender_from_name(v_name);
  v_code_num := nextval('public.admin_invite_code_seq');
  v_code := 'ADM-' || lpad(v_code_num::text, 4, '0');
  v_token := 'mqt_' || encode(gen_random_bytes(32), 'hex');

  insert into public.admin_invitations (
    invite_code, full_name, cpf, email, phone, token_hash,
    access_level, permissions, status, expires_at, invited_by, last_sent_at,
    invited_gender
  ) values (
    v_code, v_name, 'ADM-' || v_code, v_email,
    case when v_phone_digits <> '' then v_phone_digits else '000000' || lpad(v_code_num::text, 4, '0') end,
    encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex'),
    v_level, v_permissions, 'pending', now() + make_interval(hours => v_hours),
    v_actor_id, now(), v_gender
  )
  returning * into v_invite;

  return jsonb_build_object(
    'id', v_invite.id,
    'invite_code', v_invite.invite_code,
    'token', v_token,
    'invited_name', v_invite.full_name,
    'invited_email', v_invite.email,
    'invited_phone', case when v_phone_digits <> '' then v_invite.phone else null end,
    'invited_gender', v_invite.invited_gender,
    'resolved_gender', coalesce(v_invite.invited_gender, v_gender),
    'role_label', case when coalesce(v_invite.invited_gender, v_gender) = 'F' then 'Administradora' else 'Administrador' end,
    'access_level', v_invite.access_level,
    'permissions', v_invite.permissions,
    'status', v_invite.status,
    'expires_at', v_invite.expires_at,
    'created_at', v_invite.created_at,
    'last_sent_at', v_invite.last_sent_at
  );
end;
$function$;

-- ============================================================
-- PARTE F: public_validate_admin_invite_token (sync no acesso)
-- ============================================================
create or replace function public.public_validate_admin_invite_token(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public, 'extensions'
as $function$
declare
  v_token text := btrim(coalesce(p_token, ''));
  v_hash text;
  v_invite public.admin_invitations%rowtype;
begin
  if v_token = '' then
    return jsonb_build_object('valid', false, 'reason', 'invalid');
  end if;

  perform public.sync_and_archive_admin_invites();

  v_hash := encode(digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex');
  select * into v_invite from public.admin_invitations ai where ai.token_hash = v_hash limit 1;
  if not found then
    return jsonb_build_object('valid', false, 'reason', 'invalid');
  end if;
  if v_invite.status = 'accepted' then
    return jsonb_build_object('valid', false, 'reason', 'already_accepted');
  end if;
  if v_invite.status = 'revoked' then
    return jsonb_build_object('valid', false, 'reason', 'revoked');
  end if;
  if v_invite.status = 'cancelled' or v_invite.status = 'expired' then
    return jsonb_build_object(
      'valid', false, 'reason', 'cancelled', 'expired', true,
      'invite', jsonb_build_object(
        'id', v_invite.id, 'invite_code', v_invite.invite_code,
        'invited_name', v_invite.full_name, 'invited_email', v_invite.email,
        'expires_at', v_invite.expires_at, 'status', v_invite.status,
        'auto_cancelled', coalesce(v_invite.auto_cancelled, false)
      )
    );
  end if;
  if v_invite.status <> 'pending' then
    return jsonb_build_object('valid', false, 'reason', 'invalid');
  end if;
  return jsonb_build_object(
    'valid', true,
    'invite', jsonb_build_object(
      'id', v_invite.id, 'invite_code', v_invite.invite_code,
      'invited_name', v_invite.full_name, 'invited_email', v_invite.email,
      'invited_phone', v_invite.phone, 'access_level', v_invite.access_level,
      'permissions', v_invite.permissions, 'status', v_invite.status,
      'expires_at', v_invite.expires_at, 'created_at', v_invite.created_at,
      'invited_gender', v_invite.invited_gender,
      'resolved_gender', coalesce(v_invite.invited_gender, public.infer_gender_from_name(v_invite.full_name)),
      'role_label', case when coalesce(v_invite.invited_gender, public.infer_gender_from_name(v_invite.full_name)) = 'F' then 'Administradora' else 'Administrador' end
    )
  );
end;
$function$;

-- ============================================================
-- PARTE G: admin_revoke_team_invite (motivo + sync)
-- ============================================================
create or replace function public.admin_revoke_team_invite(p_actor_id uuid, p_invite_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor_id uuid := coalesce(auth.uid(), p_actor_id);
  v_actor public.profiles%rowtype;
  v_can_team boolean := false;
  v_target public.admin_invitations%rowtype;
begin
  if p_actor_id is not null and auth.uid() is not null and p_actor_id is distinct from auth.uid() then
    raise exception 'Ator divergente da sessao administrativa.' using errcode = '42501';
  end if;
  if v_actor_id is null then
    raise exception 'A sessao administrativa expirou. Entre novamente.' using errcode = '28000';
  end if;
  select * into v_actor from public.profiles p
   where p.id = v_actor_id and coalesce(p.is_active, true) = true and p.account_status = 'active';
  if not found or v_actor.role not in ('owner', 'admin') then
    raise exception 'Somente a equipe administrativa pode revogar convites.' using errcode = '42501';
  end if;
  v_can_team := v_actor.role = 'owner'
    or coalesce(v_actor.admin_access_level, 'full') = 'full'
    or coalesce((v_actor.admin_permissions ->> 'settings_team') = 'true', false);
  if not v_can_team then
    raise exception 'Voce nao possui permissao para gerenciar a equipe.' using errcode = '42501';
  end if;

  perform public.sync_and_archive_admin_invites();

  select * into v_target from public.admin_invitations ai where ai.id = p_invite_id;
  if not found then
    raise exception 'Convite nao encontrado.' using errcode = 'P0002';
  end if;
  if v_target.status = 'accepted' then
    raise exception 'Este convite ja foi aceito e nao pode ser revogado.' using errcode = '22023';
  end if;
  if v_target.status = 'revoked' then
    raise exception 'Este convite ja esta revogado.' using errcode = '22023';
  end if;
  if v_target.status = 'cancelled' then
    raise exception 'Este convite ja foi cancelado.' using errcode = '22023';
  end if;
  update public.admin_invitations ai
     set status = 'revoked', revoked_at = now(),
         cancelled_at = now(),
         cancellation_reason = 'Cancelado manualmente pela administracao',
         updated_at = now()
   where ai.id = p_invite_id
  returning * into v_target;
  return jsonb_build_object(
    'id', v_target.id, 'invite_code', v_target.invite_code,
    'status', v_target.status, 'revoked_at', v_target.revoked_at,
    'cancelled_at', v_target.cancelled_at,
    'cancellation_reason', v_target.cancellation_reason
  );
end;
$function$;

-- ============================================================
-- PARTE H: endurecimento + contador admin_invites nos arquivos
-- ============================================================
-- A pre-validacao expoe se um e-mail e de cliente: somente o servidor
-- (service_role) pode consulta-la. Clientes autenticados nao acessam.
revoke all on function public.admin_check_team_invite_email(text) from public, anon, authenticated;
grant execute on function public.admin_check_team_invite_email(text) to service_role;

create or replace function public.list_system_archives(
  p_category text default 'all'::text,
  p_search text default null::text,
  p_date_from date default null::date,
  p_date_to date default null::date,
  p_limit integer default 50,
  p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text := public.current_profile_role();
  v_is_staff boolean := v_role in ('owner', 'admin');
  v_category text := lower(btrim(coalesce(p_category, 'all')));
  v_search text := nullif(btrim(coalesce(p_search, '')), '');
  v_limit integer := greatest(1, least(coalesce(p_limit, 50), 200));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_items jsonb := '[]'::jsonb;
  v_total integer := 0;
  v_completed integer := 0;
  v_cancelled integer := 0;
  v_deleted integer := 0;
  v_client_deleted integer := 0;
  v_admin_invites integer := 0;
begin
  if v_category in ('completed', 'appointment_completed') then
    v_category := 'appointment_completed';
  elsif v_category in ('cancelled', 'appointment_cancelled') then
    v_category := 'appointment_cancelled';
  elsif v_category in ('deleted', 'appointment_deleted') then
    v_category := 'appointment_deleted';
  elsif v_category in ('client_deleted', 'client_account_deleted') then
    v_category := 'client_account_deleted';
  elsif v_category in ('payment', 'payment_record') then
    v_category := 'payment_record';
  elsif v_category in ('system', 'system_record') then
    v_category := 'system_record';
  end if;

  if v_actor is null or v_role is null then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'items', '[]'::jsonb,
      'total', 0,
      'counters', jsonb_build_object(
        'completed', 0, 'cancelled', 0, 'deleted', 0,
        'client_deleted', 0, 'admin_invites', 0, 'total', 0
      )
    );
  end if;

  if v_is_staff then
    select count(*) into v_total
    from public.system_archives ar
    where (v_category = 'all' or ar.archive_category = v_category)
      and (
        v_search is null
        or ar.title ilike '%' || v_search || '%'
        or coalesce(ar.subtitle, '') ilike '%' || v_search || '%'
        or ar.client_display_label ilike '%' || v_search || '%'
        or ar.payload::text ilike '%' || v_search || '%'
      )
      and (
        p_date_from is null
        or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Porto_Velho')::date >= p_date_from
      )
      and (
        p_date_to is null
        or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Porto_Velho')::date <= p_date_to
      );

    select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
    into v_items
    from (
      select
        ar.id, ar.archive_category, ar.source_table, ar.source_record_id,
        ar.owner_user_id, ar.client_display_label, ar.is_anonymized,
        ar.title, ar.subtitle, ar.original_status, ar.archive_reason,
        ar.amount_snapshot, ar.reference_date, ar.payload, ar.archived_by,
        ar.archived_at
      from public.system_archives ar
      where (v_category = 'all' or ar.archive_category = v_category)
        and (
          v_search is null
          or ar.title ilike '%' || v_search || '%'
          or coalesce(ar.subtitle, '') ilike '%' || v_search || '%'
          or ar.client_display_label ilike '%' || v_search || '%'
          or ar.payload::text ilike '%' || v_search || '%'
        )
        and (
          p_date_from is null
          or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Porto_Velho')::date >= p_date_from
        )
        and (
          p_date_to is null
          or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Porto_Velho')::date <= p_date_to
        )
      order by ar.archived_at desc
      limit v_limit
      offset v_offset
    ) x;

    select
      count(*) filter (where ar.archive_category = 'appointment_completed'),
      count(*) filter (where ar.archive_category = 'appointment_cancelled'),
      count(*) filter (where ar.archive_category = 'appointment_deleted'),
      count(*) filter (where ar.archive_category = 'client_account_deleted'),
      count(*) filter (where ar.archive_category = 'admin_invites')
    into v_completed, v_cancelled, v_deleted, v_client_deleted, v_admin_invites
    from public.system_archives ar
    where (
      v_search is null
      or ar.title ilike '%' || v_search || '%'
      or coalesce(ar.subtitle, '') ilike '%' || v_search || '%'
      or ar.client_display_label ilike '%' || v_search || '%'
      or ar.payload::text ilike '%' || v_search || '%'
    )
      and (
        p_date_from is null
        or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Porto_Velho')::date >= p_date_from
      )
      and (
        p_date_to is null
        or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Porto_Velho')::date <= p_date_to
      );

    return jsonb_build_object(
      'ok', true,
      'role', v_role,
      'scope', 'staff',
      'category', v_category,
      'items', v_items,
      'total', v_total,
      'counters', jsonb_build_object(
        'completed', v_completed,
        'cancelled', v_cancelled,
        'deleted', v_deleted,
        'client_deleted', v_client_deleted,
        'admin_invites', v_admin_invites,
        'total', v_completed + v_cancelled + v_deleted + v_client_deleted + v_admin_invites
      )
    );
  end if;

  select count(*) into v_total
  from public.system_archives ar
  where ar.owner_user_id = v_actor
    and ar.is_anonymized = false
    and ar.archive_category in ('appointment_completed', 'appointment_cancelled')
    and (v_category = 'all' or ar.archive_category = v_category)
    and (
      v_search is null
      or ar.title ilike '%' || v_search || '%'
      or coalesce(ar.subtitle, '') ilike '%' || v_search || '%'
    )
    and (
      p_date_from is null
      or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Porto_Velho')::date >= p_date_from
    )
    and (
      p_date_to is null
      or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Porto_Velho')::date <= p_date_to
    );

  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb)
  into v_items
  from (
    select
      ar.id, ar.archive_category, ar.source_table, ar.source_record_id,
      ar.client_display_label, ar.title, ar.subtitle, ar.original_status,
      ar.archive_reason, ar.amount_snapshot, ar.reference_date, ar.payload,
      ar.archived_at
    from public.system_archives ar
    where ar.owner_user_id = v_actor
      and ar.is_anonymized = false
      and ar.archive_category in ('appointment_completed', 'appointment_cancelled')
      and (v_category = 'all' or ar.archive_category = v_category)
      and (
        v_search is null
        or ar.title ilike '%' || v_search || '%'
        or coalesce(ar.subtitle, '') ilike '%' || v_search || '%'
      )
      and (
        p_date_from is null
        or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Porto_Velho')::date >= p_date_from
      )
      and (
        p_date_to is null
        or (coalesce(ar.reference_date, ar.archived_at) at time zone 'America/Porto_Velho')::date <= p_date_to
      )
    order by ar.archived_at desc
    limit v_limit
    offset v_offset
  ) x;

  return jsonb_build_object(
    'ok', true,
    'role', v_role,
    'scope', 'client',
    'category', v_category,
    'items', v_items,
    'total', v_total,
    'counters', jsonb_build_object(
      'completed', 0, 'cancelled', 0, 'deleted', 0,
      'client_deleted', 0, 'admin_invites', 0, 'total', v_total
    )
  );
end;
$function$;
