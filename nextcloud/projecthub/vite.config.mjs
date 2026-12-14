import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'

// Independent bundles, one per BUILD_ENTRY:
//   js/projecthub-home.mjs + js/chunks/*.mjs (+ css/projecthub-home.css) -> Vue project home
//   js/projecthub-collectives-redirect.js              -> tiny standalone redirect
//   js/projecthub-bar.js                               -> project bar for Collectives / Talk / Files
//   js/projecthub-search.js                            -> header search field, every page (1.45.0)
//   js/projecthub-options.js (+ css/projecthub-options.css) -> Group options page
// All of them are gitignored; they are built at deploy (npm ci && npm run build).
//
// The home entry is an ES module so the tabs can be code-split. Nextcloud 34 needs no PHP
// change for that: Util::addScript('projecthub', 'projecthub-home') resolves
// js/projecthub-home.mjs before .js (JSResourceLocator::appendScriptIfExist), emits it as
// <script type="module" nonce=...>, and adds an import map from the bare entry URL to its
// ?v= URL, so a chunk that imports the entry shares its module instance. Chunk names carry a
// content hash, so they stay correct under nginx's caching. The CSP's 'strict-dynamic' trusts
// imports made by the nonce'd entry. Vite's modulepreload helper is off: it would insert
// <link> tags the CSP is not known to allow. Lazy CSS still goes through the helper, which
// adds only <link rel=stylesheet> tags (with the page nonce).
// The other entries stay classic IIFE scripts.
const entry = process.env.BUILD_ENTRY || 'home'
const redirect = entry === 'redirect'
const bar = entry === 'bar'
const search = entry === 'search'
const options = entry === 'options' // js/projecthub-options.js + css/projecthub-options.css (Group options page)
const home = !redirect && !bar && !search && !options
const r = (p) => fileURLToPath(new URL(p, import.meta.url))

// Vite emits the CSS of a static (non-entry) chunk as its own file and only preloads it for
// dynamic imports. The home entry imports some shared components statically (HillChart's
// <style> is one), so that CSS would never load on first paint. Fold the CSS of every chunk
// in the entry's static import closure into the entry sheet, which keeps its name. Lazy
// chunks keep their own sheet, which their dynamic import preloads.
function foldStaticCss() {
  let folded = []
  return {
    name: 'projecthub-fold-static-css',
    apply: 'build',
    // After Vite's CSS plugin, which fills the preload lists this plugin edits.
    enforce: 'post',
    generateBundle(_options, bundle) {
      const entry = bundle['js/projecthub-home.mjs']
      const sheet = bundle['css/projecthub-home.css']
      if (!entry || !sheet || sheet.type !== 'asset') throw new Error('foldStaticCss: home entry or sheet missing')
      const seen = new Set([entry.fileName])
      const queue = [...entry.imports]
      const found = new Map()
      while (queue.length) {
        const file = queue.shift()
        if (seen.has(file)) continue
        seen.add(file)
        const chunk = bundle[file]
        if (!chunk || chunk.type !== 'chunk') continue
        queue.push(...chunk.imports)
        const prefix = `css/chunks/${chunk.name}-`
        for (const name of Object.keys(bundle)) {
          if (name.startsWith(prefix) && name.endsWith('.css')) found.set(name, bundle[name].source)
        }
      }
      if (!found.size) return
      sheet.source = `${[...found.values()].join('\n')}\n${sheet.source}`
      folded = [...found.keys()]
      for (const name of folded) delete bundle[name]
    },
    // Lazy chunks still name the folded sheets in their preload lists. Those lists are indexed
    // (__vite__mapDeps), so removing an entry would shift every later index and load the wrong
    // sheet. Instead each folded sheet is written as an empty file: the index stays valid, the
    // preload resolves, and its rules are already in the entry sheet.
    writeBundle(options) {
      for (const name of folded) {
        const file = path.join(options.dir, name)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, '')
      }
    },
  }
}

export default defineConfig({
  plugins: redirect || bar || search ? [] : home ? [vue(), foldStaticCss()] : [vue()],
  // Relative base for home: Vite's preload helper then resolves lazy chunk CSS against
  // import.meta.url. The default '/' would request /css/chunks/*.css from the site root,
  // which 404s under Nextcloud and rejects the tab's import.
  base: home ? './' : undefined,
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: '.',
    emptyOutDir: false,
    // Home: the lazy tabs and dialogs ship their own CSS, loaded by the preload helper with
    // their chunk. The other entries are single IIFE sheets.
    cssCodeSplit: home,
    sourcemap: false,
    modulePreload: false,
    // Home is an app build, not a library build: Vite keeps whitespace in ES library output.
    lib: home ? false : {
      entry: redirect ? r('src/collectives-redirect.js') : bar ? r('src/bar/bar.js') : search ? r('src/search/headerSearch.js') : r('src/options/main.js'),
      name: redirect ? 'ProjectHubRedirect' : bar ? 'ProjectHubBar' : search ? 'ProjectHubSearch' : 'ProjectHubOptions',
      formats: ['iife'],
      fileName: () => (redirect ? 'js/projecthub-collectives-redirect.js' : bar ? 'js/projecthub-bar.js' : search ? 'js/projecthub-search.js' : 'js/projecthub-options.js'),
      cssFileName: 'css/projecthub-options',
    },
    rolldownOptions: home
      ? {
          input: r('src/main.js'),
          // 'strict' keeps the entry from exporting code to the chunks: shared code goes to
          // its own hashed chunk, so no chunk imports the entry, and the bundle does not rely on
          // Nextcloud's import map to avoid a second copy of the app (which would mount twice).
          preserveEntrySignatures: 'strict',
          // No hash on the entry: Nextcloud loads it by name and versions it with ?v=.
          // Chunks are only ever imported by relative URL, so they carry a content hash.
          output: {
            format: 'es',
            entryFileNames: 'js/projecthub-home.mjs',
            chunkFileNames: 'js/chunks/[name]-[hash].mjs',
            // Shared code that the entry needs at first paint (Vue, axios, the api and
            // format helpers, HillChart, PhIcon) is one chunk, so the first load is three
            // scripts instead of a dozen. Nothing lazy is listed: a lazy-only module in this
            // group would be fetched with the entry. Dependencies are included by default.
            codeSplitting: {
              groups: [
                {
                  name: 'ph-core',
                  test: /node_modules[\\/](vue|@vue|axios|@nextcloud[\\/](axios|initial-state))[\\/]|[\\/]src[\\/](api\.js|lib[\\/](avatar|format|useFocusTrap|crosslinks)\.js|components[\\/](PhIcon\.vue|office[\\/]officeApi\.js|hill[\\/]HillChart\.vue))$|preload-helper|export-helper|rolldown[\\/]runtime/,
                },
              ],
            },
            // The entry sheet keeps its name (PHP loads it by Util::addStyle). Every other
            // stylesheet is a lazy chunk's and gets a content hash.
            assetFileNames: (info) => {
              const names = info.names || []
              if (names.includes('main.css')) return 'css/projecthub-home.css'
              if (names.some((n) => n.endsWith('.css'))) return 'css/chunks/[name]-[hash][extname]'
              return 'js/chunks/[name]-[hash][extname]'
            },
          },
        }
      : {},
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.js'],
    // @nextcloud/vue ships CSS imports inside its ESM components; Node cannot load
    // them externally, so let vitest transform the package.
    server: { deps: { inline: [/@nextcloud\/vue/] } },
  },
})
