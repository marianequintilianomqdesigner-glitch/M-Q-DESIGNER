import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_DISMISS_DEFAULT_MS,
  buildAutoDismissKey,
  resolveAutoDismissMs,
} from './autoDismiss.ts';

describe('autoDismiss helpers', () => {
  it('returns null when there is no active message', () => {
    assert.equal(resolveAutoDismissMs(null), null);
    assert.equal(resolveAutoDismissMs(undefined), null);
    assert.equal(resolveAutoDismissMs(''), null);
    assert.equal(resolveAutoDismissMs('   '), null);
    assert.equal(resolveAutoDismissMs({ type: 'success', text: '   ' }), null);
  });

  it('uses distinct timeouts by tone for feedback banners', () => {
    assert.equal(
      resolveAutoDismissMs({ type: 'success', message: 'Salvo com sucesso.' }),
      AUTO_DISMISS_DEFAULT_MS.success,
    );
    assert.equal(
      resolveAutoDismissMs({ type: 'info', message: 'Código reenviado.' }),
      AUTO_DISMISS_DEFAULT_MS.info,
    );
    assert.equal(
      resolveAutoDismissMs({ type: 'warning', message: 'Possui pendências.' }),
      AUTO_DISMISS_DEFAULT_MS.warning,
    );
    assert.equal(
      resolveAutoDismissMs({ type: 'error', message: 'Falha ao salvar.' }),
      AUTO_DISMISS_DEFAULT_MS.error,
    );
  });

  it('respects explicit overrideMs when valid', () => {
    assert.equal(resolveAutoDismissMs('Pré-cadastro salvo.', 3200), 3200);
    assert.equal(
      resolveAutoDismissMs({ type: 'error', text: 'Erro' }, 7500),
      7500,
    );
  });

  it('builds stable keys so identical content keeps timer and new content resets it', () => {
    const k1 = buildAutoDismissKey({ type: 'success', message: 'Salvo!' });
    const k2 = buildAutoDismissKey({ type: 'success', message: 'Salvo!' });
    const k3 = buildAutoDismissKey({ type: 'error', message: 'Erro!' });
    assert.equal(k1, k2);
    assert.notEqual(k1, k3);
    assert.equal(buildAutoDismissKey(null), '');
  });
});
