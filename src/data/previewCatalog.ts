import manicureGelImg from '../assets/images/service_manicure_gel_1796652248617.jpg';
import manicureNailArtImg from '../assets/images/service_manicure_nailart_1796652249527.jpg';
import pedicureSpaImg from '../assets/images/service_pedicure_spa_1796652250115.jpg';
import trancasBoxBraidsImg from '../assets/images/service_trancas_boxbraids_1796652252167.jpg';
import cabeloEscovaImg from '../assets/images/service_cabelo_escova_1796652252785.jpg';
import trancasNagoImg from '../assets/images/service_trancas_nago_1796652251297.jpg';
import {
  OFFICIAL_CATEGORIES,
  type CatalogServiceItem,
  type ServiceCategoryItem,
} from '../utils/catalog';

export const PREVIEW_CATEGORIES: readonly ServiceCategoryItem[] =
  OFFICIAL_CATEGORIES;

export const PREVIEW_SERVICES: readonly CatalogServiceItem[] = [
  {
    id: 'svc-alongamento-gel',
    categoryId: 'cat-manicure',
    categorySlug: 'manicure',
    categoryName: 'Manicure',
    name: 'Alongamento em Gel Moldado',
    description:
      'Estrutura leve e natural com acabamento espelhado, nivelamento anatômico e opção de folha de ouro delicada.',
    price: 180,
    durationMinutes: 120,
    bufferMinutes: 15,
    allowedPeriods: ['morning', 'afternoon', 'night'],
    isPublished: true,
    isFeatured: true,
    maintenanceIntervalDays: 21,
    media: [
      {
        id: 'med-man-1',
        serviceId: 'svc-alongamento-gel',
        mediaUrl: manicureGelImg,
        mediaType: 'image',
        sortOrder: 0,
      },
      {
        id: 'med-man-2',
        serviceId: 'svc-alongamento-gel',
        mediaUrl: manicureNailArtImg,
        mediaType: 'image',
        sortOrder: 1,
      },
    ],
  },
  {
    id: 'svc-blindagem-nailart',
    categoryId: 'cat-manicure',
    categorySlug: 'manicure',
    categoryName: 'Manicure',
    name: 'Blindagem com Francesinha Dourada',
    description:
      'Reforço de brilho e durabilidade sobre a lâmina natural com traço fino artesanal em acabamento perolado.',
    price: 110,
    durationMinutes: 75,
    bufferMinutes: 15,
    allowedPeriods: ['morning', 'afternoon', 'night'],
    isPublished: true,
    isFeatured: false,
    maintenanceIntervalDays: 15,
    media: [
      {
        id: 'med-man-3',
        serviceId: 'svc-blindagem-nailart',
        mediaUrl: manicureNailArtImg,
        mediaType: 'image',
        sortOrder: 0,
      },
      {
        id: 'med-man-4',
        serviceId: 'svc-blindagem-nailart',
        mediaUrl: manicureGelImg,
        mediaType: 'image',
        sortOrder: 1,
      },
    ],
  },
  {
    id: 'svc-pedicure-spa',
    categoryId: 'cat-pedicure',
    categorySlug: 'pedicure',
    categoryName: 'Pedicure',
    name: 'Spa dos Pés e Esmaltação em Gel',
    description:
      'Escalda-pés botânico, esfoliação suave, cutilagem precisa e esmaltação de longa duração com brilho intenso.',
    price: 95,
    durationMinutes: 60,
    bufferMinutes: 15,
    allowedPeriods: ['morning', 'afternoon'],
    isPublished: true,
    isFeatured: true,
    media: [
      {
        id: 'med-ped-1',
        serviceId: 'svc-pedicure-spa',
        mediaUrl: pedicureSpaImg,
        mediaType: 'image',
        sortOrder: 0,
      },
    ],
  },
  {
    id: 'svc-box-braids',
    categoryId: 'cat-trancas',
    categorySlug: 'trancas',
    categoryName: 'Tranças',
    name: 'Box Braids Longas com Acabamento',
    description:
      'Divisões limpas e uniformes sem tração excessiva, finalização selada e aplicação opcional de anéis dourados.',
    price: 320,
    durationMinutes: 240,
    bufferMinutes: 20,
    allowedPeriods: ['morning', 'afternoon'],
    isPublished: true,
    isFeatured: true,
    media: [
      {
        id: 'med-tra-1',
        serviceId: 'svc-box-braids',
        mediaUrl: trancasBoxBraidsImg,
        mediaType: 'image',
        sortOrder: 0,
      },
      {
        id: 'med-tra-2',
        serviceId: 'svc-box-braids',
        mediaUrl: trancasNagoImg,
        mediaType: 'image',
        sortOrder: 1,
      },
    ],
  },
  {
    id: 'svc-tranca-nago',
    categoryId: 'cat-trancas',
    categorySlug: 'trancas',
    categoryName: 'Tranças',
    name: 'Trança Nagô Geométrica',
    description:
      'Desenho autoral com acabamento limpo, nutrição do couro cabeludo e alta fixação para ocasiões especiais.',
    price: 160,
    durationMinutes: 120,
    bufferMinutes: 15,
    allowedPeriods: ['morning', 'afternoon', 'night'],
    isPublished: true,
    isFeatured: false,
    media: [
      {
        id: 'med-tra-3',
        serviceId: 'svc-tranca-nago',
        mediaUrl: trancasNagoImg,
        mediaType: 'image',
        sortOrder: 0,
      },
      {
        id: 'med-tra-4',
        serviceId: 'svc-tranca-nago',
        mediaUrl: trancasBoxBraidsImg,
        mediaType: 'image',
        sortOrder: 1,
      },
    ],
  },
  {
    id: 'svc-escova-modelada',
    categoryId: 'cat-cabelo',
    categorySlug: 'cabelo',
    categoryName: 'Cabelo',
    name: 'Tratamento Nutritivo e Escova Modelada',
    description:
      'Reposição lipídica de brilho espelhado seguida de escova modelada com ondas polidas e proteção térmica.',
    price: 145,
    durationMinutes: 90,
    bufferMinutes: 15,
    allowedPeriods: ['morning', 'afternoon', 'night'],
    isPublished: true,
    isFeatured: false,
    media: [
      {
        id: 'med-cab-1',
        serviceId: 'svc-escova-modelada',
        mediaUrl: cabeloEscovaImg,
        mediaType: 'image',
        sortOrder: 0,
      },
    ],
  },
];
