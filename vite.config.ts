import crypto from 'node:crypto'
import react from '@vitejs/plugin-react'
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, type Plugin } from 'vite'

/**
 * Ships the Pyodide Python interpreter with the app (served at /pyodide/), so
 * running Python code blocks works offline.
 */
const PYODIDE_FILES: Record<string, string> = {
  'pyodide.mjs': 'text/javascript',
  'pyodide.asm.mjs': 'text/javascript',
  'pyodide.asm.wasm': 'application/wasm',
  'python_stdlib.zip': 'application/zip',
  'pyodide-lock.json': 'application/json',
}

function pyodideAssets(): Plugin {
  const dir = path.resolve(__dirname, 'node_modules/pyodide')
  return {
    name: 'marginalia-pyodide-assets',
    configureServer(server) {
      server.middlewares.use('/pyodide', (req, res, next) => {
        const file = (req.url ?? '').split('?')[0].replace(/^\//, '')
        const type = PYODIDE_FILES[file]
        if (!type) return next()
        res.setHeader('Content-Type', type)
        fs.createReadStream(path.join(dir, file)).pipe(res)
      })
    },
    generateBundle() {
      // The phone viewer doesn't run code, so it doesn't ship Python.
      if (process.env.VITE_VIEWER === '1') return
      for (const file of Object.keys(PYODIDE_FILES)) {
        this.emitFile({ type: 'asset', fileName: `pyodide/${file}`, source: fs.readFileSync(path.join(dir, file)) })
      }
    },
  }
}

/**
 * Web apps: write the list of every built file (and a build id) into sw.js,
 * so the installed app downloads everything up front and works fully offline.
 * The desktop app doesn't use the service worker.
 */
function precacheList(): Plugin {
  let outDir = 'dist'
  return {
    name: 'marginalia-precache',
    apply: 'build',
    configResolved(c) {
      outDir = c.build.outDir
    },
    closeBundle() {
      const root = path.resolve(__dirname, outDir)
      const sw = path.join(root, 'sw.js')
      if (!fs.existsSync(sw)) return
      const files: string[] = []
      const walk = (dir: string, rel: string) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = rel ? `${rel}/${e.name}` : e.name
          if (e.isDirectory()) {
            // Another app built into a subfolder (the editor in app/) has its own worker.
            if (fs.existsSync(path.join(dir, e.name, 'sw.js'))) continue
            walk(path.join(dir, e.name), p)
          } else if (!/^(sw\.js|.*\.map)$/.test(e.name) && !p.endsWith('.map') && !p.startsWith('ort/')) files.push(p)
        }
      }
      walk(root, '')
      const build = crypto.createHash('sha256').update(files.map((f) => f + fs.statSync(path.join(root, f)).size).join('|')).digest('hex').slice(0, 12)
      const src = fs
        .readFileSync(sw, 'utf8')
        .replace("const BUILD = 'dev'", `const BUILD = '${build}'`)
        .replace('const PRECACHE = []', `const PRECACHE = ${JSON.stringify(files.map((f) => `./${f}`))}`)
        .replace("const ORT_VERSION = 'dev'", `const ORT_VERSION = '${ORT_VERSION}'`)
      fs.writeFileSync(sw, src)
    },
  }
}

/**
 * ONNX Runtime's WebAssembly engine for handwriting-to-maths (served at /ort/,
 * shipped with the app so recognition works offline). Not in the read-only viewer.
 */
const ORT_FILES: Record<string, string> = {
  'ort-wasm-simd-threaded.wasm': 'application/wasm',
  'ort-wasm-simd-threaded.mjs': 'text/javascript',
  // With WebGPU (the graphics-chip engine on tablets)
  'ort-wasm-simd-threaded.asyncify.wasm': 'application/wasm',
  'ort-wasm-simd-threaded.asyncify.mjs': 'text/javascript',
}
const ORT_VERSION = (JSON.parse(fs.readFileSync(path.resolve(__dirname, 'node_modules/onnxruntime-web/package.json'), 'utf8')) as { version: string }).version

function ortAssets(): Plugin {
  const dir = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist')
  return {
    name: 'marginalia-ort-assets',
    configureServer(server) {
      server.middlewares.use('/ort', (req, res, next) => {
        const file = (req.url ?? '').split('?')[0].replace(/^\//, '')
        const type = ORT_FILES[file]
        if (!type) return next()
        res.setHeader('Content-Type', type)
        // Thread workers must be isolated like the page, or they can't share memory.
        res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless')
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
        fs.createReadStream(path.join(dir, file)).pipe(res)
      })
    },
    generateBundle() {
      if (process.env.VITE_VIEWER === '1') return
      for (const file of Object.keys(ORT_FILES)) {
        this.emitFile({ type: 'asset', fileName: `ort/${file}`, source: fs.readFileSync(path.join(dir, file)) })
      }
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  // GitHub Pages serves the viewer from /<repo>/; the desktop app uses /.
  base: process.env.VITE_BASE ?? '/',
  plugins: [react(), pyodideAssets(), ortAssets(), precacheList()],
  // Tauri expects a fixed port; a desktop app ships one bundle, so large chunks are fine.
  // Cross-origin isolation lets handwriting recognition use several CPU threads.
  server: { port: 5173, strictPort: true, headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' } },
  clearScreen: false,
  build: { chunkSizeWarningLimit: 4000 },
  worker: { format: 'es' },
})
