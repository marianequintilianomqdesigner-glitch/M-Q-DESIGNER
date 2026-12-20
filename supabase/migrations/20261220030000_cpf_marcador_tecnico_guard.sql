-- ============================================================================
-- Guarda contra CPF falso derivado do marcador tecnico PENDENTE-<uuid>.
--
-- Em builds antigos do frontend (cacheados no PWA), o campo de CPF era
-- preenchido com os 11 primeiros digitos numericos do UUID do marcador
-- (ex.: PENDENTE-036154ee-... virava 036.154.654-74) e a validacao de digitos
-- verificadores bloqueava o salvamento do administrador.
--
-- Esta migracao:
-- 1) Mantem update_my_account_identity (usada por clientes e administradores)
--    tolerando esse valor derivado do marcador como "CPF inalterado".
-- 2) Recria admin_update_own_profile com a mesma tolerancia.
-- ============================================================================

create or replace function public.update_my_account_identity(
  p_cpf text default null,
  p_phone text default null,
  p_full_name text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_cpf_digits text;
  v_old_cpf_digits text;
  v_phone_digits text;
  v_new_cpf text;
  v_new_phone text;
  v_new_name text;
  v_cpf_changed boolean := false;
  v_phone_changed boolean := false;
  v_cpf_placeholder text;
  v_phone_placeholder text;
  v_cpf_input_placeholder boolean := false;
  v_phone_input_placeholder boolean := false;
begin
  if v_actor is null then
    raise exception 'E necessario estar autenticado.' using errcode = '42501';
  end if;

  select * into v_profile
  from public.profiles
  where id = v_actor
  for update;

  if not found then
    raise exception 'Perfil nao encontrado.' using errcode = 'P0002';
  end if;

  v_cpf_placeholder := 'PENDENTE-' || v_actor::text;
  v_phone_placeholder := 'PENDENTE-' || v_actor::text;

  if p_cpf is not null then
    v_cpf_input_placeholder := left(upper(btrim(p_cpf)), 9) = 'PENDENTE-';
    v_cpf_digits := regexp_replace(coalesce(p_cpf, ''), '[^0-9]', '', 'g');
    v_old_cpf_digits := regexp_replace(coalesce(v_profile.cpf, ''), '[^0-9]', '', 'g');

    if left(upper(btrim(p_cpf)), 4) = 'BAN-'
      and left(upper(coalesce(v_profile.cpf, '')), 4) = 'BAN-' then
      v_cpf_changed := false;
    elsif v_cpf_digits = '' and v_profile.role in ('owner', 'admin') then
      v_new_cpf := v_cpf_placeholder;
      v_cpf_changed := v_profile.cpf is distinct from v_new_cpf;
    elsif v_cpf_input_placeholder and v_profile.role in ('owner', 'admin') then
      v_new_cpf := v_cpf_placeholder;
      v_cpf_changed := v_profile.cpf is distinct from v_new_cpf;
    elsif v_cpf_input_placeholder then
      raise exception 'CPF invalido. Verifique os 11 digitos e os digitos verificadores.' using errcode = '22023';
    elsif v_cpf_digits = '' then
      raise exception 'CPF invalido. Verifique os 11 digitos e os digitos verificadores.' using errcode = '22023';
    elsif v_profile.cpf is not null
      and left(upper(btrim(v_profile.cpf)), 9) = 'PENDENTE-'
      and v_cpf_digits = left(v_old_cpf_digits, 11) then
      v_cpf_changed := false;
    elsif v_profile.cpf is not null
      and left(upper(btrim(v_profile.cpf)), 9) <> 'PENDENTE-'
      and v_cpf_digits = v_old_cpf_digits then
      v_cpf_changed := false;
    else
      if not public.is_valid_cpf(v_cpf_digits) then
        raise exception 'CPF invalido. Verifique os 11 digitos e os digitos verificadores.' using errcode = '22023';
      end if;
      if v_profile.cpf ~ '^[0-9]{3}\.[0-9]{3}\.[0-9]{3}-[0-9]{2}$' then
        v_new_cpf := substr(v_cpf_digits, 1, 3) || '.' || substr(v_cpf_digits, 4, 3) || '.' || substr(v_cpf_digits, 7, 3) || '-' || substr(v_cpf_digits, 10, 2);
      else
        v_new_cpf := v_cpf_digits;
      end if;
      v_cpf_changed := true;
    end if;
  end if;

  if v_cpf_changed and v_new_cpf is not null and v_new_cpf <> v_cpf_placeholder then
    if exists (
      select 1
      from public.profiles p
      where p.id <> v_actor
        and left(upper(coalesce(p.cpf, '')), 9) <> 'PENDENTE-'
        and left(upper(coalesce(p.cpf, '')), 4) <> 'BAN-'
        and regexp_replace(coalesce(p.cpf, ''), '[^0-9]', '', 'g') = v_cpf_digits
    ) then
      raise exception 'Este CPF ja esta cadastrado em outra conta.' using errcode = 'P0001';
    end if;
  end if;

  if p_phone is not null then
    v_phone_input_placeholder := left(upper(btrim(p_phone)), 9) = 'PENDENTE-';
    v_phone_digits := regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g');

    if v_phone_input_placeholder or v_phone_digits = '' then
      if v_profile.role in ('owner', 'admin') then
        v_new_phone := v_phone_placeholder;
        v_phone_changed := v_profile.phone is distinct from v_new_phone;
      else
        raise exception 'Informe um telefone valido com 10 a 15 digitos.' using errcode = '22023';
      end if;
    else
      if length(v_phone_digits) < 10 or length(v_phone_digits) > 15 then
        raise exception 'Informe um telefone valido com 10 a 15 digitos.' using errcode = '22023';
      end if;
      v_new_phone := btrim(p_phone);
      v_phone_changed := true;

      if exists (
        select 1
        from public.profiles p
        where p.id <> v_actor
          and left(upper(coalesce(p.phone, '')), 9) <> 'PENDENTE-'
          and right(regexp_replace(coalesce(p.phone, ''), '[^0-9]', '', 'g'), 11) = right(v_phone_digits, 11)
      ) then
        raise exception 'Este telefone ja esta cadastrado em outra conta.' using errcode = 'P0001';
      end if;
    end if;
  end if;

  if p_full_name is not null and btrim(p_full_name) <> '' then
    v_new_name := btrim(p_full_name);
  end if;

  if v_profile.role = 'client' and v_cpf_changed and v_new_cpf is not null
    and v_new_cpf <> v_cpf_placeholder then
    if exists (
      select 1
      from public.identity_restrictions r
      where r.restriction_type = 'banned'
        and r.cpf_hash = public.hash_identity_value('cpf', v_cpf_digits)
    ) then
      raise exception 'Este CPF esta bloqueado por restricao de seguranca.' using errcode = '42501';
    end if;
  end if;

  if v_profile.role = 'client' and v_phone_changed and v_new_phone is not null
    and v_new_phone <> v_phone_placeholder then
    if exists (
      select 1
      from public.identity_restrictions r
      where r.restriction_type = 'banned'
        and r.phone_hash = public.hash_identity_value('phone', v_phone_digits)
    ) then
      raise exception 'Este telefone esta bloqueado por restricao de seguranca.' using errcode = '42501';
    end if;
  end if;

  update public.profiles
     set cpf = case when v_cpf_changed then v_new_cpf else cpf end,
         phone = case when v_phone_changed then v_new_phone else phone end,
         full_name = coalesce(v_new_name, full_name),
         updated_at = now()
   where id = v_actor
   returning * into v_profile;

  insert into public.audit_logs (user_id, action, resource, details)
  values (
    v_actor,
    'account_identity_updated',
    'profiles',
    jsonb_build_object(
      'profile_id', v_actor,
      'cpf_updated', v_cpf_changed,
      'phone_updated', v_phone_changed,
      'full_name_updated', v_new_name is not null
    )
  );

  return jsonb_build_object(
    'ok', true,
    'id', v_profile.id,
    'full_name', v_profile.full_name,
    'email', v_profile.email,
    'cpf', v_profile.cpf,
    'phone', v_profile.phone,
    'role', v_profile.role
  );
exception
  when unique_violation then
    raise exception 'Este CPF ou telefone ja esta cadastrado em outra conta.' using errcode = '23505';
end;
$function$;

revoke all on function public.update_my_account_identity(text, text, text)
  from public, anon;
grant execute on function public.update_my_account_identity(text, text, text)
  to authenticated, service_role;

create or replace function public.admin_update_own_profile(
  p_full_name text default null,
  p_phone text default null,
  p_cpf text default null,
  p_email text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_current public.profiles%rowtype;
  v_updated public.profiles%rowtype;
  v_old_digits text;
  v_clean_cpf text;
  v_cpf_to_save text;
begin
  if v_uid is null or not public.is_admin_or_owner() then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;
  select * into v_current from public.profiles where id = v_uid for update;
  if not found or v_current.role not in ('admin', 'owner') then
    raise exception 'Acesso negado.' using errcode = '42501';
  end if;

  v_cpf_to_save := v_current.cpf;
  if p_cpf is not null and btrim(p_cpf) <> ''
     and left(upper(btrim(p_cpf)), 9) <> 'PENDENTE-'
     and left(upper(btrim(p_cpf)), 4) <> 'BAN-' then
    v_clean_cpf := regexp_replace(p_cpf, '[^0-9]', '', 'g');
    v_old_digits := regexp_replace(coalesce(v_current.cpf, ''), '[^0-9]', '', 'g');
    if not (
      left(upper(coalesce(v_current.cpf, '')), 9) = 'PENDENTE-'
      and v_clean_cpf = left(v_old_digits, 11)
    ) and v_clean_cpf <> v_old_digits then
      if not public.is_valid_cpf(v_clean_cpf) then
        raise exception 'CPF invalido. Verifique os 11 digitos e os digitos verificadores.' using errcode = '22023';
      end if;
      if exists (
        select 1 from public.profiles p
        where p.id <> v_uid
          and left(upper(coalesce(p.cpf, '')), 9) <> 'PENDENTE-'
          and left(upper(coalesce(p.cpf, '')), 4) <> 'BAN-'
          and regexp_replace(coalesce(p.cpf, ''), '[^0-9]', '', 'g') = v_clean_cpf
      ) then
        raise exception 'Este CPF ja esta cadastrado em outra conta.' using errcode = 'P0001';
      end if;
      v_cpf_to_save := substr(v_clean_cpf, 1, 3) || '.' || substr(v_clean_cpf, 4, 3) || '.' || substr(v_clean_cpf, 7, 3) || '-' || substr(v_clean_cpf, 10, 2);
    end if;
  end if;

  update public.profiles set
    full_name = case when p_full_name is null then full_name else btrim(p_full_name) end,
    phone = case when p_phone is null then phone else p_phone end,
    cpf = v_cpf_to_save,
    email = case when p_email is null then email else lower(btrim(p_email)) end,
    updated_at = now()
  where id = v_uid returning * into v_updated;

  insert into public.audit_logs(user_id, action, resource, details)
  values (v_uid, 'admin_own_profile_updated', 'profiles',
    jsonb_build_object('profile_id', v_uid, 'cpf_changed', v_cpf_to_save is distinct from v_current.cpf));
  return jsonb_build_object('success', true, 'profile', to_jsonb(v_updated));
end;
$$;

revoke all on function public.admin_update_own_profile(text, text, text, text) from public, anon;
grant execute on function public.admin_update_own_profile(text, text, text, text) to authenticated, service_role;

notify pgrst, 'reload schema';
