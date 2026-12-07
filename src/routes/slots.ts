import type { AppNavId, NavSlot } from '../types/layout';

/**
 * Destinos estruturais base da Etapa 0 (MobileShell Bottom Bar + DesktopShell Sidebar).
 */
export const NAV_SLOTS: readonly NavSlot[] = [
  {
    id: 'inicio',
    label: 'Início',
    path: '#inicio',
    stageLabel: 'Etapa 0 · Fundação',
    summary: 'Design System, layout 100dvh, PWA instalável e verificação da API Serverless.',
  },
  {
    id: 'servicos',
    label: 'Serviços',
    path: '#servicos',
    stageLabel: 'Etapa 2 · Vitrine e Catálogo',
    summary: 'Slot estrutural reservado para categorias (Manicure, Pedicure, Tranças, Cabelo) e mídia.',
  },
  {
    id: 'agendar',
    label: 'Agendar',
    path: '#agendar',
    stageLabel: 'Etapa 3 · Motor de Agenda',
    summary: 'Slot estrutural reservado para o agendador em 3 passos e avisos no WhatsApp Business.',
  },
  {
    id: 'perfil',
    label: 'Perfil',
    path: '#perfil',
    stageLabel: 'Etapa 1 · Acesso e LGPD',
    summary: 'Cadastro e login de clientes com validação oficial de CPF, consentimento LGPD e confirmação por e-mail.',
  },
] as const;

export const DEFAULT_SLOT_ID: AppNavId = 'inicio';

export function resolveSlotByHash(hash: string): AppNavId {
  const normalized = hash.trim().toLowerCase();
  const match = NAV_SLOTS.find((slot) => slot.path === normalized);
  return match ? match.id : DEFAULT_SLOT_ID;
}
