import assert from 'node:assert/strict';
import test from 'node:test';
import {
  normalizeSupabasePayload,
  translateSupabaseError,
} from './safeSupabaseCall';

test('normalizeSupabasePayload converte strings vazias em null recursivamente mantendo tipos válidos', () => {
  const raw = {
    p_first_name: '  Larissa  ',
    p_contact_channel: 'instagram',
    p_phone: '',
    p_notes: '   ',
    p_due_date: '',
    p_amount: 150,
    p_paid: false,
    nested: {
      optional: '',
      filled: ' Pix ',
      ignored: undefined,
    },
  };

  const clean = normalizeSupabasePayload(raw);
  assert.equal(clean.p_first_name, 'Larissa');
  assert.equal(clean.p_contact_channel, 'instagram');
  assert.equal(clean.p_phone, null);
  assert.equal(clean.p_notes, null);
  assert.equal(clean.p_due_date, null);
  assert.equal(clean.p_amount, 150);
  assert.equal(clean.p_paid, false);
  assert.equal(clean.nested.optional, null);
  assert.equal(clean.nested.filled, 'Pix');
  assert.equal('ignored' in clean.nested, false);
});

test('translateSupabaseError traduz códigos PostgreSQL e RLS para português claro', () => {
  assert.match(
    translateSupabaseError({ code: '42501', message: 'new row violates row-level security policy' }),
    /permissão administrativa/i,
  );
  assert.match(
    translateSupabaseError({ code: '23505', message: 'duplicate key value violates unique constraint phone' }),
    /telefone\/whatsapp/i,
  );
  assert.match(
    translateSupabaseError({ code: '23514', message: 'check constraint pre_registered_clients_channel_phone_check' }),
    /telefone inválido/i,
  );
  assert.match(
    translateSupabaseError({ message: 'JWT expired' }),
    /sessão administrativa expirou/i,
  );
});
