/**
 * Helpers puros do Sistema Profissional de Backup e Restauração (.mqbackup).
 * Zero efeitos colaterais de rede ou DOM; 100% testável via node:test.
 */

export type BackupModuleId =
  | 'settings_showcase'
  | 'services_loyalty'
  | 'clients_prereg'
  | 'appointments_pendencies'
  | 'finance_cash'
  | 'archives_notifications';

export type BackupFrequency = 'daily' | 'weekly' | 'monthly';

export type BackupOrigin = 'manual' | 'scheduled' | 'pre_restore' | 'imported';

export interface BackupModuleDefinition {
  readonly id: BackupModuleId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly tables: readonly string[];
  readonly dependencies: readonly BackupModuleId[];
  readonly dependencyReason?: string;
  readonly smartCacheKeys: readonly string[];
}

export const ALL_BACKUP_MODULE_IDS: readonly BackupModuleId[] = [
  'settings_showcase',
  'services_loyalty',
  'clients_prereg',
  'appointments_pendencies',
  'finance_cash',
  'archives_notifications',
];

export const BACKUP_MODULES: readonly BackupModuleDefinition[] = [
  {
    id: 'settings_showcase',
    label: 'Configurações do Studio, Horários e Vitrine',
    shortLabel: 'Configurações e Vitrine',
    description:
      'Horários de atendimento, bloqueios, políticas legais, textos da vitrine, central de ajuda e parâmetros do robô.',
    tables: [
      'privacy_policy_clauses',
      'legal_documents',
      'terms_versions',
      'business_settings',
      'client_experience_config',
      'help_center_topics',
      'availability_periods',
      'blocked_times',
      'copyright_contracts',
      'bot_automation_settings',
    ],
    dependencies: [],
    smartCacheKeys: [
      'settings',
      'client_experience',
      'help_center',
      'bot_health',
      'admin:settings',
      'admin:hours',
      'admin:bot',
      'public:client-experience-config',
      'public:catalog',
      'help-center:',
    ],
  },
  {
    id: 'services_loyalty',
    label: 'Serviços, Categorias e Fidelidade',
    shortLabel: 'Serviços e Fidelidade',
    description:
      'Catálogo de serviços, preços, fotos da vitrine, categorias, programas de fidelidade e movimentações de pontos.',
    tables: [
      'service_categories',
      'services',
      'service_media',
      'loyalty_programs',
      'loyalty_transactions',
    ],
    dependencies: ['clients_prereg'],
    dependencyReason:
      'Transações de fidelidade referenciam perfis de clientes. Incluir Clientes garante vínculo completo.',
    smartCacheKeys: [
      'services',
      'loyalty',
      'public:catalog',
      'showcase_services',
      'admin:services',
      'client:booking',
      'client:loyalty',
      'catalog:',
    ],
  },
  {
    id: 'clients_prereg',
    label: 'Clientes Cadastrados, Pré-cadastrados, Fichas e Lista de Espera',
    shortLabel: 'Clientes e Pré-cadastros',
    description:
      'Perfis de clientes, pré-cadastros, observações, fichas técnicas, restrições, lista de espera e links de conversão.',
    tables: [
      'profiles',
      'pre_registered_clients',
      'client_notes',
      'client_technical_sheets',
      'identity_restrictions',
      'waitlist_entries',
      'pre_registration_tokens',
    ],
    dependencies: [],
    smartCacheKeys: [
      'clients',
      'pre_registered_clients',
      'admin:crm',
      'admin:team',
      'admin:agenda',
      'admin:dashboard',
      'client:profile',
      'finance:crm',
    ],
  },
  {
    id: 'appointments_pendencies',
    label: 'Agendamentos, Pendências, Avaliações e Histórico de Status',
    shortLabel: 'Agendamentos e Pendências',
    description:
      'Agenda completa, histórico de status, renovações, pendências administrativas, lembretes de manutenção e avaliações.',
    tables: [
      'appointments',
      'appointment_status_history',
      'appointment_renewal_requests',
      'admin_pendencies',
      'maintenance_reminders',
      'reviews',
    ],
    dependencies: ['clients_prereg', 'services_loyalty'],
    dependencyReason:
      'Agendamentos e pendências dependem de Clientes e Serviços para manter vínculos consistentes.',
    smartCacheKeys: [
      'appointments',
      'pendencies',
      'reviews',
      'dashboard',
      'admin:agenda',
      'admin:pendencies',
      'admin:dashboard',
      'admin:reports',
      'admin:reviews',
      'appointments:',
      'pendencies:',
      'slots:',
    ],
  },
  {
    id: 'finance_cash',
    label: 'Caixa, Pagamentos, Comprovantes e Fechamento Financeiro',
    shortLabel: 'Caixa e Financeiro',
    description:
      'Pagamentos registrados, recibos emitidos, lançamentos de caixa, metas mensais e movimentações de estoque.',
    tables: [
      'payments',
      'payment_receipts',
      'cash_transactions',
      'business_goals',
      'inventory_items',
      'inventory_movements',
    ],
    dependencies: ['appointments_pendencies'],
    dependencyReason:
      'Pagamentos e recibos são vinculados aos Agendamentos correspondentes.',
    smartCacheKeys: [
      'cash',
      'goals',
      'inventory',
      'dashboard',
      'admin:cash',
      'admin:goals',
      'admin:inventory',
      'admin:reports',
      'admin:dashboard',
      'finance:',
      'reports:',
    ],
  },
  {
    id: 'archives_notifications',
    label: 'Arquivos do Sistema, Notificações e Auditoria',
    shortLabel: 'Arquivos e Notificações',
    description:
      'Registros arquivados, trilha de auditoria, central de notificações, conversas diretas e consentimentos.',
    tables: [
      'system_archives',
      'audit_logs',
      'notification_events',
      'direct_conversations',
      'direct_messages',
      'consent_records',
    ],
    dependencies: ['clients_prereg'],
    dependencyReason:
      'Conversas diretas e registros de consentimento referenciam contas e pré-cadastros de clientes.',
    smartCacheKeys: [
      'notifications',
      'messages',
      'admin:messages',
      'client:messages',
      'admin:archives',
      'archives:',
      'notifications',
    ],
  },
];

export const BACKUP_MODULE_MAP: Readonly<
  Record<BackupModuleId, BackupModuleDefinition>
> = BACKUP_MODULES.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<BackupModuleId, BackupModuleDefinition>,
);

export const WEEKDAY_OPTIONS: readonly { readonly value: number; readonly label: string }[] = [
  { value: 0, label: 'Domingo' },
  { value: 1, label: 'Segunda-feira' },
  { value: 2, label: 'Terça-feira' },
  { value: 3, label: 'Quarta-feira' },
  { value: 4, label: 'Quinta-feira' },
  { value: 5, label: 'Sexta-feira' },
  { value: 6, label: 'Sábado' },
];

export const RETENTION_PRESETS: readonly number[] = [7, 15, 30, 60];

export interface DependencyWarning {
  readonly sourceModule: BackupModuleId;
  readonly missingDependencies: readonly BackupModuleId[];
  readonly reason: string;
}

/**
 * Soma os registros das tabelas que pertencem a um módulo específico.
 */
export function computeModuleRecordCount(
  moduleId: BackupModuleId,
  recordCounts: Readonly<Record<string, number>> | null | undefined,
): number {
  if (!recordCounts) return 0;
  const def = BACKUP_MODULE_MAP[moduleId];
  if (!def) return 0;
  return def.tables.reduce((sum, tableName) => {
    const raw = recordCounts[tableName];
    const parsed = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
    return sum + Math.max(0, parsed);
  }, 0);
}

/**
 * Calcula quantos registros existem por módulo + resumo amigável para inspeção.
 */
export function computeAllModuleRecordCounts(
  recordCounts: Readonly<Record<string, number>> | null | undefined,
): Record<BackupModuleId, number> {
  return {
    settings_showcase: computeModuleRecordCount('settings_showcase', recordCounts),
    services_loyalty: computeModuleRecordCount('services_loyalty', recordCounts),
    clients_prereg: computeModuleRecordCount('clients_prereg', recordCounts),
    appointments_pendencies: computeModuleRecordCount(
      'appointments_pendencies',
      recordCounts,
    ),
    finance_cash: computeModuleRecordCount('finance_cash', recordCounts),
    archives_notifications: computeModuleRecordCount(
      'archives_notifications',
      recordCounts,
    ),
  };
}

/**
 * Detecta dependências recomendadas ausentes para os módulos selecionados.
 */
export function resolveModuleDependencies(
  selectedModules: readonly BackupModuleId[],
): {
  readonly warnings: readonly DependencyWarning[];
  readonly missingUnique: readonly BackupModuleId[];
} {
  const selectedSet = new Set<BackupModuleId>(selectedModules);
  const warnings: DependencyWarning[] = [];
  const missingUnique = new Set<BackupModuleId>();

  for (const modId of selectedModules) {
    const def = BACKUP_MODULE_MAP[modId];
    if (!def || def.dependencies.length === 0) continue;

    const missing = def.dependencies.filter((dep) => !selectedSet.has(dep));
    if (missing.length > 0) {
      warnings.push({
        sourceModule: modId,
        missingDependencies: missing,
        reason:
          def.dependencyReason ??
          'Este módulo referencia registros de outros módulos selecionáveis.',
      });
      for (const dep of missing) {
        missingUnique.add(dep);
      }
    }
  }

  return {
    warnings,
    missingUnique: Array.from(missingUnique),
  };
}

/**
 * Expande uma lista de módulos para incluir todas as dependências transitivas.
 */
export function expandWithModuleDependencies(
  selectedModules: readonly BackupModuleId[],
): BackupModuleId[] {
  const result = new Set<BackupModuleId>(selectedModules);
  let changed = true;
  while (changed) {
    changed = false;
    for (const modId of Array.from(result)) {
      const def = BACKUP_MODULE_MAP[modId];
      if (!def) continue;
      for (const dep of def.dependencies) {
        if (!result.has(dep)) {
          result.add(dep);
          changed = true;
        }
      }
    }
  }
  return ALL_BACKUP_MODULE_IDS.filter((id) => result.has(id));
}

/**
 * Retorna todas as chaves/domínios do smartDataCache afetados pelos módulos restaurados.
 */
export function getSmartCacheKeysForBackupModules(
  modules: readonly BackupModuleId[],
): string[] {
  const keys = new Set<string>(['admin:dashboard', 'dashboard', 'admin:backup']);
  for (const modId of modules) {
    const def = BACKUP_MODULE_MAP[modId];
    if (!def) continue;
    for (const key of def.smartCacheKeys) {
      keys.add(key);
    }
  }
  return Array.from(keys);
}

/**
 * Verifica se a palavra de confirmação da restauração foi digitada exatamente.
 */
export function isRestoreConfirmationValid(text: string): boolean {
  return text.trim() === 'RESTAURAR';
}

/**
 * Verifica se um snapshot listado no Cofre Supabase é oficialmente reconhecido e íntegro.
 */
export function canRestoreVaultSnapshot(
  integrity:
    | {
        readonly recognized?: boolean;
        readonly hmac_signature_valid?: boolean;
        readonly checksum_valid?: boolean;
      }
    | null
    | undefined,
): boolean {
  if (!integrity) return false;
  return (
    integrity.recognized === true &&
    integrity.hmac_signature_valid !== false &&
    integrity.checksum_valid !== false
  );
}

/**
 * Formata bytes em B, KB ou MB em pt-BR.
 */
export function formatBackupFileSize(bytes: number | null | undefined): string {
  const value = typeof bytes === 'number' && Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  if (value < 1024) return `${Math.round(value)} B`;
  const kb = value / 1024;
  if (kb < 1024) {
    return `${kb.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`;
  }
  const mb = kb / 1024;
  return `${mb.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} MB`;
}

/**
 * Formata data/hora ISO para exibição em pt-BR no fuso horário do estúdio.
 */
export function formatBackupDateTime(
  iso: string | null | undefined,
  timeZone = 'America/Porto_Velho',
): string {
  if (!iso || !iso.trim()) return 'Ainda não registrado';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  }
}

export type BackupOriginTone = 'gold' | 'emerald' | 'amber' | 'sky' | 'neutral';

export function getBackupOriginMeta(origin: string | null | undefined): {
  readonly label: string;
  readonly tone: BackupOriginTone;
} {
  switch (origin) {
    case 'manual':
      return { label: 'Manual', tone: 'gold' };
    case 'scheduled':
      return { label: 'Automático', tone: 'emerald' };
    case 'pre_restore':
      return { label: 'Pré-restauração', tone: 'amber' };
    case 'imported':
      return { label: 'Importado', tone: 'sky' };
    default:
      return { label: 'Não reconhecido', tone: 'neutral' };
  }
}

export function getIntegrityFailureMessage(code: string | undefined, message?: string): string {
  if (message && message.trim()) {
    return sanitizeNoAmpersand(message.trim());
  }
  switch (code) {
    case 'checksum_mismatch':
      return 'Checksum divergente: o arquivo foi adulterado ou corrompido.';
    case 'signature_invalid':
      return 'Assinatura HMAC inválida: o arquivo não foi gerado por este sistema.';
    case 'foreign_file':
      return 'Arquivo estranho ao sistema: não é um .mqbackup oficial desta plataforma.';
    case 'invalid_json':
    case 'invalid_shape':
      return 'Estrutura de arquivo inválida ou corrompida.';
    case 'download_failed':
      return 'Não foi possível carregar o snapshot do Cofre Supabase para verificação.';
    default:
      return 'Arquivo não verificado e bloqueado para restauração por segurança.';
  }
}

export interface BackupScheduleValidationInput {
  readonly enabled: boolean;
  readonly frequency: BackupFrequency;
  readonly scheduled_time: string;
  readonly timezone: string;
  readonly day_of_week: number;
  readonly day_of_month: number;
  readonly retention_count: number;
}

export function validateBackupScheduleDraft(
  draft: BackupScheduleValidationInput,
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
  if (!['daily', 'weekly', 'monthly'].includes(draft.frequency)) {
    return { ok: false, message: 'Selecione uma frequência válida (Diário, Semanal ou Mensal).' };
  }
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.scheduled_time.trim())) {
    return { ok: false, message: 'Informe um horário válido no formato HH:MM.' };
  }
  if (
    draft.frequency === 'weekly' &&
    (!Number.isInteger(draft.day_of_week) || draft.day_of_week < 0 || draft.day_of_week > 6)
  ) {
    return { ok: false, message: 'Selecione um dia da semana válido.' };
  }
  if (
    draft.frequency === 'monthly' &&
    (!Number.isInteger(draft.day_of_month) || draft.day_of_month < 1 || draft.day_of_month > 28)
  ) {
    return { ok: false, message: 'Selecione um dia do mês entre 1 e 28.' };
  }
  if (
    !Number.isInteger(draft.retention_count) ||
    draft.retention_count < 3 ||
    draft.retention_count > 100
  ) {
    return {
      ok: false,
      message: 'A retenção de backups agendados deve ficar entre 3 e 100 arquivos.',
    };
  }
  if (!draft.timezone.trim()) {
    return { ok: false, message: 'Fuso horário do estúdio obrigatório.' };
  }
  return { ok: true };
}

/**
 * Remove qualquer ocorrência de "&" em textos exibidos ao usuário, mantendo "e".
 */
export function sanitizeNoAmpersand(text: string): string {
  return text.replace(/\s*&\s*/g, ' e ');
}

export function parseBackupApiError(
  status: number,
  payload: { readonly error?: string; readonly detail?: string; readonly message?: string } | null,
  fallback: string,
): string {
  const main =
    (typeof payload?.error === 'string' && payload.error.trim()) ||
    (typeof payload?.message === 'string' && payload.message.trim()) ||
    '';
  const detail =
    typeof payload?.detail === 'string' && payload.detail.trim()
      ? payload.detail.trim()
      : '';

  if (main && detail && !main.includes(detail)) {
    return sanitizeNoAmpersand(`${main} (${detail})`);
  }
  if (main) {
    return sanitizeNoAmpersand(main);
  }
  if (status === 401) {
    return 'Sua sessão administrativa expirou. Faça login novamente para continuar.';
  }
  if (status === 403) {
    return 'Acesso negado para esta operação administrativa de backup.';
  }
  if (status === 503) {
    return 'Serviço de backup temporariamente indisponível no servidor.';
  }
  return sanitizeNoAmpersand(fallback);
}
