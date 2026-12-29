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
