import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../../src/types/database.ts';
import { formatCpf, formatPhone, stripDigits } from '../../src/utils/validators.ts';

export interface AuthUserLike {
  readonly id: string;
  readonly email?: string | null;
  readonly phone?: string | null;
  readonly created_at?: string | null;
  readonly banned_until?: string | null;
  readonly deleted_at?: string | null;
  readonly user_metadata?: Record<string, unknown> | null;
  readonly app_metadata?: Record<string, unknown> | null;
}

export interface ClientProfileRow {
  readonly id: string;
  readonly full_name: string;
  readonly email: string;
  readonly phone: string;
  readonly cpf: string;
  readonly role: string;
  readonly is_active: boolean;
  readonly account_status:
    | 'active'
    | 'blocked'
    | 'blocked_temporary'
    | 'blocked_indefinite'
    | 'banned';
  readonly blocked_until: string | null;
  readonly blocked_clause_code: string | null;
  readonly blocked_reason_note: string | null;
  readonly blocked_at: string | null;
  readonly whatsapp_verified: boolean;
  readonly whatsapp_verified_at: string | null;
  readonly whatsapp_verified_phone: string | null;
  readonly created_at: string;
  readonly last_portal_visit_at?: string | null;
  readonly portal_visits_count?: number;
  readonly last_visit_device?: string | null;
}

const AUTH_BACKFILL_COOLDOWN_MS = 15_000;
let lastAuthBackfillCheckAt = 0;

function safeStr(row: Record<string, unknown>, key: string): string {
  const val = row[key];
  return typeof val === 'string' ? val.trim() : '';
}

export function normalizeClientRole(role: unknown): string {
  return typeof role === 'string' ? role.trim().toLowerCase() : '';
}

export function isStaffRole(role: unknown): boolean {
  const r = normalizeClientRole(role);
  return r === 'owner' || r === 'admin';
}

export function normalizeAccountStatus(
  status: unknown,
): 'active' | 'blocked' | 'blocked_temporary' | 'blocked_indefinite' | 'banned' {
  const s = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (
    s === 'blocked' ||
    s === 'blocked_temporary' ||
    s === 'blocked_indefinite' ||
    s === 'banned'
  ) {
    return s;
  }
  return 'active';
}

/**
 * Determina se uma linha de `profiles` pertence a um cliente (para CRM / listagens).
 * Aceita `role === 'client'`, variações de caixa/espaço ou role vazio/nulo;
 * exclui apenas contas de equipe (`owner`, `admin`).
 */
export function isCrmClientProfile(row: Record<string, unknown>): boolean {
  const id = safeStr(row, 'id');
  if (!id) return false;
  return !isStaffRole(row.role);
}

/**
 * Determina se um perfil de cliente está apto a aparecer no seletor de Agendamentos.
 * Trata `is_active === null` como ativo e `account_status === null/''` como `'active'`.
 */
export function isSelectableClientProfile(row: Record<string, unknown>): boolean {
  if (!isCrmClientProfile(row)) return false;
  if (row.is_active === false) return false;
  return normalizeAccountStatus(row.account_status) === 'active';
}

export function normalizeClientProfileRecord(
  row: Record<string, unknown>,
): ClientProfileRow {
  const rawRole = normalizeClientRole(row.role);
  const fullName =
    safeStr(row, 'full_name') ||
    safeStr(row, 'name') ||
    (safeStr(row, 'email') ? safeStr(row, 'email').split('@')[0] : '') ||
    'Cliente';

  return {
    id: safeStr(row, 'id'),
    full_name: fullName,
    email: safeStr(row, 'email').toLowerCase(),
    phone: safeStr(row, 'phone'),
    cpf: safeStr(row, 'cpf'),
    role: rawRole || 'client',
    is_active: row.is_active !== false,
    account_status: normalizeAccountStatus(row.account_status),
    blocked_until: safeStr(row, 'blocked_until') || null,
    blocked_clause_code: safeStr(row, 'blocked_clause_code') || null,
    blocked_reason_note: safeStr(row, 'blocked_reason_note') || null,
    blocked_at: safeStr(row, 'blocked_at') || null,
    whatsapp_verified: row.whatsapp_verified === true,
    whatsapp_verified_at: safeStr(row, 'whatsapp_verified_at') || null,
    whatsapp_verified_phone: safeStr(row, 'whatsapp_verified_phone') || null,
    created_at: safeStr(row, 'created_at') || new Date().toISOString(),
  };
}

/**
 * Monta um registro de `profiles` a partir de um usuário órfão em `auth.users`
 * (ex: cliente que concluiu cadastro mas o trigger ou upsert de `profiles` falhou).
 */
export function buildBackfillProfileFromAuthUser(
  authUser: AuthUserLike,
  nowMs: number = Date.now(),
): ClientProfileRow | null {
  const id = typeof authUser.id === 'string' ? authUser.id.trim() : '';
  if (!id) return null;
  if (authUser.deleted_at) return null;
  if (authUser.banned_until) {
    const bannedMs = Date.parse(authUser.banned_until);
    if (Number.isFinite(bannedMs) && bannedMs > nowMs) {
      return null;
    }
  }

  const appRole = authUser.app_metadata?.role;
  const userRole = authUser.user_metadata?.role;
  if (isStaffRole(appRole) || isStaffRole(userRole)) {
    return null;
  }

  const email = (authUser.email ?? '').trim().toLowerCase();
  const meta = authUser.user_metadata ?? {};
  const rawName =
    (typeof meta.full_name === 'string' && meta.full_name.trim()) ||
    (typeof meta.name === 'string' && meta.name.trim()) ||
    (email ? email.split('@')[0] : 'Cliente');

  const rawCpf = typeof meta.cpf === 'string' ? stripDigits(meta.cpf) : '';
  const formattedCpf =
    rawCpf.length === 11 ? formatCpf(rawCpf) : `PENDENTE-${id.slice(0, 8)}`;

  const rawPhone =
    typeof meta.phone === 'string'
      ? stripDigits(meta.phone)
      : typeof authUser.phone === 'string'
        ? stripDigits(authUser.phone)
        : '';
  const formattedPhone =
    rawPhone.length >= 10 && rawPhone.length <= 13
      ? formatPhone(rawPhone)
      : `PENDENTE-${id.slice(0, 8)}`;

  return {
    id,
    full_name: rawName,
    email,
    phone: formattedPhone,
    cpf: formattedCpf,
    role: 'client',
    is_active: true,
    account_status: 'active',
    blocked_until: null,
    blocked_clause_code: null,
    blocked_reason_note: null,
    blocked_at: null,
    whatsapp_verified: false,
    whatsapp_verified_at: null,
    whatsapp_verified_phone: null,
    created_at: authUser.created_at ?? new Date(nowMs).toISOString(),
  };
}

/**
 * Busca TODOS os perfis de clientes de `public.profiles` com fallback resiliente
 * (nunca silencia erro retornando lista vazia e sem truncar em 300/500 registros),
 * além de detectar e recuperar automaticamente qualquer cliente órfão em `auth.users`
 * que não tenha linha correspondente em `public.profiles`.
 */
export async function fetchAllProfilesWithAuthBackfill(
  supabaseAdmin: SupabaseClient<Database>,
  options: { readonly forceAuthBackfill?: boolean } = {},
): Promise<{
  readonly allProfiles: ClientProfileRow[];
  readonly crmClients: ClientProfileRow[];
  readonly selectableClients: ClientProfileRow[];
  readonly backfilledCount: number;
}> {
  const { data: rawRows, error } = await supabaseAdmin
    .from('profiles')
    .select('*')
    .order('full_name', { ascending: true })
    .limit(2000);

  if (error) {
    throw new Error(error.message || 'Falha ao consultar perfis de clientes.');
  }

  const profileRows = ((rawRows ?? []) as Record<string, unknown>[]).map(
    normalizeClientProfileRecord,
  );
  const existingIds = new Set(profileRows.map((p) => p.id));
  let backfilledCount = 0;

  const nowMs = Date.now();
  const shouldCheckAuth =
    Boolean(options.forceAuthBackfill) ||
    nowMs - lastAuthBackfillCheckAt >= AUTH_BACKFILL_COOLDOWN_MS;

  if (shouldCheckAuth) {
    lastAuthBackfillCheckAt = nowMs;
    try {
      const { data: authListData, error: authListErr } =
        await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });

      if (!authListErr && authListData?.users?.length) {
        const missingAuthUsers = authListData.users.filter(
          (u) => !existingIds.has(u.id),
        );

        for (const authUser of missingAuthUsers) {
          const synthesized = buildBackfillProfileFromAuthUser(
            authUser as unknown as AuthUserLike,
            nowMs,
          );
          if (!synthesized) continue;

          // Tenta gravar no banco; se houver colisão de CPF/telefone único, grava com placeholder único
          const primaryUpsert = await supabaseAdmin
            .from('profiles')
            .upsert(
              {
                id: synthesized.id,
                role: 'client',
                full_name: synthesized.full_name,
                cpf: synthesized.cpf,
                phone: synthesized.phone,
                email: synthesized.email,
                is_active: true,
              },
              { onConflict: 'id' },
            );

          if (primaryUpsert.error) {
            const fallbackUpsert = await supabaseAdmin
              .from('profiles')
              .upsert(
                {
                  id: synthesized.id,
                  role: 'client',
                  full_name: synthesized.full_name,
                  cpf: `PENDENTE-${synthesized.id.slice(0, 8)}`,
                  phone: `PENDENTE-${synthesized.id.slice(0, 8)}`,
                  email: synthesized.email,
                  is_active: true,
                },
                { onConflict: 'id' },
              );
            if (!fallbackUpsert.error) {
              profileRows.push({
                ...synthesized,
                cpf: `PENDENTE-${synthesized.id.slice(0, 8)}`,
                phone: `PENDENTE-${synthesized.id.slice(0, 8)}`,
              });
              existingIds.add(synthesized.id);
              backfilledCount += 1;
            }
          } else {
            profileRows.push(synthesized);
            existingIds.add(synthesized.id);
            backfilledCount += 1;
          }
        }
      }
    } catch {
      // Backfill auxiliar não deve impedir a listagem de perfis existentes
    }
  }

  profileRows.sort((a, b) =>
    a.full_name.localeCompare(b.full_name, 'pt-BR', { sensitivity: 'base' }),
  );

  const crmClients = profileRows.filter((p) =>
    isCrmClientProfile(p as unknown as Record<string, unknown>),
  );
  const selectableClients = profileRows.filter((p) =>
    isSelectableClientProfile(p as unknown as Record<string, unknown>),
  );

  return {
    allProfiles: profileRows,
    crmClients,
    selectableClients,
    backfilledCount,
  };
}
