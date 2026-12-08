# Motor de agendamentos transacional — Etapa 4

Projeto **Mariane Quintiliano | Nail Designer** · Supabase `pszsegfwnmbyemmmutqg`

Controles de concorrência, períodos de disponibilidade, bloqueios, ciclo de
status, histórico e notificações internas. Tudo o que Backend e Frontend
precisam para conectar-se ao banco está neste documento.

| Recurso | Caminho |
| --- | --- |
| Migration | [`supabase/migrations/20261208000000_etapa4_motor_agendamentos.sql`](../supabase/migrations/20261208000000_etapa4_motor_agendamentos.sql) |
| Tipos do banco | [`src/types/database.ts`](../src/types/database.ts) |
| Serviço tipado (RPCs) | [`src/services/schedulingEngineService.ts`](../src/services/schedulingEngineService.ts) |
| Cliente Supabase | [`src/lib/supabase.ts`](../src/lib/supabase.ts) |
| Admin Supabase (server) | [`server/lib/supabaseAdmin.ts`](../server/lib/supabaseAdmin.ts) |

Aplicar a migration no projeto Supabase (SQL Editor) **depois** das etapas 0–3,
ou com `supabase db push`. A migration é replayável.

> **Status (08/12/2026):** aplicada no projeto `pszsegfwnmbyemmmutqg`.
> Verificado no banco real: 5 tabelas, 9 funções, políticas RLS, 21 períodos
> semeados a partir de `business_settings` e teste transacional (rollback)
> cobrindo criação, `slot_taken`, agenda manual do painel, cancelamento dentro
> e fora do prazo, fila de reagendamento e `already_rebooked`.

---

## 1. Tabelas

### 1.1 `availability_periods`
Grade semanal de atendimento. `day_of_week`: **0 = domingo … 6 = sábado**
(`extract(dow)` do Postgres, igual a `Date.getDay()` no JS).

| Coluna | Tipo | Regra |
| --- | --- | --- |
| `id` | uuid | PK, `gen_random_uuid()` |
| `day_of_week` | int | `check between 0 and 6` |
| `period_name` | text | `morning` / `afternoon` / `night` |
| `start_time` | time | início do turno |
| `end_time` | time | fim do turno, `> start_time` |
| `is_active` | boolean | default `true` |

Semente: replica os turnos de `business_settings` para todos os dias quando a
tabela está vazia. Ajuste dias/turnos conforme a operação real do estúdio.

### 1.2 `blocked_times`
| Coluna | Tipo | Regra |
| --- | --- | --- |
| `id` | uuid | PK |
| `block_type` | text | `full_day` / `period` / `custom_slot` |
| `start_date` / `end_date` | date | `end_date >= start_date` (inclusivo) |
| `period_name` | text | obrigatório **somente** em `period` |
| `start_time` / `end_time` | time | obrigatórios **somente** em `custom_slot` |
| `reason` | text | até 500 caracteres |
| `created_by` | uuid | → `profiles(id)` |

A constraint `blocked_times_shape` garante que cada tipo use apenas os campos
correspondentes.

### 1.3 `appointments` (estendida)
A tabela da Etapa 3 foi preservada; as colunas do motor foram adicionadas e
sincronizadas por trigger, então chamadas antigas continuam funcionando.

| Coluna nova | Regra |
| --- | --- |
| `appointment_date` | date NOT NULL (espelha `scheduled_date`) |
| `period` | `morning` / `afternoon` / `night` NOT NULL |
| `booking_origin` | `standard` / `rescheduled` / `missed_deadline_queue`, default `standard` |
| `rescheduled_from_id` | → `appointments(id)` |
| `booking_code` | text NOT NULL, único (ex.: `MQ-261208-A1B2C3D4`) |
| `price_snapshot` | numeric(10,2) NOT NULL (espelha `price`) |

`status` aceita `pending`, `confirmed`, `completed`, `cancelled`,
`cancelled_in_time`, `rescheduled`, `missed_deadline`, `no_show`.
O motor cria **`confirmed`**; `pending`/`cancelled` permanecem aceitos para os
endpoints legados.

Sincronização automática (`appointments_sync_compat_fields`):

- `appointment_date` ↔ `scheduled_date`
- `price_snapshot` ↔ `price`
- `period` e `booking_code` são preenchidos no `INSERT` quando ausentes.

> Regra de negócio: `rescheduled` e `missed_deadline` **não** ocupam o horário
> antigo; apenas `pending`, `confirmed` e `completed` bloqueiam agenda.

### 1.4 `appointment_status_history`
Append-only. Preenchida pelo trigger `appointments_log_status_change` em todo
`INSERT` (old = `null`) e em toda mudança de `status`.

| Coluna | Tipo |
| --- | --- |
| `appointment_id` | uuid → `appointments(id) on delete cascade` |
| `old_status` / `new_status` | text |
| `changed_by` | uuid → `profiles(id)` (`auth.uid()` de quem executou) |
| `reason` | text (via `set_config('mq.audit_reason', ...)` na transação) |
| `created_at` | timestamptz |

### 1.5 `notification_events`
| Coluna | Tipo |
| --- | --- |
| `recipient_role` | text default `admin` |
| `event_type` | text NOT NULL |
| `title` / `message` | text NOT NULL |
| `metadata` | jsonb |
| `is_read` | boolean default `false` |

Eventos gerados: `appointment_created`, `appointment_cancelled_in_time`,
`appointment_missed_deadline`, `appointment_rebooked_from_queue`.

---

## 2. RPCs (contrato)

Todas usam `SET search_path = ''` e `SECURITY DEFINER`, com `EXECUTE`
controlado por role.

### 2.1 `get_available_slots(p_date date, p_service_id uuid)`

Retorna `table(start_time time, end_time time, period text)` — os intervalos
**exatos** reserváveis: recorta cada `availability_periods` ativo do dia,
desconta `blocked_times` (`full_day`, `period` e `custom_slot`) e agendamentos
ativos, respeitando `services.duration_minutes`, `buffer_minutes`,
`allowed_periods` e `business_settings.slot_interval_minutes`.
Para a data de hoje, descarta horários já iniciados. Fuso:
`America/Sao_Paulo`.

```ts
import { fetchAvailableSlots } from './services/schedulingEngineService';

const slots = await fetchAvailableSlots('2026-12-15', serviceId);
// [{ startTime: '09:00', endTime: '10:30', period: 'morning' }, ...]
```

REST: `POST /rest/v1/rpc/get_available_slots`
`{ "p_date": "2026-12-15", "p_service_id": "<uuid>" }` (pode ser chamado sem
sessão, com a chave anon).

### 2.2 `create_appointment(...)`

```
create_appointment(
  p_client_id uuid,
  p_service_id uuid,
  p_appointment_date date,
  p_start_time time,
  p_notes text default null,
  p_booking_origin text default 'standard',
  p_rescheduled_from_id uuid default null
) returns jsonb
```

Fluxo interno:

1. Valida parâmetros, origem e permissão (`auth.uid()` só agenda para si,
   salvo `is_owner_or_admin()`; `service_role` ignora).
2. `pg_advisory_xact_lock(hashtext('mq_appointments:' || data))` — **serializa
   todas as reservas da mesma data**, eliminando a janela entre checar e inserir.
3. Revalida data/hora, serviço publicado, período ativo, bloqueios e conflito
   com reservas ativas (buffers dos dois lados).
4. Insere com `status='confirmed'`, `booking_code` único, `price_snapshot`.
5. Insere `notification_events` (`appointment_created`).
6. O trigger registra o status inicial em `appointment_status_history`.

Retorno (sucesso):

```json
{
  "ok": true, "code": "created",
  "appointment_id": "…", "booking_code": "MQ-261215-AB12CD34",
  "client_id": "…", "service_id": "…", "service_name": "Alongamento em Gel",
  "appointment_date": "2026-12-15", "start_time": "09:00:00",
  "end_time": "10:30:00", "period": "morning", "status": "confirmed",
  "booking_origin": "standard", "rescheduled_from_id": null,
  "price_snapshot": 180.00
}
```

Falhas (sempre `ok:false` + `code`): `invalid_parameters`, `forbidden`,
`invalid_origin`, `invalid_date`, `service_not_found`, `invalid_time`,
`past_time`, `outside_availability`, `blocked`, `slot_taken`.

```ts
const result = await createAppointmentBooking({
  clientId, serviceId, appointmentDate: '2026-12-15', startTime: '09:00',
});
if (!result.ok && result.code === 'slot_taken') {
  // recarregar fetchAvailableSlots e oferecer outro horário
}
```

> O retorno é `jsonb` em vez de exceção para que `slot_taken` chegue ao
> chamador como resposta de negócio (HTTP 409 na camada de API), sem perder o
> lock nem deixar transação parcial. A API atual pode mapear
> `ok === false` → `409`/`400` conforme o `code`.

### 2.3 `cancel_appointment_with_deadline_check(p_appointment_id uuid, p_client_id uuid, p_reason text default null)`

1. `SELECT … FOR UPDATE` da reserva e valida dono (`auth.uid()` ou staff).
2. Lê `business_settings.cancellation_limit_hours` (default 24).
3. Calcula `(appointment_date + start_time) at time zone 'America/Sao_Paulo'`.
4. **Dentro do prazo** (`faltam >= N horas`): status → `cancelled_in_time`,
   notificação `appointment_cancelled_in_time`, retorno `ok:true`.
5. **Fora do prazo**: status → `missed_deadline`, notificação
   `appointment_missed_deadline`, retorno `ok:false`, `code:
   "deadline_expired"`, `suggest_queue: true` e mensagem explicando a perda do
   prazo e a fila de reagendamento.

`p_reason` (opcional) é gravado em `appointments.cancellation_reason` e usado
como motivo no `appointment_status_history`, na mesma transação. Sem ele, o
banco usa o texto padrão de cada caso.

```json
{
  "ok": false, "code": "deadline_expired", "status": "missed_deadline",
  "appointment_id": "…", "cancellation_limit_hours": 24,
  "hours_before_start": 3.5, "suggest_queue": true,
  "message": "O prazo de cancelamento (24 horas de antecedência) já expirou. …"
}
```

### 2.4 `book_from_missed_deadline_queue(...)`

```
book_from_missed_deadline_queue(
  p_client_id uuid,
  p_previous_appointment_id uuid,
  p_service_id uuid,
  p_appointment_date date,
  p_start_time time,
  p_notes text default null
) returns jsonb
```

1. Valida dono da reserva anterior.
2. Exige `status in ('missed_deadline','cancelled')` → senão `not_eligible`.
3. `pg_advisory_xact_lock(hashtext('mq_queue:' || id_anterior))` e bloqueia
   reagendamento duplo (`already_rebooked`).
4. Chama `create_appointment(..., 'missed_deadline_queue', p_previous_id)`.
5. Em sucesso, marca a anterior como `rescheduled`, notifica
   `appointment_rebooked_from_queue` e devolve o mesmo payload da criação
   (com `booking_origin: "missed_deadline_queue"` e
   `rescheduled_from_id` preenchido).

### 2.5 `admin_upsert_appointment(...)` — agenda do painel

```
admin_upsert_appointment(
  p_appointment_id uuid,          -- null = criar
  p_client_id uuid,
  p_service_id uuid,              -- null quando o serviço é digitado no painel
  p_service_name text,
  p_price numeric,
  p_duration_minutes integer,
  p_appointment_date date,
  p_start_time time,
  p_end_time time default null,   -- null = start + duração
  p_status text default 'confirmed',
  p_notes text default null,
  p_cancellation_reason text default null
) returns jsonb
```

Usa **o mesmo lock por data** (`mq_appointments:<data>`) e a mesma revalidação
de conflito (com buffers dos dois lados) de `create_appointment`. Só valida
conflito quando o status ocupa a agenda (`pending`, `confirmed`, `completed`).
Diferente do motor da cliente, aceita serviço fora do catálogo, preço/duração
informados e qualquer status do ciclo de vida; em `UPDATE`, mantém `period`
sincronizado com o novo horário e deixa o trigger registrar a transição.

Retorno: `{ ok, code: "created" | "updated", appointment_id, status, period,
appointment_date, start_time, end_time }`. Falhas: `invalid_parameters`,
`invalid_status`, `invalid_time`, `not_found`, `forbidden`, `slot_taken`.

---

## 3. Permissões (RLS)

| Tabela | anon | authenticated | service_role |
| --- | --- | --- | --- |
| `availability_periods` | SELECT | SELECT + escrita se `is_owner_or_admin()` | tudo |
| `blocked_times` | — | SELECT/escrita se `is_owner_or_admin()` | tudo |
| `appointment_status_history` | — | SELECT se staff **ou** dono da reserva | tudo |
| `notification_events` | — | SELECT/UPDATE se `is_owner_or_admin()` | tudo |
| `appointments` | — | políticas da Etapa 3 (própria cliente / staff) | tudo |

`get_available_slots`: `anon`, `authenticated`, `service_role`.
`create_appointment`, `cancel_appointment_with_deadline_check`,
`book_from_missed_deadline_queue`, `admin_upsert_appointment`:
`authenticated`, `service_role` (recebem `REVOKE` de `PUBLIC`/`anon`).
`admin_upsert_appointment` ainda exige `is_owner_or_admin()` quando existe
`auth.uid()` (chamadas via `service_role` são autorizadas pela API depois de
validar o token).

---

## 4. Conexão de Backend e Frontend

### 4.1 Frontend (SPA / React)
```ts
import {
  fetchAvailableSlots,
  createAppointmentBooking,
  cancelAppointmentWithDeadlineCheck,
  bookFromMissedDeadlineQueue,
} from '../services/schedulingEngineService';
```
O módulo resolve o cliente com `getSupabaseClient()` /
`bootstrapSupabaseClient()`, o mesmo usado pelo restante do app; a sessão da
cliente é enviada automaticamente pelo `@supabase/supabase-js`.

### 4.2 Backend (Vercel Functions / `service_role`)
```ts
const supabaseAdmin = getSupabaseAdmin();
const { data, error } = await supabaseAdmin.rpc('create_appointment', {
  p_client_id: userId,
  p_service_id: serviceId,
  p_appointment_date: date,
  p_start_time: time,
});
```
Com `service_role`, `auth.uid()` é `null` e o guard de permissão é ignorado —
**valide o `userId` a partir do Bearer token** antes de chamar, como já é feito
em `api/client/[action].ts`.

### 4.3 REST puro (qualquer runtime)
```
POST {SUPABASE_URL}/rest/v1/rpc/get_available_slots
apikey: {SUPABASE_ANON_KEY}
Authorization: Bearer {access_token}   # obrigatório nas RPCs de escrita
Content-Type: application/json
```

### 4.4 Variáveis de ambiente já usadas
- Frontend: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`
- Server: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`

Nenhuma variável nova é necessária.

### 4.5 Endpoints já conectados às RPCs

| Endpoint | Operação | RPC |
| --- | --- | --- |
| `POST /api/client/appointments` | cliente reserva | `create_appointment` |
| `PATCH /api/client/appointments` | cliente cancela | `cancel_appointment_with_deadline_check` |
| `POST /api/admin/services` `action=create-appointment` | staff cria na agenda | `admin_upsert_appointment` |
| `PATCH /api/admin/services` `action=update-appointment` | staff edita/move/status | `admin_upsert_appointment` |

Nenhum desses caminhos faz `insert`/`update` direto em `appointments`: o lock
por data e a checagem de conflito acontecem dentro da transação do banco, então
duas requisições simultâneas (cliente + painel, ou duas abas) nunca gravam o
mesmo horário. `GET /api/client/availability` continua lendo os blocos ocupados
(sem PII) para o frontend montar a grade.

Efeitos observáveis para quem consome a API:

- Reserva da cliente nasce `confirmed` (antes `pending`) e a resposta traz
  `bookingCode` (`MQ-YYMMDD-XXXXXXXX`).
- Conflito → HTTP 409 com `code: "slot_taken"`; bloqueio → 409 `blocked`;
  fora do expediente → 409 `outside_availability`; serviço inexistente → 404.
- Cancelamento dentro do prazo → 200 com `appointment` e
  `status: "cancelled_in_time"`.
- Cancelamento fora do prazo → 400 com `code: "deadline_expired"`,
  `status: "missed_deadline"`, `suggestQueue: true` e
  `cancellationLimitHours`; a reserva já fica elegível para
  `book_from_missed_deadline_queue`.

---

## 5. Teste rápido (SQL Editor)

```sql
-- 1. disponibilidade
select * from public.get_available_slots(current_date + 1, '<service-uuid>');

-- 2. criar reserva
select public.create_appointment(
  '<client-uuid>', '<service-uuid>', current_date + 1, time '09:00'
);

-- 3. cancelar (dentro/fora do prazo)
select public.cancel_appointment_with_deadline_check('<appointment-uuid>', '<client-uuid>');

-- 4. reagendar pela fila
select public.book_from_missed_deadline_queue(
  '<client-uuid>', '<appointment-uuid>', '<service-uuid>',
  current_date + 2, time '10:00'
);

-- 5. auditoria gerada
select * from public.appointment_status_history order by created_at desc;
select * from public.notification_events order by created_at desc;
```

Concorrência: abra duas sessões e dispare `create_appointment` no mesmo
horário. A segunda aguarda o lock da primeira e retorna
`{"ok": false, "code": "slot_taken"}` — apenas uma reserva é criada.
