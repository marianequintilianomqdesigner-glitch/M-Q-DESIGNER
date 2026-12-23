export type BrazilianHolidayEffectMode =
  | 'dual_gala'
  | 'gold_snow'
  | 'fireworks'
  | 'confetti_shimmer'
  | 'rose_petals'
  | 'diamond_sparkle'
  | 'pastel_glow'
  | 'warm_hearts'
  | 'crimson_hearts'
  | 'lantern_bunting'
  | 'amber_beams'
  | 'champagne_stars'
  | 'pink_ribbons'
  | 'playful_bubbles'
  | 'sapphire_waves'
  | 'gold_streaks'
  | 'terracotta_rays'
  | 'studio_aurora';

export type BrazilianHolidayCategory =
  | 'fim_de_ano'
  | 'datas_afetivas'
  | 'campanhas_especiais'
  | 'conscientizacao'
  | 'estudio';

export interface BrazilianHolidayPalette {
  readonly bgFrom: string;
  readonly bgMid: string;
  readonly bgTo: string;
  readonly primary: string;
  readonly secondary: string;
  readonly accent: string;
  readonly glowRgba: string;
}

export interface BrazilianHolidayPreset {
  readonly id: string;
  readonly holidayKey: string;
  readonly name: string;
  readonly dateHint: string;
  readonly category: BrazilianHolidayCategory;
  readonly defaultTitle: string;
  readonly defaultMessage: string;
  readonly ribbonLabel: string;
  readonly effectMode: BrazilianHolidayEffectMode;
  readonly palette: BrazilianHolidayPalette;
  readonly suggestedStartMonthDay: string;
  readonly suggestedEndMonthDay: string;
}

export const BRAZILIAN_HOLIDAY_CATEGORY_LABELS: Readonly<
  Record<BrazilianHolidayCategory, string>
> = {
  fim_de_ano: 'Fim de Ano',
  datas_afetivas: 'Datas Afetivas',
  campanhas_especiais: 'Campanhas Especiais',
  conscientizacao: 'Conscientização',
  estudio: 'Especial do Estúdio',
};

export const BRAZILIAN_HOLIDAY_PRESETS: readonly BrazilianHolidayPreset[] = [
  {
    id: 'natal_ano_novo_gala',
    holidayKey: 'natal_ano_novo',
    name: 'Natal e Ano Novo Juntos (Especial Fim de Ano)',
    dateHint: '20 de Dezembro a 05 de Janeiro',
    category: 'fim_de_ano',
    ribbonLabel: 'Especial Fim de Ano',
    defaultTitle: 'Feliz Natal e um Próspero Ano Novo!',
    defaultMessage:
      'Que esta época mágica traga paz, luz, realizações e momentos inesquecíveis. Obrigada por confiar no estúdio Mariane Quintiliano durante todo o ano. Esperamos você no novo ciclo com ainda mais brilho e cuidado!',
    effectMode: 'dual_gala',
    palette: {
      bgFrom: '#120D09',
      bgMid: '#24180F',
      bgTo: '#0E0B0B',
      primary: '#E6C267',
      secondary: '#FFF4D4',
      accent: '#C94A4A',
      glowRgba: 'rgba(212, 175, 85, 0.34)',
    },
    suggestedStartMonthDay: '12-20',
    suggestedEndMonthDay: '01-05',
  },
  {
    id: 'natal_ouro_neve',
    holidayKey: 'natal',
    name: 'Natal (25 de Dezembro)',
    dateHint: '20 a 26 de Dezembro',
    category: 'fim_de_ano',
    ribbonLabel: 'Feliz Natal',
    defaultTitle: 'Um Natal Iluminado e Cheio de Amor!',
    defaultMessage:
      'Desejamos que a noite de Natal aqueça seu coração com harmonia, gratidão e alegria ao lado de quem você ama. Com carinho, equipe Mariane Quintiliano.',
    effectMode: 'gold_snow',
    palette: {
      bgFrom: '#1A0B0D',
      bgMid: '#2C1216',
      bgTo: '#11090A',
      primary: '#E8C568',
      secondary: '#FFFFFF',
      accent: '#D85A5A',
      glowRgba: 'rgba(232, 197, 104, 0.3)',
    },
    suggestedStartMonthDay: '12-20',
    suggestedEndMonthDay: '12-26',
  },
  {
    id: 'ano_novo_fogos_dourados',
    holidayKey: 'ano_novo',
    name: 'Ano Novo (01 de Janeiro)',
    dateHint: '29 de Dezembro a 05 de Janeiro',
    category: 'fim_de_ano',
    ribbonLabel: 'Feliz Ano Novo',
    defaultTitle: 'Brinde ao Novo Ano que Começa!',
    defaultMessage:
      'Que o novo ano venha repleto de saúde, conquistas e autoestima elevada. Conte sempre com o nosso estúdio para celebrar cada nova fase com você!',
    effectMode: 'fireworks',
    palette: {
      bgFrom: '#0B0E18',
      bgMid: '#181E30',
      bgTo: '#0A0A0D',
      primary: '#F3D174',
      secondary: '#FFF9E6',
      accent: '#7FA7FF',
      glowRgba: 'rgba(243, 209, 116, 0.36)',
    },
    suggestedStartMonthDay: '12-29',
    suggestedEndMonthDay: '01-05',
  },
  {
    id: 'carnaval_brilho',
    holidayKey: 'carnaval',
    name: 'Carnaval',
    dateHint: 'Fevereiro / Março',
    category: 'campanhas_especiais',
    ribbonLabel: 'Especial Carnaval',
    defaultTitle: 'Brilho, Cor e Alegria neste Carnaval!',
    defaultMessage:
      'Aproveite o feriado com muita energia, leveza e unhas impecáveis para brilhar em todos os momentos. Confira nossos horários especiais de atendimento!',
    effectMode: 'confetti_shimmer',
    palette: {
      bgFrom: '#180B24',
      bgMid: '#2A123E',
      bgTo: '#110A18',
      primary: '#F2C94C',
      secondary: '#FF6FAE',
      accent: '#4CE0D2',
      glowRgba: 'rgba(255, 111, 174, 0.32)',
    },
    suggestedStartMonthDay: '02-12',
    suggestedEndMonthDay: '02-22',
  },
  {
    id: 'dia_da_mulher_luxo',
    holidayKey: 'dia_da_mulher',
    name: 'Dia Internacional da Mulher (08 de Março)',
    dateHint: '06 a 09 de Março',
    category: 'datas_afetivas',
    ribbonLabel: '08 de Março',
    defaultTitle: 'Feliz Dia Internacional da Mulher!',
    defaultMessage:
      'Celebramos sua força, elegância e singularidade todos os dias. Você merece um momento especial de cuidado, beleza e descanso no estúdio Mariane Quintiliano.',
    effectMode: 'rose_petals',
    palette: {
      bgFrom: '#1D0D15',
      bgMid: '#311524',
      bgTo: '#120A0E',
      primary: '#F2A2BE',
      secondary: '#F5D487',
      accent: '#FFCCD9',
      glowRgba: 'rgba(242, 162, 190, 0.34)',
    },
    suggestedStartMonthDay: '03-06',
    suggestedEndMonthDay: '03-09',
  },
  {
    id: 'dia_do_consumidor_vip',
    holidayKey: 'dia_do_consumidor',
    name: 'Dia do Consumidor (15 de Março)',
    dateHint: '13 a 16 de Março',
    category: 'campanhas_especiais',
    ribbonLabel: 'Semana do Consumidor',
    defaultTitle: 'Obrigada por Escolher o Nosso Estúdio!',
    defaultMessage:
      'No Dia do Consumidor, agradecemos pela sua confiança e preferência. Cada atendimento é preparado com técnica, carinho e dedicação exclusivos para você.',
    effectMode: 'diamond_sparkle',
    palette: {
      bgFrom: '#10141B',
      bgMid: '#1C2430',
      bgTo: '#0B0D11',
      primary: '#E6C267',
      secondary: '#E8F2FF',
      accent: '#88C4FF',
      glowRgba: 'rgba(230, 194, 103, 0.3)',
    },
    suggestedStartMonthDay: '03-13',
    suggestedEndMonthDay: '03-16',
  },
  {
    id: 'pascoa_encanto',
    holidayKey: 'pascoa',
    name: 'Páscoa',
    dateHint: 'Semana da Páscoa (Março / Abril)',
    category: 'datas_afetivas',
    ribbonLabel: 'Feliz Páscoa',
    defaultTitle: 'Feliz Páscoa de Renovação e Doçura!',
    defaultMessage:
      'Que a Páscoa renove suas esperanças e encha seus dias de carinho, paz e momentos doces ao lado da família. Com afeto, Mariane Quintiliano.',
    effectMode: 'pastel_glow',
    palette: {
      bgFrom: '#1B1410',
      bgMid: '#2D2118',
      bgTo: '#120E0B',
      primary: '#F2C98A',
      secondary: '#F7D9E3',
      accent: '#C9E6D4',
      glowRgba: 'rgba(242, 201, 138, 0.32)',
    },
    suggestedStartMonthDay: '04-01',
    suggestedEndMonthDay: '04-06',
  },
  {
    id: 'dia_das_maes_carinho',
    holidayKey: 'dia_das_maes',
    name: 'Dia das Mães',
    dateHint: '2º Domingo de Maio',
    category: 'datas_afetivas',
    ribbonLabel: 'Dia das Mães',
    defaultTitle: 'Feliz Dia das Mães!',
    defaultMessage:
      'Uma homenagem cheia de carinho a todas as mães que inspiram amor e cuidado todos os dias. Que seu dia seja leve, especial e repleto de abraços!',
    effectMode: 'warm_hearts',
    palette: {
      bgFrom: '#1F0F14',
      bgMid: '#361A22',
      bgTo: '#130A0D',
      primary: '#F29BB0',
      secondary: '#F5D68D',
      accent: '#FFE5EC',
      glowRgba: 'rgba(242, 155, 176, 0.34)',
    },
    suggestedStartMonthDay: '05-07',
    suggestedEndMonthDay: '05-12',
  },
  {
    id: 'dia_dos_namorados_romance',
    holidayKey: 'dia_dos_namorados',
    name: 'Dia dos Namorados (12 de Junho)',
    dateHint: '09 a 13 de Junho',
    category: 'datas_afetivas',
    ribbonLabel: '12 de Junho',
    defaultTitle: 'Feliz Dia dos Namorados!',
    defaultMessage:
      'Que o amor esteja presente nos pequenos gestos e nos grandes momentos. Prepare-se para celebrar com unhas apaixonantes e um brilho inesquecível!',
    effectMode: 'crimson_hearts',
    palette: {
      bgFrom: '#1E080D',
      bgMid: '#380E18',
      bgTo: '#120608',
      primary: '#FF6B8B',
      secondary: '#F2C96B',
      accent: '#FF9EB5',
      glowRgba: 'rgba(255, 107, 139, 0.35)',
    },
    suggestedStartMonthDay: '06-09',
    suggestedEndMonthDay: '06-13',
  },
  {
    id: 'festa_junina_luzes',
    holidayKey: 'festa_junina',
    name: 'Festas Juninas e São João',
    dateHint: '15 a 30 de Junho',
    category: 'campanhas_especiais',
    ribbonLabel: 'Arraiá do Estúdio',
    defaultTitle: 'Viva São João e as Festas Juninas!',
    defaultMessage:
      'Clima de alegria, luzes quentes e tradição brasileira! Que junho traga muitos encontros felizes e motivos para celebrar com estilo.',
    effectMode: 'lantern_bunting',
    palette: {
      bgFrom: '#1B1109',
      bgMid: '#2E1B0E',
      bgTo: '#110B07',
      primary: '#F5B041',
      secondary: '#FF7043',
      accent: '#FFE082',
      glowRgba: 'rgba(245, 176, 65, 0.36)',
    },
    suggestedStartMonthDay: '06-15',
    suggestedEndMonthDay: '06-30',
  },
  {
    id: 'dia_dos_pais_elegante',
    holidayKey: 'dia_dos_pais',
    name: 'Dia dos Pais',
    dateHint: '2º Domingo de Agosto',
    category: 'datas_afetivas',
    ribbonLabel: 'Dia dos Pais',
    defaultTitle: 'Feliz Dia dos Pais!',
    defaultMessage:
      'Celebramos todos os pais e figuras paternas que caminham ao nosso lado com proteção, sabedoria e afeto. Desejamos um domingo inesquecível em família!',
    effectMode: 'amber_beams',
    palette: {
      bgFrom: '#0F131A',
      bgMid: '#1C2432',
      bgTo: '#0A0D12',
      primary: '#D9B15F',
      secondary: '#C7D6EE',
      accent: '#7D9EC7',
      glowRgba: 'rgba(217, 177, 95, 0.3)',
    },
    suggestedStartMonthDay: '08-06',
    suggestedEndMonthDay: '08-11',
  },
  {
    id: 'dia_da_cliente_vip',
    holidayKey: 'dia_da_cliente',
    name: 'Dia da Cliente (15 de Setembro)',
    dateHint: '13 a 17 de Setembro',
    category: 'campanhas_especiais',
    ribbonLabel: 'Dia da Cliente VIP',
    defaultTitle: 'Feliz Dia da Cliente!',
    defaultMessage:
      'Você é a razão de cada detalhe do estúdio Mariane Quintiliano. Muito obrigada por compartilhar sua rotina, confiança e beleza conosco!',
    effectMode: 'champagne_stars',
    palette: {
      bgFrom: '#16120B',
      bgMid: '#282012',
      bgTo: '#0F0C08',
      primary: '#ECC86E',
      secondary: '#FFF3D1',
      accent: '#D49A6A',
      glowRgba: 'rgba(236, 200, 110, 0.38)',
    },
    suggestedStartMonthDay: '09-13',
    suggestedEndMonthDay: '09-17',
  },
  {
    id: 'outubro_rosa_cuidado',
    holidayKey: 'outubro_rosa',
    name: 'Outubro Rosa',
    dateHint: '01 a 31 de Outubro',
    category: 'conscientizacao',
    ribbonLabel: 'Outubro Rosa',
    defaultTitle: 'Outubro Rosa: Cuidar de Você é um Ato de Amor',
    defaultMessage:
      'Neste mês especial, reforçamos a importância da prevenção e do autocuidado. Reserve um tempo para sua saúde e incentive as mulheres ao seu redor!',
    effectMode: 'pink_ribbons',
    palette: {
      bgFrom: '#1F0C16',
      bgMid: '#371426',
      bgTo: '#13080E',
      primary: '#F48FB1',
      secondary: '#FCE4EC',
      accent: '#E91E63',
      glowRgba: 'rgba(244, 143, 177, 0.38)',
    },
    suggestedStartMonthDay: '10-01',
    suggestedEndMonthDay: '10-31',
  },
  {
    id: 'dia_das_criancas_alegria',
    holidayKey: 'dia_das_criancas',
    name: 'Dia das Crianças (12 de Outubro)',
    dateHint: '10 a 13 de Outubro',
    category: 'datas_afetivas',
    ribbonLabel: '12 de Outubro',
    defaultTitle: 'Feliz Dia das Crianças!',
    defaultMessage:
      'Que a leveza, a imaginação e a alegria das crianças iluminem o seu lar hoje e sempre. Um feriado cheio de sorrisos para toda a família!',
    effectMode: 'playful_bubbles',
    palette: {
      bgFrom: '#101524',
      bgMid: '#1C2640',
      bgTo: '#0B0F1A',
      primary: '#FFD166',
      secondary: '#72EFDD',
      accent: '#FF8FAB',
      glowRgba: 'rgba(114, 239, 221, 0.32)',
    },
    suggestedStartMonthDay: '10-10',
    suggestedEndMonthDay: '10-13',
  },
  {
    id: 'novembro_azul_saude',
    holidayKey: 'novembro_azul',
    name: 'Novembro Azul',
    dateHint: '01 a 30 de Novembro',
    category: 'conscientizacao',
    ribbonLabel: 'Novembro Azul',
    defaultTitle: 'Novembro Azul: Prevenção é Cuidado com Quem Amamos',
    defaultMessage:
      'Apoiamos a conscientização sobre a saúde do homem. Compartilhe essa mensagem com pais, companheiros, irmãos e amigos — prevenir salva vidas.',
    effectMode: 'sapphire_waves',
    palette: {
      bgFrom: '#0B1322',
      bgMid: '#13243F',
      bgTo: '#080D17',
      primary: '#64B5F6',
      secondary: '#E3F2FD',
      accent: '#D4AF55',
      glowRgba: 'rgba(100, 181, 246, 0.34)',
    },
    suggestedStartMonthDay: '11-01',
    suggestedEndMonthDay: '11-30',
  },
  {
    id: 'black_friday_gold',
    holidayKey: 'black_friday',
    name: 'Black Friday',
    dateHint: 'Última Semana de Novembro',
    category: 'campanhas_especiais',
    ribbonLabel: 'Black Friday Gold',
    defaultTitle: 'Black Friday Especial no Estúdio!',
    defaultMessage:
      'Aproveite nossa programação especial de novembro e garanta seu horário antes da agenda de fim de ano lotar. Vagas limitadas na vitrine!',
    effectMode: 'gold_streaks',
    palette: {
      bgFrom: '#090909',
      bgMid: '#1A1710',
      bgTo: '#050505',
      primary: '#E6BD53',
      secondary: '#FFF2C6',
      accent: '#A67C2E',
      glowRgba: 'rgba(230, 189, 83, 0.42)',
    },
    suggestedStartMonthDay: '11-23',
    suggestedEndMonthDay: '11-30',
  },
  {
    id: 'consciencia_negra_respeito',
    holidayKey: 'consciencia_negra',
    name: 'Dia da Consciência Negra (20 de Novembro)',
    dateHint: '19 a 21 de Novembro',
    category: 'conscientizacao',
    ribbonLabel: '20 de Novembro',
    defaultTitle: 'Dia da Consciência Negra: Respeito, História e Beleza',
    defaultMessage:
      'Celebramos a riqueza cultural, a representatividade e o protagonismo negro na construção do nosso país. Respeito e admiração todos os dias.',
    effectMode: 'terracotta_rays',
    palette: {
      bgFrom: '#1A100A',
      bgMid: '#2F1C10',
      bgTo: '#100A07',
      primary: '#E6B450',
      secondary: '#E07A47',
      accent: '#F5DEB3',
      glowRgba: 'rgba(224, 122, 71, 0.36)',
    },
    suggestedStartMonthDay: '11-19',
    suggestedEndMonthDay: '11-21',
  },
  {
    id: 'especial_estudio_gold',
    holidayKey: 'especial_estudio',
    name: 'Aniversário do Estúdio e Data Especial',
    dateHint: 'Qualquer data escolhida pelo estúdio',
    category: 'estudio',
    ribbonLabel: 'Especial do Estúdio',
    defaultTitle: 'Celebrando Mais um Ciclo com Você!',
    defaultMessage:
      'Cada sorriso e cada atendimento fazem parte da história do estúdio Mariane Quintiliano. Obrigada por caminhar conosco com tanto carinho!',
    effectMode: 'studio_aurora',
    palette: {
      bgFrom: '#14120D',
      bgMid: '#241E14',
      bgTo: '#0D0C0A',
      primary: '#D4AF55',
      secondary: '#F7E7B7',
      accent: '#C99B63',
      glowRgba: 'rgba(212, 175, 85, 0.38)',
    },
    suggestedStartMonthDay: '01-15',
    suggestedEndMonthDay: '01-25',
  },
];

export function findBrazilianHolidayPreset(
  presetId: string | null | undefined,
): BrazilianHolidayPreset {
  if (!presetId) {
    return BRAZILIAN_HOLIDAY_PRESETS[0];
  }
  const normalized = presetId.trim();
  const byId = BRAZILIAN_HOLIDAY_PRESETS.find((item) => item.id === normalized);
  if (byId) return byId;
  const byKey = BRAZILIAN_HOLIDAY_PRESETS.find(
    (item) => item.holidayKey === normalized,
  );
  return byKey ?? BRAZILIAN_HOLIDAY_PRESETS[0];
}

export function buildSuggestedDateWindowForPreset(
  preset: BrazilianHolidayPreset,
  referenceDate: Date = new Date(),
): { readonly startsAt: string; readonly endsAt: string } {
  const year = referenceDate.getFullYear();
  const [startMonth, startDay] = preset.suggestedStartMonthDay
    .split('-')
    .map(Number);
  const [endMonth, endDay] = preset.suggestedEndMonthDay
    .split('-')
    .map(Number);
  const endYear = endMonth < startMonth ? year + 1 : year;
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    startsAt: `${year}-${pad(startMonth)}-${pad(startDay)}T00:00`,
    endsAt: `${endYear}-${pad(endMonth)}-${pad(endDay)}T23:59`,
  };
}
