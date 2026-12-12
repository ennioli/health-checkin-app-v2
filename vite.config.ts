import { execSync } from 'node:child_process'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// GitHub Pages serves this project from a repository subpath. Base, manifest
// scope, and service-worker scope must all agree or the installed app breaks
// in production while working fine on the dev origin.
const BASE = '/health-checkin-app-v2/'

// Trusted local HTTPS for on-device iPhone testing. iOS only registers a
// service worker behind a certificate it trusts, so a self-signed cert is not
// enough — generate these with mkcert (see README) and the dev server picks
// them up automatically.
const certDir = resolve(import.meta.dirname, 'certs')
const keyPath = resolve(certDir, 'dev-key.pem')
const certPath = resolve(certDir, 'dev-cert.pem')
const https =
  existsSync(keyPath) && existsSync(certPath)
    ? { key: readFileSync(keyPath), cert: readFileSync(certPath) }
    : undefined

// Stamped into the bundle so 關於 can prove which commit is running. CI builds
// from the pushed commit (actions/checkout provides .git), so production always
// shows the deployed SHA; outside a git repo the stamp falls back to 'dev'.
const buildId = (() => {
  try {
    const sha = execSync('git rev-parse --short HEAD', { cwd: import.meta.dirname })
      .toString()
      .trim()
    return `${sha}・${new Date().toISOString().slice(0, 10)}`
  } catch {
    return 'dev'
  }
})()

// `vite build --mode server` (npm run build:server) makes the home-server build: served from the root of its own
// origin next to its /api, storage through src/lib/db-server.ts instead of IndexedDB, and no service worker. The
// default build (GitHub Pages) is unchanged.
export default defineConfig(({ mode }) => {
  const serverBuild = mode === 'server'
  return {
    base: serverBuild ? '/' : BASE,
    server: { https },
    define: { __BUILD_ID__: JSON.stringify(buildId) },
    resolve: serverBuild
      ? {
          alias: [
            // './lib/db' and '../lib/db' → the server layer (same exports).
            { find: /^(\.{1,2}\/(?:[\w-]+\/)*lib)\/db$/, replacement: '$1/db-server' },
            {
              find: 'virtual:pwa-register/react',
              replacement: resolve(import.meta.dirname, 'src/lib/pwa-register-stub.ts'),
            },
          ],
        }
      : undefined,
    build: serverBuild ? { outDir: 'dist-server', emptyOutDir: true } : undefined,
    plugins: [
      react(),
      ...(serverBuild
        ? []
        : [
            VitePWA({
              // 'prompt', never 'autoUpdate': a new service worker must not take over
              // mid-edit and discard input the user has not submitted yet.
              registerType: 'prompt',
              injectRegister: 'auto',
              includeAssets: ['apple-touch-icon.png'],
              manifest: {
                name: 'Health Check-in',
                short_name: 'Check-in',
                description: '每日健康簽到：睡眠、飲食、體重、運動、心境',
                lang: 'zh-TW',
                start_url: BASE,
                scope: BASE,
                display: 'standalone',
                orientation: 'any',
                // The shared web theme's --paper (pocs/theme/web/theme.css in my-poc).
                background_color: '#dcebd8',
                theme_color: '#dcebd8',
                icons: [
                  { src: 'icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
                  { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
                  { src: 'icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
                ],
              },
              workbox: {
                globPatterns: ['**/*.{js,css,html,png,svg,woff2}'],
                // 芫荽 (public/fonts/iansui.woff2) is ~2.9 MB; Workbox skips anything
                // over 2 MiB by default, which would leave the iPhone without it offline.
                maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
                navigateFallback: `${BASE}index.html`,
                cleanupOutdatedCaches: true,
              },
              devOptions: { enabled: true, type: 'module', navigateFallback: 'index.html' },
            }),
          ]),
    ],
    test: {
      environment: 'node',
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.ts'],
    },
  }
})
