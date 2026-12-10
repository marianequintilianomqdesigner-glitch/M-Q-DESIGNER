import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePayload, translateSupabaseError } from './safeSupabaseCall';

test('normalizePayload converts optional empty strings to null and preserves required fields trimmed', () => {
  const result = normalizePayload({
    first_name: '  Fernanda  ',
    due_date: '   ',
    notes: '',
    cancellation_reason: '',
    description: '  ',
    nested: {
      p_due_date: '',
      p_notes: '  Observação válida ',
    },
  });

  assert.equal(result.first_name, 'Fernanda');
  assert.equal(result.due_date, null);
  assert.equal(result.notes, null);
  assert.equal(result.cancellation_reason, null);
  assert.equal(result.description, null);
  assert.equal(result.nested.p_due_date, null);
  assert.equal(result.nested.p_notes, 'Observação válida');
});

test('normalizePayload forces phone/p_phone null on instagram channel and digits-only on whatsapp', () => {
  const igPayload = normalizePayload({
    p_first_name: 'Larissa',
    p_contact_channel: 'instagram',
    p_phone: '(69) 99876-5432',
    phone: '69998765432',
  });
  assert.equal(igPayload.p_phone, null);
  assert.equal(igPayload.phone, null);

  const waPayload = normalizePayload({
    p_first_name: 'Camila',
    p_contact_channel: 'whatsapp',
    p_phone: '(69) 99111-2222',
  });
  assert.equal(waPayload.p_phone, '69991112222');

  const emptyWaPayload = normalizePayload({
    contact_channel: 'whatsapp',
    phone: '---',
  });
  assert.equal(emptyWaPayload.phone, null);
});

test('translateSupabaseError translates PostgreSQL/PostgREST/RLS errors to clear pt-BR', () => {
  assert.match(
    translateSupabaseError({ code: 'PGRST301', message: 'JWT expired' }),
    /sessão expirou/i,
  );
  assert.match(
    translateSupabaseError({ code: '42501', message: 'violates row-level security policy' }),
    /Sem permissão/i,
  );
  assert.match(
    translateSupabaseError({ code: '23505', message: 'duplicate key value violates phone_key' }),
    /telefone/i,
  );
  assert.match(
    translateSupabaseError({
      code: '23514',
      message: 'violates check constraint pre_registered_clients_channel_phone_chk',
    }),
    /WhatsApp válido/i,
  );
  assert.match(
    translateSupabaseError({ code: '23503', message: 'violates foreign key constraint' }),
    /Registro vinculado não encontrado/i,
  );
  assert.match(
    translateSupabaseError({ code: '22P02', message: 'invalid input syntax for type date' }),
    /Formato de data, horário ou valor inválido/i,
  );
  assert.match(
    translateSupabaseError(new Error('Failed to fetch')),
    /Sem conexão com o servidor/i,
  );
});
