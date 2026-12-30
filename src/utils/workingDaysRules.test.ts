import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_WORKING_DAYS_CONFIG,
  type WorkingDaysConfigData,
} from './workingDays';
import {
  buildWeekendOnlyWorkingDaysDraft,
  evaluateWorkingDate,
  filterSlotsByWorkingDayAndBlocks,
  findNextOpenWorkingDate,
  formatOpenDaysFullList,
  formatPublicOperatingHoursSummary,
  formatWorkingDaysCompactSummary,
  getClosedDaysInRange,
} from './workingDaysRules';
import type { AvailableTimeSlot, BlockedTimeRecord } from './scheduling';

const rootDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '../..',
);

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

test('workingDaysRules: seg a sex bloqueados quando apenas sabado e domingo estao abertos', () => {
  const closedWeekdays = [
    '2026-12-28', // Segunda
    '2026-12-29', // Terca
    '2026-12-30', // Quarta
    '2026-12-31', // Quinta
    '2027-01-01', // Sexta
  ];

  for (const ymd of closedWeekdays) {
    const evalRes = evaluateWorkingDate(DEFAULT_WORKING_DAYS_CONFIG, ymd);
    assert.equal(evalRes.isClosed, true, `Esperava ${ymd} fechado`);
    assert.equal(
      evalRes.warningMessage,
      'Estúdio fechado neste dia da semana. Dias de atendimento: Sábado e Domingo.',
    );
    assert.equal(evalRes.warningMessage?.includes('&'), false);
  }

  // Sabado e Domingo abertos
  assert.equal(
    evaluateWorkingDate(DEFAULT_WORKING_DAYS_CONFIG, '2027-01-02').isClosed,
    false,
  );
  assert.equal(
    evaluateWorkingDate(DEFAULT_WORKING_DAYS_CONFIG, '2026-12-27').isClosed,
    false,
  );
});

test('workingDaysRules: findNextOpenWorkingDate sugere automaticamente o proximo dia aberto', () => {
  // Terca-feira 2026-12-29 -> proximo aberto e Sabado 2027-01-02
  assert.equal(
    findNextOpenWorkingDate(DEFAULT_WORKING_DAYS_CONFIG, '2026-12-29'),
    '2027-01-02',
  );
  // Sabado 2027-01-02 ja esta aberto -> mantem mesma data
  assert.equal(
    findNextOpenWorkingDate(DEFAULT_WORKING_DAYS_CONFIG, '2027-01-02'),
    '2027-01-02',
  );
  // Domingo 2026-12-27 ja esta aberto -> mantem mesma data
  assert.equal(
    findNextOpenWorkingDate(DEFAULT_WORKING_DAYS_CONFIG, '2026-12-27'),
    '2026-12-27',
  );

  // Todos fechados: retorna sem entrar em loop infinito
  const allClosed: WorkingDaysConfigData = {
    ...DEFAULT_WORKING_DAYS_CONFIG,
    days: DEFAULT_WORKING_DAYS_CONFIG.days.map((d) => ({ ...d, isOpen: false })),
    openDays: [],
    closedDays: [0, 1, 2, 3, 4, 5, 6],
  };
  assert.equal(findNextOpenWorkingDate(allClosed, '2026-12-29'), '2026-12-29');
});

test('workingDaysRules: filtro de slots respeita janela aberta e bloqueios manuais simultaneamente', () => {
  const customConfig: WorkingDaysConfigData = {
    ...DEFAULT_WORKING_DAYS_CONFIG,
    days: DEFAULT_WORKING_DAYS_CONFIG.days.map((d) =>
      d.dayOfWeek === 6
        ? { ...d, isOpen: true, openTime: '09:00', closeTime: '17:00' }
        : d,
    ),
  };

  const sampleSlots: AvailableTimeSlot[] = [
    { startTime: '08:00', endTime: '09:00', period: 'morning' }, // fora de 09:00
    { startTime: '09:00', endTime: '10:00', period: 'morning' }, // dentro
    { startTime: '10:00', endTime: '11:00', period: 'morning' }, // bloqueio custom_slot
    { startTime: '14:00', endTime: '15:00', period: 'afternoon' }, // bloqueio period
    { startTime: '16:00', endTime: '17:00', period: 'afternoon' }, // bloqueio period
    { startTime: '17:00', endTime: '18:00', period: 'night' }, // fora de 17:00
  ];

  // Em dia fechado (quarta 2026-12-30), sempre retorna vazio
  assert.deepEqual(
    filterSlotsByWorkingDayAndBlocks(sampleSlots, customConfig, '2026-12-30', []),
    [],
  );

  // Em sabado aberto 2027-01-02 com bloqueios manuais ativos (custom_slot + period afternoon)
  const blocks: BlockedTimeRecord[] = [
    {
      id: 'blk-1',
      blockType: 'custom_slot',
      startDate: '2027-01-02',
      endDate: '2027-01-02',
      periodName: null,
      startTime: '10:00',
      endTime: '11:00',
      reason: 'Pausa',
      createdAt: '2026-12-29T00:00:00Z',
    },
    {
      id: 'blk-2',
      blockType: 'period',
      startDate: '2027-01-02',
      endDate: '2027-01-02',
      periodName: 'afternoon',
      startTime: null,
      endTime: null,
      reason: 'Curso',
      createdAt: '2026-12-29T00:00:00Z',
    },
  ];

  const remaining = filterSlotsByWorkingDayAndBlocks(
    sampleSlots,
    customConfig,
    '2027-01-02',
    blocks,
  );
  assert.deepEqual(
    remaining.map((s) => s.startTime),
    ['09:00'],
  );

  // Bloqueio full_day em dia aberto zera todos os horarios
  const fullDayBlock: BlockedTimeRecord = {
    id: 'blk-full',
    blockType: 'full_day',
    startDate: '2027-01-02',
    endDate: '2027-01-02',
    periodName: null,
    startTime: null,
    endTime: null,
    reason: 'Feriado',
    createdAt: '2026-12-29T00:00:00Z',
  };
  assert.deepEqual(
    filterSlotsByWorkingDayAndBlocks(sampleSlots, customConfig, '2027-01-02', [
      fullDayBlock,
    ]),
    [],
  );
});

test('workingDaysRules: resumos formatados sem "&", preset de finais de semana e faixa de bloqueio', () => {
  assert.equal(
    formatWorkingDaysCompactSummary(DEFAULT_WORKING_DAYS_CONFIG),
    'Aberto: Sáb e Dom',
  );
  assert.equal(
    formatOpenDaysFullList(DEFAULT_WORKING_DAYS_CONFIG),
    'Sábado e Domingo',
  );
  assert.equal(
    formatPublicOperatingHoursSummary(DEFAULT_WORKING_DAYS_CONFIG),
    'Atendimento: Sábado e Domingo, das 06:30 às 23:50',
  );

  const weekendDraft = buildWeekendOnlyWorkingDaysDraft(
    DEFAULT_WORKING_DAYS_CONFIG.days.map((d) => ({ ...d, isOpen: true })),
  );
  assert.equal(weekendDraft.length, 7);
  assert.deepEqual(
    weekendDraft.filter((d) => d.isOpen).map((d) => d.dayOfWeek),
    [0, 6],
  );
  assert.equal(weekendDraft[1].dayLabel, 'Segunda-feira');

  // Intervalo de sexta (2027-01-01) ate sabado (2027-01-02) detecta sexta fechada
  const closedInRange = getClosedDaysInRange(
    DEFAULT_WORKING_DAYS_CONFIG,
    '2027-01-01',
    '2027-01-02',
  );
  assert.equal(closedInRange.length, 1);
  assert.equal(closedInRange[0].iso, '2027-01-01');
  assert.equal(closedInRange[0].fullDayLabel, 'Sexta-feira');
});

test('workingDaysRules contrato: Vitrine em largura total no Desktop, modal no Admin e limite Hobby <= 12 rotas API', () => {
  const showcase = readRepoFile('src/components/catalog/PublicServicesShowcase.tsx');
  assert.equal(
    showcase.includes('max-w-6xl'),
    false,
    'PublicServicesShowcase nao deve limitar largura a max-w-6xl no Desktop',
  );
  assert.ok(showcase.includes('useWorkingDaysConfig'));
  assert.ok(showcase.includes('public-operating-hours-card'));
  assert.ok(showcase.includes('lg:grid-cols-4'));

  const appointments = readRepoFile('src/components/admin/AdminAppointmentsManager.tsx');
  assert.ok(appointments.includes('open-working-days-modal-btn'));
  assert.ok(appointments.includes('AdminWorkingDaysModal'));
  assert.ok(appointments.includes('adm-apt-closed-day-alert'));

  const modal = readRepoFile('src/components/admin/AdminWorkingDaysModal.tsx');
  assert.ok(modal.includes('working-days-weekend-preset-btn'));
  assert.ok(modal.includes('modal-working-days-save-btn'));
  assert.ok(modal.includes('Somente Finais de Semana (Sáb e Dom)'));
  assert.equal(modal.includes('Sáb & Dom'), false);

  const service = readRepoFile('src/services/workingDaysService.ts');
  assert.ok(service.includes('invalidateSmartCache'));
  assert.ok(service.includes('subscribeWorkingDaysConfig'));

  // Garante plano Vercel Hobby <= 12 rotas diretas em api/*.ts
  const apiDir = path.join(rootDir, 'api');
  const directApiRoutes = fs
    .readdirSync(apiDir)
    .filter((entry) => entry.endsWith('.ts'));
  assert.ok(
    directApiRoutes.length <= 12,
    `Limite Hobby excedido: ${directApiRoutes.length} rotas em api/*.ts`,
  );
});
