# Contrato Técnico — Push PWA, HTTPS/Vercel e Vitrine em Destaque

Contrato exato entre o app **Mariane Quintiliano — Nail Designer**
(`https://www.marianemqnaildesigner.com.br`) e clientes externos
(Google AI Studio, PWA próprio, painel próprio). Última revisão:
auditoria e correções com testes reais em produção.

Regra absoluta: **a permissão de notificação é 100% Push PWA real**.
Não existe endpoint, flag, fallback ou bypass de "permissão por Gmail".
O e-mail transacional de backend (códigos de acesso, redefinição de
senha, recibos) continua sendo enviado em paralelo e de forma
silenciosa, mas nunca substitui a permissão Push nem libera acesso.

---

## 1. Domínio, HTTPS e Vercel

| Item | Valor |
| --- | --- |
| Domínio canônico | `www.marianemqnaildesigner.com.br` |
| Domínio apex | `marianemqnaildesigner.com.br` com redirect **308** para `www` |
| DNS `www` | CNAME para a Vercel (`*.vercel-dns-017.com`) |
| DNS apex | A records da Vercel |
| Certificado TLS | Let's Encrypt automático da Vercel (desafio http-01), cadeias válidas nos dois hosts |
| Status Vercel | `verified: true`, `misconfigured: false` nos dois domínios |
| Deployment Protection | **desativada em Production** (site público responde 200 sem SSO) |
| Mixed content | nenhum (assets, imagens e API servidos em HTTPS) |
| HTTP | redireciona para HTTPS pela plataforma Vercel |

## 2. Endpoint público da chave VAPID

```http
GET https://www.marianemqnaildesigner.com.br/api/client/config
```

Resposta (200, pública, sem autenticação):

```json
{
  "ok": true,
  "configured": true,
  "supabaseUrl": "https://SEU-PROJETO.supabase.co",
  "supabaseAnonKey": "...",
  "vapidPublicKey": "B...87 caracteres base64url...",
  "vapid_public_key": "B...87 caracteres base64url...",
  "push_enabled": true
}
```

- `vapid_public_key` é a chave pública VAPID (applicationServerKey).
  Faça o decode base64url para `Uint8Array` antes de assinar.
- Variáveis de ambiente na Vercel (Production e Preview):
  `VAPID_PUBLIC_KEY` e `VITE_VAPID_PUBLIC_KEY` com **o mesmo valor**;
  `VAPID_PRIVATE_KEY` existe apenas no servidor e **nunca** deve ser
  exposta no cliente; `VAPID_SUBJECT` no formato `mailto:...`.
- `push_enabled: true` sempre que a chave pública está configurada.

## 3. Salvar a assinatura Push (bind por usuário e aparelho)

Pré-requisitos: navegador com `PushManager`, permissão `granted` e
usuário autenticado (Supabase Auth). Fluxo oficial:

1. `registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })`
2. Extrair `endpoint`, `getKey('p256dh')` e `getKey('auth')`.
3. RPC de isolamento (obrigatória primeiro):

```sql
select public.bind_push_subscription_isolated(
  p_endpoint text,      -- endpoint completo do PushManager
  p_p256dh text,        -- chave p256dh em base64
  p_auth text,          -- chave auth em base64
  p_user_agent text     -- navigator.userAgent
);
-- retorna jsonb { ok, registered, id, subscription_id, user_id, audience_role, endpoint }
```

4. RPC de enriquecimento (fingerprint real, tipo/rótulo do aparelho,
   preferências por categoria):

```sql
select public.upsert_push_subscription(
  p_device_fingerprint text,
  p_device_type text,   -- mobile_android | mobile_ios | tablet | chrome_browser | safari_browser | firefox_browser | edge_browser | desktop
  p_device_label text,
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_preferences jsonb,
  p_sound_enabled boolean default true,
  p_user_agent text default null
);
```

No logout ou troca de conta, desvincular somente o aparelho atual:

```sql
select public.unbind_push_subscription_on_logout(p_endpoint text);
-- retorna jsonb { ok, removed }
```

Isolamento garantido no banco: o bind remove o mesmo endpoint de
outra conta; `audience_role` deriva do papel do perfil (`admin` para
owner/admin, `client` para clientes); vários aparelhos por conta são
suportados (uma linha por endpoint/fingerprint).

## 4. Disparar Push e endpoint de teste real

```http
POST https://www.marianemqnaildesigner.com.br/api/push/dispatch
Authorization: Bearer <token Supabase do chamador>
Content-Type: application/json

{
  "event_type": "booking_confirmed",
  "category": "new_booking",
  "target_scope": "client_user",          // admin_only | client_user | both
  "recipient_user_id": "uuid ou null",    // obrigatório para client_user
  "title": "...",
  "body": "...",
  "url": "/notificacoes",
  "admin_url": null,
  "device_fingerprint": null              // opcional, restringe ao aparelho
}
```

- Equipe (`owner`/`admin`) pode disparar para qualquer escopo.
- Cliente só pode disparar o autoteste do próprio aparelho
  (`event_type: "device_push_test"`, `target_scope: "client_user"`),
  com título e corpo fixos no servidor.
- Endpoint de teste equivalente (alias; sem `event_type` no corpo,
  assume `device_push_test`):

```http
POST https://www.marianemqnaildesigner.com.br/api/push/push_test_self
Authorization: Bearer <token Supabase do chamador>
{ "device_fingerprint": "opcional" }
```

Resposta do autoteste (e de qualquer `device_push_test`):

```json
{
  "ok": true,
  "configured": true,
  "targeted": 1,
  "sent": 1,
  "failed": 0,
  "removed": 0,
  "sentAdmin": 0,
  "sentClient": 1,
  "reason": "push_delivered"
}
```

`reason` possíveis: `push_delivered`,
`no_eligible_push_subscription`, `push_delivery_failed`,
`vapid_not_configured`. Erros 404/410 do provedor removem **somente**
a assinatura expirada; os demais aparelhos da conta continuam ativos.

Categorias aceitas: `general`, `new_booking`, `cancellations`,
`reschedules`, `late_suspensions`, `renewal_requests`, `payments`,
`reminders`, `messages`, `accounts`, `verifications`, `access_codes`.

## 5. Payload entregue ao Service Worker

Todo disparo real envia exatamente este formato (o SW lê os campos
planos e também espelha em `data`):

```json
{
  "title": "Título",
  "body": "Texto",
  "url": "/notificacoes/123",
  "action_url": "/notificacoes/123",
  "tag": "mq-client-new_booking-...",
  "icon": "/mq-logo-192-v4.png",
  "badge": "/mq-favicon-64-v4.png",
  "type": "notification",
  "category": "new_booking",
  "event_type": "booking_confirmed",
  "audience_role": "client",
  "sound_enabled": true,
  "timestamp": 0,
  "notification_id": "uuid ou null",
  "data": {
    "title": "Título",
    "body": "Texto",
    "url": "/notificacoes/123",
    "tag": "mq-client-new_booking-...",
    "icon": "/mq-logo-192-v4.png",
    "badge": "/mq-favicon-64-v4.png",
    "category": "new_booking",
    "event_type": "booking_confirmed",
    "audience_role": "client",
    "notification_id": "uuid ou null"
  }
}
```

Cobertura real de eventos (fila `gmail_push_bot_queue` processada a
cada minuto + disparo direto de códigos): novo agendamento,
confirmação, reagendamento, cancelamento e suspensão por atraso,
conclusão e lembretes, pendências admin e cliente, mensagens,
avisos e comunicados, datas comemorativas, pré-cadastro e convites,
fila de espera, avaliações e moderação, pagamentos e recibos.

## 6. Tabelas e RPCs reais do banco

- `public.push_subscriptions` — colunas: `id, user_id,
  device_fingerprint, device_type, device_label, endpoint, p256dh,
  auth, is_enabled, sound_enabled, preferences, permission_state,
  user_agent, last_seen_at, created_at, updated_at, audience_role,
  last_push_success_at, last_push_error, verified_at`.
- Notificações in-app: `public.notification_events` +
  `public.notification_user_states`. **Não existem** tabelas separadas
  `admin_notifications`/`client_notifications`; o isolamento é por
  `recipient_user_id`/`recipient_role` nas tabelas acima.
- `public.get_eligible_push_targets(p_target_scope text,
  p_target_user_id uuid, p_category text)` — seleção isolada por
  papel e preferências (somente servidor).
- `public.verify_device_push_ready(p_device_fingerprint text,
  p_endpoint text)` — `ready` significa exatamente Push registrado
  neste aparelho (sem qualquer condição de Gmail).
- `public.get_my_access_verification_status(p_device_fingerprint text)`
  — `can_proceed_to_code_confirmation` exige Push registrado.
- `public.get_client_code_delivery_policy(p_user_id uuid,
  p_device_fingerprint text, p_browser_supports_push boolean)` —
  nunca retorna canal somente-Gmail; sem Push retorna
  `requires_push_install_to_proceed: true` e
  `reason: "push_subscription_required"`.
- `public.set_my_ios_channel_preference(p_channel text)` — aceita
  apenas `pwa_push`.

## 7. Serviços em destaque na vitrine pública

- Campo de destaque: **`services.is_featured`** (boolean). Serviço
  visível exige **`services.is_published = true`**.
- RPCs públicas: `public.get_public_showcase_catalog()` e
  `public.client_list_showcase_services_fast()`.
- Ordenação oficial: `is_featured` verdadeiro primeiro, depois
  `sort_order` crescente (é o `display_order`), depois nome.
- Campos por serviço: `id, name, price, duration_minutes,
  is_featured, description, sort_order` (display_order);
  `category` vem de `service_categories.name` via `category_id`;
  `image_url` é a primeira mídia de `service_media` por `sort_order`
  (`media_url`). Na RPC rápida os nomes são `image_url` e
  `category_name`; na RPC completa cada serviço traz `media[]` e o
  front-end usa a primeira mídia como capa.

## 8. Limites operacionais (Vercel Hobby)

- Uma única rota direta em `api/*.ts` (`api/health.ts`); Push fica nos
  catch-alls `api/push/[...path].ts` e congêneres, sem novos arquivos.
- Nenhum cron sub-diário em `vercel.json` (somente backup diário).
  A fila de Push roda por pg_cron/pg_net no Supabase a cada minuto.


## 9. Adendo 2026-12-30 — Push mobile multi-device, fotos completas e auto-atualizacao

### 9.1 Assinaturas exatas no Supabase (producao)

- `public.bind_push_subscription_isolated(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text DEFAULT NULL) RETURNS jsonb`
  - Retorno: `{ok, registered, id, subscription_id, user_id, audience_role ('client' ou 'admin'), device_type, endpoint}`.
  - Exige `auth.uid()`; endpoint, p256dh e auth nao vazios.
  - Isolamento: apaga apenas vinculos do MESMO endpoint pertencentes a outros usuarios; os demais aparelhos do mesmo usuario sao preservados (multiplos dispositivos simultaneos por endpoint).
  - `device_type` derivado do user_agent: contem `android` = `mobile_android`; `ipad` = `tablet`; `iphone` ou `mobile` = `mobile_ios`; demais = `desktop`. Rotulos: Celular Android, Celular iPhone, Tablet, Computador.
- `public.unbind_push_subscription_on_logout(p_endpoint text) RETURNS jsonb` = `{ok, removed}`; apaga somente linhas do endpoint do usuario atual.
- `public.upsert_push_subscription(p_device_fingerprint text, p_device_type text, p_device_label text, p_endpoint text, p_p256dh text, p_auth text, p_preferences jsonb DEFAULT NULL, p_sound_enabled boolean DEFAULT true, p_user_agent text DEFAULT NULL) RETURNS jsonb` (contrato da secao 3; normalizacao de tipo: `android`/`mobile` = `mobile_android`; `ios`/`iphone` = `mobile_ios`; `tablet`/`ipad` = `tablet`; `desktop`/`web`/`browser` = `desktop`; `chrome`/`safari`/`firefox`/`edge` = sufixo `_browser`; demais = `unknown`).
- `push_subscriptions.endpoint` e `text` sem limite de caracteres (endpoints longos de Android FCM e Apple Web Push aceitos; testados com 175 a 197 caracteres).
- CHECK de `device_type` aceita: `android`, `ios`, `desktop`, `mobile`, `web`, `mobile_android`, `mobile_ios`, `tablet`, `unknown`, `browser`, `chrome_browser`, `safari_browser`, `firefox_browser`, `edge_browser`.
- ZERO logica, flag, fallback ou bypass de permissao por Gmail no backend. E-mail continua apenas transacional e isolado.

### 9.2 Envio web-push (motores) e chave publica

- Options obrigatorias nos tres motores de envio: `{ TTL: 86400, urgency: 'high' }` — `api/_utils/webPush.ts`, `serverless/push/dispatch.ts`, `serverless/push/processQueue.ts`. `topic` nao se aplica (notificacoes nao-colapsaveis).
- Leitura da chave publica ANTES do clique: `GET /api/client/config` = `{ok, configured, vapidPublicKey, vapid_public_key, push_enabled}` (as duas chaves identicas).
- Chave publica valida: 87 caracteres base64url, 65 bytes decodificados, primeiro byte `0x04` (ponto nao-comprimido P-256).
- Autoteste autenticado: `POST /api/push/push_test_self` (ver secao 4).

### 9.3 Vitrine publica — campos exatos de fotos

- `public.get_public_showcase_catalog()` retorna `{categories, services, featured_services, featured_count, services_count, experience_config, contact_links}`.
  - Cada item de `services[]` (e de `featured_services[]`): `id, category_id, name, description, price, duration_minutes, buffer_minutes, sort_order, is_published, is_featured, maintenance_interval_days, allowed_periods, media, image_url, images, gallery_urls, updated_at`.
  - `media[]` = objetos `{id, media_url, media_type, sort_order}` com TODAS as fotos do servico, ordenadas por `sort_order`, `created_at`, `id`.
  - `image_url` = URL da primeira foto (capa) ou `null` quando o servico nao tem fotos.
  - `images[]` e `gallery_urls[]` = arrays de strings com TODAS as `media_url` na mesma ordem (conteudo identico nos dois campos).
  - Ordenacao dos servicos: `is_featured` desc primeiro, depois `sort_order` asc e `name` asc.
- `public.client_list_showcase_services_fast()` retorna `{items, total, server_time}`.
  - Cada item de `items[]`: `id, name, description, price, duration_minutes, image_url, media, images, gallery_urls, category_name, badge (= is_featured), is_featured, sort_order, updated_at`, com `media[]`, `images[]` e `gallery_urls[]` seguindo exatamente a mesma regra acima.
- Pastas de Fotos (Galeria de Trabalhos): nao existe tabela nem RPC de pastas. Cada pasta e um servico com fotos em `service_media`. Fotos da pasta: usar `services[].media` (objetos) ou `services[].images[]` / `services[].gallery_urls[]` (URLs), na ordem retornada; capa da pasta = `image_url`. Para a esteira (troca automatica), alternar as fotos dentro do mesmo servico usando esses arrays.
- Fonte: `public.service_media (id, service_id, media_url, media_type, sort_order, created_at)`. Servico sem linhas em `service_media` retorna arrays vazios e `image_url` nulo.

### 9.4 Auto-atualizacao na Vercel (vercel.json)

- Cabecalhos anti-cache:
  - `/version.json`: `Cache-Control: no-cache, no-store, must-revalidate` + `Pragma: no-cache` + `Expires: 0`.
  - `/sw.js`: idem + `Service-Worker-Allowed: /`.
  - `/manifest.webmanifest`: `Cache-Control: no-cache, no-store, must-revalidate`.
  - `/` e `/index.html`: `Cache-Control: no-cache, no-store, must-revalidate`.
- O rewrite SPA de fallback para `/index.html` NAO captura: `api/`, `assets/`, `robots.txt`, `sitemap.xml`, `sw.js`, `manifest.webmanifest`, `version.json`, `favicon.ico`, nem qualquer caminho contendo ponto.
- `/version.json` = `{"version": "...", "releasedAt": "..."}` sincronizado no build a partir de `APP_VERSION` em `src/config/appVersion.ts`. Incrementar a constante a cada publicacao de frontend para disparar o auto-update dos clientes instalados.
- CSP: `script-src` inclui o `sha256` do script inline de boot do `index.html`. QUALQUER alteracao nesse script exige recalcular o hash sobre o conteudo exato entre `<script>` e `</script>` (o Vite preserva o script verbatim: source igual a dist) e atualizar `vercel.json` no mesmo commit. Hash vigente: `sha256-X3xgDoLgVAQdwECtetvMl1pjyFy4QKQ5aicBUvgSPqs=`.
- Hobby confirmado: 9 funcoes em `/api` (`account/[...path]`, `admin/[...path]`, `attendance/respond`, `auth/[...path]`, `bot/[...path]`, `client/[...path]`, `health`, `pre-registration/[...path]`, `push/[...path]`), no maximo 12. Zero cron sub-diario na Vercel (unico cron: backup diario).


## 10. Adendo 2026-12-30 (2) — Contrato CRT-MQ-2026-0001: conclusao da assinatura do Desenvolvedor

Diagnostico em producao (Cenario B): `developer_signed_at` preenchido em 27/12/2026, mas `developer_signature_data_url`, `developer_signature_hash_sha256`, `developer_signature_ip`, `developer_signature_user_agent` e `developer_signature_name` estavam NULL, sem evento correspondente em `audit_logs` e sem bucket de assinaturas no Storage. A assinatura da proprietaria (28/12/2026, imagem integra, SHA-256 `70f10c87edf2fb699f8a6831cda071f87ac31f41a5957b90e78fab0fa3160dad`, IP real) permanece 100% intacta.

### 10.1 Campos exatos retornados por `public.admin_get_copyright_contract()`
Topo (alem de `ok, authorized, party, viewer_party, status, contract_id, contract_code, owner_user_id, developer_user_id, owner_full_name, developer_full_name, created_at, updated_at, contract`):
- `owner_signed_at`, `developer_signed_at`
- `owner_signature_data_url`, `developer_signature_data_url` (imagem grafica data URL; `null` quando ausente)
- `owner_signature_sha256`, `developer_signature_sha256` (64 hex; `null` quando ausente)
- `owner_signature_ip`, `developer_signature_ip` e aliases `owner_signed_ip`, `developer_signed_ip`
- `owner_signature_user_agent`, `developer_signature_user_agent`
- `canonical_text_sha256` (= `canonical_text_hash_sha256` da tabela)
- `sealed_document_sha256` e `final_document_hash_sha256` (mesmo valor: selo final do documento)
- `sealed_at` e `fully_signed_at` (mesmo valor)
- `owner_needs_signature_completion`, `developer_needs_signature_completion` (booleanos): true somente quando a parte ja tem `signed_at` mas falta imagem grafica ou SHA-256
- `can_sign_now`: true para a parte que ainda nao assinou OU que precisa concluir a assinatura incompleta; false apos a conclusao
- `viewer_pending` = mesmo valor de `can_sign_now`; `viewer_already_signed`, `other_party_signed`, `can_download_pdf`, `owner_pendency_snoozed_until`, `developer_pendency_snoozed_until` mantidos.
- O objeto aninhado `contract` continua sendo a linha completa menos as duas data URLs (hashes e IPs tambem presentes nele).

### 10.2 Conclusao unica da assinatura (Weslei)
- Estado atual para o Desenvolvedor: `can_sign_now = true`, `developer_needs_signature_completion = true`, pendencia `copyright_contract_signature` visivel com `needs_signature_completion = true` ate concluir.
- Acao necessaria: UMA nova assinatura grafica na tela do contrato (quadro de assinatura reexibido). O backend grava imagem, SHA-256 real gerado no servidor, IP real (x-forwarded-for/x-real-ip no handler `/api/admin/copyright`) e user_agent, preserva o `developer_signed_at` original de 27/12/2026, recalcula o selo final com os dois hashes reais e registra em `audit_logs` com acao `copyright_contract_signature_completed` (inclui `preserved_signed_at` e `previous_final_document_hash_sha256`).
- Apos concluir: `developer_needs_signature_completion = false`, `can_sign_now = false`, pendencia some imediatamente; qualquer nova tentativa de alterar a assinatura (da proprietaria ou do desenvolvedor) e bloqueada pela trigger `trg_protect_copyright_contract_signatures` (fill-once por campo; DELETE proibido em contrato assinado).

### 10.3 Contrato das funcoes envolvidas
- `public.admin_sign_copyright_contract(p_signature_data_url text, p_accepted_terms boolean DEFAULT true, p_signer_ip text DEFAULT NULL, p_signer_user_agent text DEFAULT NULL) RETURNS jsonb`: assinatura normal na primeira vez; modo conclusao quando `signed_at` existe mas faltam imagem ou hash. Retorno = `admin_get_copyright_contract()` + `{ok, signed, signed_just_now, signature_completed, party, signed_at, signature_hash_sha256, final_document_hash_sha256}`.
- `public.get_viewer_copyright_pendency_item()`: retorna o item tambem quando a parte precisa concluir (chaves extras `needs_signature_completion` e `signature_completion` no topo e em `metadata`); retorna `null` assim que a parte esta completa.
- Isolamento mantido: clientes, outros administradores e usuarios sem ser proprietaria/desenvolvedor recebem erro 42501 em `admin_get_copyright_contract()` e `null` na pendencia.
