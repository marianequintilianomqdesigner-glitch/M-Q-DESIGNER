import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseAuthCallbackFromLocation } from './authCallback.ts';
import {
  canAccessNewPasswordStep,
  createInitialRecoveryMachineState,
  evaluatePasswordStrength,
  resolvePostRecoveryDestination,
  shouldBypassBootGateForAuthAction,
  transitionOnLinkValidated,
  transitionOnPasswordCompleted,
  transitionOnStep1ServerResult,
  validateRecoveryNewPasswordStep,
} from './passwordRecoveryFlow.ts';

function listSourceFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

test('Teste A — /auth/redefinir-senha intercepta query, hash fallback e ignora BrandBootGate', () => {
  const fromQuery = parseAuthCallbackFromLocation(
    '/auth/redefinir-senha',
    '?token_hash=pkce_teste_cliente&type=recovery',
    '',
  );
  assert.ok(fromQuery);
  assert.equal(fromQuery.actionType, 'recovery');
  assert.equal(fromQuery.tokenHash, 'pkce_teste_cliente');
  assert.equal(fromQuery.hasVerificationCredential, true);
  assert.equal(
    shouldBypassBootGateForAuthAction(
      '/auth/redefinir-senha',
      '?token_hash=pkce_teste_cliente&type=recovery',
      '',
    ),
    true,
  );

  // Fallback caso o provedor de e-mail mova token_hash para o hash da URL
  const fromHash = parseAuthCallbackFromLocation(
    '/auth/redefinir-senha',
    '',
    '#token_hash=hash_fallback_999&type=recovery',
  );
  assert.ok(fromHash);
  assert.equal(fromHash.actionType, 'recovery');
  assert.equal(fromHash.tokenHash, 'hash_fallback_999');
  assert.equal(fromHash.hasVerificationCredential, true);

  // Rota sem credencial ainda é interceptada para exibir aviso amigável + botão de novo link
  const missingToken = parseAuthCallbackFromLocation(
    '/auth/redefinir-senha',
    '',
    '',
  );
  assert.ok(missingToken);
  assert.equal(missingToken.actionType, 'recovery');
  assert.equal(missingToken.hasVerificationCredential, false);

  // Confirma que App.tsx monta AuthEmailActionScreen ANTES do BrandBootGate
  const appSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/App.tsx'),
    'utf8',
  );
  const authScreenIdx = appSource.indexOf('<AuthEmailActionScreen');
  const bootGateIdx = appSource.indexOf('<BrandBootGate />');
  assert.ok(authScreenIdx > 0 && bootGateIdx > 0);
  assert.ok(
    authScreenIdx < bootGateIdx,
    'AuthEmailActionScreen deve renderizar antes do BrandBootGate',
  );
  assert.ok(appSource.includes("'/#esqueci-senha'"));
});

test('Teste B — Fluxo obrigatório em 2 etapas do Cliente (erro permanece no Passo 1, acerto libera Passo 2, conclusão limpa memória)', () => {
  let state = createInitialRecoveryMachineState('client', 3);
  assert.equal(state.phase, 'verifying-link');
  assert.equal(canAccessNewPasswordStep(state), false);

  // Link válido -> entra no Passo 1 (Perguntas de Segurança)
  state = transitionOnLinkValidated(state, {
    accountRole: 'client',
    attemptsRemaining: 3,
  });
  assert.equal(state.phase, 'challenge');
  assert.equal(canAccessNewPasswordStep(state), false);

  // Resposta incorreta no servidor -> permanece no Passo 1 com 2 tentativas
  state = transitionOnStep1ServerResult(state, {
    ok: false,
    locked: false,
    attemptsRemaining: 2,
    error: 'As respostas de segurança não conferem.',
  });
  assert.equal(state.phase, 'challenge');
  assert.equal(state.attemptsRemaining, 2);
  assert.equal(state.step1Verified, false);
  assert.equal(state.resetAuthorizationToken, null);
  assert.equal(canAccessNewPasswordStep(state), false);

  // Bloqueio automático ao zerar tentativas
  const lockedState = transitionOnStep1ServerResult(state, {
    ok: false,
    locked: true,
    attemptsRemaining: 0,
  });
  assert.equal(lockedState.phase, 'locked');
  assert.equal(canAccessNewPasswordStep(lockedState), false);

  // Respostas corretas -> servidor emite token efêmero e libera Passo 2
  state = transitionOnStep1ServerResult(state, {
    ok: true,
    verified: true,
    resetAuthorizationToken: 'ephemeral_mem_token_abc123',
    attemptsRemaining: 2,
  });
  assert.equal(state.phase, 'new-password');
  assert.equal(state.step1Verified, true);
  assert.equal(state.resetAuthorizationToken, 'ephemeral_mem_token_abc123');
  assert.equal(canAccessNewPasswordStep(state), true);

  // Validação da nova senha no Passo 2
  assert.equal(
    validateRecoveryNewPasswordStep({
      accountRole: 'client',
      newPassword: '1234567',
      confirmPassword: '1234567',
    }).valid,
    false,
  );
  assert.equal(
    validateRecoveryNewPasswordStep({
      accountRole: 'client',
      newPassword: 'SenhaSegura2026',
      confirmPassword: 'OutraSenha2026',
    }).valid,
    false,
  );
  assert.equal(
    validateRecoveryNewPasswordStep({
      accountRole: 'client',
      newPassword: 'SenhaSegura2026!',
      confirmPassword: 'SenhaSegura2026!',
    }).valid,
    true,
  );

  // Força visual da senha
  assert.equal(evaluatePasswordStrength('').score, 0);
  assert.equal(evaluatePasswordStrength('12345').label, 'Muito curta');
  assert.equal(evaluatePasswordStrength('Mq#2026Seguro').label, 'Forte');

  // Conclusão limpa o token da memória e redireciona cliente ao login do cliente
  const completedClient = transitionOnPasswordCompleted(state, {
    role: 'client',
    redirectPath: '/#entrar',
  });
  assert.equal(completedClient.phase, 'completed');
  assert.equal(completedClient.resetAuthorizationToken, null);
  assert.equal(completedClient.completedRedirectPath, '/#entrar');

  // E para administrador, redireciona para o portal administrativo retornado
  assert.equal(
    resolvePostRecoveryDestination('admin', '/gestao-mq-privado'),
    '/gestao-mq-privado',
  );
  assert.equal(
    resolvePostRecoveryDestination('client', '/gestao-mq-privado'),
    '/#entrar',
  );
});

test('Teste B.2 — AuthEmailActionScreen e servidor confirmam Passo 1 via verifyOnly + apiFetch sem gravar token em localStorage', () => {
  const screenSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/auth/AuthEmailActionScreen.tsx'),
    'utf8',
  );
  const serverSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'serverless/client/[action].ts'),
    'utf8',
  );

  assert.ok(screenSrc.includes("apiFetch('/api/client/security-challenge'"));
  assert.ok(screenSrc.includes("apiFetch('/api/client/complete-auth-action'"));
  assert.ok(screenSrc.includes('verifyOnly: true'));
  assert.ok(screenSrc.includes('clearAllPrivateSessionData'));
  assert.ok(screenSrc.includes('Passo 1 de 2 — Confirmação de Segurança'));
  assert.ok(screenSrc.includes('Passo 2 de 2 — Criar Nova Senha'));
  assert.ok(screenSrc.includes('Solicitar novo link de redefinição'));
  assert.ok(screenSrc.includes('Senha redefinida com sucesso.'));
  assert.ok(screenSrc.includes('Entrar na minha conta'));
  assert.ok(
    !screenSrc.includes('localStorage.setItem') &&
      !screenSrc.includes('sessionStorage.setItem'),
    'Token de autorização jamais pode ser salvo em localStorage ou sessionStorage',
  );

  assert.ok(serverSrc.includes('body.verifyOnly === true'));
  assert.ok(serverSrc.includes('reset_authorization_token_hash'));
  assert.ok(serverSrc.includes('auth_challenge_step1_verified'));
});

test('Teste C — Varredura anti-preview (-glitch.vercel.app), zero resetPasswordForEmail e template oficial de e-mail', () => {
  const srcFiles = listSourceFiles(path.resolve(process.cwd(), 'src')).filter(
    (file) => !file.endsWith('.test.ts'),
  );
  for (const file of srcFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.ok(
      !content.includes('-glitch.vercel.app'),
      `Referência indevida a host de preview encontrada em ${file}`,
    );
    assert.ok(
      !content.includes('resetPasswordForEmail'),
      `Chamada direta legada resetPasswordForEmail encontrada em ${file}`,
    );
  }

  const apiFiles = listSourceFiles(path.resolve(process.cwd(), 'api')).filter(
    (file) => !file.endsWith('.test.ts') && !file.endsWith('publicAppUrl.ts'),
  );
  for (const file of apiFiles) {
    const content = fs.readFileSync(file, 'utf8');
    assert.ok(
      !content.includes('-glitch.vercel.app'),
      `Host de preview não permitido encontrado fora da lista de bloqueio em ${file}`,
    );
  }

  const clientViewSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/auth/AuthClientView.tsx'),
    'utf8',
  );
  const adminViewSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/admin/AdminPortalApp.tsx'),
    'utf8',
  );
  assert.ok(clientViewSrc.includes("apiFetch('/api/auth/recovery-request'"));
  assert.ok(adminViewSrc.includes("apiFetch('/api/auth/recovery-request'"));

  const emailTemplateSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'api/_utils/emailBrandTemplate.ts'),
    'utf8',
  );
  assert.ok(emailTemplateSrc.includes('max-width:520px'));
  assert.ok(emailTemplateSrc.includes('width="56" height="56"'));
  assert.ok(emailTemplateSrc.includes('/brand/logo-email.png'));
  assert.ok(emailTemplateSrc.includes('word-break:break-all'));
});

test('Teste D — Plano Hobby <= 12 rotas em /api e zero caractere & em textos visíveis da tela de redefinição', () => {
  const apiDir = path.resolve(process.cwd(), 'api');
  const serverlessEntryPoints: string[] = [];
  for (const entry of fs.readdirSync(apiDir, { withFileTypes: true })) {
    if (entry.name.startsWith('_')) continue;
    if (entry.isFile() && entry.name.endsWith('.ts')) {
      serverlessEntryPoints.push(entry.name);
    } else if (entry.isDirectory()) {
      for (const child of fs.readdirSync(path.join(apiDir, entry.name))) {
        if (child.endsWith('.ts') && !child.endsWith('.test.ts')) {
          serverlessEntryPoints.push(`${entry.name}/${child}`);
        }
      }
    }
  }
  assert.ok(
    serverlessEntryPoints.length <= 12,
    `Limite Vercel Hobby excedido: ${serverlessEntryPoints.length} rotas`,
  );

  // Garante ausência de '&' em textos visíveis de AuthEmailActionScreen.tsx
  const screenSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/auth/AuthEmailActionScreen.tsx'),
    'utf8',
  );
  const visibleCopySnippets = [
    'Redefinição de Senha',
    'Confirmar respostas',
    'Salvar nova senha',
    'Solicitar novo link de redefinição',
    'Senha redefinida com sucesso.',
    'Entrar na minha conta',
  ];
  for (const snippet of visibleCopySnippets) {
    assert.ok(screenSrc.includes(snippet), `Texto esperado ausente: ${snippet}`);
    assert.ok(!snippet.includes('&'));
  }
});
