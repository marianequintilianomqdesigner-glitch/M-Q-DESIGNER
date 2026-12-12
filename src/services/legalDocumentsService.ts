import { bootstrapSupabaseClient, getSupabaseClient } from '../lib/supabase';
import { FALLBACK_LGPD_TERMS } from '../components/auth/TermsModal';

export type LegalDocType = 'lgpd_terms' | 'privacy_policy';

export interface LegalDocumentRecord {
  readonly id: string;
  readonly docType: LegalDocType;
  readonly version: string;
  readonly title: string;
  readonly content: string;
  readonly publishedAt: string;
}

export interface PrivacyPolicyClauseRecord {
  readonly id: string;
  readonly clauseCode: string;
  readonly clauseNumber: number;
  readonly title: string;
  readonly summary: string;
  readonly fullText: string;
}

export interface LegalBundlePayload {
  readonly lgpdTerms: LegalDocumentRecord;
  readonly privacyPolicy: LegalDocumentRecord;
  readonly lgpdDocument: LegalDocumentRecord;
  readonly privacyDocument: LegalDocumentRecord;
  readonly clauses: readonly PrivacyPolicyClauseRecord[];
}

export type LegalDocumentsBundle = LegalBundlePayload;

export const FALLBACK_PRIVACY_CLAUSES: readonly PrivacyPolicyClauseRecord[] = [
  {
    id: 'fallback-cl-01',
    clauseCode: 'CL-01',
    clauseNumber: 1,
    title: 'Veracidade dos Dados Cadastrais',
    summary:
      'O titular deve fornecer nome completo, CPF, telefone e e-mail verdadeiros, mantendo uma única conta pessoal.',
    fullText:
      'Para garantir a segurança dos agendamentos e a correta emissão de recibos, cada cliente deve manter um único cadastro com dados pessoais verdadeiros e atualizados. Cadastros falsos, duplicados ou com dados de terceiros podem levar ao bloqueio ou banimento da conta.',
  },
  {
    id: 'fallback-cl-02',
    clauseCode: 'CL-02',
    clauseNumber: 2,
    title: 'Uso Adequado da Agenda e Compromisso com Horários',
    summary:
      'Reservas devem respeitar a política de cancelamento e tolerância de atraso informada pelo estúdio.',
    fullText:
      'Os horários reservados são exclusivos para a cliente. Faltas recorrentes sem aviso prévio, reservas de má-fé ou desrespeito reiterado aos prazos de cancelamento prejudicam o atendimento de outras clientes e podem resultar em suspensão temporária ou definitiva.',
  },
  {
    id: 'fallback-cl-03',
    clauseCode: 'CL-03',
    clauseNumber: 3,
    title: 'Conduta Respeitosa nas Mensagens e no Atendimento',
    summary:
      'A comunicação na Central de Mensagens e no estúdio deve ser sempre cordial, clara e respeitosa.',
    fullText:
      'A Central de Mensagens é destinada exclusivamente a assuntos relacionados a agendamentos, serviços e atendimento do estúdio Mariane Quintiliano. Ofensas, assédio, spam, ameaças ou envio de conteúdo impróprio resultam em bloqueio imediato ou banimento.',
  },
  {
    id: 'fallback-cl-04',
    clauseCode: 'CL-04',
    clauseNumber: 4,
    title: 'Pagamentos, Sinais e Recibos Oficiais',
    summary:
      'Valores combinados, sinais e datas de pagamento acordadas devem ser honrados conforme o comprovante emitido.',
    fullText:
      'Todos os pagamentos registrados geram histórico e recibo oficial na área da cliente. Inadimplência intencional, estorno fraudulento ou descumprimento reiterado de pagamentos combinados sujeitam a conta a restrições administrativas.',
  },
  {
    id: 'fallback-cl-05',
    clauseCode: 'CL-05',
    clauseNumber: 5,
    title: 'Segurança da Conta e Acesso Individual',
    summary:
      'A senha de acesso é pessoal e intransferível, sendo proibido tentar acessar áreas restritas ou contas de terceiros.',
    fullText:
      'A cliente é responsável pela confidencialidade de suas credenciais de acesso. Qualquer tentativa de burlar controles de segurança, acessar dados de outras clientes ou interferir no funcionamento da plataforma implica banimento definitivo.',
  },
  {
    id: 'fallback-cl-06',
    clauseCode: 'CL-06',
    clauseNumber: 6,
    title: 'Privacidade, Proteção de Dados e Direitos LGPD',
    summary:
      'Os dados são tratados exclusivamente para prestação dos serviços do estúdio, com direito a portabilidade e exclusão.',
    fullText:
      'Os dados pessoais coletados (nome, CPF, telefone, e-mail e histórico de atendimentos) são utilizados unicamente para agendamento, atendimento, comunicação oficial e emissão de recibos, em conformidade com a Lei nº 13.709/2018 (LGPD). A cliente pode consultar, baixar em PDF ou solicitar a exclusão de sua conta a qualquer momento.',
  },
  {
    id: 'fallback-cl-07',
    clauseCode: 'CL-07',
    clauseNumber: 7,
    title: 'Moderação, Bloqueio e Banimento de Contas',
    summary:
      'Violações às cláusulas desta Política podem acarretar bloqueio temporário, indeterminado ou banimento com exclusão total.',
    fullText:
      'Em caso de descumprimento desta Política, a administração poderá aplicar bloqueio temporário (com data e hora exatas de liberação), bloqueio indeterminado para análise ou banimento definitivo. No banimento definitivo, todos os dados pessoais, agendamentos, recibos e mensagens são excluídos, mantendo-se exclusivamente identificadores criptográficos irreversíveis (hash SHA-256) para impedir novos cadastros em desacordo com as regras.',
  },
  {
    id: 'fallback-cl-08',
    clauseCode: 'CL-08',
    clauseNumber: 8,
    title: 'Notificações, Atualizações e Canal Oficial de Contato',
    summary:
      'O estúdio envia avisos operacionais pelo aplicativo, e-mail e canais oficiais, podendo atualizar esta Política mediante aviso.',
    fullText:
      'O estúdio Mariane Quintiliano poderá enviar notificações sobre agendamentos, mensagens, recibos e status da conta. Dúvidas sobre privacidade, moderação ou exercício de direitos LGPD podem ser tratadas diretamente pelos canais oficiais do estúdio (WhatsApp Business e Instagram Oficial).',
  },
];

export const FALLBACK_PRIVACY_POLICY_DOC: LegalDocumentRecord = {
  id: 'fallback-privacy-policy-v1',
  docType: 'privacy_policy',
  version: '1.0',
  title: 'Política de Privacidade e Termos de Uso — Mariane Quintiliano',
  content:
    'Esta Política de Privacidade e Termos de Uso estabelece as regras de tratamento de dados pessoais (LGPD — Lei nº 13.709/2018), conduta, agendamentos, mensagens diretas, pagamentos e moderação de contas da plataforma Mariane Quintiliano — Nail Designer. Consulte abaixo as cláusulas CL-01 a CL-08 vigentes.',
  publishedAt: new Date().toISOString(),
};

export const FALLBACK_LGPD_DOC: LegalDocumentRecord = {
  id: FALLBACK_LGPD_TERMS.id ?? 'fallback-lgpd-v1',
  docType: 'lgpd_terms',
  version: FALLBACK_LGPD_TERMS.version,
  title: 'Termo de Consentimento LGPD — Mariane Quintiliano',
  content: FALLBACK_LGPD_TERMS.content,
  publishedAt: FALLBACK_LGPD_TERMS.publishedAt ?? new Date().toISOString(),
};

let cachedBundle: LegalBundlePayload | null = null;
let inflightPromise: Promise<LegalBundlePayload> | null = null;

export function getFallbackLegalBundle(): LegalBundlePayload {
  return {
    lgpdTerms: FALLBACK_LGPD_DOC,
    privacyPolicy: FALLBACK_PRIVACY_POLICY_DOC,
    lgpdDocument: FALLBACK_LGPD_DOC,
    privacyDocument: FALLBACK_PRIVACY_POLICY_DOC,
    clauses: FALLBACK_PRIVACY_CLAUSES,
  };
}

export async function fetchLegalDocumentsBundle(
  forceRefresh = false,
): Promise<LegalBundlePayload> {
  if (cachedBundle && !forceRefresh) {
    return cachedBundle;
  }
  if (inflightPromise && !forceRefresh) {
    return inflightPromise;
  }

  inflightPromise = (async () => {
    const fallback = getFallbackLegalBundle();
    try {
      const client = getSupabaseClient() ?? (await bootstrapSupabaseClient());
      if (!client) {
        cachedBundle = fallback;
        return fallback;
      }

      const [docsRes, clausesRes] = await Promise.all([
        client
          .from('legal_documents')
          .select('id, doc_type, version, title, content, published_at')
          .eq('is_current', true)
          .order('published_at', { ascending: false }),
        client
          .from('privacy_policy_clauses')
          .select('id, clause_code, clause_number, title, summary, full_text')
          .eq('is_active', true)
          .order('clause_number', { ascending: true }),
      ]);

      const docs = Array.isArray(docsRes.data) ? docsRes.data : [];
      const lgpdRow = docs.find((d) => d.doc_type === 'lgpd_terms');
      const privacyRow = docs.find((d) => d.doc_type === 'privacy_policy');

      const clauses: PrivacyPolicyClauseRecord[] =
        Array.isArray(clausesRes.data) && clausesRes.data.length > 0
          ? clausesRes.data.map((row) => ({
              id: String(row.id),
              clauseCode: String(row.clause_code),
              clauseNumber: Number(row.clause_number) || 0,
              title: String(row.title),
              summary: String(row.summary),
              fullText: String(row.full_text),
            }))
          : [...FALLBACK_PRIVACY_CLAUSES];

      const resolvedLgpd: LegalDocumentRecord = lgpdRow
        ? {
            id: String(lgpdRow.id),
            docType: 'lgpd_terms',
            version: String(lgpdRow.version),
            title: String(lgpdRow.title),
            content: String(lgpdRow.content),
            publishedAt: String(lgpdRow.published_at),
          }
        : fallback.lgpdTerms;

      const resolvedPrivacy: LegalDocumentRecord = privacyRow
        ? {
            id: String(privacyRow.id),
            docType: 'privacy_policy',
            version: String(privacyRow.version),
            title: String(privacyRow.title),
            content: String(privacyRow.content),
            publishedAt: String(privacyRow.published_at),
          }
        : fallback.privacyPolicy;

      const bundle: LegalBundlePayload = {
        lgpdTerms: resolvedLgpd,
        privacyPolicy: resolvedPrivacy,
        lgpdDocument: resolvedLgpd,
        privacyDocument: resolvedPrivacy,
        clauses,
      };

      cachedBundle = bundle;
      return bundle;
    } catch {
      cachedBundle = fallback;
      return fallback;
    } finally {
      inflightPromise = null;
    }
  })();

  return inflightPromise;
}
