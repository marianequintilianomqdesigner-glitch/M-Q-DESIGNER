# Contratos administrativos preservadores — 2026-12-19

## Status e escopo

**Registro histórico supersedido em 2026-12-19.** A migration remota atual foi aplicada ao Supabase e validada com transação sintética `BEGIN`/`ROLLBACK`:

- `supabase/migrations/20261219052033_admin_client_moderation_rpc_contracts.sql` — contratos RPC e snapshots.
- `supabase/migrations/20261219052117_allow_admin_moderation_archive_categories.sql` — extensão idempotente dos tipos de arquivo exigidos.
- `supabase/tests/validacao_admin_client_moderation_rpc.sql` — teste vigente; os três RPCs, retenção financeira, snapshots e revogação Auth foram exercitados.

Os arquivos `supabase/revisao/20261219_admin_contratos_preservacao.sql` e `supabase/tests/validacao_admin_contratos_preservacao.sql` permanecem apenas como rascunho/teste histórico do contrato anterior e não devem ser usados como versão vigente.

O catálogo real foi consultado somente com SELECTs. As RPCs protegidas de Caixa, Agendamentos, Pendências, Segurança, Gmail/Push, Fidelidade, Fluxo de Clientes, Vitrine, Dashboard, `get_fast_boot_context` e `get_or_prepare_preregistration_token` não foram redefinidas.

## Contratos públicos

```sql
public.admin_delete_pre_registered_client(
  p_pre_client_id uuid,
  p_reason text,
  p_cancel_future_appointments boolean
) returns jsonb;

public.admin_set_client_block_status(
  p_client_id uuid,
  p_action text,
  p_reason text,
  p_violated_clause text,
  p_blocked_until timestamptz,
  p_cancel_future_appointments boolean
) returns jsonb;

public.admin_ban_and_erase_client(
  p_client_id uuid,
  p_reason text,
  p_violated_clause text
) returns jsonb;
```

Os parâmetros opcionais têm defaults na migration, sem mudar a ordem nem os tipos da identidade das funções.

## Ator e permissões

As RPCs públicas **não aceitam `service_role` sem `auth.uid()`**. Elas exigem um UUID de ator e o perfil ativo `owner`/`admin` via `is_admin_or_owner()`.

Como o login administrativo normal usa uma sessão HMAC e não um JWT do Supabase, a migration prepara uma ponte privada:

```sql
public.mq_admin_rpc_with_actor(
  p_actor_id uuid,
  p_operation text,
  p_payload jsonb
) returns jsonb;
```

- Só `service_role` pode executá-la; `PUBLIC`, `anon` e `authenticated` são revogados.
- O handler obtém `p_actor_id` de `requireAdminRole`, nunca do corpo forjável pelo navegador.
- A ponte revalida o perfil administrador, cria claims temporárias e chama a RPC pública correspondente.
- As claims originais são restauradas em todas as saídas e em exceção.
- As operações aceitas são `delete_pre_registered_client`, `set_block_status` e `ban_client`.

Os handlers de pré-cadastro, bloqueio, desbloqueio e banimento usam essa ponte. Não há fallback destrutivo quando a migration ainda não existe: a chamada falha em vez de executar um DELETE.

## Comportamento obrigatório

### Pré-cadastro

- Mantém a linha em `pre_registered_clients` com `status='cancelled'`.
- Revoga somente tokens `active`; tokens `used` não são reescritos.
- Preserva `appointments`, `payments`, `payment_receipts`, renewals, pendências e demais vínculos.
- Se solicitado, cancela somente agendamentos futuros com `status IN ('confirmed','suspended')`, `deleted_at IS NULL` e `archived_at IS NULL`.
- Não cancela nem bloqueia por agendamentos `completed`, já cancelados, passados ou arquivados.
- Retorna `ok=true`, `status='cancelled'`, `physical_delete=false` e contadores de cancelamentos/revogações. A chave legada `deleted=true` é mantida somente para compatibilidade.
- Pré-cadastros `converted` ou com `claimed_user_id` não são cancelados por esta RPC.
- `create-token`, `validate` e `complete` rejeitam pré-cadastros `cancelled`.
- O fallback físico `.delete()` foi removido de `serverless/pre-registration/complete.ts`. A RPC legada `claim_pre_registered_account` não foi redefinida nesta Etapa 1; sua semântica de conversão fica fora deste contrato de cancelamento administrativo.

### Bloqueio e desbloqueio

- Aceita `block_temporary`, `block_indefinite` e `unblock` (também os aliases `temporary`/`indefinite`).
- Bloqueio temporário exige `p_blocked_until` futuro; indeterminado grava `blocked_until=NULL`.
- A cláusula deve existir e estar ativa. O default é `CL-03`; não há fallback para `CL-08`.
- `unblock` não pode reativar uma conta `banned`.
- O cancelamento futuro ocorre somente quando `p_cancel_future_appointments=true`, com o mesmo predicate de status/data/arquivamento do pré-cadastro.
- O bloqueio revoga sessões, refresh tokens e push por UPDATE, sem marcar `auth.users.banned_until`.
- As RPCs legadas `admin_block_client` e `admin_unblock_client` são preservadas para consumidores antigos; os handlers atuais usam a RPC unificada.

### Banimento preservador

- Não executa DELETE de perfil, Auth, mensagens, pagamentos, recibos, agendamentos ou histórico e não chama `auth.admin.deleteUser`.
- Guarda hashes irreversíveis em `identity_restrictions` antes de ofuscar o perfil.
- A constraint `profiles_account_status_check` passa a aceitar `banned`.
- Como `profiles.email`, `cpf` e `phone` são `NOT NULL` e únicos, a ofuscação grava placeholders únicos derivados do UUID; não grava nulos.
- Mantém `is_active` inalterado para não disparar o gatilho existente `profiles_mark_conversations_on_erase`.
- Revoga acesso por atualizações preservadoras:
  - `auth.users.banned_until`;
  - `auth.sessions.not_after`;
  - `auth.refresh_tokens.revoked=true`;
  - `public.push_subscriptions.is_enabled=false`.
- Cancela futuros `confirmed`/`suspended` antes da ofuscação, para que o snapshot de arquivo preserve o nome original.
- Retorna `banned=true`, `auth_deleted=false`, `auth_user_preserved=true`, `financial_records_preserved=true` e `physical_delete=false`.
- Repetir a RPC para uma conta já `banned` não duplica a restrição nem reescreve os placeholders.
- `revokeAuthOnly` é aceito apenas por compatibilidade quando o perfil já está `banned`; a RPC faz a revogação idempotente. Ele não banir uma conta ainda ativa nem restaura `deleteUser`.

## Idempotência e compatibilidade

- A constraint é alterada somente se sua definição ainda não contém `banned`.
- O índice parcial de WhatsApp é recriado com predicado `status='pending'`, permitindo reutilizar o telefone de um cancelado sem duplicar pendentes. O regex usa o mesmo escape `\D` das migrations existentes.
- A assinatura antiga de banimento `(uuid, text, text)` com `p_violated_clause_code`/`p_admin_note` é removida somente quando o catálogo confirmar essa assinatura exata. O PostgreSQL não permite renomear parâmetros por `CREATE OR REPLACE`.
- As chaves `deleted=true`/`logical_delete=true` são compatibilidade; `physical_delete=false` e `status='cancelled'` descrevem a preservação real.
- A segunda execução local da migration passou sem erro e manteve as três assinaturas públicas exatas.

## Validação local

O teste `supabase/tests/validacao_admin_contratos_preservacao.sql` cria somente UUIDs sintéticos e termina em `ROLLBACK`. Ele verifica:

1. linha e vínculos do pré-cadastro preservados;
2. tokens ativos revogados e tokens usados intactos;
3. somente futuros `confirmed`/`suspended` cancelados;
4. concluídos, cancelados, passados e arquivados intactos;
5. pagamentos e recibos preservados;
6. perfil banido ofuscado sem apagar o Auth;
7. sessões, refresh tokens e push revogados por atualização;
8. bloqueio sem banir o Auth;
9. guards de `authenticated`, `service_role` sem ator e da ponte privada;
10. rejeição de uma cláusula sintética inativa, sem depender do estado real de `CL-08`;
11. zero registros sintéticos após o rollback.

Comandos executados localmente no PGlite com schema mínimo simulado:

```text
node /tmp/mq-admin-run-tests.cjs
node /tmp/mq-admin-mock-test-expanded.cjs
npm run lint
npm run build
git diff --check
```

Resultados: testes `ok`, migration duas vezes, assinaturas preservadas, `POST_ROLLBACK n=0`, lint/build/diff `exit 0`.

**Não executado remotamente:** a migration e o teste real no Supabase continuam pendentes de autorização de aplicação/validação em ambiente controlado.

## Ordem de aplicação futura

1. Revisar o diff e fazer backup da versão do banco.
2. Aplicar a migration em janela de manutenção, em transação controlada.
3. Executar o teste sintético com rollback e conferir zero erros de coluna inexistente, `OLD.appointment_id` ou FK `23503`.
4. Publicar o handler Vercel preservador junto com a migration; não publicar apenas um dos dois lados.
5. Verificar no catálogo/PostgREST as assinaturas, grants e a ponte antes de testar o fluxo administrativo.

## Texto pronto para revisão

```text
Use exatamente estas assinaturas públicas:
admin_delete_pre_registered_client(p_pre_client_id uuid, p_reason text, p_cancel_future_appointments boolean)
admin_set_client_block_status(p_client_id uuid, p_action text, p_reason text, p_violated_clause text, p_blocked_until timestamptz, p_cancel_future_appointments boolean)
admin_ban_and_erase_client(p_client_id uuid, p_reason text, p_violated_clause text)

Preserve linhas, vínculos, pagamentos, recibos e histórico no cancelamento administrativo. Pré-cadastro cancelado fica com status='cancelled' e tokens ativos revogados. Bloqueio e banimento usam RPCs preservadoras; banimento ofusca o perfil, guarda hashes e revoga Auth/sessões/push por UPDATE, nunca deleteUser nem DELETE de dados reais. O service_role só usa a ponte privada com o ator validado pelo backend. Valide com registros sintéticos em BEGIN...ROLLBACK antes de qualquer aplicação remota.
```
