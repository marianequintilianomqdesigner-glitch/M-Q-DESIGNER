import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanCpf,
  formatCpf,
  isValidCpf,
  maskCpfDisplay,
  sanitizeEditableCpfInput,
} from './cpf';

test('cleanCpf strips masks and non-digits and caps at 11 digits', () => {
  assert.equal(cleanCpf('529.982.247-25'), '52998224725');
  assert.equal(cleanCpf('52998224725'), '52998224725');
  assert.equal(cleanCpf('529.982.247-25999'), '52998224725');
  assert.equal(cleanCpf(null), '');
  assert.equal(cleanCpf(undefined), '');
});

test('formatCpf formats partial and complete CPFs progressively', () => {
  assert.equal(formatCpf('529'), '529');
  assert.equal(formatCpf('529982'), '529.982');
  assert.equal(formatCpf('529982247'), '529.982.247');
  assert.equal(formatCpf('52998224725'), '529.982.247-25');
  assert.equal(formatCpf('529.982.247-25'), '529.982.247-25');
});

test('isValidCpf validates official Receita Federal check digits (masked and unmasked)', () => {
  // CPFs reais matematicamente válidos (incluindo DVs com resto < 2 -> 0)
  assert.equal(isValidCpf('52998224725'), true);
  assert.equal(isValidCpf('529.982.247-25'), true);
  assert.equal(isValidCpf('11144477735'), true);
  assert.equal(isValidCpf('111.444.777-35'), true);
  assert.equal(isValidCpf('00000000191'), true);
  assert.equal(isValidCpf('000.000.001-91'), true);
  assert.equal(isValidCpf('39053344705'), true);
  assert.equal(isValidCpf('390.533.447-05'), true);

  // CPFs inválidos
  assert.equal(isValidCpf(''), false);
  assert.equal(isValidCpf('00000000000'), false);
  assert.equal(isValidCpf('111.111.111-11'), false);
  assert.equal(isValidCpf('999.999.999-99'), false);
  assert.equal(isValidCpf('529.982.247-26'), false);
  assert.equal(isValidCpf('529.982.247-15'), false);
  assert.equal(isValidCpf('1234567890'), false);
  assert.equal(isValidCpf('529982247251'), false);
  assert.equal(isValidCpf('PENDENTE-12345678901'), false);
  assert.equal(isValidCpf('***.982.247-**'), false);
});

test('sanitizeEditableCpfInput rejects placeholders and masked strings while keeping valid CPFs', () => {
  assert.equal(sanitizeEditableCpfInput('52998224725'), '529.982.247-25');
  assert.equal(sanitizeEditableCpfInput('529.982.247-25'), '529.982.247-25');
  assert.equal(sanitizeEditableCpfInput('***.982.247-**'), '');
  assert.equal(sanitizeEditableCpfInput('PENDENTE-12345678'), '');
  assert.equal(sanitizeEditableCpfInput('BAN-52998224725'), '');
  assert.equal(sanitizeEditableCpfInput('111.111.111-11'), '');
  assert.equal(sanitizeEditableCpfInput(''), '');
  assert.equal(sanitizeEditableCpfInput(null), '');
});

test('maskCpfDisplay masks valid 11-digit CPFs safely', () => {
  assert.equal(maskCpfDisplay('52998224725'), '***.982.247-**');
  assert.equal(maskCpfDisplay('123'), '***.***.***-**');
});
