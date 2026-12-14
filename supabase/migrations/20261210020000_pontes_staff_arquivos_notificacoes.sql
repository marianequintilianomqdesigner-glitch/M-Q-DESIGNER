-- ============================================================================
-- M&Q DESIGNER — Pontes para o backend chamar as RPCs em nome da administradora
--
-- Por que existem:
--   • As RPCs de arquivos e notificações leem o usuário por auth.uid().
--   • O painel administrativo usa sessão 2FA própria (HMAC), não uma sessão do
--     Supabase Auth. Logo, no navegador da equipe, auth.uid() é nulo.
--   • O backend (Service Role) também tem auth.uid() nulo.
--
-- Cada ponte abaixo valida o perfil administrador, injeta as claims do usuário
-- na transação (set_config local) e delega para a RPC pública correspondente.
-- Nada é copiado: a regra continua em um único lugar.
--
-- Segurança:
--   • EXECUTE só para service_role. anon/authenticated não chamam as pontes.
--   • p_actor precisa ser perfil ativo com role owner ou admin.
--
-- Idempotente: CREATE OR REPLACE e GRANT/REVOKE.
-- ============================================================================

create or replace function public.mq_staff_claims_ok(p_actor uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $function$
  select exists (
    select 1
    from public.profiles p
    where p.id = p_actor
      and p.is_active
      and p.role in ('owner', 'admin')
  );
$function$;

create or replace function public.staff_list_system_archives(
  p_actor uuid,
  p_category text default 'all',
  p_search text default null,
  p_date_from date default null,
  p_date_to date default null,
  p_limit int default 50,
  p_offset int default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
begin
  if p_actor is null or not public.mq_staff_claims_ok(p_actor) then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden', 'items', '[]'::jsonb, 'total', 0,
      'counters', jsonb_build_object(
        'completed', 0, 'cancelled', 0, 'deleted', 0,
        'client_deleted', 0, 'total', 0
      )
    );
  end if;

  perform set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', p_actor::text, 'role', 'authenticated')::text,
    true
  );

  return public.list_system_archives(
    p_category, p_search, p_date_from, p_date_to, p_limit, p_offset
  );
end;
$function$;

create or replace function public.staff_get_my_notifications(
  p_actor uuid,
  p_scope text default 'full',
  p_filter text default 'all',
  p_category text default 'all',
  p_search text default null,
  p_limit int default 50,
  p_offset int default 0
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
begin
  if p_actor is null or not public.mq_staff_claims_ok(p_actor) then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden', 'items', '[]'::jsonb, 'total', 0,
      'unread_count', 0, 'unread_popover_count', 0, 'total_unread_count', 0
    );
  end if;

  perform set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', p_actor::text, 'role', 'authenticated')::text,
    true
  );

  return public.get_my_notifications(
    p_scope, p_filter, p_category, p_search, p_limit, p_offset
  );
end;
$function$;

create or replace function public.staff_clear_quick_notifications_panel(
  p_actor uuid
)
returns integer
language plpgsql
security definer
set search_path = public
as $function$
begin
  if p_actor is null or not public.mq_staff_claims_ok(p_actor) then
    return 0;
  end if;

  perform set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', p_actor::text, 'role', 'authenticated')::text,
    true
  );

  return public.clear_quick_notifications_panel();
end;
$function$;

create or replace function public.staff_mark_notification_read(
  p_actor uuid,
  p_notification_id uuid default null,
  p_mark_all boolean default false
)
returns boolean
language plpgsql
security definer
set search_path = public
as $function$
begin
  if p_actor is null or not public.mq_staff_claims_ok(p_actor) then
    return false;
  end if;

  perform set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', p_actor::text, 'role', 'authenticated')::text,
    true
  );

  return public.mark_notification_read(p_notification_id, p_mark_all);
end;
$function$;

create or replace function public.staff_get_notification_detail(
  p_actor uuid,
  p_notification_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
begin
  if p_actor is null or not public.mq_staff_claims_ok(p_actor) then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Sessão administrativa inválida.'
    );
  end if;

  perform set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', p_actor::text, 'role', 'authenticated')::text,
    true
  );

  return public.get_notification_detail(p_notification_id);
end;
$function$;

create or replace function public.staff_admin_soft_delete_appointment(
  p_actor uuid,
  p_appointment_id uuid,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
begin
  if p_actor is null or not public.mq_staff_claims_ok(p_actor) then
    return jsonb_build_object(
      'ok', false, 'code', 'forbidden',
      'message', 'Sessão administrativa inválida.'
    );
  end if;

  perform set_config(
    'request.jwt.claims',
    jsonb_build_object('sub', p_actor::text, 'role', 'authenticated')::text,
    true
  );

  return public.admin_soft_delete_appointment(p_appointment_id, p_reason);
end;
$function$;

-- 11. Grants das pontes: só o backend (Service Role) executa.
revoke all on function public.mq_staff_claims_ok(uuid)
  from public, anon, authenticated;
revoke all on function public.staff_list_system_archives(uuid, text, text, date, date, int, int)
  from public, anon, authenticated;
revoke all on function public.staff_get_my_notifications(uuid, text, text, text, text, int, int)
  from public, anon, authenticated;
revoke all on function public.staff_clear_quick_notifications_panel(uuid)
  from public, anon, authenticated;
revoke all on function public.staff_mark_notification_read(uuid, uuid, boolean)
  from public, anon, authenticated;
revoke all on function public.staff_get_notification_detail(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.staff_admin_soft_delete_appointment(uuid, uuid, text)
  from public, anon, authenticated;

grant execute on function public.mq_staff_claims_ok(uuid)
  to service_role;
grant execute on function public.staff_list_system_archives(uuid, text, text, date, date, int, int)
  to service_role;
grant execute on function public.staff_get_my_notifications(uuid, text, text, text, text, int, int)
  to service_role;
grant execute on function public.staff_clear_quick_notifications_panel(uuid)
  to service_role;
grant execute on function public.staff_mark_notification_read(uuid, uuid, boolean)
  to service_role;
grant execute on function public.staff_get_notification_detail(uuid, uuid)
  to service_role;
grant execute on function public.staff_admin_soft_delete_appointment(uuid, uuid, text)
  to service_role;

comment on function public.staff_get_my_notifications(uuid, text, text, text, text, int, int) is
  'Ponte do backend: injeta as claims da administradora e chama get_my_notifications.';
comment on function public.staff_list_system_archives(uuid, text, text, date, date, int, int) is
  'Ponte do backend: injeta as claims da administradora e chama list_system_archives.';
comment on function public.staff_clear_quick_notifications_panel(uuid) is
  'Ponte do backend: limpa o popup da administradora sem apagar notification_events.';
comment on function public.staff_mark_notification_read(uuid, uuid, boolean) is
  'Ponte do backend: marca uma ou todas as notificações da administradora como lidas.';
comment on function public.staff_get_notification_detail(uuid, uuid) is
  'Ponte do backend: devolve o detalhe rico da notificação para a administradora.';
comment on function public.staff_admin_soft_delete_appointment(uuid, uuid, text) is
  'Ponte do backend: exclui (soft delete) o agendamento e arquiva em system_archives.';
