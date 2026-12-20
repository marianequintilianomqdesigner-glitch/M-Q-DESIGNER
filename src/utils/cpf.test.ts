import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cleanCpf,
  formatCpf,
  isMaskedCpfValue,
  isValidCpf,
  normalizeEditableCpfInput,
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

test('isValidCpf valida CPFs oficiais com ou sem pontuacao usando modulo 11', () => {
  assert.equal(isValidCpf('52998224725'), true);
  assert.equal(isValidCpf('529.982.247-25'), true);
  assert.equal(isValidCpf('11144477735'), true);
  assert.equal(isValidCpf('111.444.777-35'), true);
  assert.equal(isValidCpf('12345678909'), true);
  assert.equal(isValidCpf('123.456.789-09'), true);
  // Caso de resto < 2 -> DV = 0
  assert.equal(isValidCpf('00000000191'), true);
  assert.equal(isValidCpf('000.000.001-91'), true);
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

test('normalizeEditableCpfInput nunca corrompe input com mascara de privacidade', () => {
  assert.equal(isMaskedCpfValue('***.982.247-**'), true);
  assert.equal(normalizeEditableCpfInput('***.982.247-**'), '');
  assert.equal(normalizeEditableCpfInput('52998224725'), '529.982.247-25');
  assert.equal(normalizeEditableCpfInput('529.982.247-25'), '529.982.247-25');
  assert.equal(normalizeEditableCpfInput(''), '');
  assert.equal(normalizeEditableCpfInput(null), '');
});
