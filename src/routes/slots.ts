import type { StructureSlot, StructureSlotId } from '../types/layout';

/**
 * Slots estruturais iniciais (sem telas de negócio).
 * Quando as telas do Figma forem criadas, registre cada rota aqui.
 */
export const STRUCTURE_SLOTS: readonly StructureSlot[] = [
  {
    id: 'canvas',
    label: 'Estrutura Base',
    path: '#estrutura',
    summary: 'Arquitetura de pastas, shell responsivo mobile/desktop e área de montagem das futuras telas.',
  },
  {
    id: 'tokens',
    label: 'Tokens Figma',
    path: '#tokens',
    summary: 'Variáveis CSS, tipografia, espaçamentos e grades preparadas para sincronizar com o Figma.',
  },
  {
    id: 'supabase',
    label: 'Camada Supabase',
    path: '#supabase',
    summary: 'Cliente TypeScript, tipagem de banco e wrapper de serviços prontos para as credenciais do projeto.',
  },
] as const;

export const DEFAULT_SLOT_ID: StructureSlotId = 'canvas';

export function resolveSlotByHash(hash: string): StructureSlotId {
  const normalized = hash.trim().toLowerCase();
  const match = STRUCTURE_SLOTS.find((slot) => slot.path === normalized);
  return match ? match.id : DEFAULT_SLOT_ID;
}
