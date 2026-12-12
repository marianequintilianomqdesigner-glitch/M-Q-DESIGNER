import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encodeClientPasswordForSupabase,
  formatCpf,
  formatPhone,
  isValidCpf,
  isValidEmail,
  isValidPhone,
  maskCpfDisplay,
  maskPhoneDisplay,
  needsSupabasePasswordEnvelope,
  validateClientPassword,
  validatePasswordStrength,
} from './validators.ts';

test('isValidCpf aceita CPFs matematicamente válidos', () => {
  assert.equal(isValidCpf('52998224725'), true);
  assert.equal(isValidCpf('529.982.247-25'), true);
  assert.equal(isValidCpf('11144477735'), true);
});

test('isValidCpf rejeita dígitos verificadores inválidos e sequências repetidas', () => {
  assert.equal(isValidCpf('111.111.111-11'), false);
  assert.equal(isValidCpf('000.000.000-00'), false);
  assert.equal(isValidCpf('529.982.247-26'), false);
  assert.equal(isValidCpf('123.456.789-00'), false);
  assert.equal(isValidCpf('12345'), false);
});

test('formatCpf e maskCpfDisplay formatam e mascaram corretamente', () => {
  assert.equal(formatCpf('52998224725'), '529.982.247-25');
  assert.equal(maskCpfDisplay('529.982.247-25'), '***.982.247-**');
});

test('formatPhone e isValidPhone cobrem telefones nacionais e internacionais', () => {
  assert.equal(formatPhone('69999998888'), '(69) 99999-8888');
  assert.equal(formatPhone('+5569999998888'), '+55 (69) 99999-8888');
  assert.equal(isValidPhone('(69) 99999-8888'), true);
  assert.equal(isValidPhone('+1 415 555 2671'), true);
  assert.equal(isValidPhone('12345'), false);
  assert.equal(maskPhoneDisplay('(69) 99999-8888'), '(**) *****-8888');
});

test('isValidEmail e validatePasswordStrength (admin) validam credenciais corretamente', () => {
  assert.equal(isValidEmail('cliente@estudio.com.br'), true);
  assert.equal(isValidEmail('invalido@'), false);
  assert.equal(validatePasswordStrength('Segura2026').valid, true);
  assert.equal(validatePasswordStrength('curta1').valid, false);
  assert.equal(validatePasswordStrength('apenasletras').valid, false);
});

test('validateClientPassword aceita 4+ caracteres com só números, só letras ou misto', () => {
  assert.equal(validateClientPassword('1234').valid, true);
  assert.equal(validateClientPassword('0000').valid, true);
  assert.equal(validateClientPassword('mari').valid, true);
  assert.equal(validateClientPassword('MARI').valid, true);
  assert.equal(validateClientPassword('ab12').valid, true);
  assert.equal(validateClientPassword('12345678').valid, true);
  assert.equal(validateClientPassword('apenasletras').valid, true);
  assert.equal(validateClientPassword('Segura2026').valid, true);
  assert.equal(validateClientPassword('!@12').valid, true);

  assert.equal(validateClientPassword('').valid, false);
  assert.equal(validateClientPassword('123').valid, false);
  assert.equal(validateClientPassword('abc').valid, false);
  assert.equal(validateClientPassword('    ').valid, false);
  assert.equal(validateClientPassword('  a ').valid, false);
  assert.equal(validateClientPassword('a'.repeat(73)).valid, false);
});

test('encodeClientPasswordForSupabase garante compatibilidade com Supabase Auth sem quebrar senhas existentes', () => {
  // Senhas curtas, só números ou só letras recebem envelope compatível (>= 10 chars, maiúscula, minúscula, dígito, símbolo)
  for (const simplePwd of ['1234', 'mari', 'ab12', '123456', 'apenasletras']) {
    assert.equal(needsSupabasePasswordEnvelope(simplePwd), true);
    const encoded = encodeClientPasswordForSupabase(simplePwd);
    assert.ok(encoded.length >= 10);
    assert.match(encoded, /[A-Z]/);
    assert.match(encoded, /[a-z]/);
    assert.match(encoded, /\d/);
    assert.match(encoded, /[^A-Za-z0-9]/);
    assert.equal(encodeClientPasswordForSupabase(simplePwd), encoded);
  }

  // Injetividade: senhas distintas nunca colidem
  assert.notEqual(
    encodeClientPasswordForSupabase('1234'),
    encodeClientPasswordForSupabase('1235'),
  );
  assert.notEqual(
    encodeClientPasswordForSupabase('mari'),
    encodeClientPasswordForSupabase('MARI'),
  );

  // Retrocompatibilidade 100%: senhas fortes pré-existentes ficam intactas
  assert.equal(needsSupabasePasswordEnvelope('Segura2026'), false);
  assert.equal(encodeClientPasswordForSupabase('Segura2026'), 'Segura2026');
  assert.equal(needsSupabasePasswordEnvelope('teste123'), false);
  assert.equal(encodeClientPasswordForSupabase('teste123'), 'teste123');
});

