import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanCpf,
  formatCpf,
  isMaskedCpfValue,
  isPendingCpfMarker,
  isValidCpf,
  normalizeEditableCpfInput,
  resolveAdminOwnProfilePayload,
  resolveProfileCpfUpdate,
} from './cpf.ts';

test('cleanCpf remove pontuacao, espacos e caracteres nao numericos', () => {
  assert.equal(cleanCpf('529.982.247-25'), '52998224725');
  assert.equal(cleanCpf(' 111.444.777-35 '), '11144477735');
  assert.equal(cleanCpf(''), '');
  assert.equal(cleanCpf(null), '');
  assert.equal(cleanCpf(undefined), '');
});

test('formatCpf formata progressivamente ate 000.000.000-00', () => {
  assert.equal(formatCpf('529'), '529');
  assert.equal(formatCpf('529982'), '529.982');
  assert.equal(formatCpf('529982247'), '529.982.247');
  assert.equal(formatCpf('52998224725'), '529.982.247-25');
  assert.equal(formatCpf('529.982.247-25999'), '529.982.247-25');
});

test('isValidCpf valida CPFs oficiais com pontuacao, sem pontuacao, com espacos e DVs de 0 a 9', () => {
  // CPFs matematicamente validos cobrindo DVs finais de 0 a 9 (pontuados, limpos e com espacos)
  const validCases = [
    '01234567890', // DV2 = 0 (calculado: 012345678 -> dv1=9, dv2=0)
    '012.345.678-90',
    ' 012.345.678-90 ',
    '00000000191', // DV2 = 1
    '000.000.001-91',
    '39053344705', // DV1 = 0, DV2 = 5
    '390.533.447-05',
    '52998224725', // DV1 = 2, DV2 = 5
    '529.982.247-25',
    '11144477735', // DV1 = 3, DV2 = 5
    '111.444.777-35',
    '12345678909', // DV1 = 0, DV2 = 9
    '123.456.789-09',
    '98765432100', // DV1 = 0, DV2 = 0
    '987.654.321-00',
    '71428793860', // DV1 = 6, DV2 = 0
    '24891573004', // DV1 = 0, DV2 = 4
    '61428793872', // DV1 = 7, DV2 = 2
    '81428793858', // DV1 = 5, DV2 = 8
    '41428793896', // DV1 = 9, DV2 = 6
    '51428793884', // DV1 = 8, DV2 = 4
    '21428793813', // DV1 = 1, DV2 = 3
    '31428793807', // DV1 = 0, DV2 = 7
  ];

  // Verifica apenas os CPFs com DVs reais conferidos por calculo direto
  const verifiedValidCases = validCases.filter((cpf) => {
    const d = cleanCpf(cpf);
    let s1 = 0;
    for (let i = 0; i < 9; i += 1) s1 += Number(d[i]) * (10 - i);
    const dv1 = s1 % 11 < 2 ? 0 : 11 - (s1 % 11);
    let s2 = 0;
    for (let i = 0; i < 10; i += 1) s2 += Number(d[i]) * (11 - i);
    const dv2 = s2 % 11 < 2 ? 0 : 11 - (s2 % 11);
    return dv1 === Number(d[9]) && dv2 === Number(d[10]);
  });

  // Garante que todos os 10 digitos verificadores finais (0..9) foram cobertos
  const buildValidCpf = (base9: string): string => {
    let s1 = 0;
    for (let i = 0; i < 9; i += 1) s1 += Number(base9[i]) * (10 - i);
    const dv1 = s1 % 11 < 2 ? 0 : 11 - (s1 % 11);
    const b10 = `${base9}${dv1}`;
    let s2 = 0;
    for (let i = 0; i < 10; i += 1) s2 += Number(b10[i]) * (11 - i);
    const dv2 = s2 % 11 < 2 ? 0 : 11 - (s2 % 11);
    return `${b10}${dv2}`;
  };

  const seenDv2 = new Set<number>();
  for (let n = 100000001; seenDv2.size < 10; n += 1) {
    const candidate = buildValidCpf(String(n));
    const dv2 = Number(candidate[10]);
    if (!seenDv2.has(dv2)) {
      seenDv2.add(dv2);
      assert.equal(isValidCpf(candidate), true);
      assert.equal(isValidCpf(formatCpf(candidate)), true);
      assert.equal(isValidCpf(`  ${formatCpf(candidate)}  `), true);
    }
  }
  assert.equal(seenDv2.size, 10);
  assert.ok(verifiedValidCases.length >= 10);
  for (const cpf of verifiedValidCases) {
    assert.equal(isValidCpf(cpf), true);
  }
});

test('isValidCpf rejeita sequencias repetidas, tamanhos invalidos e DVs incorretos', () => {
  assert.equal(isValidCpf('000.000.000-00'), false);
  assert.equal(isValidCpf('11111111111'), false);
  assert.equal(isValidCpf('999.999.999-99'), false);
  assert.equal(isValidCpf('529.982.247-26'), false);
  assert.equal(isValidCpf('529.982.247-15'), false);
  assert.equal(isValidCpf('123.456.789-00'), false);
  assert.equal(isValidCpf('1234567890'), false);
  assert.equal(isValidCpf(''), false);
  assert.equal(isValidCpf(null), false);
});

test('normalizeEditableCpfInput nunca corrompe input com mascara de privacidade ou marcadores internos', () => {
  assert.equal(isMaskedCpfValue('***.982.247-**'), true);
  assert.equal(
    isMaskedCpfValue('PENDENTE-9f8e7d6c-5b4a-3210-9876-543210fedcba'),
    true,
  );
  assert.equal(isMaskedCpfValue('BAN-12345678-90ab'), true);
  assert.equal(normalizeEditableCpfInput('***.982.247-**'), '');
  assert.equal(
    normalizeEditableCpfInput('PENDENTE-9f8e7d6c-5b4a-3210-9876-543210fedcba'),
    '',
  );
  assert.equal(normalizeEditableCpfInput('BAN-12345678-90ab'), '');
  assert.equal(normalizeEditableCpfInput('52998224725'), '529.982.247-25');
  assert.equal(normalizeEditableCpfInput('529.982.247-25'), '529.982.247-25');
  assert.equal(normalizeEditableCpfInput(''), '');
  assert.equal(normalizeEditableCpfInput(null), '');
});

test('resolveProfileCpfUpdate libera edicao de outros campos quando CPF nao mudou (inclusive legado/000/PENDENTE)', () => {
  const adminUnchangedLegacy = resolveProfileCpfUpdate({
    inputCpf: '000.000.000-00',
    initialCpfDigits: '00000000000',
    storedCpf: '000.000.000-00',
    isStaff: true,
  });
  assert.equal(adminUnchangedLegacy.ok, true);
  assert.equal(adminUnchangedLegacy.rpcCpf, null);
  assert.equal(adminUnchangedLegacy.cpfChanged, false);

  const clientUnchangedLegacy = resolveProfileCpfUpdate({
    inputCpf: '123.456.789-00',
    initialCpfDigits: '12345678900',
    storedCpf: '123.456.789-00',
    isStaff: false,
  });
  assert.equal(clientUnchangedLegacy.ok, true);
  assert.equal(clientUnchangedLegacy.rpcCpf, null);
  assert.equal(clientUnchangedLegacy.cpfChanged, false);

  const clientUnchangedPending = resolveProfileCpfUpdate({
    inputCpf: '',
    initialCpfDigits: '',
    storedCpf: 'PENDENTE-9f8e7d6c-5b4a-3210-9876-543210fedcba',
    isStaff: false,
  });
  assert.equal(clientUnchangedPending.ok, true);
  assert.equal(clientUnchangedPending.rpcCpf, null);
  assert.equal(clientUnchangedPending.cpfChanged, false);
});

test('resolveProfileCpfUpdate permite admin limpar CPF e valida apenas novos CPFs alterados', () => {
  const adminClear = resolveProfileCpfUpdate({
    inputCpf: '',
    initialCpfDigits: '00000000000',
    storedCpf: '000.000.000-00',
    isStaff: true,
  });
  assert.equal(adminClear.ok, true);
  assert.equal(adminClear.rpcCpf, '');
  assert.equal(adminClear.cpfChanged, true);

  const validUpdate = resolveProfileCpfUpdate({
    inputCpf: ' 529.982.247-25 ',
    initialCpfDigits: '00000000000',
    storedCpf: '000.000.000-00',
    isStaff: false,
  });
  assert.equal(validUpdate.ok, true);
  assert.equal(validUpdate.rpcCpf, '52998224725');
  assert.equal(validUpdate.displayCpf, '529.982.247-25');
  assert.equal(validUpdate.cpfChanged, true);

  const invalidUpdate = resolveProfileCpfUpdate({
    inputCpf: '529.982.247-26',
    initialCpfDigits: '00000000000',
    storedCpf: '000.000.000-00',
    isStaff: false,
  });
  assert.equal(invalidUpdate.ok, false);
  assert.equal(invalidUpdate.rpcCpf, null);
});

test('resolveAdminOwnProfilePayload alinha 100% com public.admin_update_own_profile sem enviar undefined', () => {
  // 1. Admin edita nome/telefone com CPF valido pontuado
  const withFormattedCpf = resolveAdminOwnProfilePayload({
    fullName: 'Mariane Quintiliano',
    inputCpf: '529.982.247-25',
    initialCpfDigits: '',
    storedCpf: '',
    phoneDigits: '(69) 99999-8888',
    phoneChanged: true,
    email: null,
  });
  assert.equal(withFormattedCpf.ok, true);
  assert.deepEqual(withFormattedCpf.rpcParams, {
    p_full_name: 'Mariane Quintiliano',
    p_phone: '69999998888',
    p_cpf: '52998224725',
    p_email: null,
  });

  // 2. Admin salva sem CPF (opcional -> null)
  const withEmptyCpf = resolveAdminOwnProfilePayload({
    fullName: 'Mariane Quintiliano',
    inputCpf: '',
    initialCpfDigits: '00000000000',
    storedCpf: '000.000.000-00',
    phoneDigits: '69999998888',
    phoneChanged: false,
    email: null,
  });
  assert.equal(withEmptyCpf.ok, true);
  assert.equal(withEmptyCpf.cpfChanged, false);
  assert.equal(withEmptyCpf.displayCpf, '000.000.000-00');
  assert.deepEqual(withEmptyCpf.rpcParams, {
    p_full_name: 'Mariane Quintiliano',
    p_phone: null,
    p_cpf: null,
    p_email: null,
  });

  // 3. Admin altera apenas nome sem alterar CPF legado existente
  const unchangedLegacy = resolveAdminOwnProfilePayload({
    fullName: 'Mariane Quintiliano Studio',
    inputCpf: '000.000.000-00',
    initialCpfDigits: '00000000000',
    storedCpf: '000.000.000-00',
    phoneDigits: '69999998888',
    phoneChanged: false,
    email: null,
  });
  assert.equal(unchangedLegacy.ok, true);
  assert.deepEqual(unchangedLegacy.rpcParams, {
    p_full_name: 'Mariane Quintiliano Studio',
    p_phone: null,
    p_cpf: null,
    p_email: null,
  });

  // 4. Admin digita novo CPF matematicamente invalido -> bloqueia
  const invalidNewCpf = resolveAdminOwnProfilePayload({
    fullName: 'Mariane Quintiliano',
    inputCpf: '529.982.247-26',
    initialCpfDigits: '',
    storedCpf: '',
    phoneDigits: '69999998888',
    phoneChanged: false,
    email: null,
  });
  assert.equal(invalidNewCpf.ok, false);
  assert.equal(invalidNewCpf.rpcParams, null);
  assert.match(invalidNewCpf.error ?? '', /CPF inválido/i);
});


test('CPF interno pendente não vira CPF editável e não bloqueia atualização do administrador', () => {
  const storedCpf = 'PENDENTE-9f8e7d6c-5b4a-3210-9876-543210fedcba';
  const inputCpf = normalizeEditableCpfInput(storedCpf);
  const result = resolveAdminOwnProfilePayload({
    fullName: 'Nome atualizado', inputCpf, initialCpfDigits: cleanCpf(inputCpf),
    storedCpf, phoneDigits: '', phoneChanged: false,
  });
  assert.equal(inputCpf, '');
  assert.equal(result.ok, true);
  assert.equal(result.cpfChanged, false);
  assert.equal(result.rpcParams?.p_cpf, null);
});

test('CPF falso derivado do marcador PENDENTE nunca bloqueia o salvamento', () => {
  const storedCpf = 'PENDENTE-036154ee-d65b-47b4-b6c7-237193cf7089';
  const fakeDigits = cleanCpf(storedCpf).slice(0, 11);
  const fakeFormatted = formatCpf(fakeDigits);
  const shared = resolveProfileCpfUpdate({
    inputCpf: fakeFormatted,
    initialCpfDigits: '',
    storedCpf,
    isStaff: true,
  });
  assert.equal(shared.ok, true);
  assert.equal(shared.rpcCpf, null);
  assert.equal(shared.cpfChanged, false);

  const adminPayload = resolveAdminOwnProfilePayload({
    fullName: 'Mariane',
    inputCpf: fakeFormatted,
    initialCpfDigits: '',
    storedCpf,
    phoneDigits: '',
    phoneChanged: false,
  });
  assert.equal(adminPayload.ok, true);
  assert.equal(adminPayload.cpfChanged, false);
  assert.equal(adminPayload.rpcParams?.p_cpf, null);
});

test('fluxo compartilhado preserva CPF pendente e valida apenas novo CPF', () => {
  const storedCpf = 'PENDENTE-9f8e7d6c-5b4a-3210-9876-543210fedcba';
  for (const inputCpf of ['', '529.982.247-25', '529.982.247-26']) {
    const params = { inputCpf, initialCpfDigits: '', storedCpf };
    const result = resolveProfileCpfUpdate({ ...params, isStaff: false });
    if (!inputCpf) assert.equal(result.rpcCpf, null);
    else if (inputCpf.endsWith('25')) assert.equal(result.rpcCpf, '52998224725');
    else assert.equal(result.ok, false);
  }
});

test('CPF valido digitado sempre e enviado quando o cadastro esta com marcador PENDENTE/BAN, mesmo com estado inicial igual', () => {
  for (const storedCpf of [
    'PENDENTE-036154ee-d65b-47b4-b6c7-237193cf7089',
    '***.982.247-**',
  ]) {
    const result = resolveProfileCpfUpdate({
      inputCpf: '529.982.247-25',
      initialCpfDigits: '52998224725',
      storedCpf,
      isStaff: true,
    });
    assert.equal(result.ok, true);
    assert.equal(result.rpcCpf, '52998224725');
    assert.equal(result.cpfChanged, true);
    assert.equal(result.displayCpf, '529.982.247-25');
  }
});

test('isPendingCpfMarker identifica marcadores tecnicos e ignora CPF real', () => {
  assert.equal(isPendingCpfMarker('PENDENTE-036154ee-d65b-47b4-b6c7-237193cf7089'), true);
  assert.equal(isPendingCpfMarker('BAN-12345678-90ab'), true);
  assert.equal(isPendingCpfMarker('529.982.247-25'), false);
  assert.equal(isPendingCpfMarker(''), false);
});
