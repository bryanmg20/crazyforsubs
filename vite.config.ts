import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const entry = process.env.VITE_ENTRY;

function copyManifestPlugin(): Plugin {
  return {
    name: 'copy-manifest',
    closeBundle() {
      const distDir = resolve(__dirname, 'dist');
      mkdirSync(distDir, { recursive: true });
      copyFileSync(resolve(__dirname, 'manifest.json'), resolve(distDir, 'manifest.json'));

      const iconsSrcDir = resolve(__dirname, 'icons');
      const iconsDistDir = resolve(distDir, 'icons');
      mkdirSync(iconsDistDir, { recursive: true });
      for (const size of [16, 32, 48, 128]) {
        const fileName = `icon-${size}.png`;
        copyFileSync(resolve(iconsSrcDir, fileName), resolve(iconsDistDir, fileName));
      }
    },
  };
}

function createClassicScriptConfig(
  entryPath: string,
  name: string,
  fileName: string,
) {
  return defineConfig({
    build: {
      outDir: resolve(__dirname, 'dist'),
      emptyOutDir: false,
      target: 'es2022',
      lib: {
        entry: resolve(__dirname, entryPath),
        formats: ['iife'],
        name,
        fileName: () => fileName,
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });
}

export default entry === 'content'
  ? createClassicScriptConfig(
      'src/entrypoints/content/content.ts',
      'CrazyForSubsContent',
      'content.js',
    )
  : entry === 'page-bridge'
    ? createClassicScriptConfig(
        'src/adapters/netflix/page-bridge.ts',
        'CrazyForSubsBridge',
        'page-bridge.js',
      )
    : defineConfig({
        root: resolve(__dirname, 'src/entrypoints'),
        base: './',
        plugins: [copyManifestPlugin()],
        build: {
          outDir: resolve(__dirname, 'dist'),
          emptyOutDir: true,
          target: 'es2022',
          rollupOptions: {
            input: {
              'sidepanel/index': resolve(__dirname, 'src/entrypoints/sidepanel/index.html'),
              'service-worker': resolve(
                __dirname,
                'src/entrypoints/background/service-worker.ts',
              ),
            },
            output: {
              entryFileNames: '[name].js',
              chunkFileNames: 'chunks/[name]-[hash].js',
              assetFileNames: 'assets/[name]-[hash][extname]',
            },
          },
        },
      });
