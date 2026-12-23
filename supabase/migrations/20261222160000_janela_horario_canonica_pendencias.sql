-- ============================================================================
-- 20261222160000_janela_horario_canonica_pendencias.sql
-- Janela de horario canonica das pendencias (Admin e Cliente):
--   inicio = horario marcado real do agendamento
--   termino = end_time valido (> inicio) ou inicio + duracao real do servico
--   SEMPRE com UMA unica conversao para o fuso oficial do estudio.
-- Corrige o "das 15:00 as 10:00": o sync nao retornava end_time e o frontend
-- caia no fallback fixo '10:00'. Idempotente; nao remove nada do que esta pronto.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Secao 1) Funcao canonica unica get_appointment_time_window
-- ----------------------------------------------------------------------------
do $do$
declare r record;
begin
  for r in
    select p.oid
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname = 'get_appointment_time_window'
       and p.proargtypes::text <> '1082 25 25 23 25 25'
  loop
    execute 'drop function ' || r.oid::regprocedure::text;
  end loop;
end $do$;

create or replace function public.get_appointment_time_window(
  p_appointment_date date,
  p_start_time text,
  p_end_time text,
  p_duration_minutes integer,
  p_period text,
  p_timezone text default 'America/Porto_Velho'
)
returns jsonb
language plpgsql
immutable
as $function$
declare
  v_tz text := coalesce(nullif(btrim(p_timezone), ''), 'America/Porto_Velho');
  v_start_clean text;
  v_end_clean text;
  v_duration integer := greatest(15, coalesce(nullif(p_duration_minutes, 0), 60));
  v_start_time time;
  v_end_time time;
  v_start_local timestamp;
  v_end_local timestamp;
  v_start_utc timestamptz;
  v_end_utc timestamptz;
begin
  v_start_clean := substring(coalesce(p_start_time, '') from '([0-2]?[0-9]:[0-5][0-9])');
  if v_start_clean is not null and v_start_clean ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$' then
    v_start_time := v_start_clean::time;
  else
    -- Fallback SOMENTE se o agendamento legado nao tiver horario marcado
    v_start_time := case lower(btrim(coalesce(p_period, '')))
      when 'manha' then time '09:00'
      when 'morning' then time '09:00'
      when 'tarde' then time '14:00'
      when 'afternoon' then time '14:00'
      when 'noite' then time '19:00'
      when 'evening' then time '19:00'
      else time '09:00'
    end;
  end if;

  v_start_local := (p_appointment_date + v_start_time);

  -- Termino explicito SOMENTE se valido e estritamente maior que o inicio
  v_end_clean := substring(coalesce(p_end_time, '') from '([0-2]?[0-9]:[0-5][0-9])');
  if v_end_clean is not null and v_end_clean ~ '^([01]?[0-9]|2[0-3]):[0-5][0-9]$' then
    v_end_time := v_end_clean::time;
    if v_end_time > v_start_time then
      v_end_local := (p_appointment_date + v_end_time);
    else
      -- PROTECAO ABSOLUTA CONTRA HORARIO INVERTIDO (ex.: 15:00 as 10:00):
      -- ignora end_time corrompido/menor e calcula inicio + duracao real
      v_end_local := v_start_local + make_interval(mins => v_duration);
    end if;
  else
    v_end_local := v_start_local + make_interval(mins => v_duration);
  end if;

  if v_end_local <= v_start_local then
    v_end_local := v_start_local + make_interval(mins => v_duration);
  end if;

  -- UMA unica conversao de horario local do estudio para UTC oficial
  v_start_utc := v_start_local at time zone v_tz;
  v_end_utc := v_end_local at time zone v_tz;

  return jsonb_build_object(
    'start_time', to_char(v_start_local, 'HH24:MI'),
    'end_time', to_char(v_end_local, 'HH24:MI'),
    'time_range_label', 'das ' || to_char(v_start_local, 'HH24:MI') || ' as ' || to_char(v_end_local, 'HH24:MI'),
    'start_at_utc', v_start_utc,
    'end_at_utc', v_end_utc,
    'duration_minutes', greatest(15, round(extract(epoch from (v_end_local - v_start_local)) / 60.0)::integer),
    'timezone', v_tz
  );
end;
$function$;

revoke all on function public.get_appointment_time_window(date, text, text, integer, text, text) from public;
grant execute on function public.get_appointment_time_window(date, text, text, integer, text, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Secao 2) Delegacao: get_appointment_end_timestamp_local (existente, mesma
-- assinatura) e compute_appointment_end_at_utc (criada, delegando direto)
-- ----------------------------------------------------------------------------
create or replace function public.get_appointment_end_timestamp_local(
  p_appointment_date date,
  p_start_time time without time zone,
  p_end_time time without time zone,
  p_duration_minutes integer,
  p_timezone text default 'America/Porto_Velho'::text
)
returns timestamp with time zone
language plpgsql
stable
as $function$
begin
  if p_appointment_date is null then
    return null;
  end if;
  return (public.get_appointment_time_window(
    p_appointment_date,
    p_start_time::text,
    p_end_time::text,
    p_duration_minutes,
    null,
    coalesce(nullif(btrim(coalesce(p_timezone, '')), ''), 'America/Porto_Velho')
  )->>'end_at_utc')::timestamptz;
end;
$function$;

create or replace function public.compute_appointment_end_at_utc(
  p_appointment_date date,
  p_start_time time without time zone,
  p_end_time time without time zone,
  p_duration_minutes integer,
  p_timezone text default 'America/Porto_Velho'::text
)
returns timestamp with time zone
language plpgsql
stable
as $function$
begin
  if p_appointment_date is null then
    return null;
  end if;
  return (public.get_appointment_time_window(
    p_appointment_date,
    p_start_time::text,
    p_end_time::text,
    p_duration_minutes,
    null,
    coalesce(nullif(btrim(coalesce(p_timezone, '')), ''), 'America/Porto_Velho')
  )->>'end_at_utc')::timestamptz;
end;
$function$;

revoke all on function public.get_appointment_end_timestamp_local(date, time, time, integer, text) from public;
grant execute on function public.get_appointment_end_timestamp_local(date, time, time, integer, text) to authenticated, service_role;
revoke all on function public.compute_appointment_end_at_utc(date, time, time, integer, text) from public;
grant execute on function public.compute_appointment_end_at_utc(date, time, time, integer, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- Secao 3) Patch cirurgico em sync_and_list_admin_pendencies (mesma assinatura):
-- termino canonico em suspensao/listas/bot, faixa real nas descricoes e
-- end_time + time_range_label + service_end_at + duration nos itens.
-- Ancora ausente -> NOTICE e funcao viva preservada.
-- ----------------------------------------------------------------------------
do $do$
declare
  v_def text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'sync_and_list_admin_pendencies';

  if v_def is null then
    raise notice 'mq160000: sync_and_list_admin_pendencies nao encontrada; patch ignorado.';
  elsif position('get_appointment_time_window' in v_def) > 0
     and position('time_range_label' in v_def) > 0 then
    null; -- ja aplicado
  else
    -- R1/R2) Termino canonico em todas as comparacoes de suspensao e prazo
    v_def := replace(v_def,
      '(a.appointment_date + a.end_time) at time zone v_tz',
      '(public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>''end_at_utc'')::timestamptz');
    v_def := replace(v_def,
      '(a.appointment_date+a.end_time) at time zone v_tz',
      '(public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>''end_at_utc'')::timestamptz');

    -- R4) Corpo do aviso a cliente com a faixa canonica
    v_def := replace(v_def,
      $frag$ || ' as ' || to_char(a.start_time, 'HH24:MI') || ' ate ' || to_char(a.end_time, 'HH24:MI')$frag$,
      $frag$ || ' ' || (public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>'time_range_label')$frag$);

    -- R3) Descricoes de pendencia com a faixa canonica (inicio + termino reais)
    v_def := replace(v_def,
      $frag$||' as '||to_char(a.start_time,'HH24:MI')$frag$,
      $frag$||' '||(public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>'time_range_label')$frag$);

    -- R5) Payload do Robô com horarios canonicos
    v_def := replace(v_def,
      $frag$'appointment_date', a.appointment_date, 'start_time', a.start_time, 'end_time', a.end_time, 'deadline_hours', v_hours$frag$,
      $frag$'appointment_date', a.appointment_date, 'start_time', (public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>'start_time'), 'end_time', (public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>'end_time'), 'time_range_label', (public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>'time_range_label'), 'service_end_at', (public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>'end_at_utc'), 'deadline_hours', v_hours$frag$);

    -- R6) Metadata da pendencia espelho com a janela canonica
    v_def := replace(v_def,
      $frag$jsonb_build_object('booking_code',a.booking_code,'start_time',a.start_time,'end_time',a.end_time)$frag$,
      $frag$jsonb_build_object('booking_code',a.booking_code,'start_time',(public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>'start_time'),'end_time',(public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>'end_time'),'time_range_label',(public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>'time_range_label'),'service_end_at',(public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>'end_at_utc'))$frag$);

    -- R7a) Subconsulta dos itens: expoe end_time/period/duration reais
    v_def := replace(v_def,
      'a.booking_code,a.appointment_date,a.start_time,a.attendance_status,',
      'a.booking_code,a.appointment_date,a.start_time,a.end_time,a.period,coalesce(a.duration_minutes,s.duration_minutes,60) as duration_minutes,a.attendance_status,');

    -- R7b) Objeto do item: start/end/label/service_end_at/duration canonicos
    v_def := replace(v_def,
      $frag$'appointment_date',x.appointment_date,'start_time',x.start_time,$frag$,
      $frag$'appointment_date',x.appointment_date,'start_time',(public.get_appointment_time_window(x.appointment_date, x.start_time::text, x.end_time::text, x.duration_minutes, x.period, v_tz)->>'start_time'),'end_time',(public.get_appointment_time_window(x.appointment_date, x.start_time::text, x.end_time::text, x.duration_minutes, x.period, v_tz)->>'end_time'),'time_range_label',(public.get_appointment_time_window(x.appointment_date, x.start_time::text, x.end_time::text, x.duration_minutes, x.period, v_tz)->>'time_range_label'),'service_end_at',(public.get_appointment_time_window(x.appointment_date, x.start_time::text, x.end_time::text, x.duration_minutes, x.period, v_tz)->>'end_at_utc'),'duration_minutes',x.duration_minutes,'period',x.period,$frag$);

    if position('time_range_label' in v_def) = 0 then
      raise notice 'mq160000: ancoras do sync nao localizadas; funcao viva preservada.';
    else
      begin
        execute v_def;
      exception when others then
        raise notice 'mq160000: patch do sync nao aplicado (%). Funcao viva preservada.', sqlerrm;
      end;
    end if;
  end if;
end $do$;

-- ----------------------------------------------------------------------------
-- Secao 4) Patch cirurgico em client_list_pendencies_fast (mesma assinatura,
-- ZERO dados financeiros): janela canonica, time_range_label/duration nos
-- itens e status_message com a faixa real do atendimento.
-- ----------------------------------------------------------------------------
do $do$
declare
  v_def text;
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'client_list_pendencies_fast';

  if v_def is null then
    raise notice 'mq160000: client_list_pendencies_fast nao encontrada; patch ignorado.';
  elsif position('time_range_label' in v_def) > 0 then
    null; -- ja aplicado
  else
    -- Termino canonico em sincronizacao, prazo e aviso ao cliente
    v_def := replace(v_def,
      '(a.appointment_date + a.end_time) at time zone v_tz',
      '(public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>''end_at_utc'')::timestamptz');

    -- Inicio/fim/label/duration canonicos na base dos itens
    v_def := replace(v_def,
      $frag$        to_char(a.start_time, 'HH24:MI') as start_time,
        to_char(a.end_time, 'HH24:MI') as end_time,$frag$,
      $frag$        (public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>'start_time') as start_time,
        (public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>'end_time') as end_time,
        (public.get_appointment_time_window(a.appointment_date, a.start_time::text, a.end_time::text, coalesce(a.duration_minutes, 60), a.period, v_tz)->>'time_range_label') as time_range_label,
        coalesce(a.duration_minutes, 60) as duration_minutes,$frag$);

    -- Expor label/duration na camada externa dos itens
    v_def := replace(v_def,
      $frag$      base.service_end_at,
      base.deadline_hours,$frag$,
      $frag$      base.service_end_at,
      base.time_range_label,
      base.duration_minutes,
      base.deadline_hours,$frag$);

    -- Mensagens de status com a faixa real do atendimento (sem dados financeiros)
    v_def := replace(v_def,
      $frag$then 'Prazo de ' || base.deadline_hours || ' hora(s) encerrado. Exclua esta pendencia e solicite um novo agendamento.'$frag$,
      $frag$then 'O prazo de ' || base.deadline_hours || ' hora(s) apos o atendimento ' || base.time_range_label || ' foi encerrado. Exclua esta pendencia e solicite um novo agendamento.'$frag$);
    v_def := replace(v_def,
      $frag$else 'Agendamento suspenso apos o horario marcado. Voce pode reagendar ou cancelar dentro do prazo de ' || base.deadline_hours || ' hora(s).' end as status_message,$frag$,
      $frag$else 'Seu atendimento ' || base.time_range_label || ' encerrou e ficou suspenso. Voce pode reagendar ou cancelar dentro do prazo de ' || base.deadline_hours || ' hora(s) configurado pelo estudio.' end as status_message,$frag$);

    if position('base.time_range_label' in v_def) = 0 then
      raise notice 'mq160000: ancoras do client_list nao localizadas; funcao viva preservada.';
    else
      begin
        execute v_def;
      exception when others then
        raise notice 'mq160000: patch do client_list nao aplicado (%). Funcao viva preservada.', sqlerrm;
      end;
    end if;
  end if;
end $do$;

-- ----------------------------------------------------------------------------
-- Secao 5) get_appointment_policy_evaluation passa a usar a janela canonica
-- no calculo do termino (mesma assinatura e mesmos campos retornados).
-- ----------------------------------------------------------------------------
do $do$
declare
  v_def text;
  v_old text := '  v_end_ts := public.get_appointment_end_timestamp_local(' || chr(10)
             || '    v_appt_date, v_appt.start_time, v_appt.end_time, v_appt.duration_minutes, v_tz);';
begin
  select pg_get_functiondef(p.oid) into v_def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname = 'get_appointment_policy_evaluation';

  if v_def is null then
    raise notice 'mq160000: get_appointment_policy_evaluation nao encontrada; patch ignorado.';
  elsif position('get_appointment_time_window' in v_def) > 0 then
    null; -- ja aplicado
  elsif position(v_old in v_def) = 0 then
    raise notice 'mq160000: ancora do calculo de termino nao localizada; funcao viva preservada.';
  else
    v_def := replace(v_def, v_old,
      '  v_end_ts := (public.get_appointment_time_window(v_appt_date, v_appt.start_time::text, v_appt.end_time::text, coalesce(v_appt.duration_minutes, 60), v_appt.period, v_tz)->>''end_at_utc'')::timestamptz;');
    begin
      execute v_def;
    exception when others then
      raise notice 'mq160000: patch da avaliacao nao aplicado (%). Funcao viva preservada.', sqlerrm;
    end;
  end if;
end $do$;

-- ----------------------------------------------------------------------------
-- Secao 6) Correcao retroativa dos registros afetados (idempotente):
-- A) end_time invertido salvo no agendamento;
-- B) suspensao impossivel (suspended_at ANTES do inicio) com termino vencido;
-- C) suspensao impossivel com termino futuro: volta a confirmed e baixa a
--    pendencia prematura;
-- D) pendencias abertas: metadata canonica e descricao com a faixa real.
-- Suspensoes legitimas do fluxo de atraso (sync_overdue) nao sao tocadas.
-- ----------------------------------------------------------------------------
do $do$
declare
  v_tz text;
begin
  select coalesce(nullif(btrim(bs.studio_timezone), ''), 'America/Porto_Velho')
    into v_tz
    from public.business_settings bs
   order by bs.updated_at desc
   limit 1;
  v_tz := coalesce(nullif(btrim(coalesce(v_tz, '')), ''), 'America/Porto_Velho');

  -- A) end_time <= start_time salvo no banco
  update public.appointments a
     set end_time = ((public.get_appointment_time_window(
             a.appointment_date, a.start_time::text, a.end_time::text,
             coalesce(a.duration_minutes, 60), a.period, v_tz)->>'end_time')::time),
         updated_at = now()
   where a.deleted_at is null
     and a.end_time is not null
     and a.start_time is not null
     and a.end_time <= a.start_time;

  -- B) suspended_at antes do inicio (bug) e termino real ja vencido
  update public.appointments a
     set suspended_at = ((public.get_appointment_time_window(
             a.appointment_date, a.start_time::text, a.end_time::text,
             coalesce(a.duration_minutes, 60), a.period, v_tz)->>'end_at_utc')::timestamptz),
         updated_at = now()
   where a.status = 'suspended'
     and a.history_deleted_at is null
     and a.deleted_at is null
     and a.suspended_at is not null
     and a.suspended_at < ((a.appointment_date + a.start_time) at time zone v_tz)
     and ((public.get_appointment_time_window(
             a.appointment_date, a.start_time::text, a.end_time::text,
             coalesce(a.duration_minutes, 60), a.period, v_tz)->>'end_at_utc')::timestamptz) <= now();

  -- C) suspensao impossivel com termino real futuro: baixa pendencia prematura
  update public.admin_pendencies p
     set status = 'resolved',
         resolved_at = now(),
         resolved_by = auth.uid(),
         resolution_action = 'premature_suspension_reverted',
         updated_at = now()
   where p.status = 'open'
     and p.pendency_type = 'unresolved_past_appointment'
     and exists (
       select 1
         from public.appointments a
        where a.id = p.appointment_id
          and a.status = 'suspended'
          and a.suspended_at is not null
          and a.suspended_at < ((a.appointment_date + a.start_time) at time zone v_tz)
          and ((public.get_appointment_time_window(
                  a.appointment_date, a.start_time::text, a.end_time::text,
                  coalesce(a.duration_minutes, 60), a.period, v_tz)->>'end_at_utc')::timestamptz) > now()
     );

  update public.appointments a
     set status = 'confirmed',
         suspended_at = null,
         updated_at = now()
   where a.status = 'suspended'
     and a.history_deleted_at is null
     and a.deleted_at is null
     and a.suspended_at is not null
     and a.suspended_at < ((a.appointment_date + a.start_time) at time zone v_tz)
     and ((public.get_appointment_time_window(
             a.appointment_date, a.start_time::text, a.end_time::text,
             coalesce(a.duration_minutes, 60), a.period, v_tz)->>'end_at_utc')::timestamptz) > now();

  -- D) Pendencias abertas: janela canonica na metadata e faixa real na descricao
  update public.admin_pendencies p
     set metadata = coalesce(p.metadata, '{}'::jsonb) || jsonb_build_object(
           'start_time', w.tw->>'start_time',
           'end_time', w.tw->>'end_time',
           'time_range_label', w.tw->>'time_range_label',
           'service_end_at', w.tw->>'end_at_utc'
         ),
         description = case
           when p.pendency_type = 'unresolved_past_appointment' then
             coalesce(pr.full_name, pc.first_name, 'Cliente') || ' • '
             || coalesce(nullif(a.service_snapshot_name, ''), nullif(a.service_name, ''), 'Servico') || ' • '
             || to_char(a.appointment_date, 'DD/MM/YYYY') || ' ' || (w.tw->>'time_range_label')
           else p.description
         end,
         updated_at = now()
    from public.appointments a
    left join public.profiles pr on pr.id = a.client_id
    left join public.pre_registered_clients pc on pc.id = a.pre_registered_client_id
    cross join lateral (
      select public.get_appointment_time_window(
        a.appointment_date, a.start_time::text, a.end_time::text,
        coalesce(a.duration_minutes, 60), a.period, v_tz) as tw
    ) w
   where p.appointment_id = a.id
     and p.status = 'open'
     and a.deleted_at is null;
end $do$;

-- ----------------------------------------------------------------------------
-- Secao 7) Recarregamento do schema cache do PostgREST
-- ----------------------------------------------------------------------------
notify pgrst, 'reload schema';
