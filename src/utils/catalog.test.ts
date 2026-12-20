import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildBookingIntentFromService,
  buildPortfolioGalleryAlbums,
  filterAdminServices,
  filterServicesByCategory,
  formatDuration,
  formatPriceBRL,
  isSafeMediaUrl,
  parseBookingIntent,
  resolveValidCarouselMedia,
  serializeBookingIntent,
  validateServiceDraft,
  type CatalogServiceItem,
} from './catalog';
import {
  computeTargetDimensions,
  formatFileSize,
} from './imageCompression';

const SAMPLE_SERVICES: CatalogServiceItem[] = [
  {
    id: '1',
    categoryId: 'cat-manicure',
    categorySlug: 'manicure',
    categoryName: 'Manicure',
    name: 'Blindagem Natural',
    description: 'Acabamento leve',
    price: 90,
    durationMinutes: 60,
    bufferMinutes: 15,
    allowedPeriods: ['morning', 'afternoon'],
    isPublished: true,
    isFeatured: false,
    media: [],
  },
  {
    id: '2',
    categoryId: 'cat-manicure',
    categorySlug: 'manicure',
    categoryName: 'Manicure',
    name: 'Alongamento em Gel',
    description: 'Estrutura moldada',
    price: 180,
    durationMinutes: 120,
    bufferMinutes: 15,
    allowedPeriods: ['morning', 'afternoon', 'night'],
    isPublished: true,
    isFeatured: true,
    media: [
      {
        id: 'm1',
        serviceId: '2',
        mediaUrl: 'https://cdn.example.com/gel.webp',
        mediaType: 'image',
        sortOrder: 0,
      },
    ],
  },
  {
    id: '3',
    categoryId: 'cat-trancas',
    categorySlug: 'trancas',
    categoryName: 'Tranças',
    name: 'Box Braids',
    description: 'Tranças longas',
    price: 320,
    durationMinutes: 240,
    bufferMinutes: 20,
    allowedPeriods: ['morning'],
    isPublished: true,
    isFeatured: false,
    media: [],
  },
];

test('formatPriceBRL e formatDuration formatam valores no padrão brasileiro', () => {
  assert.match(formatPriceBRL(180), /^R\$\s?180,00$/);
  assert.match(formatPriceBRL(95.5), /^R\$\s?95,50$/);
  assert.equal(formatDuration(45), '45 min');
  assert.equal(formatDuration(60), '1h');
  assert.equal(formatDuration(90), '1h 30min');
});

test('filterServicesByCategory filtra em memória e ordena destaques primeiro', () => {
  const manicureOnly = filterServicesByCategory(SAMPLE_SERVICES, 'manicure');
  assert.equal(manicureOnly.length, 2);
  assert.equal(manicureOnly[0]?.id, '2'); // isFeatured = true vem primeiro
  assert.equal(manicureOnly[1]?.id, '1');

  const trancasOnly = filterServicesByCategory(SAMPLE_SERVICES, 'trancas');
  assert.equal(trancasOnly.length, 1);
  assert.equal(trancasOnly[0]?.name, 'Box Braids');

  const all = filterServicesByCategory(SAMPLE_SERVICES, 'todos');
  assert.equal(all.length, 3);
});

test('filterAdminServices mantém ordem determinística quando isFeatured muda em um serviço', () => {
  const before = filterAdminServices(SAMPLE_SERVICES, 'manicure').map((s) => s.id);
  const toggled = SAMPLE_SERVICES.map((s) =>
    s.id === '1' ? { ...s, isFeatured: !s.isFeatured } : s,
  );
  const after = filterAdminServices(toggled, 'manicure').map((s) => s.id);
  assert.deepEqual(after, before);
  assert.equal(toggled.find((s) => s.id === '1')?.isFeatured, true);
  assert.equal(toggled.find((s) => s.id === '2')?.isFeatured, true);
});

test('validateServiceDraft rejeita campos inválidos e aceita cadastro consistente', () => {
  const invalidPrice = validateServiceDraft({
    name: 'Spa dos Pés',
    categoryId: 'cat-pedicure',
    description: '',
    price: -10,
    durationMinutes: 60,
    bufferMinutes: 15,
    allowedPeriods: ['morning'],
    isPublished: true,
    isFeatured: false,
  });
  assert.equal(invalidPrice.valid, false);

  const noPeriods = validateServiceDraft({
    name: 'Spa dos Pés',
    categoryId: 'cat-pedicure',
    description: '',
    price: 95,
    durationMinutes: 60,
    bufferMinutes: 15,
    allowedPeriods: [],
    isPublished: true,
    isFeatured: false,
  });
  assert.equal(noPeriods.valid, false);

  const ok = validateServiceDraft({
    name: 'Spa dos Pés',
    categoryId: 'cat-pedicure',
    description: 'Completo',
    price: 95,
    durationMinutes: 60,
    bufferMinutes: 15,
    allowedPeriods: ['morning', 'afternoon'],
    isPublished: true,
    isFeatured: false,
  });
  assert.equal(ok.valid, true);
});

test('isSafeMediaUrl bloqueia javascript: e data:text/html e permite https e assets locais', () => {
  assert.equal(isSafeMediaUrl('https://cdn.example.com/foto.webp'), true);
  assert.equal(isSafeMediaUrl('/assets/foto.jpg'), true);
  assert.equal(isSafeMediaUrl('javascript:alert(1)'), false);
  assert.equal(isSafeMediaUrl('data:text/html;base64,PHNjcmlwdD4='), false);
});

test('serializeBookingIntent e parseBookingIntent preservam intenção de agendamento', () => {
  const intent = buildBookingIntentFromService(SAMPLE_SERVICES[1]!);
  const serialized = serializeBookingIntent(intent);
  const restored = parseBookingIntent(serialized);
  assert.deepEqual(restored, intent);
  assert.equal(parseBookingIntent('{invalid'), null);
});

test('computeTargetDimensions e formatFileSize reduzem proporções corretamente', () => {
  assert.deepEqual(computeTargetDimensions(4000, 3000, 1200), {
    width: 1200,
    height: 900,
  });
  assert.deepEqual(computeTargetDimensions(800, 600, 1200), {
    width: 800,
    height: 600,
  });
  assert.equal(formatFileSize(1024 * 320), '320 KB');
  assert.equal(formatFileSize(1024 * 1024 * 2.5), '2,50 MB');
});

test('resolveValidCarouselMedia descarta mídias inválidas, duplicadas e quebradas sem exibir placeholder enquanto houver fotos reais', () => {
  const mixed = [
    {
      id: 'bad-empty',
      serviceId: 's1',
      mediaUrl: '   ',
      mediaType: 'image' as const,
      sortOrder: 0,
    },
    {
      id: 'failed-1',
      serviceId: 's1',
      mediaUrl: 'https://cdn.example.com/quebrada.webp',
      mediaType: 'image' as const,
      sortOrder: 1,
    },
    {
      id: 'real-1',
      serviceId: 's1',
      mediaUrl: 'https://cdn.example.com/foto1.webp',
      mediaType: 'image' as const,
      sortOrder: 2,
    },
    {
      id: 'dup-real-1',
      serviceId: 's1',
      mediaUrl: ' https://cdn.example.com/foto1.webp ',
      mediaType: 'image' as const,
      sortOrder: 3,
    },
    {
      id: 'real-2',
      serviceId: 's1',
      mediaUrl: 'https://cdn.example.com/foto2.webp',
      mediaType: 'image' as const,
      sortOrder: 4,
    },
    {
      id: 'vid-1',
      serviceId: 's1',
      mediaUrl: 'https://cdn.example.com/video.mp4',
      mediaType: 'video' as const,
      sortOrder: 5,
    },
  ];

  const resolved = resolveValidCarouselMedia(mixed, {
    allowVideo: false,
    failedIds: { 'failed-1': true },
  });
  assert.deepEqual(
    resolved.map((item) => item.id),
    ['real-1', 'real-2'],
  );

  // Quando todas falham ou não há nenhuma foto real, retorna vazio (único caso para estado vazio)
  const empty = resolveValidCarouselMedia(mixed, {
    allowVideo: false,
    failedIds: { 'failed-1': true, 'real-1': true, 'real-2': true },
  });
  assert.equal(empty.length, 0);
});

test('buildPortfolioGalleryAlbums cria uma pasta por serviço com fotos, usa a primeira foto como capa e sincroniza inclusão/exclusão', () => {
  const initialServices: CatalogServiceItem[] = [
    ...SAMPLE_SERVICES,
    {
      id: '4',
      categoryId: 'cat-pedicure',
      categorySlug: 'pedicure',
      categoryName: 'Pedicure',
      name: 'Spa dos Pés',
      description: 'Hidratação completa',
      price: 110,
      durationMinutes: 60,
      bufferMinutes: 15,
      allowedPeriods: ['morning', 'afternoon'],
      isPublished: true,
      isFeatured: false,
      media: [
        {
          id: 'spa-2',
          serviceId: '4',
          mediaUrl: 'https://cdn.example.com/spa-2.webp',
          mediaType: 'image',
          sortOrder: 2,
        },
        {
          id: 'spa-1',
          serviceId: '4',
          mediaUrl: 'https://cdn.example.com/spa-1.webp',
          mediaType: 'image',
          sortOrder: 0,
        },
        {
          id: 'spa-vid',
          serviceId: '4',
          mediaUrl: 'https://cdn.example.com/spa.mp4',
          mediaType: 'video',
          sortOrder: 1,
        },
      ],
    },
  ];

  // Serviços sem foto (id 1 e id 3) não criam pastas; id 2 e id 4 criam pastas próprias
  const albums = buildPortfolioGalleryAlbums(initialServices);
  assert.equal(albums.length, 2);
  assert.equal(albums[0]?.serviceName, 'Alongamento em Gel');
  assert.equal(albums[0]?.coverUrl, 'https://cdn.example.com/gel.webp');
  assert.equal(albums[0]?.photoCount, 1);

  // Primeira foto por sortOrder (0) vira a capa da pasta, e vídeos são ignorados na galeria de fotos
  assert.equal(albums[1]?.serviceName, 'Spa dos Pés');
  assert.equal(albums[1]?.coverUrl, 'https://cdn.example.com/spa-1.webp');
  assert.equal(albums[1]?.photoCount, 2);
  assert.deepEqual(
    albums[1]?.photos.map((p) => p.id),
    ['spa-1', 'spa-2'],
  );

  // Novo serviço cadastrado com foto gera pasta automaticamente
  const withNewService: CatalogServiceItem[] = [
    ...initialServices,
    {
      id: '5',
      categoryId: 'cat-manicure',
      categorySlug: 'manicure',
      categoryName: 'Manicure',
      name: 'Banho de Gel',
      description: 'Brilho natural',
      price: 130,
      durationMinutes: 75,
      bufferMinutes: 15,
      allowedPeriods: ['afternoon'],
      isPublished: true,
      isFeatured: false,
      media: [
        {
          id: 'banho-1',
          serviceId: '5',
          mediaUrl: 'https://cdn.example.com/banho-1.webp',
          mediaType: 'image',
          sortOrder: 0,
        },
      ],
    },
  ];
  const albumsAfterCreate = buildPortfolioGalleryAlbums(withNewService);
  assert.equal(albumsAfterCreate.length, 3);
  assert.equal(albumsAfterCreate[2]?.serviceName, 'Banho de Gel');
  assert.equal(albumsAfterCreate[2]?.coverUrl, 'https://cdn.example.com/banho-1.webp');

  // Excluir serviço remove automaticamente sua pasta e todas as fotos vinculadas
  const afterDelete = withNewService.filter((svc) => svc.id !== '4');
  const albumsAfterDelete = buildPortfolioGalleryAlbums(afterDelete);
  assert.equal(albumsAfterDelete.length, 2);
  assert.equal(
    albumsAfterDelete.some((album) => album.serviceId === '4'),
    false,
  );
});

