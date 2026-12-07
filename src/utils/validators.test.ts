import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatCpf,
  formatPhone,
  isValidCpf,
  isValidEmail,
  isValidPhone,
  maskCpfDisplay,
  maskPhoneDisplay,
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

test('isValidEmail e validatePasswordStrength validam credenciais corretamente', () => {
  assert.equal(isValidEmail('cliente@estudio.com.br'), true);
  assert.equal(isValidEmail('invalido@'), false);
  assert.equal(validatePasswordStrength('Segura2026').valid, true);
  assert.equal(validatePasswordStrength('curta1').valid, false);
  assert.equal(validatePasswordStrength('apenasletras').valid, false);
});
