// «Üben» on the website (src/ueben-site): the app's clip player as a static page in site/ueben/,
// which GitHub Pages serves verbatim – so the build output is committed, like site/index.html.
//
//   VITE_UEBEN_CLIPS_URL=https://<bucket> pnpm build:ueben-site
//
// The app's stylesheet and fonts come along (one look in both hosts); its copy catalogue does
// not – appConfig is aliased to the player's own strings (src/ueben-site/appConfig.ts).
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolveCustomMedia } from './src/lib/breakpoints.ts'

export default defineConfig({
  root: 'src/ueben-site',
  base: './',
  // the app's public/ is the app's; the page needs none of it
  publicDir: false,
  resolve: {
    alias: [{ find: /^.*\/config\/appConfig$/, replacement: resolve('src/ueben-site/appConfig.ts') }],
  },
  // the breakpoints' custom media, as in vite.config · customMedia
  css: { postcss: { plugins: [{ postcssPlugin: 'kp-custom-media', AtRule: { media(rule: { params: string }) { rule.params = resolveCustomMedia(rule.params) } } }] } },
  plugins: [react()],
  build: { outDir: resolve('site/ueben'), emptyOutDir: true, sourcemap: false },
})
