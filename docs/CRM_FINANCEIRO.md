# Pré-cadastro, CRM e financeiro manual

Projeto **Mariane Quintiliano | Nail Designer** · Supabase `pszsegfwnmbyemmmutqg`

Este documento explica o que foi alinhado no banco em 08/12/2026 e **onde o
backend e o frontend se conectam**. Ele complementa
[`MOTOR_AGENDAMENTOS.md`](./MOTOR_AGENDAMENTOS.md).

## 1. Por que o agendamento falhava

O banco aplicado em produção tinha nomes diferentes dos que o código usa:

| O que o código enviava | O que o banco tinha |
| --- | --- |
| `appointments.pre_registered_client_id` | `appointments.pre_client_id` |
| `pre_registered_clients.claimed_user_id` / `claimed_at` | `converted_profile_id` / `converted_at` |
| `pre_registration_tokens.pre_registered_client_id` | `pre_client_id` |
| `admin_create_appointment(p_client_id, p_pre_registered_client_id, …)` | assinatura antiga de 8 parâmetros |
| `claim_pre_registered_account(p_new_user_id)` | `p_new_profile_id` |
| `request_suspended_renewal(p_justification)` | `p_client_note` |
| `admin_decide_renewal(p_renewal_request_id, …)` | `p_request_id` |

Resultado: `POST /api/admin/services?action=create-appointment` chegava ao banco
com um nome que não existia e respondia **500 “Não foi possível criar o
agendamento.”**

Migrations aplicadas:

- `supabase/migrations/20261208010000_reconcilia_pre_cadastro_rpcs.sql`
- `supabase/migrations/20261208020000_etapa5_crm_financeiro.sql`

Nada foi duplicado: os nomes antigos foram **renomeados** (não convivem duas
colunas para a mesma coisa) e as funções foram substituídas.

## 2. Ciclo de vida do pré-cadastro

```
painel cria o pré-cadastro  →  appointment.pre_registered_client_id
        ↓
painel gera link único      →  pre_registration_tokens (hash SHA-256)
        ↓
cliente abre /concluir-cadastro e envia o formulário
        ↓
POST /api/pre-registration/complete
        ↓
claim_pre_registered_account(p_token_hash, p_new_user_id)
        ↓
link_pre_registered_to_profile()  →  appointments.client_id = novo perfil
                                    appointment_renewal_requests.client_id
        ↓
pré-cadastro: status = 'converted', claimed_user_id, claimed_at
token: status = 'used', used_at
```

- O pré-cadastro **sai da fila de pendentes** quando a cliente conclui o
  cadastro. A linha fica guardada como `converted` para histórico e auditoria.
- O token do link fica como `used` e não pode ser usado de novo.
- Os agendamentos antigos continuam com o novo `client_id`.
- `notification_events` registra `pre_registration_converted`.

### 2.0 Canais do pré-cadastro

`pre_registered_clients.contact_channel` aceita `whatsapp` ou `instagram`:

| Canal | Dados | Regra |
| --- | --- | --- |
| `whatsapp` | primeiro nome + telefone | telefone com 10 a 15 dígitos |
| `instagram` | só o primeiro nome | `phone` fica `NULL` |

### 2.1 Editar e cancelar antes da ativação

O painel pode editar `first_name` / `phone` e cancelar logicamente o
pré-cadastro enquanto `claimed_user_id` for `null`.

| Ação | Endpoint | Regra |
| --- | --- | --- |
| Criar | `POST /api/admin/services` `action=create-pre-registered-client` | nome + WhatsApp |
| Editar | `POST /api/admin/services` `action=update-pre-registered-client` | só pré-cadastro `pending` não ativado |
| Cancelar | `POST /api/admin/services` `action=delete-pre-registered-client` | chama RPC preservadora; não executa `DELETE` físico |

O nome `delete-pre-registered-client` é mantido apenas para compatibilidade da
rota. A RPC `admin_delete_pre_registered_client` mantém a linha com
`status='cancelled'`, revoga tokens ativos, preserva vínculos e histórico e,
opcionalmente, cancela somente agendamentos futuros `confirmed`/`suspended`.
Não bloqueia por agendamentos concluídos, cancelados, passados ou arquivados.

O índice `pre_registered_clients_pending_phone_uidx` deve ter predicado
`status='pending'` para impedir duplicidade somente entre pendentes e permitir
reutilizar o WhatsApp de um cancelado. A migration/idempotência e o teste real
ainda estão pendentes de autorização; esta documentação descreve o contrato
preparado, não uma aplicação remota.

Controles de consumo: listagens de pendentes e quick-send aceitam somente
`pending`; `create-token`, `validate` e `complete` rejeitam tokens de
pré-cadastro cancelado. Mappers de CRM transportam `status` para o frontend.
O fallback físico `.delete()` foi removido de `complete.ts`; a RPC legada de
conversão não foi redefinida nesta Etapa 1.

## 3. Tabelas novas (Etapa 5)

### `client_notes`

Notas internas da cliente. **Nenhum acesso para `client`.**

### `payments`

Pagamento manual por agendamento. `method` = `cash` | `pix` | `card`,
`payment_type` = `full` | `partial` | `deposit`, `status` =
`paid` | `pending` | `refunded`.

### `cash_transactions`

Caixa do estúdio: `income` / `expense`, com `category`, `description`,
`amount > 0` e `transaction_date`.

## 4. Segurança (RLS + GRANT)

| Tabela | `client` | `owner` / `admin` | `service_role` |
| --- | --- | --- | --- |
| `client_notes` | nenhum acesso | SELECT/INSERT/UPDATE/DELETE | total |
| `payments` | SELECT só do próprio extrato com `status='paid'` | SELECT/INSERT/UPDATE/DELETE | total |
| `cash_transactions` | nenhum acesso | SELECT/INSERT/UPDATE/DELETE | total |
| `pre_registered_clients` | nenhum acesso | SELECT/INSERT/UPDATE/DELETE | total |

`client_notes`, `payments` e `cash_transactions` têm RLS ativo. O `GRANT` existe
para a sessão autenticada conseguir chegar à tabela; a política decide a linha.
Para `client`, nenhuma política de `client_notes`/`cash_transactions` retorna
`true`, então o acesso é proibido.

## 5. RPC do painel

```sql
select public.get_dashboard_metrics(current_date - 30, current_date);
```

Retorno (`jsonb`):

```json
{
  "period_start": "2026-11-08",
  "period_end": "2026-12-08",
  "total_revenue": 120.00,
  "completed_appointments": 4,
  "payments_count": 3,
  "total_pending": 50.00,
  "cash_income": 300.00,
  "cash_expense": 80.00,
  "cash_balance": 220.00
}
```

Regras:

- `total_revenue`: soma de `amount_paid` no período de `paid_at`. `paid_at` nulo significa que nada entrou (pagamento em outra data).
- `total_pending`: soma de `amount_pending` com `status='pending'`, no período de `due_date` (data combinada).
- `completed_appointments`: atendimentos cujo fim já passou.
- `cash_balance`: `income − expense` em `transaction_date`.

Só `owner`/`admin` executam. `anon` e `client` recebem `FORBIDDEN`.

## 6. Onde conectar (backend e frontend)

### Backend (`api/`)

| Caminho | Uso |
| --- | --- |
| `serverless/admin/services.ts` | `create/update/delete-pre-registered-client` (rota de cancelamento preservador), `create-appointment` |
| `api/pre-registration/create-token.ts` | gera o link `/concluir-cadastro?token=…` |
| `api/pre-registration/validate.ts` | valida o token e devolve o resumo |
| `api/pre-registration/complete.ts` | cria a conta e chama `claim_pre_registered_account` |
| `server/lib/supabaseAdmin.ts` | cliente `service_role` (ignora RLS) |

Para as tabelas financeiras **não existe endpoint ainda**. O padrão do projeto é
uma ação `POST` em um handler existente, sem criar função serverless nova
(limite de 12 no plano Hobby). Sugestão: `api/admin/[action].ts` com
`payments`, `cash` e `client-notes`.

Exemplo:

```ts
await supabaseAdmin.from('payments').insert({
  appointment_id, client_id, method: 'pix', payment_type: 'full',
  status: 'paid', amount_paid: 120, amount_pending: 0,
});
```

### Frontend (`src/`)

| Arquivo | Uso |
| --- | --- |
| `src/services/appointmentsService.ts` | `updateAdminPreRegisteredClient`, `deleteAdminPreRegisteredClient` |
| `src/components/admin/AdminAppointmentsManager.tsx` | lista de pré-cadastros com botões Editar/Excluir |
| `src/types/database.ts` | tipos das tabelas e RPCs |

Para o financeiro, crie um serviço novo (`src/services/financeService.ts`) e
chame `get_dashboard_metrics` pelo cliente Supabase já inicializado em
`src/lib/supabase.ts`.

## 7. Teste rápido

```sql
-- pré-cadastro + agendamento manual
select public.admin_create_appointment(
  p_pre_registered_client_id := '<uuid-do-pre-cadastro>',
  p_service_id := '<uuid-do-servico>',
  p_appointment_date := current_date + 5,
  p_start_time := time '09:00'
);

-- métricas do painel
select public.get_dashboard_metrics(current_date - 30, current_date);
```

Teste executado em 08/12/2026 no banco real:

- `admin_create_appointment` para pré-cadastro → `ok: true`, `period: morning`,
  `booking_code` gerado.
- `claim_pre_registered_account` (contrato legado observado no teste histórico)
  → `migrated_appointments: 1`, `appointment.client_id` apontando para o perfil.
  A remoção física do pré-cadastro nesse fluxo legado não é o contrato de
  cancelamento administrativo preparado nesta Etapa 1.
- `get_dashboard_metrics` → faturamento, caixa, pendente e contagem corretos.
- Dados de teste removidos depois da verificação.

## 8. Revisão de duplicação

- `appointments` mantém colunas espelho por compatibilidade
  (`scheduled_date`/`appointment_date`, `price`/`price_snapshot`,
  `service_name`/`service_snapshot_name`). O trigger
  `sync_appointment_compat_fields` mantém os dois lados iguais. **Fonte de
  verdade:** `appointment_date`, `price_snapshot`, `service_snapshot_name`.
- `pre_client_id` deixou de existir em `appointments` e
  `pre_registration_tokens`; o nome único é `pre_registered_client_id`.
- `converted_profile_id` virou `claimed_user_id` (mesmo dado, nome do código).
- `availability_periods` continua sendo a grade semanal; `business_settings`
  guarda só os horários padrão usados para semear a grade.
- Não há segunda tabela de pagamentos, caixa ou notas.
