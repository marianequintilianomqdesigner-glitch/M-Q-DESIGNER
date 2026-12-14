import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { resolveBearerTokenWithDeps } from './adminAuthHeaders';

test('resolveBearerTokenWithDeps prioriza sessionToken 2FA explícito quando informado', async () => {
  let calledSupabase = false;
  const token = await resolveBearerTokenWithDeps('  admin-2fa-token-123  ', {
    getAuthClient: async () => {
      calledSupabase = true;
      return null;
    },
  });

  assert.equal(token, 'admin-2fa-token-123');
  assert.equal(calledSupabase, false);
});

test('resolveBearerTokenWithDeps usa JWT do Supabase Auth quando sessionToken é nulo (admin logado na tela principal)', async () => {
  const token = await resolveBearerTokenWithDeps(null, {
    nowSeconds: () => 1_700_000_000,
    getAuthClient: async () => ({
      async getSession() {
        return {
          data: {
            session: {
              access_token: 'sb-jwt-active-owner',
              expires_at: 1_700_003_600,
            },
          },
        };
      },
      async refreshSession() {
        throw new Error('should not refresh unexpired token');
      },
    }),
  });

  assert.equal(token, 'sb-jwt-active-owner');
});

test('resolveBearerTokenWithDeps renova JWT do Supabase automaticamente quando falta menos de 60s para expirar', async () => {
  let refreshed = false;
  const token = await resolveBearerTokenWithDeps(null, {
    nowSeconds: () => 1_700_000_000,
    getAuthClient: async () => ({
      async getSession() {
        return {
          data: {
            session: {
              access_token: 'sb-jwt-expiring',
              expires_at: 1_700_000_020,
            },
          },
        };
      },
      async refreshSession() {
        refreshed = true;
        return {
          data: {
            session: {
              access_token: 'sb-jwt-fresh-token',
              expires_at: 1_700_003_600,
            },
          },
        };
      },
    }),
  });

  assert.equal(refreshed, true);
  assert.equal(token, 'sb-jwt-fresh-token');
});

test('todas as Serverless Functions em api/ usam extensões explícitas nos imports relativos transitivos (compatibilidade ESM Vercel)', () => {
  const visited = new Set<string>();
  const missingExtensions: string[] = [];

  const scanFile = (filePath: string) => {
    const abs = path.resolve(filePath);
    if (visited.has(abs) || !fs.existsSync(abs)) return;
    visited.add(abs);

    const source = fs.readFileSync(abs, 'utf8');
    const re =
      /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(source)) !== null) {
      const spec = match[1];
      if (!/\.(ts|tsx|js|mjs|cjs|json)$/.test(spec)) {
        missingExtensions.push(`${path.relative(process.cwd(), abs)} -> ${spec}`);
      }
      const candidate = path.resolve(path.dirname(abs), spec);
      const resolved = fs.existsSync(candidate)
        ? candidate
        : fs.existsSync(`${candidate}.ts`)
          ? `${candidate}.ts`
          : candidate;
      if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
        scanFile(resolved);
      }
    }
  };

  const walkApi = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walkApi(full);
      } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
        scanFile(full);
      }
    }
  };

  walkApi(path.resolve(process.cwd(), 'api'));

  assert.ok(visited.size >= 11, 'esperava inspecionar ao menos 11 arquivos de API');
  assert.deepEqual(
    missingExtensions,
    [],
    `Imports sem extensão quebram Serverless Functions ESM na Vercel: ${missingExtensions.join(', ')}`,
  );
});
