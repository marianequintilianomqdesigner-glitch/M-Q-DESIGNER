import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getAccountInitials,
  resolveAccountDisplayName,
} from './accountDisplay.ts';

test('resolveAccountDisplayName never returns an email as the main title for owner, admin, or client', () => {
  assert.equal(
    resolveAccountDisplayName(
      'marianequintilianomqdesigner@gmail.com',
      'marianequintilianomqdesigner@gmail.com',
      'owner',
    ),
    'Mariane Quintiliano',
  );

  assert.equal(
    resolveAccountDisplayName('', 'marianequintilianomqdesigner@gmail.com', 'owner'),
    'Mariane Quintiliano',
  );

  assert.equal(
    resolveAccountDisplayName('Mariane Quintiliano', 'mariane@studio.com', 'owner'),
    'Mariane Quintiliano',
  );

  assert.equal(
    resolveAccountDisplayName('camila.ferreira@email.com', 'camila.ferreira@email.com', 'client'),
    'Camila Ferreira',
  );

  assert.equal(
    resolveAccountDisplayName('superlongsinglewordemailhandle@gmail.com', 'superlongsinglewordemailhandle@gmail.com', 'client'),
    'Cliente',
  );

  assert.equal(
    resolveAccountDisplayName('', 'superlongsinglewordemailhandle@gmail.com', 'admin'),
    'Administradora',
  );
});

test('getAccountInitials builds clean 2-letter gold initials', () => {
  assert.equal(getAccountInitials('Mariane Quintiliano'), 'MQ');
  assert.equal(getAccountInitials('Ana Paula Costa'), 'AC');
  assert.equal(getAccountInitials('Beatriz'), 'BE');
  assert.equal(getAccountInitials(''), 'MQ');
});
