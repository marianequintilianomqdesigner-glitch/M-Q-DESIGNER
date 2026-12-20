-- ============================================================================
-- Corrige update_my_account_identity para tratar placeholders tecnicos
-- (PENDENTE-<uuid>) usados em profiles.cpf / profiles.phone (colunas NOT NULL).
--
-- Problema: para owner/admin, limpar o CPF tentava gravar NULL (violava NOT NULL);
-- e o telefone placeholder precisava ser aceito como "sem telefone" sem gravar
-- digitos invalidos extraidos do UUID.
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

  -- CPF
  if p_cpf is not null then
    v_cpf_input_placeholder := left(upper(btrim(p_cpf)), 9) = 'PENDENTE-';
    v_cpf_digits := regexp_replace(coalesce(p_cpf, ''), '[^0-9]', '', 'g');
    v_old_cpf_digits := regexp_replace(coalesce(v_profile.cpf, ''), '[^0-9]', '', 'g');

    if left(upper(btrim(p_cpf)), 4) = 'BAN-'
      and left(upper(coalesce(v_profile.cpf, '')), 4) = 'BAN-' then
      v_cpf_changed := false;
    elsif v_cpf_input_placeholder and v_profile.role in ('owner', 'admin') then
      v_new_cpf := v_cpf_placeholder;
      v_cpf_changed := v_profile.cpf is distinct from v_new_cpf;
    elsif v_cpf_input_placeholder then
      raise exception 'CPF invalido. Verifique os 11 digitos e os digitos verificadores.' using errcode = '22023';
    elsif v_cpf_digits = '' and v_profile.role in ('owner', 'admin') then
      v_new_cpf := v_cpf_placeholder;
      v_cpf_changed := v_profile.cpf is distinct from v_new_cpf;
    elsif v_cpf_digits = '' then
      raise exception 'CPF invalido. Verifique os 11 digitos e os digitos verificadores.' using errcode = '22023';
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

  -- Telefone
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

  -- Anti-fraude: cliente nao pode assumir CPF/telefone de conta banida.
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

notify pgrst, 'reload schema';
