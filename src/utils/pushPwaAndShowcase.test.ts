import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { detectDevicePwaEnvironment } from './devicePwaDetection';

const rootDir = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  '../..',
);

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.join(rootDir, relativePath), 'utf8');
}

function listFilesRecursive(dirPath: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

test('devicePwaDetection: identifica iPhone Safari, Chrome/Instagram/WhatsApp in-app, iPhone Standalone, iPadOS, Android e Desktop', () => {
  // 1. iPhone Safari (fora do standalone)
  const iphoneSafari = detectDevicePwaEnvironment({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    platform: 'iPhone',
    maxTouchPoints: 5,
    matchMediaStandalone: false,
    navigatorStandalone: false,
  });
  assert.equal(iphoneSafari.isIOS, true);
  assert.equal(iphoneSafari.isIPhone, true);
  assert.equal(iphoneSafari.isIOSSafari, true);
  assert.equal(iphoneSafari.isIOSBrowser, true);
  assert.equal(iphoneSafari.isIOSChromeOrInApp, false);
  assert.equal(iphoneSafari.recommendedHelpTab, 'iphone');

  // 2. iPhone Chrome (CriOS)
  const iphoneChrome = detectDevicePwaEnvironment({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1',
  });
  assert.equal(iphoneChrome.isIOS, true);
  assert.equal(iphoneChrome.isIOSChromeOrInApp, true);
  assert.equal(iphoneChrome.inAppBrowserName, 'Chrome no iPhone');
  assert.equal(iphoneChrome.isIOSSafari, false);

  // 3. iPhone Instagram in-app
  const iphoneInstagram = detectDevicePwaEnvironment({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/21E219 Instagram 330.0.0.23.92',
  });
  assert.equal(iphoneInstagram.isIOS, true);
  assert.equal(iphoneInstagram.isIOSChromeOrInApp, true);
  assert.equal(iphoneInstagram.inAppBrowserName, 'Instagram');

  // 4. iPhone WhatsApp in-app
  const iphoneWhatsapp = detectDevicePwaEnvironment({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/21E219 WhatsApp/2.24.8',
  });
  assert.equal(iphoneWhatsapp.isIOSChromeOrInApp, true);
  assert.equal(iphoneWhatsapp.inAppBrowserName, 'WhatsApp');

  // 5. iPhone Standalone (instalado na Tela de Início)
  const iphoneStandalone = detectDevicePwaEnvironment({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    navigatorStandalone: true,
  });
  assert.equal(iphoneStandalone.isIOS, true);
  assert.equal(iphoneStandalone.isStandalone, true);
  assert.equal(iphoneStandalone.isIOSStandalone, true);
  assert.equal(iphoneStandalone.isIOSBrowser, false);

  // 6. iPadOS (MacIntel + touch)
  const ipadOs = detectDevicePwaEnvironment({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    platform: 'MacIntel',
    maxTouchPoints: 5,
  });
  assert.equal(ipadOs.isIOS, true);
  assert.equal(ipadOs.isIPad, true);
  assert.equal(ipadOs.recommendedHelpTab, 'iphone');

  // 7. Android Chrome
  const androidChrome = detectDevicePwaEnvironment({
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36',
    hasBeforeInstallPrompt: true,
  });
  assert.equal(androidChrome.isAndroid, true);
  assert.equal(androidChrome.isIOS, false);
  assert.equal(androidChrome.isInAppBrowser, false);
  assert.equal(androidChrome.hasBeforeInstallPrompt, true);
  assert.equal(androidChrome.recommendedHelpTab, 'android');

  // 7b. Android Instagram / WhatsApp / WebView in-app browser
  const androidInstagram = detectDevicePwaEnvironment({
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; SM-S918B Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.0.0 Mobile Safari/537.36 Instagram 330.0.0',
  });
  assert.equal(androidInstagram.isAndroid, true);
  assert.equal(androidInstagram.isAndroidInAppBrowser, true);
  assert.equal(androidInstagram.isInAppBrowser, true);
  assert.equal(androidInstagram.inAppBrowserName, 'Instagram');

  const androidWhatsapp = detectDevicePwaEnvironment({
    userAgent:
      'Mozilla/5.0 (Linux; Android 13; Moto G) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36 WhatsApp/2.24.10',
  });
  assert.equal(androidWhatsapp.isAndroidInAppBrowser, true);
  assert.equal(androidWhatsapp.isInAppBrowser, true);
  assert.equal(androidWhatsapp.inAppBrowserName, 'WhatsApp');

  // 8. Desktop Chrome Windows
  const desktopWin = detectDevicePwaEnvironment({
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  });
  assert.equal(desktopWin.isDesktop, true);
  assert.equal(desktopWin.isIOS, false);
  assert.equal(desktopWin.isAndroid, false);
  assert.equal(desktopWin.isInAppBrowser, false);
  assert.equal(desktopWin.recommendedHelpTab, 'desktop');

  // 9. Preview overrides
  const previewIos = detectDevicePwaEnvironment({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
    search: '?previewIos=1&previewIosInApp=1',
  });
  assert.equal(previewIos.isIOS, true);
  assert.equal(previewIos.isIOSBrowser, true);
  assert.equal(previewIos.isIOSChromeOrInApp, true);
  assert.equal(previewIos.isInAppBrowser, true);
});

test('Frente 1 contrato: ZERO "Permissão por Gmail", ZERO await antes de Notification.requestPermission, SW sem fetch listener e Push Gate completo', () => {
  const srcFiles = listFilesRecursive(path.join(rootDir, 'src')).filter(
    (file) => !file.endsWith('.test.ts'),
  );
  const forbiddenPatterns = [
    /permiss[aã]o\s+por\s+gmail/i,
    /ativar\s+por\s+gmail/i,
    /continuar\s+com\s+gmail/i,
    /pular\s+notifica[cç][oõ]es/i,
  ];
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pattern of forbiddenPatterns) {
      assert.equal(
        pattern.test(content),
        false,
        `Texto proibido encontrado em ${path.relative(rootDir, file)}: ${pattern}`,
      );
    }
  }

  // Service Worker anti-ERR_FAILED + Push real
  const sw = readRepoFile('src/sw.ts');
  assert.ok(sw.includes("addEventListener('push'"));
  assert.ok(sw.includes("addEventListener('notificationclick'"));
  assert.ok(sw.includes('caches.delete'));
  assert.equal(
    sw.includes("addEventListener('fetch'") ||
      sw.includes('addEventListener("fetch"'),
    false,
    'src/sw.ts não pode interceptar eventos fetch (anti-ERR_FAILED)',
  );

  // MandatoryPushGate wired into both Client & Admin + in-app copy link + error box
  const gate = readRepoFile('src/components/auth/MandatoryPushGate.tsx');
  assert.ok(gate.includes('Permitir Notificações Agora'));
  assert.ok(gate.includes('Já liberei, verificar novamente'));
  assert.ok(gate.includes('Copiar Link do Site'));
  assert.ok(gate.includes('mandatory-gate-error-box'));
  assert.ok(gate.includes('Tentar novamente'));
  assert.ok(gate.includes('PwaInstallHelpModal'));

  const clientGuard = readRepoFile(
    'src/components/auth/ClientFirstLoginGuard.tsx',
  );
  assert.ok(clientGuard.includes('<MandatoryPushGate'));

  const adminPortal = readRepoFile('src/components/admin/AdminPortalApp.tsx');
  assert.ok(adminPortal.includes('<MandatoryPushGate'));

  // Zero await antes de requestNotificationPermissionSync() em requestAndBindRealPushSubscription()
  const pushEngine = readRepoFile('src/services/pushNotificationService.ts');
  assert.ok(pushEngine.includes('/api/push/push_test_self'));
  assert.ok(pushEngine.includes('Notification.requestPermission'));
  assert.ok(pushEngine.includes('preloadPushPrerequisites'));
  const fnStart = pushEngine.indexOf(
    'export async function requestAndBindRealPushSubscription',
  );
  const reqCallIdx = pushEngine.indexOf(
    'requestNotificationPermissionSync()',
    fnStart,
  );
  assert.ok(fnStart >= 0 && reqCallIdx > fnStart);
  const beforeRequestPermission = pushEngine
    .slice(fnStart, reqCallIdx)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  assert.equal(
    /\bawait\b/.test(beforeRequestPermission),
    false,
    'Não pode haver nenhum await antes de Notification.requestPermission() no fluxo de clique',
  );

  // Preload no mount + tratamento de InvalidStateError no pushService
  const pushGateHook = readRepoFile('src/hooks/useMandatoryPushGate.ts');
  assert.ok(pushGateHook.includes('preloadPushPrerequisites()'));
  const pushService = readRepoFile('src/services/pushService.ts');
  assert.ok(pushService.includes('InvalidStateError'));
  assert.ok(pushService.includes('preloadPushRuntime'));
});

test('Frente 2 contrato: PwaInstallHelpModal possui 4 ilustrações SVG para iPhone, aviso de navegador interno e abas iPhone/Android/Computador sem "&"', () => {
  const modal = readRepoFile('src/components/PwaInstallHelpModal.tsx');
  assert.ok(modal.includes('IosStep1ShareSvg'));
  assert.ok(modal.includes('IosStep2AddToHomeSvg'));
  assert.ok(modal.includes('IosStep3ConfirmAddSvg'));
  assert.ok(modal.includes('IosStep4OpenAndAllowSvg'));
  assert.ok(modal.includes('Copiar link para abrir no Safari'));
  assert.ok(modal.includes('pwa-help-tab-${id}'));
  assert.ok(modal.includes("id: 'iphone'"));
  assert.ok(modal.includes("id: 'android'"));
  assert.ok(modal.includes("id: 'desktop'"));
  assert.equal(modal.includes('M&amp;Q'), false);

  const iosModal = readRepoFile('src/components/pwa/IosPwaChoiceModal.tsx');
  assert.equal(iosModal.includes('M&amp;Q'), false);
  assert.ok(iosModal.includes('PwaInstallHelpModal'));
});

test('Frente 3 e 4 contrato: 3 quadros por linha no Mobile e 4 no Desktop, AutoCycleCardImage na Esteira, Serviços e Galerias com tamanho idêntico', () => {
  const showcase = readRepoFile(
    'src/components/catalog/PublicServicesShowcase.tsx',
  );
  const galleries = readRepoFile(
    'src/components/catalog/PortfolioGalleryFolders.tsx',
  );
  const autoCycle = readRepoFile('src/components/AutoCycleCardImage.tsx');

  // AutoCycleCardImage reutilizável com IntersectionObserver, cross-fade e indicadores
  assert.ok(autoCycle.includes('IntersectionObserver'));
  assert.ok(autoCycle.includes('prefers-reduced-motion'));
  assert.ok(autoCycle.includes('auto-cycle-card-image'));
  assert.ok(autoCycle.includes('auto-cycle-dots'));

  // Grade exatamente igual em Serviços e Galerias (3 no Mobile, 4 no Desktop)
  const expectedGridClass =
    'grid w-full grid-cols-3 gap-2 sm:gap-3 lg:grid-cols-4 lg:gap-5';
  const expectedHeadingClass =
    'font-display text-base font-semibold text-mq-white sm:text-lg lg:text-xl';

  assert.ok(showcase.includes('public-featured-offers-strip'));
  assert.ok(showcase.includes('mq-offers-marquee-track'));
  assert.ok(showcase.includes('mq-offers-marquee-card'));
  assert.ok(showcase.includes(expectedGridClass));
  assert.ok(showcase.includes(expectedHeadingClass));
  assert.ok(showcase.includes('<AutoCycleCardImage'));
  assert.ok(showcase.includes('useWorkingDaysConfig'));
  assert.ok(showcase.includes('public-operating-hours-card'));
  assert.equal(showcase.includes('max-w-6xl'), false);
  assert.equal(showcase.includes('public-showcase-featured'), false);

  // Galerias com exatamente o mesmo grid, mesmo título, mesmo tamanho de card e AutoCycleCardImage
  assert.ok(galleries.includes(expectedGridClass));
  assert.ok(galleries.includes(expectedHeadingClass));
  assert.ok(galleries.includes('<AutoCycleCardImage'));
  assert.ok(galleries.includes('Galerias'));
  assert.ok(galleries.includes('min-h-[32px]'));
  assert.ok(galleries.includes('sm:min-h-[40px]'));

  const css = readRepoFile('src/index.css');
  assert.ok(css.includes('@keyframes mqOffersScroll'));
  assert.ok(css.includes('.mq-offers-marquee-track'));
  assert.ok(css.includes('.mq-offers-marquee-card'));
  assert.ok(css.includes('container-type: inline-size'));

  // Vercel Hobby <= 12 rotas diretas em api/*.ts
  const directApiRoutes = fs
    .readdirSync(path.join(rootDir, 'api'))
    .filter((entry) => entry.endsWith('.ts'));
  assert.ok(directApiRoutes.length <= 12);
});
