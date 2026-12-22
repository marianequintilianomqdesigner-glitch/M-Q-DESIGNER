/**
 * Sistema central de inferencia e formatacao de genero pelo nome para o Frontend.
 * Espelha 100% o contrato do servidor (`api/_utils/genderLabels.ts`) e do
 * PostgreSQL (`public.infer_gender_from_name(text)`).
 *
 * Exemplos:
 * - Weslei / Wesley / Lucas / Mateus / Luan / Pedro / Joao -> 'M' -> Administrador / Proprietario / Bem-vindo
 * - Mariane / Ana / Beatriz / Lorrana / Raquel            -> 'F' -> Administradora / Proprietaria / Bem-vinda
 */

export type GenderCode = 'M' | 'F';

export interface GenderResolvableIdentity {
  readonly fullName?: string | null;
  readonly full_name?: string | null;
  readonly name?: string | null;
  readonly gender?: string | null;
  readonly resolvedGender?: string | null;
  readonly resolved_gender?: string | null;
}

export type GenderSubject = GenderResolvableIdentity | string | null | undefined;

const MALE_FIRST_NAMES = new Set<string>([
  'weslei', 'wesley', 'ueslei', 'weslley', 'wilker', 'lucas', 'mateus',
  'matheus', 'nicolas', 'jonas', 'elias', 'isaias', 'josias', 'tobias',
  'thomas', 'tomas', 'luan', 'kaua', 'caua', 'ruan', 'ryan', 'bryan',
  'jean', 'yuri', 'igor', 'davi', 'gabriel', 'rafael', 'miguel', 'samuel',
  'daniel', 'pedro', 'joao', 'jose', 'carlos', 'paulo', 'marcos',
  'marcelo', 'marcio', 'gustavo', 'rodrigo', 'ricardo', 'eduardo',
  'fernando', 'felipe', 'tiago', 'thiago', 'bruno', 'caio', 'diego',
  'douglas', 'fabio', 'flavio', 'guilherme', 'henrique', 'leonardo',
  'leandro', 'murilo', 'otavio', 'renan', 'renato', 'robson', 'sandro',
  'sergio', 'vinicius', 'andre', 'alexandre', 'antonio', 'augusto',
  'bernardo', 'cesar', 'cristiano', 'danilo', 'edson', 'emerson',
  'estevao', 'evandro', 'everton', 'francisco', 'frederico', 'geovane',
  'gilberto', 'giovani', 'heitor', 'hugo', 'icaro', 'ivan', 'jair',
  'jefferson', 'jhonatan', 'jonathan', 'jorge', 'julio', 'junior',
  'kleber', 'levi', 'lorenzo', 'luciano', 'luis', 'luiz', 'manoel',
  'manuel', 'mauricio', 'mauro', 'moises', 'nathan', 'nelson', 'nilton',
  'noah', 'osvaldo', 'patrick', 'raul', 'reginaldo', 'rian', 'roberto',
  'rogerio', 'ronaldo', 'romulo', 'saulo', 'sebastiao', 'sidney',
  'silvio', 'tadeu', 'tales', 'thales', 'valdir', 'valter', 'vanderlei',
  'vicente', 'wagner', 'wallace', 'walter', 'wanderley', 'wellington',
  'wendel', 'wendell', 'william', 'willian', 'wilson', 'arthur', 'artur',
  'vitor', 'victor', 'alan', 'allan', 'alex', 'anderson', 'adriano',
  'alessandro', 'elvis', 'erick', 'eric', 'fabricio', 'fagner', 'felippe',
  'helio', 'israel', 'janderson', 'kelvin', 'kevin', 'marlon', 'maycon',
  'maicon', 'michael', 'michel', 'pablo', 'ramon', 'richard', 'rodolfo',
  'romario', 'yago', 'iago',
]);

const FEMALE_FIRST_NAMES = new Set<string>([
  'mariane', 'beatriz', 'raquel', 'isabel', 'ester', 'esther', 'ruth',
  'rute', 'nair', 'ingrid', 'carol', 'caroline', 'karoline', 'michele',
  'michelle', 'nicole', 'simone', 'tatiane', 'cristiane', 'daiane',
  'dayane', 'eliane', 'fabiane', 'franciele', 'gabriele', 'gabrielle',
  'gisele', 'giselle', 'graciele', 'helen', 'hellen', 'irene', 'iris',
  'ivone', 'jacqueline', 'jaqueline', 'janete', 'jennifer', 'joyce',
  'karen', 'karin', 'kelly', 'lais', 'lilian', 'lis', 'liz', 'lorrane',
  'lorrany', 'lorraine', 'luciane', 'maite', 'marines', 'marisol',
  'marlene', 'monique', 'nadine', 'natali', 'natalie', 'noemi', 'poliane',
  'rayane', 'rejane', 'rosane', 'roseli', 'rosemeire', 'salete', 'solange',
  'suelen', 'sueli', 'suely', 'tais', 'thais', 'tamires', 'thamires',
  'yasmin', 'yasmim', 'vivian', 'viviane', 'alice', 'aline', 'amabile',
  'ariele', 'ariane', 'cibele', 'clarice', 'cleide', 'daniele', 'danielle',
  'denise', 'elaine', 'elise', 'emily', 'emilly', 'evelyn', 'evelin',
  'eunice', 'gleice', 'graziele', 'ingryd', 'isabele', 'isabelle',
  'isabely', 'izabel', 'janine', 'josiane', 'juliane', 'karine', 'ketlyn',
  'ketlen', 'larisse', 'leide', 'letice', 'lidiane', 'lislaine', 'lourdes',
  'luane', 'lucilene', 'madalene', 'marcele', 'marcelle', 'marge', 'marli',
  'marly', 'mayumi', 'meire', 'mirian', 'miriam', 'naomi', 'nathalie',
  'neide', 'nilce', 'olga', 'paty', 'rachel', 'regiane', 'rosiane',
  'sabrine', 'sheila', 'silvane', 'stefany', 'stephany', 'suellen', 'tati',
  'tayane', 'vanesse', 'veridiane', 'mariana', 'ana', 'maria',
]);

function normalizeFirstName(fullName: string | null | undefined): string {
  const cleaned = String(fullName ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.split(' ')[0] ?? '';
}

export function normalizeGenderCode(value: unknown): GenderCode | null {
  if (typeof value !== 'string') return null;
  const upper = value.trim().toUpperCase();
  if (upper === 'M' || upper === 'MASCULINO' || upper === 'MALE') return 'M';
  if (upper === 'F' || upper === 'FEMININO' || upper === 'FEMALE') return 'F';
  return null;
}

export function inferGenderFromName(
  fullName: string | null | undefined,
): GenderCode {
  const first = normalizeFirstName(fullName);
  if (!first) return 'F';
  if (MALE_FIRST_NAMES.has(first)) return 'M';
  if (FEMALE_FIRST_NAMES.has(first)) return 'F';
  if (first.endsWith('a')) return 'F';
  if (
    first.endsWith('os') ||
    first.endsWith('on') ||
    first.endsWith('or') ||
    first.endsWith('el') ||
    first.endsWith('eu') ||
    first.endsWith('er') ||
    first.endsWith('ei') ||
    first.endsWith('ey') ||
    first.endsWith('us') ||
    first.endsWith('io') ||
    first.endsWith('ao') ||
    first.endsWith('o')
  ) {
    return 'M';
  }
  if (
    first.endsWith('ane') ||
    first.endsWith('ene') ||
    first.endsWith('ine') ||
    first.endsWith('elle') ||
    first.endsWith('ele') ||
    first.endsWith('ice') ||
    first.endsWith('ise') ||
    first.endsWith('ete') ||
    first.endsWith('lly') ||
    first.endsWith('ly')
  ) {
    return 'F';
  }
  return 'F';
}

export function resolveUserGender(subject: GenderSubject): GenderCode {
  if (!subject) return 'F';
  if (typeof subject === 'string') {
    const explicitCode = normalizeGenderCode(subject);
    if (explicitCode) return explicitCode;
    return inferGenderFromName(subject);
  }
  const explicit =
    normalizeGenderCode(subject.gender) ??
    normalizeGenderCode(subject.resolvedGender) ??
    normalizeGenderCode(subject.resolved_gender);
  if (explicit) return explicit;
  const name = subject.fullName ?? subject.full_name ?? subject.name ?? '';
  return inferGenderFromName(name);
}

export function getAdminRoleLabel(
  role: string | null | undefined,
  subject?: GenderSubject,
): string {
  const gender = resolveUserGender(subject);
  if (role === 'owner') {
    return gender === 'M' ? 'Proprietário' : 'Proprietária';
  }
  if (role === 'admin') {
    return gender === 'M' ? 'Administrador' : 'Administradora';
  }
  return 'Cliente';
}

export function getWelcomeLabel(subject?: GenderSubject): 'Bem-vindo' | 'Bem-vinda' {
  return resolveUserGender(subject) === 'M' ? 'Bem-vindo' : 'Bem-vinda';
}

export function getGenderedWord(
  masculine: string,
  feminine: string,
  subject?: GenderSubject,
): string {
  return resolveUserGender(subject) === 'M' ? masculine : feminine;
}

/**
 * Converte rotulo vindo do servidor (ASCII ou acentuado) para PT-BR acentuado,
 * usando inferencia pelo nome caso o rotulo venha ausente.
 */
export function normalizeDisplayRoleLabel(
  rawLabel: string | null | undefined,
  role?: string | null,
  subject?: GenderSubject,
): string {
  const raw = rawLabel?.trim();
  if (raw) {
    if (raw === 'Proprietaria') return 'Proprietária';
    if (raw === 'Proprietario') return 'Proprietário';
    if (raw === 'Administrador' || raw === 'Administradora') return raw;
    if (raw === 'Proprietária' || raw === 'Proprietário') return raw;
  }
  return getAdminRoleLabel(role ?? 'admin', subject);
}
