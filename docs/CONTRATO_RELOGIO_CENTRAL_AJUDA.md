# CONTRATO TECNICO - Relogio do Servidor + Central de Ajuda Ilustrada

Data: 2026-12-19 | Branch: `arena/bed09b7b-m-q-designer` | Projeto Supabase: `pszsegfwnmbyemmmutqg` | Vercel: `m-q-designer` (Hobby)

Migracao aplicada e testada: `supabase/migrations/20261219160000_relogio_servidor_central_ajuda.sql`
(100% aditiva, 100% idempotente, zero "&" em textos salvos). Testes: `supabase/tests/validacao_relogio_central_ajuda.sql`.

---

## 1. `get_server_clock_context()` -> jsonb

Chamada: `select public.get_server_clock_context();` ou `client.rpc('get_server_clock_context')`.
Permissoes: `REVOKE ALL FROM PUBLIC; GRANT EXECUTE TO anon, authenticated`. SECURITY DEFINER, `search_path = public`.

Retorno EXATO (sem null):

```json
{
  "server_now_iso": "2026-12-19T15:26:21.911Z",
  "server_epoch_ms": 1797693981911,
  "timezone_iana": "America/Porto_Velho",
  "shift": "morning",
  "greeting": "Bom dia"
}
```

| Campo | Semantica |
|---|---|
| `server_now_iso` | `to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')` - relogio do servidor, nunca o do dispositivo |
| `server_epoch_ms` | `floor(extract(epoch from now()) * 1000)::bigint` - para sincronia de relogio ao vivo |
| `timezone_iana` | Fuso IANA lido de `business_settings.studio_timezone` (default `America/Porto_Velho`) - **INTERNO: nunca exibir cidade ou fuso na tela do usuario** |
| `shift` | `morning` (05:00-11:59), `afternoon` (12:00-17:59), `night` (18:00-04:59) - calculo no fuso do estudio |
| `greeting` | `Bom dia` / `Boa tarde` / `Boa noite` conforme o turno |

Defensivo: se `studio_timezone` conter valor invalido, a funcao cai para `America/Porto_Velho` sem quebrar o boot.
Campo novo em `business_settings`: `studio_timezone text NOT NULL DEFAULT 'America/Porto_Velho'` (ADD COLUMN IF NOT EXISTS).

## 2. `get_fast_boot_context()` -> jsonb (chave nova `server_clock`)

Todas as chaves existentes foram preservadas (nenhuma removida ou renomeada).
O app recebe o horario exato do servidor no boot, sem consulta extra:

```json
{
  "ok": true,
  "authenticated": true,
  "role": "client",
  "is_staff": false,
  "profile": { "id": "...", "role": "client", "full_name": "...", "email": "...", "cpf": "...", "phone": "...", "access_code_verified": true, "account_status": "active", "is_active": true, "blocked_until": null, "blocked_clause_code": null, "ios_preferred_channel": null },
  "experience_config": { },
  "contact_links": { "studio_name": "...", "whatsapp_official_link": "...", "instagram_official_url": "...", "phone_whatsapp": "..." },
  "unread_notifications_count": 0,
  "timezone": "America/Porto_Velho",
  "server_time": "2026-12-19T15:26:41.421+00:00",
  "server_clock": { "server_now_iso": "...", "server_epoch_ms": 1797694001421, "timezone_iana": "America/Porto_Velho", "shift": "morning", "greeting": "Bom dia" }
}
```

`server_clock` segue exatamente o contrato da secao 1. O usuario logado ja e identificado por
`role` (`owner`/`admin` = Administrador, `client` = Cliente) e `is_staff`. O fuso (`timezone` e
`timezone_iana`) serve apenas para calculo - a interface mostra somente hora, turno e saudacao.

## 3. `get_help_center_topics(p_scope text default 'auto')` -> jsonb

Chamada: `client.rpc('get_help_center_topics', { p_scope: 'login' })` (ou `p_scope: 'client'`, `'admin'`, `'auto'`).
Permissoes: `REVOKE ALL FROM PUBLIC; GRANT EXECUTE TO anon, authenticated, service_role`.

### Resolucao de escopo (filtragem automatica por perfil)

| Condicao | Escopo retornado | Conteudo |
|---|---|---|
| `p_scope = 'login'` OU visitante (sem login) | `login` | 6 topicos da tela de login + `contact_links` |
| Logado como Administrador (`owner`/`admin`) | `admin` | 11 topicos do administrador + `contact_links` |
| Logado como Cliente (`role = 'client'`) | `client` | 8 topicos do cliente (7 se fidelidade nao autorizada) + `contact_links` |

Protecao defensiva: um cliente que pedir `p_scope = 'admin'` recebe `client`; um admin que pedir
`p_scope = 'client'` recebe `admin`. O perfil sempre decide - nunca vaza conteudo de outro perfil.

Fidelidade: o topico `cliente-fidelidade` (`requires_loyalty_authorized = true`) so aparece quando
`client_experience_config.loyalty_config->>'is_authorized_for_clients' = true` (hoje: `false` -> 7 topicos).

### Retorno EXATO (sem null)

```json
{
  "scope": "login",
  "categories": ["Notificacoes", "Aplicativo no Celular", "Acesso", "Codigo de Acesso", "Recuperacao", "Primeiro Cadastro"],
  "topics": [
    {
      "id": "uuid",
      "slug": "login-ativar-notificacoes",
      "category": "Notificacoes",
      "title": "Como ativar as notificacoes antes de entrar",
      "summary": "Ative as notificacoes Push na tela de login e receba codigos e avisos automaticos do robo.",
      "icon_key": "bell",
      "illustration_key": "push_permission",
      "steps": [
        { "step_number": 1, "title": "Toque no botao de notificacoes", "description": "Toque no botao dourado \"Ativar Notificacoes Agora\" na tela de login.", "visual_key": "push_button" },
        { "step_number": 2, "title": "Permita no navegador", "description": "Na janela do navegador (Chrome, Edge, Safari ou celular), toque em \"Permitir\".", "visual_key": "browser_allow" },
        { "step_number": 3, "title": "Dica especial para iPhone", "description": "Se estiver no iPhone pelo Safari, voce pode instalar o aplicativo na Tela de Inicio para usar Push ou confirmar seu codigo diretamente pelo Gmail.", "visual_key": "ios_safari_note" }
      ],
      "requires_loyalty_authorized": false,
      "sort_order": 1
    }
  ],
  "contact_links": {
    "studio_name": "Mariane Quintiliano | Nail Designer",
    "whatsapp_official_link": "https://wa.me/message/HAYNZGWGHWPUM1",
    "instagram_official_url": "https://www.instagram.com/mari_naildesigner16?cnvx=NGRzbnp6ZGI2MDBl"
  }
}
```

`categories` vem em ordem de aparicao (primeiro `sort_order` de cada categoria). `topics` vem
ordenado por `sort_order`. Arrays sempre presentes (`COALESCE(..., '[]'::jsonb)`), `contact_links`
sempre com as 3 chaves preenchidas.

### Catalogo de topicos (25 no total)

- **login (6)**: `login-ativar-notificacoes`, `login-instalar-iphone`, `login-entrar-conta`,
  `login-codigo-primeiro-acesso`, `login-esqueci-senha`, `login-cadastro-ou-link`
- **client (8)**: `cliente-como-agendar`, `cliente-lista-espera`, `cliente-confirmar-reagendar`,
  `cliente-pagamentos-recibo`, `cliente-fidelidade` (exige fidelidade autorizada),
  `cliente-mensagens-canais`, `cliente-notificacoes-pwa`, `cliente-conta-lgpd`
- **admin (11)**: `admin-dashboard-visao`, `admin-gestao-agendamentos`, `admin-horarios-bloqueios`,
  `admin-clientes-preregistro`, `admin-fluxo-clientes`, `admin-vitrine-servicos`, `admin-fidelidade`,
  `admin-caixa-fechamento`, `admin-estoque-relatorios`, `admin-robo-push-gmail`, `admin-equipe-arquivos-backup`

Formato de `steps`: `[{ "step_number": int, "title": string, "description": string, "visual_key": string }]`
(3 passos na maioria; 4 passos em `admin-gestao-agendamentos`, `admin-clientes-preregistro` e `admin-caixa-fechamento`).
`illustration_key` mapeia a ilustracao do passo a passo; `icon_key` mapeia o icone do topico (tokens estilo lucide).

## 4. Tabela `public.help_center_topics` (RLS estrito)

Colunas: `id uuid pk`, `slug text unique`, `audience text check ('login','client','admin')`,
`category`, `title`, `summary`, `icon_key` (default `help-circle`), `illustration_key`
(default `generic_guide`), `steps jsonb` (default `[]`), `requires_loyalty_authorized bool`,
`sort_order int`, `is_active bool`, `updated_at timestamptz` (trigger de touch automatico).
Indice: `idx_help_center_topics_audience_order (audience, is_active, sort_order)`.

RLS habilitado. Leitura direta e escrita (INSERT/UPDATE/DELETE) somente para `public.is_admin_or_owner()`
(policies `help_center_topics_admin_select` e `help_center_topics_admin_write`).
Clientes e visitantes leem EXCLUSIVAMENTE pela RPC `get_help_center_topics` (a tabela nem tem GRANT para `anon`).

## 5. Cache inteligente: `get_app_data_versions()` -> chave `help_center`

Adicionada APENAS a chave leve abaixo (todas as chaves anteriores preservadas nos dois perfis):

```json
"help_center": { "updated_at": "2026-12-19T15:20:00+00:00", "count": 25 }
```

## 6. Validacao Vercel (plano gratuito Hobby)

- Projeto `m-q-designer` (`prj_q9gyIkkKk39LpnLawYJNIYwgeN1G`), plan `hobby`, deployment de producao `dpl_3hAYzzpiEFyJx1ZA5JKebENz7S6v` **READY/PROMOTED** (main @ `d7029a6`).
- Rotas diretas em `/api` (excluindo `_modules` e `_utils`): **9 de 12** permitidas - nenhuma rota nova criada
  (`health.ts`, `account/[...path].ts`, `admin/[...path].ts`, `attendance/respond.ts`, `auth/[...path].ts`,
  `bot/[...path].ts`, `client/[...path].ts`, `pre-registration/[...path].ts`, `push/[...path].ts`).
- Environment Variables (Config e Secret) intactas: `ADMIN_SESSION_SECRET`, `ADMIN_PORTAL_SLUG`,
  `ADMIN_LOGIN_CODE_SECRET`, `ADMIN_INVITE_SECRET`, `WHATSAPP_OTP_ENCRYPTION_SECRET`, `GMAIL_SMTP_USER`,
  `GMAIL_SMTP_APP_PASSWORD`, `GMAIL_PUSH_BOT_CRON_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`,
  `VAPID_SUBJECT`, `VITE_VAPID_PUBLIC_KEY`, `APP_BASE_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`,
  `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_PUBLISHABLE_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`
  (nenhuma alterada nesta missao; valores secretos permanecem protegidos como `sensitive`/`secret`).
- `vercel.json` intacto: HSTS (`max-age=63072000; includeSubDomains; preload`), CSP completa,
  `X-Robots-Tag: noindex, nofollow`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`,
  `Permissions-Policy`, cache `no-store` para `/sw.js` e `/sw-push.js` e `immutable` para `/assets/*`.
- Conexao Backend-Frontend: `VITE_SUPABASE_URL` aponta para `pszsegfwnmbyemmmutqg.supabase.co` (mesmo
  projeto onde a migracao foi aplicada) e as RPCs novas estao disponiveis via PostgREST apos `NOTIFY pgrst, 'reload schema'`.

## 7. Preservacao (auditoria)

- Nenhuma tabela, funcao, chave JSON, dado ou modulo existente foi removido ou renomeado.
- RPCs protegidas verificadas presentes: Caixa (`admin_get_cash_overview`, `admin_get_monthly_closing`,
  `admin_delete_financial_entry`), Agendamentos (`admin_delete_appointment`, `admin_complete_appointment_strict`,
  `admin_revert_accidental_completion`, `get_day_schedule_slots_detailed`, `admin_get_agenda_grid`,
  `admin_list_archived_appointments`), Clientes (`admin_delete_pre_registered_client`,
  `admin_set_client_block_status`, `admin_ban_and_erase_client`), Pendencias
  (`sync_and_get_admin_pendencies`, `sync_and_list_admin_pendencies`), Seguranca
  (`verify_client_access_code_atomic`, `verify_admin_2fa_code_atomic`), Pre-cadastro
  (`get_or_prepare_preregistration_token`).
- Zero "&" em qualquer texto salvo (`title`, `summary`, `steps`).
- Idempotencia comprovada por re-execucao: 25 topicos permanecem 25, 1 coluna, 1 indice, 2 policies, 1 trigger.

## 8. Consumo no Google AI Studio / frontend

```ts
// Tela de Login (visitante)
const { data } = await supabase.rpc('get_help_center_topics', { p_scope: 'login' });
// data.scope === 'login'; data.topics[]; data.contact_links

// Cliente ou Admin (perfil detectado automaticamente)
const { data: help } = await supabase.rpc('get_help_center_topics'); // p_scope default 'auto'

// Relogio ao vivo sincronizado com o servidor (ja embutido no boot)
const { data: boot } = await supabase.rpc('get_fast_boot_context');
const clock = boot.server_clock; // { server_now_iso, server_epoch_ms, timezone_iana, shift, greeting }
// UI: exibir apenas greeting + hora (relogio ao vivo via server_epoch_ms); NUNCA exibir timezone_iana.
```
