-- ============================================================================
-- M&Q DESIGNER — Mariane Quintiliano | Nail Designer
-- Etapa 2: catálogo de serviços, mídia e buckets de storage
--
-- Projeto: pszsegfwnmbyemmmutqg (us-east-2)
-- Replayável: usa IF NOT EXISTS / OR REPLACE / DROP POLICY IF EXISTS.
-- Depende das migrations 20261207000000 (governança) e 20261207010000 (Etapa 1,
-- que define public.is_owner_or_admin() lendo public.profiles).
--
-- Observação: o editor SQL do painel executa apenas a PRIMEIRA instrução de um
-- script multilinha. Para aplicar manualmente, rode cada bloco `;` separado ou
-- use `supabase db push` / psql com o arquivo completo.
-- ============================================================================

-- 1. TABELAS -----------------------------------------------------------------

create table if not exists public.service_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  sort_order integer default 0,
  is_active boolean default true
);

create table if not exists public.services (
  id uuid primary key default gen_random_uuid(),
  category_id uuid references public.service_categories (id),
  name text not null,
  description text,
  price numeric(10, 2) not null check (price >= 0),
  duration_minutes integer not null check (duration_minutes > 0),
  buffer_minutes integer default 15,
  allowed_periods text[] default '{"morning","afternoon","night"}',
  is_published boolean default true,
  is_featured boolean default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);

create table if not exists public.service_media (
  id uuid primary key default gen_random_uuid(),
  service_id uuid references public.services (id) on delete cascade,
  media_url text not null,
  media_type text default 'image' check (media_type in ('image', 'video')),
  sort_order integer default 0,
  created_at timestamptz default now()
);

-- Índices de apoio ao catálogo (filtro por categoria/publicação e mídia).
create index if not exists services_category_id_idx on public.services (category_id);
create index if not exists services_is_published_idx on public.services (is_published);
create index if not exists service_media_service_id_idx on public.service_media (service_id);
create index if not exists service_categories_sort_order_idx
  on public.service_categories (sort_order);

-- Mantém updated_at coerente em services (função da Etapa 0).
drop trigger if exists services_set_updated_at on public.services;
create trigger services_set_updated_at
before update on public.services
for each row execute function public.set_updated_at();

-- 2. STORAGE — BUCKETS -------------------------------------------------------
-- Públicos para leitura; upload limitado a 5MB por arquivo (cota gratuita).

insert into storage.buckets (id, name, public, file_size_limit)
values ('service-media', 'service-media', true, 5242880)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit;

insert into storage.buckets (id, name, public, file_size_limit)
values ('portfolio-media', 'portfolio-media', true, 5242880)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit;

-- 3. ROW LEVEL SECURITY ------------------------------------------------------

alter table public.service_categories enable row level security;
alter table public.services enable row level security;
alter table public.service_media enable row level security;

-- 4. GRANTS (menor privilégio) ----------------------------------------------

revoke all on table public.service_categories from anon, authenticated;
revoke all on table public.services from anon, authenticated;
revoke all on table public.service_media from anon, authenticated;

-- anon apenas lê (as políticas limitam a conteúdo publicado/ativo).
grant select on table public.service_categories to anon;
grant select on table public.services to anon;
grant select on table public.service_media to anon;

-- authenticated lê tudo o que a política permitir e escreve somente como staff.
grant select, insert, update, delete on table public.service_categories to authenticated;
grant select, insert, update, delete on table public.services to authenticated;
grant select, insert, update, delete on table public.service_media to authenticated;

grant all on table public.service_categories to service_role;
grant all on table public.services to service_role;
grant all on table public.service_media to service_role;

-- 5. POLÍTICAS — CATEGORIAS --------------------------------------------------

-- Leitura pública: apenas categorias ativas.
drop policy if exists service_categories_select_public on public.service_categories;
create policy service_categories_select_public
on public.service_categories for select
to anon, authenticated
using (is_active = true);

-- Staff enxerga também categorias inativas.
drop policy if exists service_categories_select_staff on public.service_categories;
create policy service_categories_select_staff
on public.service_categories for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists service_categories_insert_staff on public.service_categories;
create policy service_categories_insert_staff
on public.service_categories for insert
to authenticated
with check (public.is_owner_or_admin());

drop policy if exists service_categories_update_staff on public.service_categories;
create policy service_categories_update_staff
on public.service_categories for update
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

drop policy if exists service_categories_delete_staff on public.service_categories;
create policy service_categories_delete_staff
on public.service_categories for delete
to authenticated
using (public.is_owner_or_admin());

-- 6. POLÍTICAS — SERVIÇOS ----------------------------------------------------

-- Leitura pública: apenas serviços publicados.
drop policy if exists services_select_public on public.services;
create policy services_select_public
on public.services for select
to anon, authenticated
using (is_published = true);

-- Staff enxerga também rascunhos (is_published = false).
drop policy if exists services_select_staff on public.services;
create policy services_select_staff
on public.services for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists services_insert_staff on public.services;
create policy services_insert_staff
on public.services for insert
to authenticated
with check (public.is_owner_or_admin());

drop policy if exists services_update_staff on public.services;
create policy services_update_staff
on public.services for update
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

drop policy if exists services_delete_staff on public.services;
create policy services_delete_staff
on public.services for delete
to authenticated
using (public.is_owner_or_admin());

-- 7. POLÍTICAS — MÍDIA DOS SERVIÇOS -----------------------------------------

-- Leitura pública: mídia de serviços publicados.
drop policy if exists service_media_select_public on public.service_media;
create policy service_media_select_public
on public.service_media for select
to anon, authenticated
using (
  exists (
    select 1
    from public.services s
    where s.id = service_media.service_id
      and s.is_published = true
  )
);

drop policy if exists service_media_select_staff on public.service_media;
create policy service_media_select_staff
on public.service_media for select
to authenticated
using (public.is_owner_or_admin());

drop policy if exists service_media_insert_staff on public.service_media;
create policy service_media_insert_staff
on public.service_media for insert
to authenticated
with check (public.is_owner_or_admin());

drop policy if exists service_media_update_staff on public.service_media;
create policy service_media_update_staff
on public.service_media for update
to authenticated
using (public.is_owner_or_admin())
with check (public.is_owner_or_admin());

drop policy if exists service_media_delete_staff on public.service_media;
create policy service_media_delete_staff
on public.service_media for delete
to authenticated
using (public.is_owner_or_admin());

-- 8. POLÍTICAS — STORAGE.OBJECTS ---------------------------------------------
-- Leitura pública nos dois buckets; escrita (upload/update/delete) somente para
-- owner/admin. O limite de 5MB é imposto pelo bucket (file_size_limit).

drop policy if exists storage_media_public_read on storage.objects;
create policy storage_media_public_read
on storage.objects for select
to anon, authenticated
using (bucket_id in ('service-media', 'portfolio-media'));

drop policy if exists storage_media_staff_insert on storage.objects;
create policy storage_media_staff_insert
on storage.objects for insert
to authenticated
with check (
  bucket_id in ('service-media', 'portfolio-media')
  and public.is_owner_or_admin()
);

drop policy if exists storage_media_staff_update on storage.objects;
create policy storage_media_staff_update
on storage.objects for update
to authenticated
using (
  bucket_id in ('service-media', 'portfolio-media')
  and public.is_owner_or_admin()
)
with check (
  bucket_id in ('service-media', 'portfolio-media')
  and public.is_owner_or_admin()
);

drop policy if exists storage_media_staff_delete on storage.objects;
create policy storage_media_staff_delete
on storage.objects for delete
to authenticated
using (
  bucket_id in ('service-media', 'portfolio-media')
  and public.is_owner_or_admin()
);
