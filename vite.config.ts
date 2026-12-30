import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { APP_VERSION } from './src/config/appVersion.ts';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

function buildVersionJsonPayload(buildId: string, builtAt: string): string {
  return JSON.stringify(
    {
      version: APP_VERSION,
      buildId,
      builtAt,
      releasedAt: builtAt,
    },
    null,
    2,
  );
}

function shouldWritePublicVersionFile(
  filePath: string,
  expectedBuildId: string,
): boolean {
  try {
    if (!fs.existsSync(filePath)) return true;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as {
      version?: string;
      buildId?: string;
    };
    return parsed?.version !== APP_VERSION || parsed?.buildId !== expectedBuildId;
  } catch {
    return true;
  }
}

export default defineConfig(({ command }) => {
  const builtAt = new Date().toISOString();
  const buildId =
    command === 'build'
      ? `${APP_VERSION}-${Date.now().toString(36)}`
      : `dev-${APP_VERSION}`;

  return {
    define: {
      __APP_BUILD_ID__: JSON.stringify(buildId),
    },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'emit-app-version-json',
        configResolved(): void {
          const publicDir = path.resolve(rootDir, 'public');
          const versionFile = path.resolve(publicDir, 'version.json');
          if (
            fs.existsSync(publicDir) &&
            (command === 'build' ||
              shouldWritePublicVersionFile(versionFile, buildId))
          ) {
            fs.writeFileSync(
              versionFile,
              buildVersionJsonPayload(buildId, builtAt),
              'utf-8',
            );
          }
        },
        closeBundle(error?: Error): void {
          if (error) return;
          const distDir = path.resolve(rootDir, 'dist');
          if (fs.existsSync(distDir)) {
            fs.writeFileSync(
              path.resolve(distDir, 'version.json'),
              buildVersionJsonPayload(buildId, builtAt),
              'utf-8',
            );
          }
        },
      },
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.ts',
        registerType: 'autoUpdate',
        manifest: false,
        includeAssets: [
          'icon.svg',
          'mq-favicon-64-v4.png',
          'mq-apple-touch-180-v4.png',
          'mq-logo-192-v4.png',
          'mq-logo-512-v4.png',
          'mq-logo-maskable-512-v4.png',
          'favicon.png',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        injectManifest: {
          rollupFormat: 'iife',
          globPatterns: ['**/*.{ico,png,svg,woff,woff2}'],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        },
        devOptions: {
          enabled: false,
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (!id.includes('node_modules')) return undefined;
            if (id.includes('@supabase')) return 'vendor-supabase';
            if (id.includes('motion')) return 'vendor-motion';
            if (id.includes('lucide-react')) return 'vendor-icons';
            if (id.includes('react-dom') || id.includes('/react/')) {
              return 'vendor-react';
            }
            return undefined;
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
