import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReceiptFilename,
  buildReceiptShareCaption,
  maskCpfForReceipt,
  normalizeIssueReceiptPayload,
  resolveReceiptStatusBadge,
} from './receiptFormatting';

test('resolveReceiptStatusBadge diferencia PAGO, SINAL RECEBIDO e ESTORNADO', () => {
  assert.deepEqual(resolveReceiptStatusBadge('paid', 'full', 0), {
    label: 'PAGO',
    tone: 'paid',
  });
  assert.deepEqual(resolveReceiptStatusBadge('partial', 'deposit', 120), {
    label: 'SINAL RECEBIDO',
    tone: 'deposit',
  });
  assert.deepEqual(resolveReceiptStatusBadge('refunded', 'full', 0), {
    label: 'ESTORNADO',
    tone: 'refunded',
  });
});

test('maskCpfForReceipt mascara CPF mantendo apenas os dois últimos dígitos', () => {
  assert.equal(maskCpfForReceipt('123.456.789-01'), '***.***.***-01');
  assert.equal(maskCpfForReceipt('***.***.***-99'), '***.***.***-99');
  assert.equal(maskCpfForReceipt(''), '');
});

test('buildReceiptFilename gera nome seguro Recibo_{codigo}.png', () => {
  assert.equal(buildReceiptFilename('MQ-2026-000042'), 'Recibo_MQ-2026-000042.png');
  assert.equal(buildReceiptFilename('MQ/2026 #9'), 'Recibo_MQ_2026_9.png');
});

test('normalizeIssueReceiptPayload interpreta snapshot completo da RPC issue_payment_receipt', () => {
  const data = normalizeIssueReceiptPayload(
    {
      ok: true,
      code: 'issued',
      receipt_id: 'rcpt-1',
      receipt_number: 42,
      receipt_code: 'MQ-2026-000042',
      payment_id: 'pay-1',
      appointment_id: 'apt-1',
      client_id: 'cli-1',
      issued_at: '2026-12-09T14:30:00.000Z',
      snapshot: {
        studio_name: 'Mariane Quintiliano — Nail Designer',
        studio_whatsapp: '(69) 99999-0000',
        client_name: 'Camila Ferreira',
        client_cpf_masked: '***.***.***-45',
        client_phone: '(69) 99111-2222',
        contact_channel: 'whatsapp',
        service_name: 'Alongamento em Gel Moldado',
        appointment_date: '2026-12-15',
        appointment_time: '10:00:00',
        payment_method: 'pix',
        payment_type: 'deposit',
        payment_status: 'partial',
        amount_paid: 60,
        amount_pending: 120,
        total_service_value: 180,
        notes: 'Sinal de 30%',
        paid_at: '2026-12-09T14:29:00.000Z',
      },
    },
    { paymentId: 'pay-1' },
  );

  assert.equal(data.receiptCode, 'MQ-2026-000042');
  assert.equal(data.clientName, 'Camila Ferreira');
  assert.equal(data.clientCpfMasked, '***.***.***-45');
  assert.equal(data.appointmentTime, '10:00');
  assert.equal(data.amountPaid, 60);
  assert.equal(data.amountPending, 120);
  assert.equal(data.totalServiceValue, 180);

  const caption = buildReceiptShareCaption(data);
  assert.equal(caption.includes('MQ-2026-000042'), true);
  assert.equal(caption.includes('SINAL RECEBIDO'), true);
  assert.equal(caption.includes('60,00'), true);
  assert.equal(caption.includes('120,00'), true);
  assert.equal(caption.includes('&'), false);
});
