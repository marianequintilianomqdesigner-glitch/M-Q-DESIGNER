/**
 * Genero inteligente pelo nome (espelho em TypeScript da funcao SQL
 * public.infer_gender_from_name). Usado no servidor quando um registro
 * antigo ainda nao tem o genero explicito gravado; a fonte oficial e o
 * banco (profiles.gender / admin_invitations.invited_gender), que sempre
 * tem prioridade quando existe.
 */

export type GenderCode = 'M' | 'F';

const MALE_FIRST_NAMES = new Set<string>([
  'weslei', 'wesley', 'ueslei', 'weslley', 'wilker', 'lucas', 'mateus', 'matheus',
  'nicolas', 'jonas', 'elias', 'isaias', 'josias', 'tobias', 'thomas', 'tomas',
  'luan', 'kaua', 'caua', 'ruan', 'ryan', 'bryan', 'jean', 'yuri', 'igor', 'davi',
  'gabriel', 'rafael', 'miguel', 'samuel', 'daniel', 'pedro', 'joao', 'jose',
  'carlos', 'paulo', 'marcos', 'marcelo', 'marcio', 'gustavo', 'rodrigo', 'ricardo',
  'eduardo', 'fernando', 'felipe', 'tiago', 'thiago', 'bruno', 'caio', 'diego',
  'douglas', 'fabio', 'flavio', 'guilherme', 'henrique', 'leonardo', 'leandro',
  'murilo', 'otavio', 'renan', 'renato', 'robson', 'sandro', 'sergio', 'vinicius',
  'andre', 'alexandre', 'antonio', 'augusto', 'bernardo', 'cesar', 'cristiano',
  'danilo', 'edson', 'emerson', 'estevao', 'evandro', 'everton', 'francisco',
  'frederico', 'geovane', 'gilberto', 'giovani', 'heitor', 'hugo', 'icaro', 'ivan',
  'jair', 'jefferson', 'jhonatan', 'jonathan', 'jorge', 'julio', 'junior', 'kleber',
  'levi', 'lorenzo', 'luciano', 'luis', 'luiz', 'manoel', 'manuel', 'mauricio',
  'mauro', 'moises', 'nathan', 'nelson', 'nilton', 'noah', 'osvaldo', 'patrick',
  'raul', 'reginaldo', 'rian', 'roberto', 'rogerio', 'ronaldo', 'romulo', 'saulo',
  'sebastiao', 'sidney', 'silvio', 'tadeu', 'tales', 'thales', 'valdir', 'valter',
  'vanderlei', 'vicente', 'wagner', 'wallace', 'walter', 'wanderley', 'wellington',
  'wendel', 'wendell', 'william', 'willian', 'wilson', 'arthur', 'artur', 'vitor',
  'victor', 'alan', 'allan', 'alex', 'anderson', 'adriano', 'alessandro', 'elvis',
  'erick', 'eric', 'fabricio', 'fagner', 'felippe', 'helio', 'israel', 'janderson',
  'kelvin', 'kevin', 'marlon', 'maycon', 'maicon', 'michael', 'michel', 'pablo',
  'ramon', 'richard', 'rodolfo', 'romario', 'yago', 'iago',
]);

const FEMALE_FIRST_NAMES = new Set<string>([
  'mariane', 'beatriz', 'raquel', 'isabel', 'ester', 'esther', 'ruth', 'rute',
  'nair', 'ingrid', 'carol', 'caroline', 'karoline', 'michele', 'michelle',
  'nicole', 'simone', 'tatiane', 'cristiane', 'daiane', 'dayane', 'eliane',
  'fabiane', 'franciele', 'gabriele', 'gabrielle', 'gisele', 'giselle', 'graciele',
  'helen', 'hellen', 'irene', 'iris', 'ivone', 'jacqueline', 'jaqueline', 'janete',
  'jennifer', 'joyce', 'karen', 'karin', 'kelly', 'lais', 'lilian', 'lis', 'liz',
  'lorrane', 'lorrany', 'lorraine', 'luciane', 'maite', 'marines', 'marisol',
  'marlene', 'monique', 'nadine', 'natali', 'natalie', 'noemi', 'poliane',
  'rayane', 'rejane', 'rosane', 'roseli', 'rosemeire', 'salete', 'solange',
  'suelen', 'sueli', 'suely', 'tais', 'thais', 'tamires', 'thamires', 'yasmin',
  'yasmim', 'vivian', 'viviane', 'alice', 'aline', 'amabile', 'ariele', 'ariane',
  'cibele', 'clarice', 'cleide', 'daniele', 'danielle', 'denise', 'elaine',
  'elise', 'emily', 'emilly', 'evelyn', 'evelin', 'eunice', 'gleice', 'graziele',
  'ingryd', 'isabele', 'isabelle', 'isabely', 'izabel', 'janine', 'josiane',
  'juliane', 'karine', 'ketlyn', 'ketlen', 'larisse', 'leide', 'letice', 'lidiane',
  'lislaine', 'lourdes', 'luane', 'lucilene', 'madalene', 'marcele', 'marcelle',
  'marge', 'marli', 'marly', 'mayumi', 'meire', 'mirian', 'miriam', 'naomi',
  'nathalie', 'neide', 'nilce', 'olga', 'paty', 'rachel', 'regiane', 'rosiane',
  'sabrine', 'sheila', 'silvane', 'stefany', 'stephany', 'suellen', 'tati',
  'tayane', 'vanesse', 'veridiane', 'mariana', 'ana', 'maria',
]);

function firstNameToken(fullName: string): string {
  const normalized = fullName
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized.split(' ')[0] ?? '';
}

/** Infere M/F pelo primeiro nome (mesma regra da funcao SQL). */
export function inferGenderFromName(fullName: string | null | undefined): GenderCode {
  const first = firstNameToken(fullName ?? '');
  if (!first) return 'F';
  if (MALE_FIRST_NAMES.has(first)) return 'M';
  if (FEMALE_FIRST_NAMES.has(first)) return 'F';
  if (first.endsWith('a')) return 'F';
  if (
    /(os|on|or|el|eu|er|ei|ey|us|io|ao|o)$/.test(first) &&
    !/(ane|ene|ine|elle|ele|ice|ise|ete|lly|ly)$/.test(first)
  ) {
    return 'M';
  }
  return 'F';
}

export function normalizeGenderCode(value: unknown): GenderCode | null {
  if (value === 'M' || value === 'F') return value;
  if (typeof value === 'string') {
    const upper = value.trim().toUpperCase();
    if (upper === 'M' || upper === 'F') return upper;
  }
  return null;
}

/**
 * Genero resolvido: o explicito (banco) sempre vence; sem explicito,
 * infere pelo nome completo.
 */
export function resolveGender(
  explicitGender: unknown,
  fullName: string | null | undefined,
): GenderCode {
  return normalizeGenderCode(explicitGender) ?? inferGenderFromName(fullName);
}

/** Rotulo profissional por papel genero-aware (mesmos textos do banco). */
export function roleLabelFor(
  role: string | null | undefined,
  gender: GenderCode,
): string | null {
  if (role === 'owner') {
    return gender === 'F' ? 'Proprietaria' : 'Proprietario';
  }
  if (role === 'admin') {
    return gender === 'F' ? 'Administradora' : 'Administrador';
  }
  return null;
}

export function administratorLabel(gender: GenderCode): string {
  return gender === 'F' ? 'Administradora' : 'Administrador';
}

/** Saudacao formal por genero ("Prezada Ana" / "Prezado Weslei"). */
export function greetingFor(
  gender: GenderCode | null | undefined,
  displayName: string,
): string {
  if (gender === 'F') return `Prezada ${displayName}`;
  if (gender === 'M') return `Prezado ${displayName}`;
  return `Prezada(o) ${displayName}`;
}
