// ESLint for ProjectHub (the root config does not see .vue files or this app).
// Errors are for real bugs only (undefined names, duplicate keys, unreachable code,
// mutated props, broken templates). Style and hygiene rules are warnings, so
// `npm run lint` (which fails on errors only) stays usable as a CI gate.
import js from '@eslint/js'
import pluginVue from 'eslint-plugin-vue'
import globals from 'globals'

const NC_GLOBALS = {
  OC: 'readonly',
  OCA: 'readonly',
  OCP: 'readonly',
  t: 'readonly',
  n: 'readonly',
}

// Rules from the recommended sets that flag hygiene rather than defects.
const HYGIENE_AS_WARN = {
  'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
  'no-empty': ['warn', { allowEmptyCatch: true }],
  'no-useless-escape': 'warn',
  'no-prototype-builtins': 'warn',
  'no-control-regex': 'warn',
  'no-regex-spaces': 'warn',
  'vue/multi-word-component-names': 'off',
  'vue/no-unused-vars': 'warn',
  'vue/no-unused-components': 'warn',
}

export default [
  // js/ is Vite output except the two hand-written scripts that are tracked.
  { ignores: ['node_modules/**', 'coverage/**', 'js/**', '!js/projecthub-widgets.js', '!js/projecthub-talk.js'] },
  js.configs.recommended,
  ...pluginVue.configs['flat/essential'],
  {
    files: ['src/**/*.{js,vue}', 'js/**/*.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.browser, ...NC_GLOBALS },
    },
    rules: HYGIENE_AS_WARN,
  },
  {
    // Hand-written classic scripts loaded by Nextcloud's script loader.
    files: ['js/projecthub-widgets.js', 'js/projecthub-talk.js'],
    languageOptions: { sourceType: 'script' },
  },
  {
    files: ['src/**/*.test.js', 'src/**/__tests__/**', 'src/lib/testMetrics.js'],
    languageOptions: { globals: { ...globals.node, ...globals.vitest } },
  },
  {
    files: ['tests/**/*.mjs', '*.config.{js,mjs}', 'eslint.config.js'],
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: { ...globals.node },
    },
    rules: HYGIENE_AS_WARN,
  },
]
