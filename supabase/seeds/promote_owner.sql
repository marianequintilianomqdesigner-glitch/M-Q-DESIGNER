-- ============================================================================
-- M&Q DESIGNER — Seed de segurança (execução MANUAL)
-- Promove o e-mail da proprietária para role = 'owner' em public.profiles.
--
-- Como usar:
--   1. Cadastre a conta em /login (ou pelo painel Supabase > Authentication > Add user)
--      para que exista a linha correspondente em auth.users.
--   2. Ajuste o e-mail na variável v_email abaixo, se necessário.
--   3. Rode este script no SQL Editor do Supabase (ou psql). É idempotente.
--
-- Atenção: rode apenas em ambiente controlado. Não versionar dados pessoais
-- reais de terceiros neste arquivo.
-- ============================================================================

do $$
declare
  v_email text := 'marianequintilianomqdesigner@gmail.com';
  v_user_id uuid;
begin
  select u.id
    into v_user_id
    from auth.users u
   where lower(u.email) = lower(v_email)
   limit 1;

  if v_user_id is null then
    raise notice 'Nenhum usuário em auth.users com o e-mail %. Cadastre a conta antes de rodar o seed.', v_email;
    return;
  end if;

  -- Garante o perfil mesmo que o trigger handle_new_user não tenha rodado
  -- (por exemplo, conta criada antes da Etapa 1).
  insert into public.profiles (id, role, full_name, cpf, phone, email)
  select u.id,
         'owner',
         coalesce(nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''), split_part(coalesce(u.email, ''), '@', 1)),
         coalesce(nullif(btrim(u.raw_user_meta_data ->> 'cpf'), ''), 'PENDENTE-' || u.id::text),
         coalesce(nullif(btrim(u.raw_user_meta_data ->> 'phone'), ''), 'PENDENTE-' || u.id::text),
         coalesce(u.email, u.id::text || '@pendente.local')
    from auth.users u
   where u.id = v_user_id
  on conflict (id) do nothing;

  update public.profiles
     set role = 'owner'
   where id = v_user_id
     and role is distinct from 'owner';

  raise notice 'Perfil % promovido a owner.', v_email;
end;
$$;
