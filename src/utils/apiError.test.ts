import assert from 'node:assert/strict';
import test from 'node:test';
import { extractApiErrorMessage } from './apiError';

test('extractApiErrorMessage unwraps Vercel nested error object without [object Object]', () => {
  const msg = extractApiErrorMessage(
    {
      error: {
        code: 'FUNCTION_INVOCATION_FAILED',
        message: 'A server error has occurred',
      },
    },
    'Falha ao carregar.',
  );
  assert.equal(msg, 'A server error has occurred');
  assert.notEqual(msg, '[object Object]');
});

test('extractApiErrorMessage handles plain string, error object without message, and Error instances', () => {
  assert.equal(
    extractApiErrorMessage({ error: 'Sessão expirada.' }, 'Fallback'),
    'Sessão expirada.',
  );
  assert.equal(
    extractApiErrorMessage({ error: { code: '500' } }, 'Erro ao consultar dados'),
    'Erro ao consultar dados (500)',
  );
  assert.equal(
    extractApiErrorMessage(new Error('[object Object]'), 'Erro padrão'),
    'Erro padrão',
  );
  assert.equal(
    extractApiErrorMessage({ error: {} }, 'Erro padrão'),
    'Erro padrão',
  );
});
