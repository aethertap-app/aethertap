import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

/** The server the dev interface talks to: `cargo run -- --data .dev/data`. */
const server = 'http://localhost:8380'

/** Writes the list of the files the interface is made of, which the Android app reads to keep them all
 * for when the server is out of reach. Exporting is for computers, so its runtime and models are
 * left out. */
function appFiles(): Plugin {
  return {
    name: 'app-files',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter(
        (f) => f !== 'index.html' && !f.endsWith('.wasm') && !/\b(ort|upscaler|export-worker)[.-]/.test(f),
      )
      for (const entry of readdirSync('public', { recursive: true, withFileTypes: true })) {
        const file = path.relative('public', path.join(entry.parentPath, entry.name))
        if (entry.isFile() && !file.startsWith('models')) files.push(file)
      }
      // The app keeps the licences the build writes too, though they are emitted after this list.
      files.push('licenses.md')
      this.emitFile({
        type: 'asset',
        fileName: 'app-files.json',
        source: JSON.stringify(files.sort().map((f) => `/${f}`)),
      })
    },
  }
}

/** The printing code for the browser, built from `print/`. A build that made it beforehand, as the
 * image's does, names the file in PRINT_WASM. */
const root = path.resolve(import.meta.dirname, '..')
const printCode =
  process.env.PRINT_WASM ?? path.join(root, 'target/wasm32-unknown-unknown/wasm/aethertap_print_wasm.wasm')

function buildPrintCode(): Plugin {
  return {
    name: 'print-code',
    apply: () => !process.env.PRINT_WASM && !process.env.VITEST,
    buildStart() {
      const args = '--profile wasm --target wasm32-unknown-unknown -p aethertap-print-wasm'
      execFileSync('cargo', ['build', '--locked', ...args.split(' ')], { cwd: root, stdio: 'inherit' })
    },
  }
}

/** The interface's version, read here alone so the rest of package.json stays out of the bundle. */
const version = JSON.parse(readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf8')).version

export default defineConfig({
  plugins: [react(), tailwindcss(), buildPrintCode(), appFiles()],
  // The worker loads the upscaling runtime only when a print asks for it, which takes a module.
  worker: { format: 'es' },
  // The licences of the bundled packages and the fonts, written for the public downloads.
  build: { license: { fileName: 'licenses.md' } },
  define: { __APP_VERSION__: JSON.stringify(version) },
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(import.meta.dirname, 'src') },
      // With what follows the name, such as `?url`, left as it is.
      { find: /^aethertap-print\.wasm/, replacement: printCode },
    ],
  },
  server: {
    port: 5173,
    // fs.allow replaces Vite's default list, so web/ is named beside the attributions list at the
    // repository's root and the printing code; nothing else outside web/ is served.
    fs: { allow: [import.meta.dirname, path.join(root, 'ATTRIBUTIONS.md'), printCode] },
    proxy: { '/api': server, '/img': server },
  },
})
