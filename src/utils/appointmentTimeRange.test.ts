import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  addMinutesToHHMM,
  DEFAULT_STUDIO_TIMEZONE,
  extractHHMM,
  formatStudioDeadlinePtBr,
  resolveAppointmentTimeRange,
  sanitizePendencyMessageTimeRange,
  toMinutes,
} from './appointmentTimeRange';
import { normalizePendencyRow } from './adminPendencies';
import { parseClientPendenciesFastPayload } from '../services/clientPendenciesService';
import { SMART_CACHE_ARCHIVE_RULE_VERSION } from '../store/smartDataCache';

// ============================================================================
// TESTE A — Utilitário appointmentTimeRange.ts (4 casos obrigatórios + bordas)
// ============================================================================

test('Teste A.1: { start_time: "14:30", end_time: "16:30" } retorna janela exata sem new Date()', () => {
  const result = resolveAppointmentTimeRange({
    start_time: '14:30',
    end_time: '16:30',
  });
  assert.deepEqual(result, {
    startTime: '14:30',
    endTime: '16:30',
    label: 'das 14:30 às 16:30',
  });
});

test('Teste A.2: { start_time: "15:00", end_time: null, duration_minutes: 120 } calcula 17:00', () => {
  const result = resolveAppointmentTimeRange({
    start_time: '15:00',
    end_time: null,
    duration_minutes: 120,
  });
  assert.deepEqual(result, {
    startTime: '15:00',
    endTime: '17:00',
    label: 'das 15:00 às 17:00',
  });
});

test('Teste A.3: caso invertido real { start_time: "15:00", end_time: "10:00", duration_minutes: 90 } corrige automaticamente para 16:30', () => {
  const result = resolveAppointmentTimeRange({
    start_time: '15:00',
    end_time: '10:00',
    duration_minutes: 90,
  });
  assert.deepEqual(result, {
    startTime: '15:00',
    endTime: '16:30',
    label: 'das 15:00 às 16:30',
  });
});

test('Teste A.4: timestamp ISO UTC "2026-12-22T20:30:00Z" em America/Porto_Velho extrai "16:30" (nunca "20:30" nem "12:30")', () => {
  assert.equal(DEFAULT_STUDIO_TIMEZONE, 'America/Porto_Velho');
  assert.equal(
    extractHHMM('2026-12-22T20:30:00Z', 'America/Porto_Velho'),
    '16:30',
  );
  const resolved = resolveAppointmentTimeRange(
    {
      start_time: '14:30:00',
      end_time: null,
      service_end_at: '2026-12-22T20:30:00Z',
    },
    'America/Porto_Velho',
  );
  assert.deepEqual(resolved, {
    startTime: '14:30',
    endTime: '16:30',
    label: 'das 14:30 às 16:30',
  });
  assert.equal(
    formatStudioDeadlinePtBr('2026-12-22T20:30:00Z', 'America/Porto_Velho'),
    '22/12/2026 às 16:30',
  );
});

test('Teste A.5: toMinutes, addMinutesToHHMM e sanitizePendencyMessageTimeRange bloqueiam qualquer regressão invertida', () => {
  assert.equal(toMinutes('14:30'), 870);
  assert.equal(addMinutesToHHMM('15:00', 90), '16:30');
  const range = resolveAppointmentTimeRange({
    start_time: '15:00',
    end_time: '10:00',
    duration_minutes: 90,
  });
  const cleaned = sanitizePendencyMessageTimeRange(
    'Atendimento das 15:00 às 10:00 encerrado sem conclusão.',
    range,
  );
  assert.equal(
    cleaned,
    'Atendimento das 15:00 às 16:30 encerrado sem conclusão.',
  );
  assert.equal(cleaned.includes('10:00'), false);
});

// ============================================================================
// TESTE B — Admin e Cliente (parsers + modais + abas + zero financeiro no Cliente)
// ============================================================================

test('Teste B.1: normalizePendencyRow (Admin) nunca gera fallback "10:00" quando end_time está ausente ou invertido', () => {
  const adminWithNullEnd = normalizePendencyRow({
    id: 'pend-admin-1',
    pendency_type: 'unresolved_past_appointment',
    status: 'open',
    appointment_id: 'apt-1',
    client_name: 'Camila',
    service_name: 'Fibra de Vidro',
    scheduled_date: '2026-12-22',
    start_time: '15:00',
    end_time: null,
    duration_minutes: 120,
    reason: 'Atendimento das 15:00 às 10:00 precisa de conclusão.',
  });
  assert.equal(adminWithNullEnd.startTime, '15:00');
  assert.equal(adminWithNullEnd.endTime, '17:00');
  assert.equal(adminWithNullEnd.timeRangeLabel, 'das 15:00 às 17:00');
  assert.equal(adminWithNullEnd.notes.includes('das 15:00 às 17:00'), true);
  assert.equal(adminWithNullEnd.notes.includes('10:00'), false);

  const adminWithInvertedEnd = normalizePendencyRow({
    id: 'pend-admin-2',
    pendency_type: 'unresolved_past_appointment',
    status: 'open',
    appointment_id: 'apt-2',
    client_name: 'Beatriz',
    service_name: 'Manutenção em Gel',
    scheduled_date: '2026-12-22',
    start_time: '15:00',
    end_time: '10:00',
    duration_minutes: 90,
  });
  assert.equal(adminWithInvertedEnd.startTime, '15:00');
  assert.equal(adminWithInvertedEnd.endTime, '16:30');
  assert.equal(adminWithInvertedEnd.timeRangeLabel, 'das 15:00 às 16:30');
});

test('Teste B.2: parseClientPendenciesFastPayload (Cliente) resolve horários com trava anti-inversão e sanitiza status_message', () => {
  const parsed = parseClientPendenciesFastPayload({
    items: [
      {
        appointment_id: 'client-apt-1',
        service_name: 'Aplicação de Fibra de Vidro Mãos',
        appointment_date: '2026-12-22',
        start_time: '15:00',
        end_time: '10:00',
        duration_minutes: 90,
        deadline_hours: 24,
        deadline_at: '2026-12-23T20:30:00Z',
        is_deadline_expired: false,
        remaining_seconds: 3600,
        allowed_actions: ['reschedule', 'cancel'],
        status_message: 'Seu agendamento das 15:00 as 10:00 foi suspenso.',
      },
    ],
    open_count: 1,
    modal_count: 1,
    deadline_hours: 24,
  });

  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].startTime, '15:00');
  assert.equal(parsed.items[0].endTime, '16:30');
  assert.equal(parsed.items[0].timeRangeLabel, 'das 15:00 às 16:30');
  assert.equal(
    parsed.items[0].statusMessage.includes('das 15:00 às 16:30'),
    true,
  );
  assert.equal(parsed.items[0].statusMessage.includes('10:00'), false);
});

test('Teste B.3: Modais e Abas de Admin e Cliente usam resolveAppointmentTimeRange, preservam "Resolver depois" (24h) e mantêm zero financeiro no Cliente', () => {
  const adminModal = fs.readFileSync(
    path.resolve('src/components/AdminPendenciesModal.tsx'),
    'utf8',
  );
  const adminTab = fs.readFileSync(
    path.resolve('src/components/admin/AdminCashFlowView.tsx'),
    'utf8',
  );
  const clientModal = fs.readFileSync(
    path.resolve('src/components/client/ClientPendencyModal.tsx'),
    'utf8',
  );
  const clientPage = fs.readFileSync(
    path.resolve('src/pages/ClientPendenciesPage.tsx'),
    'utf8',
  );

  for (const [name, src] of [
    ['AdminPendenciesModal.tsx', adminModal],
    ['AdminCashFlowView.tsx', adminTab],
    ['ClientPendencyModal.tsx', clientModal],
    ['ClientPendenciesPage.tsx', clientPage],
  ] as const) {
    assert.ok(
      src.includes('resolveAppointmentTimeRange'),
      `${name} deve usar resolveAppointmentTimeRange`,
    );
  }

  // Preserva "Resolver depois" (24h) em ambos
  assert.ok(adminModal.includes('Resolver depois'));
  assert.ok(clientModal.includes('Resolver depois'));

  // Zero dados financeiros nas telas do Cliente
  const forbiddenClientFinance = [
    'R$',
    'formatPriceBRL',
    'amountPending',
    'amountPaid',
    'totalPrice',
    'paymentMethod',
    'Comprovante',
  ];
  for (const token of forbiddenClientFinance) {
    assert.equal(
      clientModal.includes(token),
      false,
      `ClientPendencyModal não pode conter "${token}"`,
    );
    assert.equal(
      clientPage.includes(token),
      false,
      `ClientPendenciesPage não pode conter "${token}"`,
    );
  }
});

// ============================================================================
// TESTE C — Vercel Hobby <= 12 rotas, cache versionado e ZERO " & " visível
// ============================================================================

test('Teste C: Vercel Hobby <= 12 rotas diretas em /api/*.ts, versão de cache atualizada e zero " & " nos arquivos de pendência', () => {
  const apiDir = path.resolve('api');
  const directApiFiles = fs
    .readdirSync(apiDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'));
  assert.ok(
    directApiFiles.length <= 12,
    `Limite Vercel Hobby excedido: ${directApiFiles.length} rotas`,
  );

  assert.ok(SMART_CACHE_ARCHIVE_RULE_VERSION.includes('20261222'));
  assert.ok(SMART_CACHE_ARCHIVE_RULE_VERSION.includes('pendencies_time_window'));

  for (const filePath of [
    'src/utils/appointmentTimeRange.ts',
    'src/components/AdminPendenciesModal.tsx',
    'src/components/client/ClientPendencyModal.tsx',
    'src/pages/ClientPendenciesPage.tsx',
  ]) {
    const content = fs.readFileSync(path.resolve(filePath), 'utf8');
    assert.equal(
      /['"`][^'"`]*\s&\s[^'"`]*['"`]/.test(content),
      false,
      `${filePath} não deve conter " & " em texto visível`,
    );
  }
});
