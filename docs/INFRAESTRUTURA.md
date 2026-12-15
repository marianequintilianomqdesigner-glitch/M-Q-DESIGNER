# Infraestrutura base — M&Q DESIGNER

Projeto: **Mariane Quintiliano | Nail Designer**
Stack: Vite + React (SPA) · Supabase Free (banco/auth) · Vercel Hobby (deploy)
Custo mensal: **R$ 0,00** (dentro dos limites dos planos gratuitos).

| Recurso | Identificador |
| --- | --- |
| Supabase project ref | `pszsegfwnmbyemmmutqg` (us-east-2, Postgres 17) |
| Repositório | `marianequintilianomqdesigner-glitch/M-Q-DESIGNER` (branch `main`) |
| Projeto Vercel | `m-q-designer` (`prj_q9gyIkkKk39LpnLawYJNIYwgeN1G`) |
| URL de produção | https://m-q-designer.vercel.app |
| Script SQL | [`supabase/migrations/20261207000000_infra_base_governanca.sql`](../supabase/migrations/20261207000000_infra_base_governanca.sql) |

---

## 1. Banco de dados (Supabase)

### 1.1 O que foi executado

Extensões criadas no schema `extensions`: **pgcrypto** e **uuid-ossp**.

Tabelas criadas em `public`:

**`business_settings`** — configuração única do estúdio
`id` uuid PK `gen_random_uuid()`, `studio_name` text default `'Mariane Quintiliano | Nail Designer'`, `phone_whatsapp` text, `cancellation_limit_hours` int default 24, `slot_interval_minutes` int default 15, `morning_start/morning_end`, `afternoon_start/afternoon_end`, `night_start/night_end` (time), `updated_at` timestamptz default `now()`.

**`terms_versions`** — versionamento dos termos de serviço
`id` uuid PK, `version` text NOT NULL, `content` text NOT NULL, `is_current` boolean default false, `published_at` timestamptz default `now()`.

**`audit_logs`** — trilha de auditoria
`id` uuid PK, `user_id` uuid, `action` text NOT NULL, `resource` text NOT NULL, `details` jsonb, `ip_address` text, `created_at` timestamptz default `now()`.

Registro inicial de `business_settings` criado com horários 09:00–12:00, 13:00–18:00 e 19:00–21:00 e `phone_whatsapp` nulo (ajustar no painel ou na aplicação). Trigger `business_settings_set_updated_at` mantém `updated_at` sempre atualizado.

### 1.2 RLS e políticas aplicadas

RLS **habilitado** nas três tabelas.

| Tabela | Operação | Quem | Regra |
| --- | --- | --- | --- |
| `business_settings` | SELECT | `anon`, `authenticated` | `true` (leitura pública) |
| `business_settings` | INSERT / UPDATE | `authenticated` | `is_owner_or_admin()` no `USING` e no `WITH CHECK` |
| `terms_versions` | SELECT | `anon`, `authenticated` | apenas `is_current = true` |
| `terms_versions` | SELECT | `authenticated` | `is_owner_or_admin()` (vê o histórico completo) |
| `terms_versions` | INSERT | `authenticated` | `is_owner_or_admin()` (cadastrar nova versão) |
| `audit_logs` | SELECT | `authenticated` | `jwt_role() = 'owner'` |
| `audit_logs` | INSERT | `service_role` | `true` (somente funções server-side) |

Não existe política de INSERT/UPDATE/DELETE em `audit_logs` para `anon`/`authenticated`: a trilha é **append-only** e só pode ser escrita pelo backend com a `SUPABASE_SERVICE_ROLE_KEY` (que ignora RLS) ou por funções `security definer` executadas no servidor.

### 1.3 Contrato do claim de papel

As funções `public.jwt_role()` e `public.is_owner_or_admin()` leem, nesta ordem:

1. `auth.jwt() -> 'app_metadata' ->> 'role'` ← **preferencial** (não editável pelo usuário);
2. `auth.jwt() -> 'user_metadata' ->> 'role'`;
3. `auth.jwt() ->> 'role'` (claim nativo do Supabase: `authenticated`, `anon`, `service_role`).

Valores aceitos para administração: **`owner`** ou **`admin`**.

Para promover a conta da Mariane a proprietária (SQL Editor do Supabase, uma única vez):

```sql
update auth.users
set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"role":"owner"}'::jsonb
where email = 'marianequintilianomqdesigner@gmail.com';
```

O usuário precisa **sair e entrar novamente** para o JWT trazer o novo claim. Para auditar, use o papel `owner`; para operar o dia a dia, `admin`.

> Nunca coloque `role` em `user_metadata` (o próprio usuário pode alterá-lo). Use `app_metadata`.

---

## 2. Gmail SMTP no Supabase Auth

Objetivo: enviar e-mails de confirmação, recuperação de senha e confirmação de agendamento pelo Gmail, no lugar do serviço de e-mail limitado do plano Free (2 e-mails/hora).

### 2.1 Gerar a Senha de App do Google

1. A conta `marianequintilianomqdesigner@gmail.com` precisa ter **verificação em duas etapas** ativa (Conta Google → Segurança).
2. Acesse **Conta Google → Segurança → Senhas de app** (https://myaccount.google.com/apppasswords).
3. Crie a senha com o nome `Supabase SMTP`.
4. Copie os **16 caracteres** exibidos (sem espaços). Ela é mostrada uma única vez e **não é** a senha normal da conta.

### 2.2 Preencher no painel

**Supabase Dashboard → Authentication → Emails → SMTP Settings → Enable Custom SMTP**

| Campo | Valor |
| --- | --- |
| Host | `smtp.gmail.com` |
| Port | `465` |
| Username | `marianequintilianomqdesigner@gmail.com` (e-mail completo da conta) |
| Password | senha de app de 16 dígitos gerada em 2.1 |
| Sender email | `marianequintilianomqdesigner@gmail.com` (deve ser **igual** ao Username) |
| Sender name | `Mariane Quintiliano \| Nail Designer` |
| Protocol / encryption | **SSL** (porta 465 = SSL implícito; se usar 587, selecione STARTTLS) |
| Minimum interval | `60` segundos (proteção contra bloqueio do Gmail) |

Salve e use **Send test email** para validar. Se falhar com `535 5.7.8`, a senha de app está incorreta ou a verificação em duas etapas foi desativada.

### 2.3 Pontos de atenção

- Limite do Gmail: ~**500 destinatários/dia** por conta gratuita. Suficiente para um estúdio; para disparos em massa, migrar para um provedor transacional.
- O remetente exibido será o Gmail. Para usar `contato@marianequintiliano.com.br`, é necessário Google Workspace (pago) — mantém o custo zero como está.
- O `GMAIL_SMTP_APP_PASSWORD` também é usado pelo backend (`server/lib/mailer.ts`, nodemailer na porta 465/SSL). Use a **mesma** senha de app nas duas pontas.
- Revogar a senha: Conta Google → Segurança → Senhas de app → remover. Depois atualize Supabase e Vercel.

### 2.4 URL de Site e Redirect URLs

**Authentication → URL Configuration**

**Site URL**

```
https://m-q-designer.vercel.app
```

**Redirect URLs** (adicionar todas)

```
https://m-q-designer.vercel.app/**
https://m-q-designer-*-marianequintilianomqdesigner-glitch.vercel.app/**
http://localhost:3000/**
http://127.0.0.1:3000/**
http://localhost:5173/**
```

- `https://m-q-designer.vercel.app/**` — produção.
- `https://m-q-designer-*-…vercel.app/**` — previews automáticos da Vercel (curinga).
- `http://localhost:3000/**` — `bun run dev` (`server.ts` escuta na 3000) e `vite preview`.
- `http://localhost:5173/**` — Vite puro, caso rode `vite` diretamente.
- Se um domínio próprio for adicionado depois, inclua `https://dominio.com/**` aqui **e** em `APP_BASE_URL`.

---

## 3. Deploy na Vercel (sem GitHub Actions)

### 3.1 `vercel.json`

```json
{
  "rewrites": [{ "source": "/((?!api(?:/|$)).*)", "destination": "/index.html" }],
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        { "key": "X-Content-Type-Options", "value": "nosniff" },
        { "key": "X-Frame-Options", "value": "DENY" },
        { "key": "Referrer-Policy", "value": "strict-origin-when-cross-origin" }
      ]
    }
  ]
}
```

- **SPA**: qualquer rota que não seja `/api` (e que não seja um arquivo estático existente) entrega `index.html`, permitindo deep links e reload sem 404.
- **API serverless**: `/api/*` é resolvido pelas funções do diretório `api/` (`api/health.ts`, etc.) e **não** cai no fallback da SPA.
- **Headers de segurança** aplicados a todas as respostas, incluindo as da API.

### 3.2 Variáveis de ambiente

**Vercel → Project `m-q-designer` → Settings → Environment Variables**

Públicas (embutidas no bundle pelo Vite — expostas ao navegador):

| Variável | Valor / origem | Escopo |
| --- | --- | --- |
| `VITE_SUPABASE_URL` | `https://pszsegfwnmbyemmmutqg.supabase.co` | Production, Preview, Development |
| `VITE_SUPABASE_ANON_KEY` | Supabase → Project Settings → API Keys → **anon / publishable** | Production, Preview, Development |

Privadas (apenas server-side — nunca prefixar com `VITE_`):

| Variável | Valor / origem | Escopo |
| --- | --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API Keys → **service_role / secret** | Production, Preview |
| `GMAIL_SMTP_USER` | `marianequintilianomqdesigner@gmail.com` | Production, Preview |
| `GMAIL_SMTP_APP_PASSWORD` | senha de app de 16 dígitos (item 2.1) | Production, Preview |
| `APP_BASE_URL` | `https://m-q-designer.vercel.app` | Production, Preview |
| `GMAIL_PUSH_BOT_CRON_SECRET` | segredo longo e aleatório; o mesmo vai no Vault do Supabase (`gmail_push_bot_cron_secret`) | Production, Preview |

Observações:

- Marque `SUPABASE_SERVICE_ROLE_KEY`, `GMAIL_SMTP_APP_PASSWORD` como **Sensitive** na Vercel (não pode ser lida depois, só usada em build/runtime).
- A `service_role` ignora RLS: use-a **somente** em `api/` (via `server/lib/supabaseAdmin.ts`). Jamais em código sob `src/`.
- O cliente do frontend lê as variáveis em `src/config/env.ts`; o backend lê `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` em `server/lib/supabaseAdmin.ts`.
- Ao alterar qualquer variável, é necessário **Redeploy** para o novo valor valer.
- Opcionais já previstas no `.env.example`: `ADMIN_LOGIN_CODE_SECRET`, `ADMIN_INVITE_SECRET`, `ADMIN_PORTAL_SLUG`, `GEMINI_API_KEY`, `APP_URL`.

### 3.3 Fluxo de deploy

Sem GitHub Actions e sem workflows: o deploy é **nativo da integração Git da Vercel**.

1. O projeto `m-q-designer` está conectado ao repositório `M-Q-DESIGNER`.
2. **Production Branch = `main`** (o último deploy de produção foi gerado pelo push do commit `8431fd7`).
3. Framework detectado: **Vite** · Build `vite build` · Output `dist` · Install com `bun install` (há `bun.lock`).
4. Funções em `api/*.ts` são detectadas automaticamente (Node.js serverless).
5. Para publicar: `git push` na `main` (ou merge de um Pull Request) → build automático → produção. Branches e PRs geram **Preview Deployments** com URL própria.
6. Rollback: Vercel → Deployments → escolher um deploy anterior → **Promote to Production**. Não exige novo commit.

Checklist de primeira publicação:

- [ ] Variáveis de ambiente cadastradas (item 3.2) e redeploy executado.
- [ ] SMTP customizado salvo e testado (item 2.2).
- [ ] Site URL + Redirect URLs salvos (item 2.4).
- [ ] Claim `owner` aplicado e novo login realizado (item 1.3).
- [ ] `GET /api/health` respondendo `200` em produção.

> **Atenção ao custo zero:** o plano **Vercel Hobby** é destinado a projetos pessoais/não comerciais. Um site comercial de estúdio de unhas tecnicamente exige o plano Pro (US$ 20/mês). Enquanto o volume for baixo e o uso for de vitrine/agenda pessoal, o Hobby funciona; para uso comercial declarado, o plano pago é a opção correta. O Supabase Free pausa projetos sem atividade por 7 dias — um acesso semanal mantém o banco ativo.

### 3.4 Gatilho gratuito da fila Gmail + Push (sem cron pago)

O endpoint `POST /api/push/process-queue` drena a fila `gmail_push_bot_queue`.
Para rodar sozinho no plano gratuito, o próprio Postgres do Supabase agenda uma chamada a cada minuto com `pg_cron` + `pg_net`.
O `vercel.json` não tem cron e nada é pago.

Migration: `supabase/migrations/20261215200000_gatilho_gratuito_fila_gmail_push_bot.sql`

Como funciona:

1. `cron.schedule('gmail-push-bot-process-queue', '* * * * *', ...)` chama `public.gatilho_gmail_push_bot_fila(10)` a cada minuto.
2. A função só faz o POST quando existe evento `queued` com `next_attempt_at <= now()` e `attempts < max_attempts`. Fila vazia não gera tráfego.
3. `pg_net` chama `{base_url}/api/push/process-queue` com o cabeçalho `x-gmail-push-bot-cron-secret`.
4. A Serverless Function confere o segredo contra `GMAIL_PUSH_BOT_CRON_SECRET` e processa o lote. Sem segredo no ambiente, o caminho do gatilho fica desligado.

Passos para ativar (uma vez):

1. Rode a migration no SQL Editor do Supabase.
2. Grave a URL e um segredo longo e aleatório no Vault (nunca versione o segredo):

```sql
select vault.create_secret('https://m-q-designer.vercel.app', 'gmail_push_bot_base_url');
select vault.create_secret('COLE-AQUI-O-SEGREDO-LONGO-ALEATORIO', 'gmail_push_bot_cron_secret');
```

3. Cadastre o mesmo segredo na Vercel como `GMAIL_PUSH_BOT_CRON_SECRET` (Production e Preview) e faça Redeploy.
4. Confira com `supabase/verificacao_gatilho_fila_gmail_push_bot.sql`: job ativo e `net._http_response` com `status_code = 200` quando houver fila.

Para pausar o gatilho: `select cron.unschedule('gmail-push-bot-process-queue');` (ou `active = false` em `cron.alter_job`).

---

## 4. Etapa 1 — perfis, consentimento e segurança (aplicado)

Migration: `supabase/migrations/20261207010000_etapa1_profiles_auth_rls.sql`
Seed manual: `supabase/seeds/promote_owner.sql`
SQL já aplicado no projeto `pszsegfwnmbyemmmutqg` e verificado no catálogo.

### 4.1 Tabelas

| Tabela | Papel |
| --- | --- |
| `profiles` | 1:1 com `auth.users(id)` (`on delete cascade`). `role` em `client`/`admin`/`owner`, `cpf`/`phone`/`email` únicos, `is_active`, timestamps. |
| `consent_records` | Aceite de termos por usuário (`terms_version_id`), com `ip_hash` e `consented_at`. |
| `admin_invitations` | Convites de admin com `token_hash` único, validade e `status` (`pending`/`accepted`/`expired`/`revoked`). |
| `admin_login_verifications` | Códigos de verificação de login de admin: hash, tentativas, expiração. |

### 4.2 Automação de cadastro

- Trigger `on_auth_user_created` (AFTER INSERT em `auth.users`) chama `public.handle_new_user()`, que cria o perfil com `role = 'client'`.
- O trigger lê `raw_user_meta_data` (`full_name`, `cpf`, `phone`, `email`). Se `cpf`/`phone` não vierem no cadastro, grava marcadores `PENDENTE-<uuid>` para não bloquear o signup; esses campos devem ser completados no primeiro acesso (a constraint é `not null unique`).
- O cadastro do frontend deve enviar esses campos em `options.data` do `signUp` para gravar dados reais.

### 4.3 RLS aplicada

| Tabela | `anon` | `authenticated` | `service_role` |
| --- | --- | --- | --- |
| `profiles` | sem acesso | SELECT do próprio registro; SELECT de todos para `owner`/`admin`; UPDATE apenas de `full_name`, `phone`, `email` e apenas no próprio registro | total |
| `consent_records` | sem acesso | SELECT/INSERT do próprio consentimento; SELECT de todos para `owner`/`admin` | total |
| `admin_invitations` | sem acesso | somente `owner`: SELECT, INSERT e UPDATE (revogação/expiração) | total |
| `admin_login_verifications` | sem acesso | sem acesso (RLS ativa e **nenhuma** política) | total |

Proteções extras em `profiles`:

- `GRANT UPDATE` é por coluna: `role` e `is_active` são inalcançáveis pelo cliente, mesmo com SQL direto no PostgREST.
- Trigger `profiles_protect_privileges` bloqueia troca de `id` e de `role` fora de `service_role`/`postgres` (`errcode 42501`), como segunda barreira.
- `updated_at` mantido pelo trigger `profiles_set_updated_at` (função `public.set_updated_at()`).

### 4.4 Funções de papel

- `public.current_profile_role()` — `SECURITY DEFINER`, lê `profiles.role` de `auth.uid()` sem recursão de RLS.
- `public.is_owner()` e `public.is_owner_or_admin()` — agora derivam de `profiles.role` (não mais do claim do JWT). As políticas de `business_settings`, `terms_versions` e `audit_logs` passam a usar essa mesma fonte, então promover o perfil a `owner` vale imediatamente, sem novo login.
- `EXECUTE` dessas funções é concedido apenas a `authenticated` e `service_role`.

### 4.5 Promover a proprietária a `owner`

1. Cadastre a conta da proprietária (pelo app ou Supabase → Authentication → Add user).
2. Rode `supabase/seeds/promote_owner.sql` no SQL Editor (ajuste o e-mail na variável `v_email` se necessário). O script é idempotente: garante o perfil e atualiza `role = 'owner'`.
3. Faça login novamente e confirme o acesso às áreas de `owner`.

> A promoção não pode ser feita pelo cliente: o `GRANT` por coluna e o trigger de proteção barram qualquer `UPDATE profiles SET role = ...` autenticado. Use o SQL Editor (roda como `postgres`) ou a `service_role` no backend.

---

## 5. Etapa 2 — catálogo de serviços e mídia (aplicado)

Migration: `supabase/migrations/20261207020000_etapa2_catalogo_servicos_storage.sql`
SQL já aplicado no projeto `pszsegfwnmbyemmmutqg` e verificado no catálogo.

### 5.1 Tabelas

| Tabela | Papel |
| --- | --- |
| `service_categories` | Categorias do catálogo: `name`, `slug` único, `sort_order`, `is_active`. |
| `services` | Serviços: categoria opcional, `price >= 0`, `duration_minutes > 0`, `buffer_minutes` (15), `allowed_periods` (`morning`/`afternoon`/`night`), `is_published`, `is_featured`. |
| `service_media` | Mídia do serviço (`image`/`video`), `on delete cascade` a partir de `services` e `sort_order` para ordenação. |

Índices: `services_category_id_idx`, `services_is_published_idx`, `service_media_service_id_idx`, `service_categories_sort_order_idx`. O `updated_at` de `services` é mantido pelo trigger `services_set_updated_at`.

### 5.2 Buckets de storage

| Bucket | Leitura | Upload | Limite por arquivo |
| --- | --- | --- | --- |
| `service-media` | pública | `owner`/`admin` | 5 MB |
| `portfolio-media` | pública | `owner`/`admin` | 5 MB |

- `public = true` (leitura via URL pública) e `file_size_limit = 5242880` bytes, para preservar a cota gratuita.
- Políticas em `storage.objects` (escopo apenas nesses dois buckets):
  - SELECT para `anon` e `authenticated` (`storage_media_public_read`).
  - INSERT/UPDATE/DELETE apenas para `authenticated` com `public.is_owner_or_admin()` verdadeiro.
- Como a leitura é pública, a gravação é o único ponto de controle: o papel vem de `profiles` (Etapa 1), então um `client` autenticado não consegue enviar, alterar ou apagar arquivos.

### 5.3 RLS no banco

| Tabela | `anon` | `authenticated` | `service_role` |
| --- | --- | --- | --- |
| `service_categories` | SELECT de `is_active = true` | SELECT de todas para `owner`/`admin`; INSERT/UPDATE/DELETE só `owner`/`admin` | total |
| `services` | SELECT de `is_published = true` | SELECT de todos (inclusive rascunhos) para `owner`/`admin`; INSERT/UPDATE/DELETE só `owner`/`admin` | total |
| `service_media` | SELECT da mídia de serviços publicados | SELECT de toda a mídia para `owner`/`admin`; INSERT/UPDATE/DELETE só `owner`/`admin` | total |

- `anon` recebe apenas `GRANT SELECT`; escrita exige `authenticated` **e** papel `owner`/`admin` na política.
- Toda escrita usa `public.is_owner_or_admin()`, a mesma fonte de verdade da Etapa 1 — promover o perfil vale sem novo login.

### 5.4 Verificação rápida

- `select id, public, file_size_limit from storage.buckets;` → os dois buckets com `5242880`.
- `select tablename, policyname, cmd, roles from pg_policies where tablename like 'service%';` → 15 políticas (5 por tabela) + as 4 de `storage.objects`.
- `has_table_privilege('anon', 'public.services', 'INSERT')` → `false`.

---

## 6. Etapa 2 + Etapa 3 — catálogo, mídia e agendamentos (aplicado e verificado)

Migrations:

- `20261207020000_etapa2_catalogo_servicos_storage.sql` — `service_categories`, `services`, `service_media` e buckets `service-media`/`portfolio-media`.
- `20261207030000_etapa3_agendamentos.sql` — `appointments` (reserva de horário) com RLS.
- `20261207040000_corrige_grants_rls.sql` — GRANTs que faltavam para as políticas existentes.

### 6.1 Tabelas e integridade

| Tabela | Chaves estrangeiras | Observações |
| --- | --- | --- |
| `service_categories` | — | 4 categorias oficiais semeadas (Manicure, Pedicure, Tranças, Cabelo). |
| `services` | `category_id → service_categories` | `price`, `duration_minutes`, `buffer_minutes`, `allowed_periods`, `is_published`, `is_featured`. |
| `service_media` | `service_id → services` (cascade) | `media_url`, `media_type` (`image`/`video`), `sort_order`. |
| `appointments` | `client_id → profiles` (cascade), `service_id → services` (set null) | Guarda snapshots (`service_name`, `price`, `duration_minutes`), `scheduled_date`, `start_time`, `end_time`, `status`. |

Regra de negócio no banco: índice único parcial `appointments_active_slot_unique` em `(scheduled_date, start_time)` para `status in ('pending','confirmed','completed')` — impede dois atendimentos no mesmo horário. Os buckets têm limite de 5 MB por arquivo e leitura pública.

### 6.2 RLS e GRANTs efetivos (conferidos via `has_table_privilege`)

| Tabela | `anon` | `authenticated` | `service_role` |
| --- | --- | --- | --- |
| `service_categories` | só `is_active = true` | staff vê tudo; escrita só `owner`/`admin` | total |
| `services` | só `is_published = true` | staff vê rascunhos; escrita só `owner`/`admin` | total |
| `service_media` | só de serviço publicado | staff vê tudo; escrita só `owner`/`admin` | total |
| `appointments` | sem acesso | SELECT/INSERT do próprio; `status` só muda por `owner`/`admin` | total |
| `profiles` | sem acesso | SELECT do próprio; UPDATE apenas de `full_name`/`phone`/`email` | total |
| `consent_records` | sem acesso | SELECT/INSERT do próprio | total |
| `business_settings` / `terms_versions` | leitura | leitura; escrita `owner`/`admin` | leitura + escrita |

Correções aplicadas porque a política existia mas o GRANT não: `consent_records` (SELECT/INSERT para `authenticated`), `appointments` (UPDATE/DELETE para `authenticated`), `audit_logs` (SELECT para `service_role`), `business_settings` e `terms_versions` (INSERT/UPDATE para `service_role`).

### 6.3 Como frontend e backend se conectam

- **Frontend**: `src/lib/supabase.ts` cria o cliente com `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY`; quando o build não recebe essas variáveis, chama `GET /api/client/config` e monta o cliente em tempo de execução. Todas as leituras públicas passam por RLS (`is_published`/`is_active`).
- **Backend**: `server/lib/supabaseAdmin.ts` usa `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` (ignora RLS) e é o único caminho de escrita administrativa; `api/client/[action].ts` concentra `config`, `signup` e `record-consent`.
- **Storage**: uploads de imagem/vídeo do painel administrativo usam `service-media` (público para leitura, escrita apenas staff).

### 6.4 Verificação executada em produção

- Anon: lê `business_settings`, `terms_versions` (vigente), 4 categorias e **somente** serviço publicado; INSERT/UPDATE negados (401/42501); `profiles` invisível.
- Autenticado (cliente real): cadastro + consentimento gravados; enxerga apenas serviço publicado; cria agendamento para si (201); tentativa de criar para outra cliente bloqueada pela RLS (403); leitura restrita aos próprios agendamentos; tentativa de mudar `status` não altera a linha.
- Dados de teste removidos após a verificação (serviços e cliente temporários).

### 6.5 Pendência de infraestrutura (não é banco)

O 2FA administrativo envia o código pelo nosso backend (nodemailer), que lê `GMAIL_SMTP_USER` e `GMAIL_SMTP_APP_PASSWORD` **do ambiente da Vercel**. As credenciais SMTP salvas no painel do Supabase pertencem ao serviço de Auth do Supabase e não são expostas à Vercel nem ao código. Enquanto essas duas variáveis não existirem na Vercel, o login administrativo entra sem código (com auditoria); ao cadastrá-las e refazer o deploy, o 2FA volta a ser exigido automaticamente.
