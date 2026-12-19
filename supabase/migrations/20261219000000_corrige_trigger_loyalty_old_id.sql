-- Correção cirúrgica e idempotente do trigger de fidelidade.
-- public.appointments usa id como PK; appointment_id só existe em payments.
-- Nenhuma RPC, tabela ou dado financeiro é alterado por este arquivo.

create or replace function public.mq_trg_appointments_loyalty()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_cfg public.client_experience_config%rowtype;
  v_loyalty jsonb;
  v_authorized boolean := false;
  v_target integer := 5;
  v_earned integer := 0;
  v_reward boolean := false;
  v_client_name text := 'Cliente';
  v_push_title text;
  v_body text;
begin
  select * into v_cfg from public.client_experience_config where singleton_key = 'default';
  v_loyalty := public.mq_jsonb_deep_merge(public.mq_default_loyalty_config(), coalesce(v_cfg.loyalty_config, '{}'::jsonb));
  v_authorized := coalesce((v_loyalty ->> 'is_authorized_for_clients')::boolean, false);
  v_target := greatest(2, least(20, coalesce((v_loyalty ->> 'target_appointments')::int, 5)));

  if tg_op = 'DELETE' then
    if old.id is not null then
      delete from public.loyalty_transactions
       where appointment_id = old.id
         and transaction_type = 'earn';
    end if;
    return old;
  end if;

  -- Reversao/estorno quando o atendimento deixa de estar concluido.
  if old.status = 'completed' and new.status <> 'completed' then
    delete from public.loyalty_transactions
     where appointment_id = new.id
       and transaction_type = 'earn';
    return new;
  end if;

  if new.status = 'completed' and new.client_id is not null
     and (old.status is distinct from 'completed') and v_authorized then
    if not exists (
      select 1 from public.loyalty_transactions
       where appointment_id = new.id and transaction_type = 'earn'
    ) then
      insert into public.loyalty_transactions (client_id, appointment_id, points_earned, transaction_type, notes)
      values (new.client_id, new.id, 1, 'earn', 'Atendimento concluido')
      on conflict (appointment_id) where appointment_id is not null and transaction_type = 'earn'
      do nothing;

      select nullif(btrim(p.full_name), '') into v_client_name
        from public.profiles p where p.id = new.client_id;
      v_client_name := coalesce(v_client_name, 'Cliente');

      select coalesce(sum(case when transaction_type in ('earn', 'reversal') then points_earned else 0 end), 0)::int
        into v_earned
        from public.loyalty_transactions
       where client_id = new.client_id;

      v_reward := v_earned > 0 and (v_earned % v_target) = 0;

      if coalesce((v_loyalty ->> 'auto_notify_bot_on_earn')::boolean, true) then
        v_push_title := coalesce(nullif(btrim(v_loyalty ->> 'title'), ''), 'Fidelidade VIP');
        v_body := format('Ola, %s! Voce ganhou 1 carimbo no seu cartao de fidelidade. Total atual: %s de %s.',
          v_client_name, ((v_earned - 1) % v_target) + 1, v_target);
        perform public.enqueue_gmail_push_bot_event(
          'loyalty_point_earned', 'client_user', new.client_id, null, v_client_name,
          v_push_title, v_body, null, v_push_title, left(v_body, 300), 'loyalty',
          '/meus-agendamentos',
          jsonb_build_object('appointment_id', new.id, 'points_earned', 1, 'total_points', v_earned, 'target_appointments', v_target),
          'loyalty_point_earned:' || new.id::text
        );
      end if;

      if v_reward and coalesce((v_loyalty ->> 'auto_notify_bot_on_reward')::boolean, true) then
        v_push_title := 'Recompensa de fidelidade liberada';
        v_body := format('Parabens, %s! Voce completou %s atendimentos e desbloqueou: %s',
          v_client_name, v_target, coalesce(nullif(btrim(v_loyalty ->> 'reward_description'), ''), '1 beneficio especial'));
        perform public.enqueue_gmail_push_bot_event(
          'loyalty_reward_unlocked', 'both', new.client_id, null, v_client_name,
          v_push_title, v_body, null, v_push_title, left(v_body, 300), 'loyalty',
          '/meus-agendamentos',
          jsonb_build_object('appointment_id', new.id, 'total_points', v_earned, 'target_appointments', v_target,
            'reward_description', v_loyalty ->> 'reward_description'),
          'loyalty_reward_unlocked:' || new.client_id::text || ':' || (v_earned / v_target)::text
        );
      end if;
    end if;
  end if;

  return new;
end;
$function$;
