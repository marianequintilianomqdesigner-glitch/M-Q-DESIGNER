-- ============================================================================
-- M-Q DESIGNER — Arquivamento SOMENTE apos conclusao ou cancelamento explicito
-- Data: 2026-12-22
-- Objetivo: nenhum agendamento nao finalizado (confirmed, suspended,
-- in_progress, rescheduled, missed_deadline, no_show, pending etc.) pode ser
-- arquivado apenas porque a data/horario passou. Nao finalizado permanece em
-- Gestao de Agendamentos na posicao cronologica do horario marcado.
-- Apenas completed e cancelamentos explicitos sao arquivaveis.
-- 100% idempotente. Preserva assinaturas existentes.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1) Helper canonico de finalizacao para arquivo
-- ----------------------------------------------------------------------------
create or replace function public.is_appointment_finalized_for_archive(p_status text)
returns boolean
language sql
stable
as $$
  select coalesce(
    lower(btrim(coalesce(p_status, ''))) in (
      'completed',
      'cancelled_in_time',
      'cancelled_by_admin',
      'cancelled_after_suspension',
      'cancelled',
      'cancelled_by_client',
      'canceled',
      'canceled_by_client',
      'canceled_by_admin'
    ),
    false
  );
$$;

comment on function public.is_appointment_finalized_for_archive(text) is
  'True somente para completed e cancelamentos explicitos. Nunca true para confirmed, suspended, pending, overdue, reschedule_requested, archived, expired, rescheduled, missed_deadline ou no_show.';

-- ----------------------------------------------------------------------------
-- 2) Blindagem: impede archived_at prematuro em qualquer INSERT/UPDATE
--    - Finalizado (completed/cancelado explicito): garante archived_at preenchido.
--    - Nao finalizado e nao excluido manualmente: forca archived_at NULL.
--    - Exclusao manual (deleted_at) ou historico apagado: nao interfere.
-- ----------------------------------------------------------------------------
create or replace function public.trg_prevent_premature_appointment_archive()
returns trigger
language plpgsql
as $$
begin
  if public.is_appointment_finalized_for_archive(new.status) then
    if new.archived_at is null then
      new.archived_at := now();
    end if;
  elsif new.deleted_at is null and new.history_deleted_at is null then
    new.archived_at := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_prevent_premature_appointment_archive on public.appointments;

create trigger trg_prevent_premature_appointment_archive
before insert or update of status, archived_at, deleted_at, history_deleted_at
on public.appointments
for each row
execute function public.trg_prevent_premature_appointment_archive();

-- ----------------------------------------------------------------------------
-- 3) Trigger de arquivamento automatico: remove rescheduled/missed/no_show da
--    categoria appointment_cancelled. Somente cancelamentos explicitos geram
--    copia em system_archives e archived_at.
--    (Patch cirurgico sobre a definicao viva, com assert. Idempotente.)
-- ----------------------------------------------------------------------------
do $$
declare
  v_def text;
  v_old text := $frag$    elsif new.status in (
      'cancelled_in_time',
      'cancelled_by_admin',
      'cancelled_after_suspension',
      'no_show',
      'missed_deadline',
      'rescheduled'
    ) and old.status is distinct from new.status then$frag$;
  v_new text := $frag$    elsif public.is_appointment_finalized_for_archive(new.status)
      and new.status is distinct from 'completed'
      and old.status is distinct from new.status then$frag$;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'trg_auto_archive_appointment';

  if v_def is null then
    raise exception 'trg_auto_archive_appointment nao encontrada';
  end if;

  if position(v_old in v_def) > 0 then
    v_def := replace(v_def, v_old, v_new);
    execute v_def;
  elsif position(v_new in v_def) = 0 then
    raise exception 'Fragmento esperado nao encontrado em trg_auto_archive_appointment';
  end if;
end $$;

-- ----------------------------------------------------------------------------
-- 4) admin_list_archived_appointments (assinatura preservada):
--    Arquivos somente com finalizados (helper) ou excluidos manualmente
--    (deleted_at). Filtros missed/rescheduled nao retornam mais registros
--    nao finalizados (parametro aceito, resultado vazio).
-- ----------------------------------------------------------------------------
do $$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'admin_list_archived_appointments';

  if v_def is null then
    raise exception 'admin_list_archived_appointments nao encontrada';
  end if;

  -- 4.1 WHERE principal
  v_old := $frag$or a.status in ('completed','cancelled_in_time','cancelled_by_admin','cancelled_after_suspension','missed_deadline','rescheduled','no_show')$frag$;
  v_new := $frag$or public.is_appointment_finalized_for_archive(a.status)$frag$;
  if position(v_old in v_def) > 0 then
    v_def := replace(v_def, v_old, v_new);
  elsif position(v_new in v_def) = 0 then
    raise exception 'Fragmento 4.1 nao encontrado em admin_list_archived_appointments';
  end if;

  -- 4.2 Contadores e filtro cancelled (todas as ocorrencias)
  v_old := $frag$a.status in ('cancelled_in_time','cancelled_by_admin','cancelled_after_suspension')$frag$;
  v_new := $frag$public.is_appointment_finalized_for_archive(a.status) and a.status is distinct from 'completed'$frag$;
  if position(v_old in v_def) > 0 then
    v_def := replace(v_def, v_old, v_new);
  elsif position(v_new in v_def) = 0 then
    raise exception 'Fragmento 4.2 nao encontrado em admin_list_archived_appointments';
  end if;

  -- 4.3 Filtro missed: missed_deadline/no_show nao sao finalizados para arquivo
  v_old := $frag$or (v_filter = 'missed' and a.status in ('missed_deadline','no_show'))$frag$;
  v_new := $frag$or (v_filter = 'missed' and false)$frag$;
  if position(v_old in v_def) > 0 then
    v_def := replace(v_def, v_old, v_new);
  elsif position(v_new in v_def) = 0 then
    raise exception 'Fragmento 4.3 nao encontrado em admin_list_archived_appointments';
  end if;

  -- 4.4 Filtro rescheduled: reagendado aguarda decisao, nunca arquivo
  v_old := $frag$or (v_filter = 'rescheduled' and a.status = 'rescheduled')$frag$;
  v_new := $frag$or (v_filter = 'rescheduled' and false)$frag$;
  if position(v_old in v_def) > 0 then
    v_def := replace(v_def, v_old, v_new);
  elsif position(v_new in v_def) = 0 then
    raise exception 'Fragmento 4.4 nao encontrado em admin_list_archived_appointments';
  end if;

  execute v_def;
end $$;

-- ----------------------------------------------------------------------------
-- 5) admin_get_agenda_grid (assinatura preservada):
--    - Lista do dia: TODOS os nao finalizados e nao excluidos (inclui passados,
--      rescheduled, missed_deadline, no_show), ordenados por horario.
--    - Janelas livres/ocupacao: mesma regra de nao finalizados ocupando slot.
--    - Contagem de arquivados do dia: somente finalizados ou excluidos.
-- ----------------------------------------------------------------------------
do $$
declare
  v_def text;
  v_old text;
  v_new text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'admin_get_agenda_grid';

  if v_def is null then
    raise exception 'admin_get_agenda_grid nao encontrada';
  end if;

  -- 5.1 Mapa de contagem de arquivados por dia
  v_old := $frag$and (a.deleted_at is not null or a.status in ('completed','cancelled_in_time','cancelled_by_admin','cancelled_after_suspension','missed_deadline','rescheduled','no_show'))$frag$;
  v_new := $frag$and (a.deleted_at is not null or public.is_appointment_finalized_for_archive(a.status))$frag$;
  if position(v_old in v_def) > 0 then
    v_def := replace(v_def, v_old, v_new);
  elsif position(v_new in v_def) = 0 then
    raise exception 'Fragmento 5.1 nao encontrado em admin_get_agenda_grid';
  end if;

  -- 5.2 Lista operacional do dia e ocupacao das janelas (todas as ocorrencias)
  v_old := $frag$a.status in ('confirmed','suspended','in_progress')$frag$;
  v_new := $frag$not public.is_appointment_finalized_for_archive(a.status)$frag$;
  if position(v_old in v_def) > 0 then
    v_def := replace(v_def, v_old, v_new);
  elsif position(v_new in v_def) = 0 then
    raise exception 'Fragmento 5.2 nao encontrado em admin_get_agenda_grid';
  end if;

  execute v_def;
end $$;

-- ----------------------------------------------------------------------------
-- 6) Lista rapida de ativos para Gestao (contrato aditivo, zero quebra)
--    Retorna todos os nao finalizados e nao excluidos, incluindo passados,
--    com cliente/servico/valor, is_past_due no fuso do estudio e
--    has_open_pendency. Ordenado por data e horario marcados.
-- ----------------------------------------------------------------------------
create or replace function public.admin_list_active_appointments_fast()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_tz text;
  v_items jsonb;
  v_total integer := 0;
begin
  if not (public.is_admin_or_owner() or public.admin_has_permission('appointments')) then
    raise exception using errcode = '42501',
      message = 'FORBIDDEN: apenas owner ou admin com permissao de agendamentos podem listar os ativos.';
  end if;

  select coalesce(nullif(btrim(bs.studio_timezone), ''), 'America/Porto_Velho')
    into v_tz
    from public.business_settings bs
   limit 1;
  v_tz := coalesce(nullif(btrim(coalesce(v_tz, '')), ''), 'America/Porto_Velho');

  select coalesce(jsonb_agg(to_jsonb(x) order by x.appointment_date, x.start_time), '[]'::jsonb),
         count(*)
    into v_items, v_total
    from (
      select
        a.id,
        a.booking_code,
        a.status,
        a.attendance_status,
        a.attendance_confirmed_at,
        a.period,
        a.appointment_date,
        to_char(a.start_time, 'HH24:MI') as start_time,
        to_char(a.end_time, 'HH24:MI') as end_time,
        a.duration_minutes,
        coalesce(a.price_snapshot, a.price) as price,
        a.payment_status,
        case when a.client_id is not null then 'registered'
             when a.pre_registered_client_id is not null then 'pre_registered'
             else 'unknown' end as client_type,
        a.client_id,
        a.pre_registered_client_id,
        coalesce(nullif(btrim(p.full_name), ''), nullif(btrim(pc.first_name), ''), 'Cliente') as client_name,
        coalesce(nullif(btrim(p.phone), ''), nullif(btrim(pc.phone), '')) as client_phone,
        nullif(lower(btrim(coalesce(p.email, ''))), '') as client_email,
        a.service_id,
        coalesce(nullif(btrim(a.service_snapshot_name), ''), nullif(btrim(a.service_name), ''), nullif(btrim(s.name), ''), 'Atendimento') as service_name,
        coalesce(
          ((a.appointment_date + a.start_time) at time zone v_tz) < now(),
          false
        ) as is_past_due,
        coalesce(a.appointment_date < (now() at time zone v_tz)::date, false) as is_past_date,
        exists (
          select 1
            from public.admin_pendencies pd
           where pd.appointment_id = a.id
             and pd.resolved_at is null
             and coalesce(lower(pd.status), 'open') not in ('resolved', 'cancelled', 'canceled', 'archived', 'done', 'completed')
        ) as has_open_pendency
      from public.appointments a
      left join public.profiles p on p.id = a.client_id
      left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
      left join public.services s on s.id = a.service_id
     where a.deleted_at is null
       and a.history_deleted_at is null
       and not public.is_appointment_finalized_for_archive(a.status)
    ) x;

  return jsonb_build_object(
    'ok', true,
    'timezone', v_tz,
    'total', v_total,
    'items', v_items
  );
end;
$$;

comment on function public.admin_list_active_appointments_fast() is
  'Gestao de Agendamentos: todos os nao finalizados (completed/cancelado explicito fora), incluindo passados aguardando decisao. Inclui is_past_due no fuso do estudio e has_open_pendency.';

-- ----------------------------------------------------------------------------
-- 7) Restauracao cirurgica idempotente dos arquivados indevidamente
--    - Zera archived_at de nao finalizados (nunca concluidos/cancelados,
--      nunca excluidos manualmente, nunca historico apagado).
--    - Se algum status tiver sido auto-mudado para archived/expired, volta
--      para confirmed (defensivo; hoje nao ocorre pelo CHECK).
--    - Remove copias prematuras em system_archives somente quando o
--      appointment restaurado/ativo existir e nao for finalizado.
--    - Marca archived_at em finalizados legitimos que estejam sem a marca.
--    - Registra resumo em audit_logs.
-- ----------------------------------------------------------------------------
do $$
declare
  v_restored integer := 0;
  v_copies_removed integer := 0;
  v_finalized_marked integer := 0;
  v_restored_ids jsonb := '[]'::jsonb;
begin
  with upd as (
    update public.appointments a
       set archived_at = null,
           status = case
             when lower(a.status) in ('archived', 'expired') then 'confirmed'
             else a.status
           end
     where a.archived_at is not null
       and a.deleted_at is null
       and a.history_deleted_at is null
       and not public.is_appointment_finalized_for_archive(a.status)
    returning a.id
  )
  select count(*), coalesce(jsonb_agg(id), '[]'::jsonb)
    into v_restored, v_restored_ids
    from upd;

  with del as (
    delete from public.system_archives sa
     where sa.source_table = 'appointments'
       and exists (
         select 1
           from public.appointments a
          where a.id = sa.source_record_id
            and a.deleted_at is null
            and a.history_deleted_at is null
            and not public.is_appointment_finalized_for_archive(a.status)
       )
    returning sa.id
  )
  select count(*) into v_copies_removed from del;

  with upd2 as (
    update public.appointments a
       set archived_at = coalesce(a.completed_at, a.cancelled_at, now())
     where a.archived_at is null
       and a.deleted_at is null
       and public.is_appointment_finalized_for_archive(a.status)
    returning a.id
  )
  select count(*) into v_finalized_marked from upd2;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    null,
    'restore_premature_appointment_archives',
    'appointments',
    jsonb_build_object(
      'restored_appointments', v_restored,
      'removed_premature_archive_copies', v_copies_removed,
      'finalized_marked_archived_at', v_finalized_marked,
      'restored_ids', v_restored_ids,
      'rule', 'Somente completed e cancelamentos explicitos sao finalizados para arquivo. Nao finalizado permanece em Gestao mesmo com data passada.'
    )
  );
end $$;

-- ----------------------------------------------------------------------------
-- 8) Grants exatos
-- ----------------------------------------------------------------------------
revoke all on function public.is_appointment_finalized_for_archive(text) from public;
grant execute on function public.is_appointment_finalized_for_archive(text) to authenticated, service_role;

revoke all on function public.admin_list_active_appointments_fast() from public;
grant execute on function public.admin_list_active_appointments_fast() to authenticated, service_role;

grant execute on function public.admin_list_archived_appointments(text, text, integer) to authenticated, service_role;
grant execute on function public.admin_get_agenda_grid(date, date) to authenticated, service_role;

notify pgrst, 'reload schema';

-- ----------------------------------------------------------------------------
-- 9) Verificacao final (somente leitura)
-- ----------------------------------------------------------------------------
select
  (select count(*) from public.appointments a
    where a.archived_at is not null
      and a.deleted_at is null
      and a.history_deleted_at is null
      and not public.is_appointment_finalized_for_archive(a.status)) as premature_archived_remaining,
  (select count(*) from public.system_archives sa
    join public.appointments a on a.id = sa.source_record_id
   where sa.source_table = 'appointments'
     and a.deleted_at is null
     and a.history_deleted_at is null
     and not public.is_appointment_finalized_for_archive(a.status)) as premature_archive_copies_remaining,
  (select count(*) from public.appointments a
    where a.deleted_at is null
      and a.history_deleted_at is null
      and not public.is_appointment_finalized_for_archive(a.status)) as active_appointments_total;
