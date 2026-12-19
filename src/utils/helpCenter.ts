/**
 * Módulo puro da Central de Ajuda ilustrada por perfil (login, client, admin).
 * - Normaliza o retorno da RPC `get_help_center_topics(p_scope)` sem nulos.
 * - Fornece busca insensível a acentos e filtro por categoria.
 * - Mantém catálogo completo de preview fiel à migração SQL (25 tópicos, zero "&").
 */

export type HelpCenterScope = 'login' | 'client' | 'admin';

export interface HelpCenterStep {
  readonly step_number: number;
  readonly title: string;
  readonly description: string;
  readonly visual_key: string;
}

export interface HelpCenterTopic {
  readonly id: string;
  readonly slug: string;
  readonly audience: HelpCenterScope;
  readonly category: string;
  readonly title: string;
  readonly summary: string;
  readonly icon_key: string;
  readonly illustration_key: string;
  readonly steps: readonly HelpCenterStep[];
  readonly requires_loyalty_authorized: boolean;
  readonly sort_order: number;
}

export interface HelpCenterContactLinks {
  readonly studio_name: string;
  readonly whatsapp_official_link: string;
  readonly instagram_official_url: string;
}

export interface HelpCenterPayload {
  readonly scope: HelpCenterScope;
  readonly categories: readonly string[];
  readonly topics: readonly HelpCenterTopic[];
  readonly contact_links: HelpCenterContactLinks;
}

export const DEFAULT_HELP_CONTACT_LINKS: HelpCenterContactLinks = {
  studio_name: 'Mariane Quintiliano — Nail Designer',
  whatsapp_official_link: 'https://wa.me/message/HAYNZGWGHWPUM1',
  instagram_official_url:
    'https://www.instagram.com/mari_naildesigner16?cnvx=NGRzbnp6ZGI2MDBl',
};

function sanitizeScope(
  value: unknown,
  fallback: HelpCenterScope,
): HelpCenterScope {
  if (value === 'login' || value === 'client' || value === 'admin') {
    return value;
  }
  return fallback;
}

function asNonEmptyString(value: unknown, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

function asSafeNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function normalizeStep(raw: unknown, index: number): HelpCenterStep | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const title = asNonEmptyString(record.title);
  const description = asNonEmptyString(record.description);
  if (!title && !description) return null;

  return {
    step_number: Math.max(1, Math.round(asSafeNumber(record.step_number, index + 1))),
    title: title || `Passo ${index + 1}`,
    description,
    visual_key: asNonEmptyString(record.visual_key, 'generic_guide'),
  };
}

function normalizeTopic(
  raw: unknown,
  fallbackScope: HelpCenterScope,
  index: number,
): HelpCenterTopic | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  const slug = asNonEmptyString(record.slug, `topico-${index + 1}`);
  const title = asNonEmptyString(record.title);
  if (!title) return null;

  const rawSteps = Array.isArray(record.steps) ? record.steps : [];
  const steps = rawSteps
    .map((item, stepIdx) => normalizeStep(item, stepIdx))
    .filter((item): item is HelpCenterStep => item !== null)
    .sort((a, b) => a.step_number - b.step_number);

  return {
    id: asNonEmptyString(record.id, slug),
    slug,
    audience: sanitizeScope(record.audience, fallbackScope),
    category: asNonEmptyString(record.category, 'Geral'),
    title,
    summary: asNonEmptyString(record.summary),
    icon_key: asNonEmptyString(record.icon_key, 'help-circle'),
    illustration_key: asNonEmptyString(record.illustration_key, 'generic_guide'),
    steps,
    requires_loyalty_authorized: Boolean(record.requires_loyalty_authorized),
    sort_order: Math.round(asSafeNumber(record.sort_order, index + 1)),
  };
}

export function deriveHelpCategories(
  topics: readonly HelpCenterTopic[],
): readonly string[] {
  const seen = new Set<string>();
  const categories: string[] = [];
  for (const topic of topics) {
    if (topic.category && !seen.has(topic.category)) {
      seen.add(topic.category);
      categories.push(topic.category);
    }
  }
  return categories;
}

export function normalizeHelpCenterPayload(
  raw: unknown,
  fallbackScope: HelpCenterScope = 'login',
): HelpCenterPayload {
  const record =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const scope = sanitizeScope(record.scope, fallbackScope);

  const rawTopics = Array.isArray(record.topics) ? record.topics : [];
  const topics = rawTopics
    .map((item, idx) => normalizeTopic(item, scope, idx))
    .filter((item): item is HelpCenterTopic => item !== null)
    .sort((a, b) =>
      a.sort_order !== b.sort_order
        ? a.sort_order - b.sort_order
        : a.slug.localeCompare(b.slug),
    );

  const rawCategories = Array.isArray(record.categories)
    ? record.categories
        .map((c) => asNonEmptyString(c))
        .filter((c) => c.length > 0)
    : [];
  const categories =
    rawCategories.length > 0 ? rawCategories : deriveHelpCategories(topics);

  const rawLinks =
    record.contact_links && typeof record.contact_links === 'object'
      ? (record.contact_links as Record<string, unknown>)
      : {};

  const contact_links: HelpCenterContactLinks = {
    studio_name: asNonEmptyString(
      rawLinks.studio_name,
      DEFAULT_HELP_CONTACT_LINKS.studio_name,
    ),
    whatsapp_official_link: asNonEmptyString(
      rawLinks.whatsapp_official_link,
      DEFAULT_HELP_CONTACT_LINKS.whatsapp_official_link,
    ),
    instagram_official_url: asNonEmptyString(
      rawLinks.instagram_official_url,
      DEFAULT_HELP_CONTACT_LINKS.instagram_official_url,
    ),
  };

  return {
    scope,
    categories,
    topics,
    contact_links,
  };
}

export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function filterHelpCenterTopics(
  topics: readonly HelpCenterTopic[],
  filters: {
    readonly category?: string | null;
    readonly query?: string | null;
  },
): readonly HelpCenterTopic[] {
  const activeCategory = asNonEmptyString(filters.category);
  const normalizedQuery = normalizeSearchText(filters.query ?? '');

  return topics.filter((topic) => {
    if (activeCategory && activeCategory !== 'Todos') {
      if (topic.category !== activeCategory) return false;
    }

    if (!normalizedQuery) return true;

    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    const haystackParts = [
      topic.title,
      topic.summary,
      topic.category,
      ...topic.steps.flatMap((step) => [step.title, step.description]),
    ];
    const haystack = normalizeSearchText(haystackParts.join(' '));
    return tokens.every((token) => haystack.includes(token));
  });
}

export function buildWhatsappSupportCopyMessage(
  scope: HelpCenterScope,
  topicTitle?: string | null,
): string {
  if (topicTitle && topicTitle.trim().length > 0) {
    return `Olá, estúdio Mariane Quintiliano! Estava consultando a Central de Ajuda sobre "${topicTitle.trim()}" e preciso de uma orientação.`;
  }
  if (scope === 'login') {
    return 'Olá, estúdio Mariane Quintiliano! Preciso de ajuda para acessar minha conta no portal.';
  }
  return 'Olá, estúdio Mariane Quintiliano! Preciso de uma ajuda pelo portal da cliente.';
}

/**
 * Catálogo completo de preview (25 tópicos: 6 login, 8 cliente, 11 admin).
 * Espelha exatamente os slugs, visual_keys e passos da migração SQL, com zero "&".
 */
export const PREVIEW_HELP_CENTER_TOPICS: readonly HelpCenterTopic[] = [
  // ============================ A) LOGIN (6) ===============================
  {
    id: 'preview-login-ativar-notificacoes',
    slug: 'login-ativar-notificacoes',
    audience: 'login',
    category: 'Notificações',
    title: 'Como ativar as notificações antes de entrar',
    summary:
      'Ative as notificações Push na tela de login e receba códigos e avisos automáticos do robô.',
    icon_key: 'bell',
    illustration_key: 'push_permission',
    requires_loyalty_authorized: false,
    sort_order: 1,
    steps: [
      {
        step_number: 1,
        title: 'Toque no botão de notificações',
        description:
          'Toque no botão dourado "Ativar Notificações Agora" na tela de login.',
        visual_key: 'push_button',
      },
      {
        step_number: 2,
        title: 'Permita no navegador',
        description:
          'Na janela do navegador (Chrome, Edge, Safari ou celular), toque em "Permitir".',
        visual_key: 'browser_allow',
      },
      {
        step_number: 3,
        title: 'Dica especial para iPhone',
        description:
          'Se estiver no iPhone pelo Safari, você pode instalar o aplicativo na Tela de Início para usar Push ou confirmar seu código diretamente pelo Gmail.',
        visual_key: 'ios_safari_note',
      },
    ],
  },
  {
    id: 'preview-login-instalar-iphone',
    slug: 'login-instalar-iphone',
    audience: 'login',
    category: 'Aplicativo no Celular',
    title: 'Como instalar o aplicativo no iPhone (iOS)',
    summary:
      'Instale o portal como aplicativo no iPhone pelo Safari e abra pela Tela de Início.',
    icon_key: 'smartphone',
    illustration_key: 'ios_install',
    requires_loyalty_authorized: false,
    sort_order: 2,
    steps: [
      {
        step_number: 1,
        title: 'Abra o menu Compartilhar',
        description:
          'No Safari, toque no ícone Compartilhar (quadrado com seta para cima) na barra inferior.',
        visual_key: 'ios_share',
      },
      {
        step_number: 2,
        title: 'Selecione Adicionar à Tela de Início',
        description:
          'Role o menu e selecione "Adicionar à Tela de Início".',
        visual_key: 'ios_add_home',
      },
      {
        step_number: 3,
        title: 'Confirme e abra o aplicativo',
        description:
          'Toque em "Adicionar" no topo direito e abra o aplicativo pelo ícone Mariane Quintiliano.',
        visual_key: 'ios_confirm',
      },
    ],
  },
  {
    id: 'preview-login-entrar-conta',
    slug: 'login-entrar-conta',
    audience: 'login',
    category: 'Acesso',
    title: 'Como entrar com e-mail e senha',
    summary:
      'Entre no portal com o e-mail e a senha cadastrados em poucos toques.',
    icon_key: 'log-in',
    illustration_key: 'login_form',
    requires_loyalty_authorized: false,
    sort_order: 3,
    steps: [
      {
        step_number: 1,
        title: 'Informe e-mail e senha',
        description:
          'Digite o e-mail cadastrado e sua senha (mínimo 8 caracteres).',
        visual_key: 'login_fields',
      },
      {
        step_number: 2,
        title: 'Confirme a entrada',
        description:
          'Com as notificações liberadas, toque em "Entrar".',
        visual_key: 'login_submit',
      },
      {
        step_number: 3,
        title: 'Entrada automática para quem já confirmou',
        description:
          'Quem já confirmou a conta entra direto no portal sem precisar digitar código novamente.',
        visual_key: 'login_auto_enter',
      },
    ],
  },
  {
    id: 'preview-login-codigo-primeiro-acesso',
    slug: 'login-codigo-primeiro-acesso',
    audience: 'login',
    category: 'Código de Acesso',
    title: 'Como funciona o código do 1º acesso (validade 1 hora)',
    summary:
      'Entenda o código automático do primeiro acesso, enviado por Push e Gmail e válido por 1 hora.',
    icon_key: 'key-round',
    illustration_key: 'otp_auto',
    requires_loyalty_authorized: false,
    sort_order: 4,
    steps: [
      {
        step_number: 1,
        title: 'Código enviado automaticamente',
        description:
          'No primeiro acesso após o cadastro, o robô envia automaticamente um código de 6 dígitos por Push e por Gmail.',
        visual_key: 'otp_sent',
      },
      {
        step_number: 2,
        title: 'Preenchimento e confirmação automáticos',
        description:
          'Quando a notificação Push chegar (ou ao tocar no botão do e-mail), o código é preenchido e confirmado automaticamente.',
        visual_key: 'otp_autofill',
      },
      {
        step_number: 3,
        title: 'Validade de 1 hora',
        description:
          'Cada código vale por 1 hora. Se expirar, basta entrar novamente com seu e-mail e senha para gerar um novo código.',
        visual_key: 'otp_expire',
      },
    ],
  },
  {
    id: 'preview-login-esqueci-senha',
    slug: 'login-esqueci-senha',
    audience: 'login',
    category: 'Recuperação',
    title: 'Esqueci minha senha: como redefinir',
    summary:
      'Redefina sua senha com segurança, recebendo as instruções no Gmail cadastrado.',
    icon_key: 'life-buoy',
    illustration_key: 'password_reset',
    requires_loyalty_authorized: false,
    sort_order: 5,
    steps: [
      {
        step_number: 1,
        title: 'Abra a recuperação de senha',
        description:
          'Na tela de login, toque em "Esqueci minha senha".',
        visual_key: 'forgot_link',
      },
      {
        step_number: 2,
        title: 'Receba as instruções no Gmail',
        description:
          'Informe seus dados para receber as instruções no Gmail cadastrado.',
        visual_key: 'forgot_gmail',
      },
      {
        step_number: 3,
        title: 'Crie uma nova senha',
        description:
          'Crie uma nova senha com pelo menos 8 caracteres e acesse normalmente.',
        visual_key: 'new_password',
      },
    ],
  },
  {
    id: 'preview-login-cadastro-ou-link',
    slug: 'login-cadastro-ou-link',
    audience: 'login',
    category: 'Primeiro Cadastro',
    title: 'Como fazer cadastro novo ou concluir pré-cadastro',
    summary:
      'Crie sua conta nova ou conclua o pré-cadastro recebido pelo WhatsApp ou Instagram.',
    icon_key: 'user-plus',
    illustration_key: 'signup_flow',
    requires_loyalty_authorized: false,
    sort_order: 6,
    steps: [
      {
        step_number: 1,
        title: 'Comece pelo link ou pelo botão Criar conta',
        description:
          'Se recebeu link do estúdio no WhatsApp ou Instagram, abra esse link; senão, toque em "Criar conta".',
        visual_key: 'signup_entry',
      },
      {
        step_number: 2,
        title: 'Preencha seus dados em 2 passos',
        description:
          'Preencha nome, CPF, telefone, e-mail e crie sua senha nos 2 passos rápidos.',
        visual_key: 'signup_steps',
      },
      {
        step_number: 3,
        title: 'Conclua com o primeiro acesso',
        description:
          'Após concluir, faça login com seu e-mail e senha para confirmar seu 1º acesso.',
        visual_key: 'signup_finish',
      },
    ],
  },

  // ============================ B) CLIENTE (8) =============================
  {
    id: 'preview-cliente-como-agendar',
    slug: 'cliente-como-agendar',
    audience: 'client',
    category: 'Agendamentos',
    title: 'Como escolher serviço, data e horário',
    summary:
      'Agende em 3 passos: serviço, data com calendário inteligente e confirmação automática pelo robô.',
    icon_key: 'calendar-days',
    illustration_key: 'client_booking',
    requires_loyalty_authorized: false,
    sort_order: 1,
    steps: [
      {
        step_number: 1,
        title: 'Escolha o serviço',
        description:
          'Em Agendar, toque no serviço desejado na vitrine e confira duração e preço antes de continuar.',
        visual_key: 'client_service_pick',
      },
      {
        step_number: 2,
        title: 'Escolha data e horário no calendário',
        description:
          'Use o calendário para ver os horários livres. Dias bloqueados aparecem em vermelho e não podem ser escolhidos.',
        visual_key: 'client_calendar',
      },
      {
        step_number: 3,
        title: 'Confirme e receba a confirmação do robô',
        description:
          'Confirme o agendamento e pronto: o Robô Gmail e Push envia a confirmação com data, hora e serviço para você.',
        visual_key: 'client_confirm_bot',
      },
    ],
  },
  {
    id: 'preview-cliente-lista-espera',
    slug: 'cliente-lista-espera',
    audience: 'client',
    category: 'Agendamentos',
    title: 'Dia lotado: como entrar na Lista de Espera',
    summary:
      'Garanta prioridade em dias lotados: escolha o turno e receba aviso automático quando abrir vaga.',
    icon_key: 'hourglass',
    illustration_key: 'waitlist',
    requires_loyalty_authorized: false,
    sort_order: 2,
    steps: [
      {
        step_number: 1,
        title: 'Escolha o turno desejado',
        description:
          'Quando o dia estiver lotado, toque em "Entrar na Lista de Espera" e escolha o turno: manhã, tarde ou noite.',
        visual_key: 'waitlist_shift',
      },
      {
        step_number: 2,
        title: 'Confirme seu interesse',
        description:
          'Confirme seus dados de contato para que o estúdio avise você assim que abrir vaga no dia escolhido.',
        visual_key: 'waitlist_confirm',
      },
      {
        step_number: 3,
        title: 'Receba o aviso de vaga',
        description:
          'Quando alguém cancelar, o Robô Gmail e Push avisa imediatamente e você tem prioridade para confirmar o horário.',
        visual_key: 'waitlist_notify',
      },
    ],
  },
  {
    id: 'preview-cliente-confirmar-reagendar',
    slug: 'cliente-confirmar-reagendar',
    audience: 'client',
    category: 'Agendamentos',
    title: 'Confirmar presença 24h, reagendar e atrasos',
    summary:
      'Confirme com 24h de antecedência, respeite o prazo de cancelamento e saiba o que fazer em caso de atraso.',
    icon_key: 'user-check',
    illustration_key: 'attendance_reschedule',
    requires_loyalty_authorized: false,
    sort_order: 3,
    steps: [
      {
        step_number: 1,
        title: 'Confirme sua presença com 24h',
        description:
          '24h antes do atendimento, confirme sua presença pelo aviso do Push ou do Gmail para manter seu horário reservado.',
        visual_key: 'attendance_24h',
      },
      {
        step_number: 2,
        title: 'Reagende ou cancele dentro do prazo',
        description:
          'Precisou mudar? Use Reagendar ou Cancelar até o prazo de 24h antes do horário. Depois desse prazo, o horário entra na fila de perda de prazo.',
        visual_key: 'reschedule_deadline',
      },
      {
        step_number: 3,
        title: 'Atrasos e renovação',
        description:
          'Em caso de atraso além da tolerância, o horário pode ser perdido. Se o serviço for de renovação, solicite a renovação pelo app para reorganizar a data.',
        visual_key: 'late_renewal',
      },
    ],
  },
  {
    id: 'preview-cliente-pagamentos-recibo',
    slug: 'cliente-pagamentos-recibo',
    audience: 'client',
    category: 'Pagamentos',
    title: 'Como ver pagamentos e baixar o Recibo oficial',
    summary:
      'Consulte seus pagamentos, acompanhe o status e baixe o Recibo oficial em imagem PNG.',
    icon_key: 'receipt',
    illustration_key: 'receipt_png',
    requires_loyalty_authorized: false,
    sort_order: 4,
    steps: [
      {
        step_number: 1,
        title: 'Acesse Meus Pagamentos',
        description:
          'Em Configurações, abra "Meus Pagamentos" e veja todos os atendimentos com valores e datas.',
        visual_key: 'payments_list',
      },
      {
        step_number: 2,
        title: 'Entenda os status',
        description:
          'Cada linha mostra se o pagamento está Pago ou Pendente, com a forma de pagamento registrada pelo estúdio.',
        visual_key: 'payment_status',
      },
      {
        step_number: 3,
        title: 'Baixe o Recibo oficial em PNG',
        description:
          'Toque em "Baixar Recibo" para gerar a imagem PNG oficial do pagamento e salvar ou imprimir quando quiser.',
        visual_key: 'receipt_download',
      },
    ],
  },
  {
    id: 'preview-cliente-fidelidade',
    slug: 'cliente-fidelidade',
    audience: 'client',
    category: 'Benefícios',
    title: 'Como funciona o Cartão Fidelidade Digital',
    summary:
      'Acumule 1 carimbo por atendimento concluído e resgate o prêmio VIP definido pelo estúdio.',
    icon_key: 'gift',
    illustration_key: 'loyalty_card',
    requires_loyalty_authorized: true,
    sort_order: 5,
    steps: [
      {
        step_number: 1,
        title: 'Ganhe carimbos',
        description:
          'A cada atendimento concluído você recebe 1 carimbo automático no seu Cartão Fidelidade Digital.',
        visual_key: 'loyalty_earn',
      },
      {
        step_number: 2,
        title: 'Acompanhe seu progresso',
        description:
          'Abra o cartão para ver quantos carimbos faltam para completar a meta e resgatar o prêmio VIP.',
        visual_key: 'loyalty_progress',
      },
      {
        step_number: 3,
        title: 'Resgate o prêmio VIP',
        description:
          'Ao completar a meta, o prêmio VIP é liberado e o estúdio combina o benefício exclusivo com você.',
        visual_key: 'loyalty_reward',
      },
    ],
  },
  {
    id: 'preview-cliente-mensagens-canais',
    slug: 'cliente-mensagens-canais',
    audience: 'client',
    category: 'Atendimento',
    title: 'Como enviar mensagens, WhatsApp e Instagram',
    summary:
      'Fale com o estúdio pelo chat interno com robô, pelo WhatsApp oficial e pelo Instagram em poucos toques.',
    icon_key: 'message-circle',
    illustration_key: 'client_messages',
    requires_loyalty_authorized: false,
    sort_order: 6,
    steps: [
      {
        step_number: 1,
        title: 'Use o chat interno',
        description:
          'Em Mensagens, escreva para o estúdio pelo chat interno: o Robô Gmail e Push entrega seu aviso e a resposta chega por notificação.',
        visual_key: 'client_chat',
      },
      {
        step_number: 2,
        title: 'Fale pelo WhatsApp oficial',
        description:
          'Toque no botão oficial de WhatsApp para abrir a conversa direta com o estúdio pelo número verificado.',
        visual_key: 'whatsapp_button',
      },
      {
        step_number: 3,
        title: 'Siga e fale pelo Instagram',
        description:
          'Use o botão oficial do Instagram para ver os trabalhos novos e enviar mensagens diretas pelo perfil do estúdio.',
        visual_key: 'instagram_button',
      },
    ],
  },
  {
    id: 'preview-cliente-notificacoes-pwa',
    slug: 'cliente-notificacoes-pwa',
    audience: 'client',
    category: 'Aplicativo e Alertas',
    title: 'Ativar Push PWA e instalar no Android ou iPhone',
    summary:
      'Ligue os alertas Push e instale o portal como aplicativo no Android ou no iPhone.',
    icon_key: 'bell-ring',
    illustration_key: 'ios_install',
    requires_loyalty_authorized: false,
    sort_order: 7,
    steps: [
      {
        step_number: 1,
        title: 'Ative os alertas em Configurações',
        description:
          'Vá em Configurações, abra "Alertas" e ative as notificações Push para receber avisos de agendamento, código e pagamento.',
        visual_key: 'alerts_settings',
      },
      {
        step_number: 2,
        title: 'Instale no Android',
        description:
          'No Chrome do Android, toque no menu e em "Instalar aplicativo" ou "Adicionar à tela inicial" e confirme.',
        visual_key: 'android_install',
      },
      {
        step_number: 3,
        title: 'Instale no iPhone',
        description:
          'No Safari do iPhone, toque no ícone Compartilhar e em "Adicionar à Tela de Início" para usar o portal como aplicativo.',
        visual_key: 'ios_share',
      },
    ],
  },
  {
    id: 'preview-cliente-conta-lgpd',
    slug: 'cliente-conta-lgpd',
    audience: 'client',
    category: 'Conta e Privacidade',
    title: 'Alterar CPF, telefone, baixar dados e LGPD',
    summary:
      'Mantenha CPF e telefone atualizados e exerça seus direitos LGPD de portabilidade e exclusão.',
    icon_key: 'shield-check',
    illustration_key: 'account_lgpd',
    requires_loyalty_authorized: false,
    sort_order: 8,
    steps: [
      {
        step_number: 1,
        title: 'Edite CPF e telefone',
        description:
          'Em Configurações, abra "Conta" para atualizar seu CPF e telefone a qualquer momento com segurança.',
        visual_key: 'account_edit',
      },
      {
        step_number: 2,
        title: 'Baixe seus dados (portabilidade)',
        description:
          'Em "Privacidade e LGPD", solicite a portabilidade para baixar todos os seus dados em arquivo JSON.',
        visual_key: 'lgpd_export',
      },
      {
        step_number: 3,
        title: 'Solicite a exclusão da conta',
        description:
          'Também em "Privacidade e LGPD", você pode pedir a exclusão da conta e dos dados, conforme a Lei Geral de Proteção de Dados.',
        visual_key: 'lgpd_delete',
      },
    ],
  },

  // ========================== C) ADMIN (11) ================================
  {
    id: 'preview-admin-dashboard-visao',
    slug: 'admin-dashboard-visao',
    audience: 'admin',
    category: 'Visão Geral',
    title: 'Como usar o Dashboard, pendências e alertas',
    summary:
      'Domine o Dashboard: KPIs ao vivo, pendências com adiamento de 24h e alertas de saúde do robô.',
    icon_key: 'layout-dashboard',
    illustration_key: 'admin_dashboard',
    requires_loyalty_authorized: false,
    sort_order: 1,
    steps: [
      {
        step_number: 1,
        title: 'Acompanhe os KPIs',
        description:
          'O Dashboard mostra em tempo real agendamentos do dia, receita, clientes ativos e metas do mês em gráficos simples.',
        visual_key: 'admin_kpis',
      },
      {
        step_number: 2,
        title: 'Resolva as pendências',
        description:
          'O badge de pendências lista o que precisa de ação. Use "Adiar 24h" para adiar uma pendência e manter o controle do que não pode esperar.',
        visual_key: 'admin_pendencies',
      },
      {
        step_number: 3,
        title: 'Confira a saúde do robô',
        description:
          'O alerta de saúde do robô avisa falhas de Gmail ou Push na hora, para você agir antes que a cliente fique sem aviso.',
        visual_key: 'admin_bot_health',
      },
    ],
  },
  {
    id: 'preview-admin-gestao-agendamentos',
    slug: 'admin-gestao-agendamentos',
    audience: 'admin',
    category: 'Agenda',
    title: 'Gestão de Agendamentos: lista, grade, concluir e excluir',
    summary:
      'Gerencie a agenda completa: visualizações, conclusão rigorosa, arquivos e exclusão sincronizada com o Caixa.',
    icon_key: 'calendar-check',
    illustration_key: 'admin_agenda',
    requires_loyalty_authorized: false,
    sort_order: 2,
    steps: [
      {
        step_number: 1,
        title: 'Lista ou Grade Diária e Semanal',
        description:
          'Alterne entre Lista para detalhes de cada agendamento e Grade Diária ou Semanal com a ocupação de cada horário para uma visão rápida.',
        visual_key: 'admin_agenda_views',
      },
      {
        step_number: 2,
        title: 'Conclusão rigorosa',
        description:
          'Para concluir, é obrigatório informar a forma de pagamento e, se o atendimento foi antecipado, a data real do serviço. Nada de concluir pela metade.',
        visual_key: 'admin_complete_strict',
      },
      {
        step_number: 3,
        title: 'Concluídos vão para Arquivos',
        description:
          'Todo agendamento concluído é enviado automaticamente para Arquivos, com todo o histórico preservado e consulta fácil.',
        visual_key: 'admin_archives',
      },
      {
        step_number: 4,
        title: 'Exclusão sincronizada com o Caixa',
        description:
          'Ao excluir um agendamento, o Caixa é atualizado imediatamente, sem duplicidade de valores e sem quebra do fechamento mensal.',
        visual_key: 'admin_delete_sync',
      },
    ],
  },
  {
    id: 'preview-admin-horarios-bloqueios',
    slug: 'admin-horarios-bloqueios',
    audience: 'admin',
    category: 'Agenda',
    title: 'Como configurar turnos e bloquear dias ou horários',
    summary:
      'Defina os turnos de trabalho e bloqueie dias ou horários, com visualização em vermelho para toda a equipe.',
    icon_key: 'lock',
    illustration_key: 'admin_blocks',
    requires_loyalty_authorized: false,
    sort_order: 3,
    steps: [
      {
        step_number: 1,
        title: 'Configure os turnos',
        description:
          'Defina os horários de manhã, tarde e noite e o intervalo entre atendimentos para o sistema gerar os horários disponíveis.',
        visual_key: 'admin_shifts',
      },
      {
        step_number: 2,
        title: 'Bloqueie dia inteiro ou horário',
        description:
          'Bloqueie um dia completo (feriados, folgas) ou apenas horários específicos quando precisar abrir um espaço no meio da agenda.',
        visual_key: 'admin_block_day',
      },
      {
        step_number: 3,
        title: 'Veja os bloqueios em vermelho',
        description:
          'Todos os bloqueios aparecem em vermelho na agenda e no calendário da cliente, impedindo novos agendamentos naquele período.',
        visual_key: 'admin_blocks_red',
      },
    ],
  },
  {
    id: 'preview-admin-clientes-preregistro',
    slug: 'admin-clientes-preregistro',
    audience: 'admin',
    category: 'Clientes e CRM',
    title: 'Clientes cadastrados, pré-cadastrados e Ficha Técnica',
    summary:
      'Controle o CRM completo: convites com link, Ficha Técnica, moderação de contas e exclusão segura de pré-cadastros.',
    icon_key: 'users',
    illustration_key: 'admin_clients',
    requires_loyalty_authorized: false,
    sort_order: 4,
    steps: [
      {
        step_number: 1,
        title: 'Convite por link único reutilizável',
        description:
          'Convide novas clientes pelo WhatsApp ou Instagram com um link único reutilizável que já prepara o pré-cadastro com os dados iniciais.',
        visual_key: 'admin_invite_link',
      },
      {
        step_number: 2,
        title: 'Ficha Técnica com alerta de alergia',
        description:
          'Na Ficha Técnica registre preferências, alergias e observações. O alerta de alergia aparece em destaque em todo atendimento da cliente.',
        visual_key: 'admin_tech_sheet',
      },
      {
        step_number: 3,
        title: 'Bloqueio, desbloqueio e banimento',
        description:
          'Bloqueie temporariamente com cláusula e prazo, desbloqueie quando resolver ou bana e apague a conta em casos graves, sempre com registro de segurança.',
        visual_key: 'admin_block_ban',
      },
      {
        step_number: 4,
        title: 'Exclusão de pré-cadastro segura',
        description:
          'Ao excluir um pré-cadastro, o histórico é preservado em Arquivos e nada do que já foi concluído é perdido.',
        visual_key: 'admin_prereg_delete',
      },
    ],
  },
  {
    id: 'preview-admin-fluxo-clientes',
    slug: 'admin-fluxo-clientes',
    audience: 'admin',
    category: 'Clientes e CRM',
    title: 'Fluxo de Clientes: perda de prazo e reativação',
    summary:
      'Acompanhe a perda de prazo das clientes e reative contas com mensagens personalizadas em poucos toques.',
    icon_key: 'refresh-cw',
    illustration_key: 'admin_flows',
    requires_loyalty_authorized: false,
    sort_order: 5,
    steps: [
      {
        step_number: 1,
        title: 'Acesse pelo botão Fluxo de Clientes',
        description:
          'Dentro de Clientes, toque no botão "Fluxo de Clientes" para ver quem está ativa, quem perdeu o prazo de inatividade e quem precisa de reativação.',
        visual_key: 'admin_flows_button',
      },
      {
        step_number: 2,
        title: 'Personalize textos e dias de inatividade',
        description:
          'Configure os textos das mensagens e a quantidade de dias de inatividade que marca cada etapa do fluxo, do seu jeito.',
        visual_key: 'admin_flows_rules',
      },
      {
        step_number: 3,
        title: 'Reative com um toque',
        description:
          'Envie a mensagem de reativação pronta para a cliente voltar a agendar, com registro automático de toda a ação.',
        visual_key: 'admin_flows_reactivate',
      },
    ],
  },
  {
    id: 'preview-admin-vitrine-servicos',
    slug: 'admin-vitrine-servicos',
    audience: 'admin',
    category: 'Catálogo',
    title: 'Vitrine, Serviços, fotos e Destaques',
    summary:
      'Monte a vitrine profissional: serviços completos, mídia de qualidade e selo Em Destaque sob controle total.',
    icon_key: 'image',
    illustration_key: 'admin_showcase',
    requires_loyalty_authorized: false,
    sort_order: 6,
    steps: [
      {
        step_number: 1,
        title: 'Cadastre os serviços',
        description:
          'Em Serviços, cadastre nome, duração, preço e descrição. Defina também o intervalo de manutenção em dias para orientar a cliente sobre o retorno ideal.',
        visual_key: 'admin_services',
      },
      {
        step_number: 2,
        title: 'Envie fotos e vídeos',
        description:
          'No item da Vitrine, faça upload das fotos e vídeos do serviço para as clientes verem o resultado antes de agendar.',
        visual_key: 'admin_media',
      },
      {
        step_number: 3,
        title: 'Controle o selo Em Destaque',
        description:
          'Ative ou desative o selo "Em Destaque" com controle exato: apenas os serviços escolhidos aparecem em destaque na vitrine da cliente.',
        visual_key: 'admin_featured',
      },
    ],
  },
  {
    id: 'preview-admin-fidelidade',
    slug: 'admin-fidelidade',
    audience: 'admin',
    category: 'Fidelização',
    title: 'Como configurar e autorizar a Fidelidade Digital',
    summary:
      'Configure o Cartão Fidelidade Digital, autorize a exibição para a cliente e controle estilos e resgates de prêmios.',
    icon_key: 'award',
    illustration_key: 'loyalty_card',
    requires_loyalty_authorized: false,
    sort_order: 7,
    steps: [
      {
        step_number: 1,
        title: 'Abra o botão Fidelidade',
        description:
          'Na barra lateral, toque no botão "Fidelidade" para configurar metas de carimbos, prêmios e regras do cartão digital.',
        visual_key: 'admin_loyalty_button',
      },
      {
        step_number: 2,
        title: 'Autorize a exibição para a cliente',
        description:
          'O cartão só aparece para a cliente quando você ativar a autorização. Sem autorizar, o recurso fica oculto e nada é exibido.',
        visual_key: 'admin_loyalty_auth',
      },
      {
        step_number: 3,
        title: 'Escolha o estilo e registre resgates',
        description:
          'Defina o estilo visual do cartão, acompanhe os carimbos e registre o resgate do prêmio com um toque quando a cliente completar a meta.',
        visual_key: 'admin_loyalty_style',
      },
    ],
  },
  {
    id: 'preview-admin-caixa-fechamento',
    slug: 'admin-caixa-fechamento',
    audience: 'admin',
    category: 'Financeiro',
    title: 'Caixa, Previsão de Recebimento e Fechamento Mensal',
    summary:
      'Controle o financeiro: caixa sem duplicidade, previsão de confirmados, exclusão sincronizada e exportação para contabilidade.',
    icon_key: 'wallet',
    illustration_key: 'admin_cash',
    requires_loyalty_authorized: false,
    sort_order: 8,
    steps: [
      {
        step_number: 1,
        title: 'Entradas e saídas sem duplicidade',
        description:
          'Lance entradas e saídas no Caixa com categorias claras. O sistema impede duplicidade e mantém o saldo sempre confiável.',
        visual_key: 'admin_cash_entries',
      },
      {
        step_number: 2,
        title: 'Previsão de Recebimento',
        description:
          'A previsão mostra somente valores confirmados, para você planejar o mês sem contar com dinheiro que ainda não está garantido.',
        visual_key: 'admin_cash_forecast',
      },
      {
        step_number: 3,
        title: 'Exclusão sincronizada',
        description:
          'Ao excluir um agendamento ou lançamento, o Caixa é atualizado no mesmo instante, mantendo tudo conciliado.',
        visual_key: 'admin_cash_delete',
      },
      {
        step_number: 4,
        title: 'Exportação PDF e CSV',
        description:
          'No Fechamento Mensal, exporte o resumo em PDF e CSV para a contabilidade e para o seu arquivo pessoal.',
        visual_key: 'admin_cash_export',
      },
    ],
  },
  {
    id: 'preview-admin-estoque-relatorios',
    slug: 'admin-estoque-relatorios',
    audience: 'admin',
    category: 'Gestão',
    title: 'Estoque crítico, Relatórios e Metas Mensais',
    summary:
      'Fique à frente: alertas de estoque crítico, relatórios por período e metas mensais acompanhadas ao vivo.',
    icon_key: 'package',
    illustration_key: 'admin_reports',
    requires_loyalty_authorized: false,
    sort_order: 9,
    steps: [
      {
        step_number: 1,
        title: 'Alertas de estoque baixo',
        description:
          'Cadastre o estoque mínimo de cada item e receba alertas automáticos do robô quando o estoque estiver crítico, antes de faltar.',
        visual_key: 'admin_inventory',
      },
      {
        step_number: 2,
        title: 'Gráficos mensais, trimestrais e anuais',
        description:
          'Em Relatórios, analise gráficos de faturamento, atendimentos e clientes nos períodos mensal, trimestral e anual.',
        visual_key: 'admin_charts',
      },
      {
        step_number: 3,
        title: 'Metas do mês',
        description:
          'Defina a meta de receita e de atendimentos do mês e acompanhe o progresso em tempo real no Dashboard.',
        visual_key: 'admin_goals',
      },
    ],
  },
  {
    id: 'preview-admin-robo-push-gmail',
    slug: 'admin-robo-push-gmail',
    audience: 'admin',
    category: 'Automação',
    title: 'Robô Gmail e Push PWA: diagnóstico e configurações',
    summary:
      'Configure, teste e monitore o robô Gmail e Push PWA com diagnóstico completo e dispositivos isolados por conta.',
    icon_key: 'bot',
    illustration_key: 'admin_bot',
    requires_loyalty_authorized: false,
    sort_order: 10,
    steps: [
      {
        step_number: 1,
        title: 'Edite as mensagens do robô',
        description:
          'Personalize os textos de confirmação, lembrete, código e reagendamento que o robô envia por Gmail e Push.',
        visual_key: 'admin_bot_messages',
      },
      {
        step_number: 2,
        title: 'Teste real de Gmail e Push',
        description:
          'Use os botões de teste para enviar uma mensagem real de Gmail e Push e comprovar, na hora, que tudo está funcionando.',
        visual_key: 'admin_bot_test',
      },
      {
        step_number: 3,
        title: 'Dispositivos ativos e alertas de falha',
        description:
          'Veja os dispositivos Push ativos de cada usuário, sempre isolados por conta, e receba alertas imediatos quando uma entrega falhar.',
        visual_key: 'admin_bot_devices',
      },
    ],
  },
  {
    id: 'preview-admin-equipe-arquivos-backup',
    slug: 'admin-equipe-arquivos-backup',
    audience: 'admin',
    category: 'Administração',
    title: 'Equipe, Arquivos, Reverter Conclusão e Backup',
    summary:
      'Administre a equipe, consulte Arquivos, reverta conclusões acidentais e gere Backup JSON completo.',
    icon_key: 'hard-drive',
    illustration_key: 'admin_team_backup',
    requires_loyalty_authorized: false,
    sort_order: 11,
    steps: [
      {
        step_number: 1,
        title: 'Equipe com convites temporários',
        description:
          'Convide membros da equipe com convites temporários, válidos por tempo limitado e revogáveis a qualquer momento.',
        visual_key: 'admin_team',
      },
      {
        step_number: 2,
        title: 'Arquivos e reversão de conclusão',
        description:
          'Consulte todo o histórico em Arquivos e, se uma conclusão foi acidental, use "Reverter Conclusão" com registro rigoroso da ação.',
        visual_key: 'admin_archives_revert',
      },
      {
        step_number: 3,
        title: 'Dashboard da cliente e Backup JSON',
        description:
          'Configure o que a cliente vê no Dashboard dela e gere o Backup JSON completo dos dados para guardar em local seguro.',
        visual_key: 'admin_backup',
      },
    ],
  },
];

export function buildPreviewHelpCenterPayload(
  scope: HelpCenterScope,
  loyaltyAuthorized = false,
): HelpCenterPayload {
  const topics = PREVIEW_HELP_CENTER_TOPICS.filter((topic) => {
    if (topic.audience !== scope) return false;
    if (scope === 'client' && topic.requires_loyalty_authorized && !loyaltyAuthorized) {
      return false;
    }
    return true;
  }).sort((a, b) => a.sort_order - b.sort_order);

  return {
    scope,
    categories: deriveHelpCategories(topics),
    topics,
    contact_links: DEFAULT_HELP_CONTACT_LINKS,
  };
}
