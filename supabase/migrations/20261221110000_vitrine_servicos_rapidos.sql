-- ============================================================================
-- VITRINE: listagem dinamica e rapida de servicos ativos para o cliente
-- RPC client_list_showcase_services_fast() — sempre a lista real em tempo real:
-- servico publicado entra na hora; desativado/excluido sai na hora.
-- 100% idempotente.
-- ============================================================================

create index if not exists idx_services_showcase_fast
  on public.services (is_published, sort_order, name)
  where is_published = true;

drop function if exists public.client_list_showcase_services_fast();

create or replace function public.client_list_showcase_services_fast()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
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
  ) order by s.sort_order asc, s.name asc), '[]'::jsonb),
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
    order by sv.sort_order asc, sv.name asc
  ) s;

  return jsonb_build_object(
    'items', v_items,
    'total', v_count,
    'server_time', now()
  );
end $$;

revoke all on function public.client_list_showcase_services_fast() from public;
grant execute on function public.client_list_showcase_services_fast() to anon, authenticated, service_role;

comment on function public.client_list_showcase_services_fast() is
  'Vitrine rapida: somente servicos ativos/publicados, ordenados por sort_order e nome; leitura instantanea para o cliente (anon ou autenticado).';
