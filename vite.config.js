import { cpSync } from 'node:fs'
cpSync('node_modules/@mediapipe/tasks-vision/wasm', 'public/wasm', {
  recursive: true,
})

// The app only ever loads the NSFWJS MobileNetV2 model. The package entry point
// registers all three variants, and Vite then emits every weight shard of the two
// unused ones (about 34 MB of JavaScript nobody downloads, but that would be
// pushed and deployed). This resolves the bare `nsfwjs` import to a tiny module
// built from the package's own `core` and single-model entry points instead.
const NSFW_ONLY_MOBILENET = '\0nsfwjs-mobilenet-only'
const nsfwMobileNetOnly = {
  name: 'nsfwjs-mobilenet-only',
  enforce: 'pre',
  resolveId: (id) => (id === 'nsfwjs' ? NSFW_ONLY_MOBILENET : null),
  load: (id) =>
    id === NSFW_ONLY_MOBILENET
      ? `import { load as loadCore } from 'nsfwjs/core'
import { MobileNetV2Model } from 'nsfwjs/models/mobilenet_v2'
export const load = (name = 'MobileNetV2', options) =>
  loadCore(name, { ...options, modelDefinitions: [MobileNetV2Model] })`
      : null,
}

export default {
  // GitHub Pages serves from /<repo>/, so the Pages build sets BASE.
  base: process.env.BASE || '/',
  plugins: [nsfwMobileNetOnly],
  // Pre-bundle what the shim imports, so the dev server does not discover it
  // mid-analysis and reload the page.
  optimizeDeps: { include: ['nsfwjs/core', 'nsfwjs/models/mobilenet_v2'] },
  build: {
    rollupOptions: {
      output: {
        // A virtual module's "\0" prefix would become a leading "_" in its chunk
        // name, and GitHub Pages (Jekyll) silently drops files starting with "_".
        chunkFileNames: (chunk) =>
          'assets/' + chunk.name.replace(/^[_.]+/, '') + '-[hash].js',
      },
    },
  },
  server: {
    host: '127.0.0.1',
    proxy: { '/api': 'http://127.0.0.1:8787' },
  },
  preview: { proxy: { '/api': 'http://127.0.0.1:8787' } },
}
