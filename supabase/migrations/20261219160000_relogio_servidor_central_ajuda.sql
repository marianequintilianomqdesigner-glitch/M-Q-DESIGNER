-- ============================================================================
-- 20261219160000_relogio_servidor_central_ajuda.sql
-- MISSAO CIRURGICA 100% ADITIVA - Supabase
--   PASSO 1: Relogio do servidor com fuso horario oculto + turno + saudacao
--   PASSO 2: Tabela da Central de Ajuda ilustrada (help_center_topics)
--   PASSO 3: Populacao completa de topicos (upsert por slug, sem duplicar)
--   PASSO 4: RPC unica get_help_center_topics(p_scope)
--   PASSO 5: Cache inteligente (help_center em get_app_data_versions) + reload
--
-- REGRAS ATENDIDAS:
--   * 100% idempotente (ADD COLUMN IF NOT EXISTS, CREATE TABLE IF NOT EXISTS,
--     CREATE INDEX IF NOT EXISTS, CREATE OR REPLACE FUNCTION, ON CONFLICT DO
--     UPDATE, DROP POLICY IF EXISTS + CREATE POLICY).
--   * Nenhuma tabela, funcao ou chave JSON existente e removida ou renomeada.
--     get_fast_boot_context() e get_app_data_versions() apenas RECEBEM chaves
--     novas (server_clock e help_center) mantendo todas as anteriores.
--   * Nenhum texto salvo usa o simbolo "&" (sempre "e").
-- ============================================================================

-- ----------------------------------------------------------------------------
-- PASSO 1.1 - business_settings.studio_timezone (interno, nunca exibir na tela)
-- ----------------------------------------------------------------------------
alter table public.business_settings
  add column if not exists studio_timezone text not null default 'America/Porto_Velho';

comment on column public.business_settings.studio_timezone is
  'IANA timezone interno para calculo do relogio e do turno. Nunca exibir cidade ou fuso na tela do usuario.';

-- ----------------------------------------------------------------------------
-- PASSO 1.2 - RPC ultrarrapida do relogio do servidor (fuso oculto + turno)
-- ----------------------------------------------------------------------------
create or replace function public.get_server_clock_context()
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $function$
declare
  v_tz text := coalesce((select bs.studio_timezone from public.business_settings bs limit 1), 'America/Porto_Velho');
  v_local_ts timestamp;
  v_hour int;
  v_shift text;
  v_greeting text;
begin
  -- Defensivo: se o valor de fuso for invalido, cai para o padrao sem quebrar o boot.
  begin
    v_local_ts := now() AT TIME ZONE v_tz;
  exception when others then
    v_tz := 'America/Porto_Velho';
    v_local_ts := now() AT TIME ZONE v_tz;
  end;

  v_hour := EXTRACT(HOUR FROM v_local_ts)::int;

  if v_hour >= 5 and v_hour < 12 then
    v_shift := 'morning';
  elsif v_hour >= 12 and v_hour < 18 then
    v_shift := 'afternoon';
  else
    v_shift := 'night';
  end if;

  if v_shift = 'morning' then
    v_greeting := 'Bom dia';
  elsif v_shift = 'afternoon' then
    v_greeting := 'Boa tarde';
  else
    v_greeting := 'Boa noite';
  end if;

  return jsonb_build_object(
    'server_now_iso', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'server_epoch_ms', floor(extract(epoch from now()) * 1000)::bigint,
    'timezone_iana', v_tz,
    'shift', v_shift,
    'greeting', v_greeting
  );
end;
$function$;

comment on function public.get_server_clock_context() is
  'Relogio sincronizado com o servidor: ISO UTC, epoch ms, fuso IANA interno (oculto na tela), turno e saudacao.';

revoke all on function public.get_server_clock_context() from public;
grant execute on function public.get_server_clock_context() to anon, authenticated;

-- ----------------------------------------------------------------------------
-- PASSO 2 - Tabela da Central de Ajuda ilustrada
-- ----------------------------------------------------------------------------
create table if not exists public.help_center_topics (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  audience text not null check (audience in ('login', 'client', 'admin')),
  category text not null,
  title text not null,
  summary text not null,
  icon_key text not null default 'help-circle',
  illustration_key text not null default 'generic_guide',
  steps jsonb not null default '[]'::jsonb,
  requires_loyalty_authorized boolean not null default false,
  sort_order integer not null default 0,
  is_active boolean not null default true,
  updated_at timestamptz not null default now()
);

create index if not exists idx_help_center_topics_audience_order
  on public.help_center_topics (audience, is_active, sort_order);

-- RLS estrito: leitura direta e escrita apenas para admin/owner.
-- Clientes e visitantes leem exclusivamente pela RPC segura get_help_center_topics.
alter table public.help_center_topics enable row level security;

drop policy if exists help_center_topics_admin_select on public.help_center_topics;
create policy help_center_topics_admin_select
  on public.help_center_topics
  for select
  to authenticated
  using (public.is_admin_or_owner());

drop policy if exists help_center_topics_admin_write on public.help_center_topics;
create policy help_center_topics_admin_write
  on public.help_center_topics
  for all
  to authenticated
  using (public.is_admin_or_owner())
  with check (public.is_admin_or_owner());

revoke all on public.help_center_topics from public;
revoke all on public.help_center_topics from anon;
grant select, insert, update, delete on public.help_center_topics to authenticated;
grant select, insert, update, delete on public.help_center_topics to service_role;

-- updated_at automatico (cache inteligente confiavel em get_app_data_versions)
create or replace function public.help_center_topics_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $function$
begin
  new.updated_at := now();
  return new;
end;
$function$;

drop trigger if exists help_center_topics_updated_at on public.help_center_topics;
create trigger help_center_topics_updated_at
  before update on public.help_center_topics
  for each row
  execute function public.help_center_topics_touch_updated_at();

-- ----------------------------------------------------------------------------
-- PASSO 3 - Populacao completa de topicos (upsert por slug, sem duplicar)
-- ----------------------------------------------------------------------------
insert into public.help_center_topics
  (slug, audience, category, title, summary, icon_key, illustration_key, steps, requires_loyalty_authorized, sort_order, is_active, updated_at)
values
-- ============================ A) TELA DE LOGIN ==============================
(
  'login-ativar-notificacoes', 'login', 'Notificacoes',
  'Como ativar as notificacoes antes de entrar',
  'Ative as notificacoes Push na tela de login e receba codigos e avisos automaticos do robo.',
  'bell', 'push_permission',
  '[{"step_number":1,"title":"Toque no botao de notificacoes","description":"Toque no botao dourado \"Ativar Notificacoes Agora\" na tela de login.","visual_key":"push_button"},{"step_number":2,"title":"Permita no navegador","description":"Na janela do navegador (Chrome, Edge, Safari ou celular), toque em \"Permitir\".","visual_key":"browser_allow"},{"step_number":3,"title":"Dica especial para iPhone","description":"Se estiver no iPhone pelo Safari, voce pode instalar o aplicativo na Tela de Inicio para usar Push ou confirmar seu codigo diretamente pelo Gmail.","visual_key":"ios_safari_note"}]'::jsonb,
  false, 1, true, now()
),
(
  'login-instalar-iphone', 'login', 'Aplicativo no Celular',
  'Como instalar o aplicativo no iPhone (iOS)',
  'Instale o portal como aplicativo no iPhone pelo Safari e abra pela Tela de Inicio.',
  'smartphone', 'ios_install',
  '[{"step_number":1,"title":"Abra o menu Compartilhar","description":"No Safari, toque no icone Compartilhar (quadrado com seta para cima) na barra inferior.","visual_key":"ios_share"},{"step_number":2,"title":"Selecione Adicionar a Tela de Inicio","description":"Role o menu e selecione \"Adicionar a Tela de Inicio\".","visual_key":"ios_add_home"},{"step_number":3,"title":"Confirme e abra o aplicativo","description":"Toque em \"Adicionar\" no topo direito e abra o aplicativo pelo icone Mariane Quintiliano.","visual_key":"ios_confirm"}]'::jsonb,
  false, 2, true, now()
),
(
  'login-entrar-conta', 'login', 'Acesso',
  'Como entrar com e-mail e senha',
  'Entre no portal com o e-mail e a senha cadastrados em poucos toques.',
  'log-in', 'login_form',
  '[{"step_number":1,"title":"Informe e-mail e senha","description":"Digite o e-mail cadastrado e sua senha (minimo 8 caracteres).","visual_key":"login_fields"},{"step_number":2,"title":"Confirme a entrada","description":"Com as notificacoes liberadas, toque em \"Entrar\".","visual_key":"login_submit"},{"step_number":3,"title":"Entrada automatica para quem ja confirmou","description":"Quem ja confirmou a conta entra direto no portal sem precisar digitar codigo novamente.","visual_key":"login_auto_enter"}]'::jsonb,
  false, 3, true, now()
),
(
  'login-codigo-primeiro-acesso', 'login', 'Codigo de Acesso',
  'Como funciona o codigo do 1o acesso (validade 1 hora)',
  'Entenda o codigo automatico do primeiro acesso, enviado por Push e Gmail e valido por 1 hora.',
  'key-round', 'otp_auto',
  '[{"step_number":1,"title":"Codigo enviado automaticamente","description":"No primeiro acesso apos o cadastro, o robo envia automaticamente um codigo de 6 digitos por Push e por Gmail.","visual_key":"otp_sent"},{"step_number":2,"title":"Preenchimento e confirmacao automaticos","description":"Quando a notificacao Push chegar (ou ao tocar no botao do e-mail), o codigo e preenchido e confirmado automaticamente.","visual_key":"otp_autofill"},{"step_number":3,"title":"Validade de 1 hora","description":"Cada codigo vale por 1 hora. Se expirar, basta entrar novamente com seu e-mail e senha para gerar um novo codigo.","visual_key":"otp_expire"}]'::jsonb,
  false, 4, true, now()
),
(
  'login-esqueci-senha', 'login', 'Recuperacao',
  'Esqueci minha senha: como redefinir',
  'Redefina sua senha com seguranca, recebendo as instrucoes no Gmail cadastrado.',
  'life-buoy', 'password_reset',
  '[{"step_number":1,"title":"Abra a recuperacao de senha","description":"Na tela de login, toque em \"Esqueci minha senha\".","visual_key":"forgot_link"},{"step_number":2,"title":"Receba as instrucoes no Gmail","description":"Informe seus dados para receber as instrucoes no Gmail cadastrado.","visual_key":"forgot_gmail"},{"step_number":3,"title":"Crie uma nova senha","description":"Crie uma nova senha com pelo menos 8 caracteres e acesse normalmente.","visual_key":"new_password"}]'::jsonb,
  false, 5, true, now()
),
(
  'login-cadastro-ou-link', 'login', 'Primeiro Cadastro',
  'Como fazer cadastro novo ou concluir pre-cadastro',
  'Crie sua conta nova ou conclua o pre-cadastro recebido pelo WhatsApp ou Instagram.',
  'user-plus', 'signup_flow',
  '[{"step_number":1,"title":"Comece pelo link ou pelo botao Criar conta","description":"Se recebeu link do estudio no WhatsApp ou Instagram, abra esse link; senao, toque em \"Criar conta\".","visual_key":"signup_entry"},{"step_number":2,"title":"Preencha seus dados em 2 passos","description":"Preencha nome, CPF, telefone, e-mail e crie sua senha nos 2 passos rapidos.","visual_key":"signup_steps"},{"step_number":3,"title":"Conclua com o primeiro acesso","description":"Apos concluir, faca login com seu e-mail e senha para confirmar seu 1o acesso.","visual_key":"signup_finish"}]'::jsonb,
  false, 6, true, now()
),
-- ============================== B) CLIENTE =================================
(
  'cliente-como-agendar', 'client', 'Agendamentos',
  'Como escolher servico, data e horario',
  'Agende em 3 passos: servico, data com calendario inteligente e confirmacao automatica pelo robo.',
  'calendar-days', 'client_booking',
  '[{"step_number":1,"title":"Escolha o servico","description":"Em Agendar, toque no servico desejado na vitrine e confira duracao e preco antes de continuar.","visual_key":"client_service_pick"},{"step_number":2,"title":"Escolha data e horario no calendario","description":"Use o calendario para ver os horarios livres. Dias bloqueados aparecem em vermelho e nao podem ser escolhidos.","visual_key":"client_calendar"},{"step_number":3,"title":"Confirme e receba a confirmacao do robo","description":"Confirme o agendamento e pronto: o Robo Gmail e Push envia a confirmacao com data, hora e servico para voce.","visual_key":"client_confirm_bot"}]'::jsonb,
  false, 1, true, now()
),
(
  'cliente-lista-espera', 'client', 'Agendamentos',
  'Dia lotado: como entrar na Lista de Espera',
  'Garanta prioridade em dias lotados: escolha o turno e receba aviso automatico quando abrir vaga.',
  'hourglass', 'waitlist',
  '[{"step_number":1,"title":"Escolha o turno desejado","description":"Quando o dia estiver lotado, toque em \"Entrar na Lista de Espera\" e escolha o turno: manha, tarde ou noite.","visual_key":"waitlist_shift"},{"step_number":2,"title":"Confirme seu interesse","description":"Confirme seus dados de contato para que o estudio avise voce assim que abrir vaga no dia escolhido.","visual_key":"waitlist_confirm"},{"step_number":3,"title":"Receba o aviso de vaga","description":"Quando alguem cancelar, o Robo Gmail e Push avisa imediatamente e voce tem prioridade para confirmar o horario.","visual_key":"waitlist_notify"}]'::jsonb,
  false, 2, true, now()
),
(
  'cliente-confirmar-reagendar', 'client', 'Agendamentos',
  'Confirmar presenca 24h, reagendar e atrasos',
  'Confirme com 24h de antecedencia, respeite o prazo de cancelamento e saiba o que fazer em caso de atraso.',
  'user-check', 'attendance_reschedule',
  '[{"step_number":1,"title":"Confirme sua presenca com 24h","description":"24h antes do atendimento, confirme sua presenca pelo aviso do Push ou do Gmail para manter seu horario reservado.","visual_key":"attendance_24h"},{"step_number":2,"title":"Reagende ou cancele dentro do prazo","description":"Precisou mudar? Use Reagendar ou Cancelar ate o prazo de 24h antes do horario. Depois desse prazo, o horario entra na fila de perda de prazo.","visual_key":"reschedule_deadline"},{"step_number":3,"title":"Atrasos e renovacao","description":"Em caso de atraso alem da tolerancia, o horario pode ser perdido. Se o servico for de renovacao, solicite a renovacao pelo app para reorganizar a data.","visual_key":"late_renewal"}]'::jsonb,
  false, 3, true, now()
),
(
  'cliente-pagamentos-recibo', 'client', 'Pagamentos',
  'Como ver pagamentos e baixar o Recibo oficial',
  'Consulte seus pagamentos, acompanhe o status e baixe o Recibo oficial em imagem PNG.',
  'receipt', 'receipt_png',
  '[{"step_number":1,"title":"Acesse Meus Pagamentos","description":"Em Configuracoes, abra \"Meus Pagamentos\" e veja todos os atendimentos com valores e datas.","visual_key":"payments_list"},{"step_number":2,"title":"Entenda os status","description":"Cada linha mostra se o pagamento esta Pago ou Pendente, com a forma de pagamento registrada pelo estudio.","visual_key":"payment_status"},{"step_number":3,"title":"Baixe o Recibo oficial em PNG","description":"Toque em \"Baixar Recibo\" para gerar a imagem PNG oficial do pagamento e salvar ou imprimir quando quiser.","visual_key":"receipt_download"}]'::jsonb,
  false, 4, true, now()
),
(
  'cliente-fidelidade', 'client', 'Beneficios',
  'Como funciona o Cartao Fidelidade Digital',
  'Acumule 1 carimbo por atendimento concluido e resgate o premio VIP definido pelo estudio.',
  'gift', 'loyalty_card',
  '[{"step_number":1,"title":"Ganhe carimbos","description":"A cada atendimento concluido voce recebe 1 carimbo automatico no seu Cartao Fidelidade Digital.","visual_key":"loyalty_earn"},{"step_number":2,"title":"Acompanhe seu progresso","description":"Abra o cartao para ver quantos carimbos faltam para completar a meta e resgatar o premio VIP.","visual_key":"loyalty_progress"},{"step_number":3,"title":"Resgate o premio VIP","description":"Ao completar a meta, o premio VIP e liberado e o estudio combina o beneficio exclusivo com voce.","visual_key":"loyalty_reward"}]'::jsonb,
  true, 5, true, now()
),
(
  'cliente-mensagens-canais', 'client', 'Atendimento',
  'Como enviar mensagens, WhatsApp e Instagram',
  'Fale com o estudio pelo chat interno com robo, pelo WhatsApp oficial e pelo Instagram em poucos toques.',
  'message-circle', 'client_messages',
  '[{"step_number":1,"title":"Use o chat interno","description":"Em Mensagens, escreva para o estudio pelo chat interno: o Robo Gmail e Push entrega seu aviso e a resposta chega por notificacao.","visual_key":"client_chat"},{"step_number":2,"title":"Fale pelo WhatsApp oficial","description":"Toque no botao oficial de WhatsApp para abrir a conversa direta com o estudio pelo numero verificado.","visual_key":"whatsapp_button"},{"step_number":3,"title":"Siga e fale pelo Instagram","description":"Use o botao oficial do Instagram para ver os trabalhos novos e enviar mensagens diretas pelo perfil do estudio.","visual_key":"instagram_button"}]'::jsonb,
  false, 6, true, now()
),
(
  'cliente-notificacoes-pwa', 'client', 'Aplicativo e Alertas',
  'Ativar Push PWA e instalar no Android ou iPhone',
  'Ligue os alertas Push e instale o portal como aplicativo no Android ou no iPhone.',
  'bell-ring', 'ios_install',
  '[{"step_number":1,"title":"Ative os alertas em Configuracoes","description":"Va em Configuracoes, abra \"Alertas\" e ative as notificacoes Push para receber avisos de agendamento, codigo e pagamento.","visual_key":"alerts_settings"},{"step_number":2,"title":"Instale no Android","description":"No Chrome do Android, toque no menu e em \"Instalar aplicativo\" ou \"Adicionar a tela inicial\" e confirme.","visual_key":"android_install"},{"step_number":3,"title":"Instale no iPhone","description":"No Safari do iPhone, toque no icone Compartilhar e em \"Adicionar a Tela de Inicio\" para usar o portal como aplicativo.","visual_key":"ios_share"}]'::jsonb,
  false, 7, true, now()
),
(
  'cliente-conta-lgpd', 'client', 'Conta e Privacidade',
  'Alterar CPF, telefone, baixar dados e LGPD',
  'Mantenha CPF e telefone atualizados e exerca seus direitos LGPD de portabilidade e exclusao.',
  'shield-check', 'account_lgpd',
  '[{"step_number":1,"title":"Edite CPF e telefone","description":"Em Configuracoes, abra \"Conta\" para atualizar seu CPF e telefone a qualquer momento com seguranca.","visual_key":"account_edit"},{"step_number":2,"title":"Baixe seus dados (portabilidade)","description":"Em \"Privacidade e LGPD\", solicite a portabilidade para baixar todos os seus dados em arquivo JSON.","visual_key":"lgpd_export"},{"step_number":3,"title":"Solicite a exclusao da conta","description":"Tambem em \"Privacidade e LGPD\", voce pode pedir a exclusao da conta e dos dados, conforme a Lei Geral de Protecao de Dados.","visual_key":"lgpd_delete"}]'::jsonb,
  false, 8, true, now()
),
-- ========================== C) ADMINISTRADOR ===============================
(
  'admin-dashboard-visao', 'admin', 'Visao Geral',
  'Como usar o Dashboard, pendencias e alertas',
  'Domine o Dashboard: KPIs ao vivo, pendencias com adiamento de 24h e alertas de saude do robo.',
  'layout-dashboard', 'admin_dashboard',
  '[{"step_number":1,"title":"Acompanhe os KPIs","description":"O Dashboard mostra em tempo real agendamentos do dia, receita, clientes ativos e metas do mes em graficos simples.","visual_key":"admin_kpis"},{"step_number":2,"title":"Resolva as pendencias","description":"O badge de pendencias lista o que precisa de acao. Use \"Adiar 24h\" para adiar uma pendencia e manter o controle do que nao pode esperar.","visual_key":"admin_pendencies"},{"step_number":3,"title":"Confira a saude do robo","description":"O alerta de saude do robo avisa falhas de Gmail ou Push na hora, para voce agir antes que a cliente fique sem aviso.","visual_key":"admin_bot_health"}]'::jsonb,
  false, 1, true, now()
),
(
  'admin-gestao-agendamentos', 'admin', 'Agenda',
  'Gestao de Agendamentos: lista, grade, concluir e excluir',
  'Gerencie a agenda completa: visualizacoes, conclusao rigorosa, arquivos e exclusao sincronizada com o Caixa.',
  'calendar-check', 'admin_agenda',
  '[{"step_number":1,"title":"Lista ou Grade Diaria e Semanal","description":"Alterne entre Lista para detalhes de cada agendamento e Grade Diaria ou Semanal com a ocupacao de cada horario para uma visao rapida.","visual_key":"admin_agenda_views"},{"step_number":2,"title":"Conclusao rigorosa","description":"Para concluir, e obrigatorio informar a forma de pagamento e, se o atendimento foi antecipado, a data real do servico. Nada de concluir pela metade.","visual_key":"admin_complete_strict"},{"step_number":3,"title":"Concluidos vao para Arquivos","description":"Todo agendamento concluido e enviado automaticamente para Arquivos, com todo o historico preservado e consulta facil.","visual_key":"admin_archives"},{"step_number":4,"title":"Exclusao sincronizada com o Caixa","description":"Ao excluir um agendamento, o Caixa e atualizado imediatamente, sem duplicidade de valores e sem quebra do fechamento mensal.","visual_key":"admin_delete_sync"}]'::jsonb,
  false, 2, true, now()
),
(
  'admin-horarios-bloqueios', 'admin', 'Agenda',
  'Como configurar turnos e bloquear dias ou horarios',
  'Defina os turnos de trabalho e bloqueie dias ou horarios, com visualizacao em vermelho para toda a equipe.',
  'lock', 'admin_blocks',
  '[{"step_number":1,"title":"Configure os turnos","description":"Defina os horarios de manha, tarde e noite e o intervalo entre atendimentos para o sistema gerar os horarios disponiveis.","visual_key":"admin_shifts"},{"step_number":2,"title":"Bloqueie dia inteiro ou horario","description":"Bloqueie um dia completo (feriados, folgas) ou apenas horarios especificos quando precisar abrir um espaco no meio da agenda.","visual_key":"admin_block_day"},{"step_number":3,"title":"Veja os bloqueios em vermelho","description":"Todos os bloqueios aparecem em vermelho na agenda e no calendario da cliente, impedindo novos agendamentos naquele periodo.","visual_key":"admin_blocks_red"}]'::jsonb,
  false, 3, true, now()
),
(
  'admin-clientes-preregistro', 'admin', 'Clientes e CRM',
  'Clientes cadastrados, pre-cadastrados e Ficha Tecnica',
  'Controle o CRM completo: convites com link, Ficha Tecnica, moderacao de contas e exclusao segura de pre-cadastros.',
  'users', 'admin_clients',
  '[{"step_number":1,"title":"Convite por link unico reutilizavel","description":"Convide novas clientes pelo WhatsApp ou Instagram com um link unico reutilizavel que ja prepara o pre-cadastro com os dados iniciais.","visual_key":"admin_invite_link"},{"step_number":2,"title":"Ficha Tecnica com alerta de alergia","description":"Na Ficha Tecnica registre preferencias, alergias e observacoes. O alerta de alergia aparece em destaque em todo atendimento da cliente.","visual_key":"admin_tech_sheet"},{"step_number":3,"title":"Bloqueio, desbloqueio e banimento","description":"Bloqueie temporariamente com clausula e prazo, desbloqueie quando resolver ou bana e apague a conta em casos graves, sempre com registro de seguranca.","visual_key":"admin_block_ban"},{"step_number":4,"title":"Exclusao de pre-cadastro segura","description":"Ao excluir um pre-cadastro, o historico e preservado em Arquivos e nada do que ja foi concluido e perdido.","visual_key":"admin_prereg_delete"}]'::jsonb,
  false, 4, true, now()
),
(
  'admin-fluxo-clientes', 'admin', 'Clientes e CRM',
  'Fluxo de Clientes: perda de prazo e reativacao',
  'Acompanhe a perda de prazo das clientes e reative contas com mensagens personalizadas em poucos toques.',
  'refresh-cw', 'admin_flows',
  '[{"step_number":1,"title":"Acesse pelo botao Fluxo de Clientes","description":"Dentro de Clientes, toque no botao \"Fluxo de Clientes\" para ver quem esta ativa, quem perdeu o prazo de inatividade e quem precisa de reativacao.","visual_key":"admin_flows_button"},{"step_number":2,"title":"Personalize textos e dias de inatividade","description":"Configure os textos das mensagens e a quantidade de dias de inatividade que marca cada etapa do fluxo, do seu jeito.","visual_key":"admin_flows_rules"},{"step_number":3,"title":"Reative com um toque","description":"Envie a mensagem de reativacao pronta para a cliente voltar a agendar, com registro automatico de toda a acao.","visual_key":"admin_flows_reactivate"}]'::jsonb,
  false, 5, true, now()
),
(
  'admin-vitrine-servicos', 'admin', 'Catalogo',
  'Vitrine, Servicos, fotos e Destaques',
  'Monte a vitrine profissional: servicos completos, midia de qualidade e selo Em Destaque sob controle total.',
  'image', 'admin_showcase',
  '[{"step_number":1,"title":"Cadastre os servicos","description":"Em Servicos, cadastre nome, duracao, preco e descricao. Defina tambem o intervalo de manutencao em dias para orientar a cliente sobre o retorno ideal.","visual_key":"admin_services"},{"step_number":2,"title":"Envie fotos e videos","description":"No item da Vitrine, faca upload das fotos e videos do servico para as clientes verem o resultado antes de agendar.","visual_key":"admin_media"},{"step_number":3,"title":"Controle o selo Em Destaque","description":"Ative ou desative o selo \"Em Destaque\" com controle exato: apenas os servicos escolhidos aparecem em destaque na vitrine da cliente.","visual_key":"admin_featured"}]'::jsonb,
  false, 6, true, now()
),
(
  'admin-fidelidade', 'admin', 'Fidelizacao',
  'Como configurar e autorizar a Fidelidade Digital',
  'Configure o Cartao Fidelidade Digital, autorize a exibicao para a cliente e controle estilos e resgates de premios.',
  'award', 'loyalty_card',
  '[{"step_number":1,"title":"Abra o botao Fidelidade","description":"Na barra lateral, toque no botao \"Fidelidade\" para configurar metas de carimbos, premios e regras do cartao digital.","visual_key":"admin_loyalty_button"},{"step_number":2,"title":"Autorize a exibicao para a cliente","description":"O cartao so aparece para a cliente quando voce ativar a autorizacao. Sem autorizar, o recurso fica oculto e nada e exibido.","visual_key":"admin_loyalty_auth"},{"step_number":3,"title":"Escolha o estilo e registre resgates","description":"Defina o estilo visual do cartao, acompanhe os carimbos e registre o resgate do premio com um toque quando a cliente completar a meta.","visual_key":"admin_loyalty_style"}]'::jsonb,
  false, 7, true, now()
),
(
  'admin-caixa-fechamento', 'admin', 'Financeiro',
  'Caixa, Previsao de Recebimento e Fechamento Mensal',
  'Controle o financeiro: caixa sem duplicidade, previsao de confirmados, exclusao sincronizada e exportacao para contabilidade.',
  'wallet', 'admin_cash',
  '[{"step_number":1,"title":"Entradas e saidas sem duplicidade","description":"Lance entradas e saidas no Caixa com categorias claras. O sistema impede duplicidade e mantem o saldo sempre confiavel.","visual_key":"admin_cash_entries"},{"step_number":2,"title":"Previsao de Recebimento","description":"A previsao mostra somente valores confirmados, para voce planejar o mes sem contar com dinheiro que ainda nao esta garantido.","visual_key":"admin_cash_forecast"},{"step_number":3,"title":"Exclusao sincronizada","description":"Ao excluir um agendamento ou lancamento, o Caixa e atualizado no mesmo instante, mantendo tudo conciliado.","visual_key":"admin_cash_delete"},{"step_number":4,"title":"Exportacao PDF e CSV","description":"No Fechamento Mensal, exporte o resumo em PDF e CSV para a contabilidade e para o seu arquivo pessoal.","visual_key":"admin_cash_export"}]'::jsonb,
  false, 8, true, now()
),
(
  'admin-estoque-relatorios', 'admin', 'Gestao',
  'Estoque critico, Relatorios e Metas Mensais',
  'Fique a frente: alertas de estoque critico, relatorios por periodo e metas mensais acompanhadas ao vivo.',
  'package', 'admin_reports',
  '[{"step_number":1,"title":"Alertas de estoque baixo","description":"Cadastre o estoque minimo de cada item e receba alertas automaticos do robo quando o estoque estiver critico, antes de faltar.","visual_key":"admin_inventory"},{"step_number":2,"title":"Graficos mensais, trimestrais e anuais","description":"Em Relatorios, analise graficos de faturamento, atendimentos e clientes nos periodos mensal, trimestral e anual.","visual_key":"admin_charts"},{"step_number":3,"title":"Metas do mes","description":"Defina a meta de receita e de atendimentos do mes e acompanhe o progresso em tempo real no Dashboard.","visual_key":"admin_goals"}]'::jsonb,
  false, 9, true, now()
),
(
  'admin-robo-push-gmail', 'admin', 'Automacao',
  'Robo Gmail e Push PWA: diagnostico e configuracoes',
  'Configure, teste e monitore o robo Gmail e Push PWA com diagnostico completo e dispositivos isolados por conta.',
  'bot', 'admin_bot',
  '[{"step_number":1,"title":"Edite as mensagens do robo","description":"Personalize os textos de confirmacao, lembrete, codigo e reagendamento que o robo envia por Gmail e Push.","visual_key":"admin_bot_messages"},{"step_number":2,"title":"Teste real de Gmail e Push","description":"Use os botoes de teste para enviar uma mensagem real de Gmail e Push e comprovar, na hora, que tudo esta funcionando.","visual_key":"admin_bot_test"},{"step_number":3,"title":"Dispositivos ativos e alertas de falha","description":"Veja os dispositivos Push ativos de cada usuario, sempre isolados por conta, e receba alertas imediatos quando uma entrega falhar.","visual_key":"admin_bot_devices"}]'::jsonb,
  false, 10, true, now()
),
(
  'admin-equipe-arquivos-backup', 'admin', 'Administracao',
  'Equipe, Arquivos, Reverter Conclusao e Backup',
  'Administre a equipe, consulte Arquivos, reverta conclusoes acidentais e gere Backup JSON completo.',
  'hard-drive', 'admin_team_backup',
  '[{"step_number":1,"title":"Equipe com convites temporarios","description":"Convide membros da equipe com convites temporarios, validos por tempo limitado e revogaveis a qualquer momento.","visual_key":"admin_team"},{"step_number":2,"title":"Arquivos e reversao de conclusao","description":"Consulte todo o historico em Arquivos e, se uma conclusao foi acidental, use \"Reverter Conclusao\" com registro rigoroso da acao.","visual_key":"admin_archives_revert"},{"step_number":3,"title":"Dashboard da cliente e Backup JSON","description":"Configure o que a cliente ve no Dashboard dela e gere o Backup JSON completo dos dados para guardar em local seguro.","visual_key":"admin_backup"}]'::jsonb,
  false, 11, true, now()
)
on conflict (slug) do update set
  audience = excluded.audience,
  category = excluded.category,
  title = excluded.title,
  summary = excluded.summary,
  icon_key = excluded.icon_key,
  illustration_key = excluded.illustration_key,
  steps = excluded.steps,
  requires_loyalty_authorized = excluded.requires_loyalty_authorized,
  sort_order = excluded.sort_order,
  is_active = excluded.is_active,
  updated_at = now();

-- ----------------------------------------------------------------------------
-- PASSO 4 - RPC unica da Central de Ajuda (filtrada por perfil)
-- ----------------------------------------------------------------------------
create or replace function public.get_help_center_topics(p_scope text default 'auto')
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_role text := null;
  v_is_admin boolean := false;
  v_resolved_scope text;
  v_loyalty_ok boolean := false;
  v_topics jsonb := '[]'::jsonb;
  v_categories jsonb := '[]'::jsonb;
  v_contact jsonb := '{}'::jsonb;
  v_links jsonb;
begin
  if v_actor is not null then
    select p.role into v_role from public.profiles p where p.id = v_actor limit 1;
    v_is_admin := public.is_admin_or_owner();
  end if;

  -- Resolucao de escopo: 'login' explicito ou visitante sempre 'login'.
  -- Para logados, o perfil decide (Administrador = admin, Cliente = client),
  -- garantindo filtragem automatica por perfil e impedindo vazamento de
  -- conteudo de outro perfil via parametro.
  if (coalesce(p_scope, 'auto') = 'login') or (v_actor is null) then
    v_resolved_scope := 'login';
  elsif v_is_admin then
    v_resolved_scope := 'admin';
  elsif v_role = 'client' then
    v_resolved_scope := 'client';
  else
    v_resolved_scope := 'login';
  end if;

  if v_resolved_scope = 'client' then
    select coalesce((c.loyalty_config->>'is_authorized_for_clients')::boolean, false)
      into v_loyalty_ok
      from public.client_experience_config c
     where c.singleton_key = 'default';
    v_loyalty_ok := coalesce(v_loyalty_ok, false);
  end if;

  select coalesce(jsonb_agg(
           jsonb_build_object(
             'id', t.id,
             'slug', t.slug,
             'category', t.category,
             'title', t.title,
             'summary', t.summary,
             'icon_key', t.icon_key,
             'illustration_key', t.illustration_key,
             'steps', coalesce(t.steps, '[]'::jsonb),
             'requires_loyalty_authorized', t.requires_loyalty_authorized,
             'sort_order', t.sort_order
           )
           order by t.sort_order, t.slug
         ), '[]'::jsonb)
    into v_topics
    from public.help_center_topics t
   where t.is_active = true
     and t.audience = v_resolved_scope
     and (v_resolved_scope <> 'client'
          or t.requires_loyalty_authorized = false
          or v_loyalty_ok = true);

  select coalesce(jsonb_agg(c.category order by c.first_sort, c.category), '[]'::jsonb)
    into v_categories
    from (
      select t.category, min(t.sort_order) as first_sort
        from public.help_center_topics t
       where t.is_active = true
         and t.audience = v_resolved_scope
         and (v_resolved_scope <> 'client'
              or t.requires_loyalty_authorized = false
              or v_loyalty_ok = true)
       group by t.category
    ) c;

  v_contact := coalesce(public.get_public_studio_contact_links(), '{}'::jsonb);
  v_links := jsonb_build_object(
    'studio_name', coalesce(v_contact->>'studio_name', ''),
    'whatsapp_official_link', coalesce(v_contact->>'whatsapp_official_link', ''),
    'instagram_official_url', coalesce(v_contact->>'instagram_official_url', '')
  );

  return jsonb_build_object(
    'scope', v_resolved_scope,
    'categories', v_categories,
    'topics', v_topics,
    'contact_links', v_links
  );
end;
$function$;

comment on function public.get_help_center_topics(text) is
  'Central de Ajuda ilustrada filtrada automaticamente por perfil (login, client, admin) com zero null.';

revoke all on function public.get_help_center_topics(text) from public;
grant execute on function public.get_help_center_topics(text) to anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- PASSO 1.3 - get_fast_boot_context(): apenas ADICIONA "server_clock"
-- (todas as chaves anteriores sao preservadas: ok, authenticated, role,
--  is_staff, profile, experience_config, contact_links,
--  unread_notifications_count, timezone, server_time)
-- ----------------------------------------------------------------------------
create or replace function public.get_fast_boot_context()
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid();
  v_profile jsonb := null;
  v_role text;
  v_is_staff boolean := false;
  v_exp jsonb := '{}'::jsonb;
  v_contact jsonb := '{}'::jsonb;
  v_unread integer := 0;
begin
  if v_actor is not null then
    select jsonb_build_object(
             'id', p.id,
             'role', p.role,
             'full_name', p.full_name,
             'email', p.email,
             'cpf', p.cpf,
             'phone', p.phone,
             'access_code_verified', p.access_code_verified,
             'account_status', p.account_status,
             'is_active', p.is_active,
             'blocked_until', p.blocked_until,
             'blocked_clause_code', p.blocked_clause_code,
             'ios_preferred_channel', p.ios_preferred_channel
           ), p.role
      into v_profile, v_role
      from public.profiles p
     where p.id = v_actor
     limit 1;

    v_is_staff := coalesce(v_role in ('owner','admin'), false);
  end if;

  v_exp := coalesce(public.get_public_client_experience_config(), '{}'::jsonb);
  v_contact := coalesce(public.get_public_studio_contact_links(), '{}'::jsonb);

  if v_actor is not null and v_role is not null then
    select count(*)
      into v_unread
      from public.notification_events n
      left join public.notification_user_states st
        on st.notification_id = n.id and st.user_id = v_actor
     where (case when v_is_staff
                 then (n.recipient_role in ('admin','all') or n.recipient_user_id = v_actor)
                 else (n.recipient_user_id = v_actor or n.recipient_role = 'all')
            end)
       and coalesce(st.is_read, false) = false;
  end if;

  return jsonb_build_object(
    'ok', true,
    'authenticated', (v_actor is not null),
    'role', v_role,
    'is_staff', v_is_staff,
    'profile', v_profile,
    'experience_config', v_exp,
    'contact_links', jsonb_build_object(
      'studio_name', v_contact->>'studio_name',
      'whatsapp_official_link', v_contact->>'whatsapp_official_link',
      'instagram_official_url', v_contact->>'instagram_official_url',
      'phone_whatsapp', v_contact->>'phone_whatsapp'
    ),
    'unread_notifications_count', v_unread,
    'timezone', 'America/Porto_Velho',
    'server_time', now(),
    'server_clock', public.get_server_clock_context()
  );
end;
$function$;

-- ----------------------------------------------------------------------------
-- PASSO 5.1 - get_app_data_versions(): apenas ADICIONA "help_center"
-- (todas as chaves anteriores sao preservadas nos dois perfis)
-- ----------------------------------------------------------------------------
create or replace function public.get_app_data_versions()
returns jsonb
language plpgsql
stable security definer
set search_path = public
as $function$
declare
  v_actor uuid := auth.uid(); v_profile public.profiles%rowtype; v_is_admin boolean := false; v_result jsonb;
begin
  if v_actor is null then return jsonb_build_object('ok', false, 'code', 'unauthenticated', 'message', 'E necessario estar autenticado.'); end if;
  select * into v_profile from public.profiles p where p.id = v_actor;
  v_is_admin := coalesce(v_profile.role in ('owner', 'admin'), false);
  if v_is_admin then
    select jsonb_build_object(
      'ok', true, 'role', coalesce(v_profile.role, 'admin'), 'generated_at', now(),
      'appointments', jsonb_build_object('updated_at', (select max(a.updated_at) from public.appointments a), 'count', (select count(*) from public.appointments a)),
      'pendencies', jsonb_build_object('updated_at', (select max(p.updated_at) from public.admin_pendencies p), 'count', (select count(*) from public.admin_pendencies p)),
      'clients', jsonb_build_object('updated_at', (select max(p.updated_at) from public.profiles p where p.role = 'client'), 'count', (select count(*) from public.profiles p where p.role = 'client')),
      'services', jsonb_build_object('updated_at', (select max(s.updated_at) from public.services s), 'count', (select count(*) from public.services s)),
      'cash', jsonb_build_object('payments_updated_at', (select max(p.paid_at) from public.payments p), 'payments_count', (select count(*) from public.payments p), 'transactions_updated_at', (select max(c.created_at) from public.cash_transactions c), 'transactions_count', (select count(*) from public.cash_transactions c)),
      'inventory', jsonb_build_object('updated_at', (select max(i.updated_at) from public.inventory_items i), 'count', (select count(*) from public.inventory_items i), 'note', 'Dominio de estoque ativo.'),
      'messages', jsonb_build_object('conversations_updated_at', (select max(dc.updated_at) from public.direct_conversations dc), 'conversations_count', (select count(*) from public.direct_conversations dc), 'messages_updated_at', (select max(dm.created_at) from public.direct_messages dm), 'messages_count', (select count(*) from public.direct_messages dm)),
      'notifications', jsonb_build_object('updated_at', (select max(ne.created_at) from public.notification_events ne), 'count', (select count(*) from public.notification_events ne)),
      'bot_health', jsonb_build_object('updated_at', (select max(greatest(bh.updated_at, coalesce(bh.last_success_at, bh.updated_at), coalesce(bh.last_failure_at, bh.updated_at))) from public.bot_health_state bh), 'states_count', (select count(*) from public.bot_health_state bh), 'queue_updated_at', (select max(q.created_at) from public.gmail_push_bot_queue q), 'queue_count', (select count(*) from public.gmail_push_bot_queue q)),
      'settings', jsonb_build_object('business_updated_at', (select max(bs.updated_at) from public.business_settings bs), 'business_count', (select count(*) from public.business_settings bs), 'bot_updated_at', (select max(bas.updated_at) from public.bot_automation_settings bas), 'bot_count', (select count(*) from public.bot_automation_settings bas)),
      'loyalty', jsonb_build_object('updated_at', (select max(t.created_at) from public.loyalty_transactions t), 'count', (select count(*) from public.loyalty_transactions t), 'programs_updated_at', (select max(lp.updated_at) from public.loyalty_programs lp), 'programs_count', (select count(*) from public.loyalty_programs lp)),
      'reviews', jsonb_build_object('updated_at', (select max(r.created_at) from public.reviews r), 'count', (select count(*) from public.reviews r)),
      'goals', jsonb_build_object('updated_at', (select max(g.updated_at) from public.business_goals g), 'count', (select count(*) from public.business_goals g)),
      'client_experience', jsonb_build_object('updated_at', (select max(c.updated_at) from public.client_experience_config c), 'count', (select count(*) from public.client_experience_config c)),
      'help_center', jsonb_build_object('updated_at', (select max(h.updated_at) from public.help_center_topics h), 'count', (select count(*) from public.help_center_topics h))
    ) into v_result;
  else
    select jsonb_build_object(
      'ok', true, 'role', coalesce(v_profile.role, 'client'), 'generated_at', now(),
      'my_appointments', jsonb_build_object('updated_at', (select max(a.updated_at) from public.appointments a where a.client_id = v_actor), 'count', (select count(*) from public.appointments a where a.client_id = v_actor)),
      'my_payments', jsonb_build_object('updated_at', (select max(p.paid_at) from public.payments p where p.client_id = v_actor), 'count', (select count(*) from public.payments p where p.client_id = v_actor)),
      'my_messages', jsonb_build_object('updated_at', (select max(dm.created_at) from public.direct_messages dm join public.direct_conversations dc on dc.id = dm.conversation_id where dc.client_id = v_actor), 'count', (select count(*) from public.direct_messages dm join public.direct_conversations dc on dc.id = dm.conversation_id where dc.client_id = v_actor)),
      'my_notifications', jsonb_build_object('updated_at', (select max(ne.created_at) from public.notification_events ne where ne.recipient_user_id = v_actor or (ne.recipient_role = 'client' and ne.recipient_user_id is null)), 'count', (select count(*) from public.notification_events ne where ne.recipient_user_id = v_actor or (ne.recipient_role = 'client' and ne.recipient_user_id is null))),
      'services', jsonb_build_object('updated_at', (select max(s.updated_at) from public.services s where s.is_published = true), 'count', (select count(*) from public.services s where s.is_published = true)),
      'waitlist', jsonb_build_object('updated_at', (select max(w.created_at) from public.waitlist_entries w where w.client_id = v_actor), 'count', (select count(*) from public.waitlist_entries w where w.client_id = v_actor)),
      'profile', jsonb_build_object('updated_at', (select max(p.updated_at) from public.profiles p where p.id = v_actor), 'count', (select count(*) from public.profiles p where p.id = v_actor)),
      'loyalty', jsonb_build_object('updated_at', (select max(t.created_at) from public.loyalty_transactions t where t.client_id = v_actor), 'count', (select count(*) from public.loyalty_transactions t where t.client_id = v_actor)),
      'reviews', jsonb_build_object('updated_at', (select max(r.created_at) from public.reviews r where r.client_id = v_actor), 'count', (select count(*) from public.reviews r where r.client_id = v_actor)),
      'goals', jsonb_build_object('updated_at', null, 'count', 0, 'note', 'Dominio restrito ao administrador.'),
      'client_experience', jsonb_build_object('updated_at', (select max(c.updated_at) from public.client_experience_config c), 'count', (select count(*) from public.client_experience_config c)),
      'help_center', jsonb_build_object('updated_at', (select max(h.updated_at) from public.help_center_topics h), 'count', (select count(*) from public.help_center_topics h))
    ) into v_result;
  end if;
  return v_result;
end;
$function$;

-- ----------------------------------------------------------------------------
-- PASSO 5.2 - Reload do schema do PostgREST
-- ----------------------------------------------------------------------------
notify pgrst, 'reload schema';
