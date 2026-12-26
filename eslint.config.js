import { antfu } from '@antfu/eslint-config'

export default antfu({
  vue: true,
  typescript: true,
  markdown: false,
  yaml: false,
  toml: false,
  pnpm: false,
  jsonc: false,
  formatters: false,
  ignores: [
    'dist/**',
    'coverage/**',
    '.pnpm-store/**',
    '.pnpm-home/**',
    '.agent-handoff/**',
  ],
  stylistic: {
    indent: 2,
    quotes: 'single',
  },
  rules: {
    'no-console': 'off',
    'no-cond-assign': 'off',
    'no-alert': 'off',
    'node/prefer-global/process': 'off',
    'antfu/no-top-level-await': 'off',
    'antfu/if-newline': 'off',
    'antfu/reasonable-newline': 'off',
    'ts/method-signature-style': 'off',
    'ts/consistent-type-definitions': 'off',
    'vue/custom-event-name-casing': 'off',
  },
})
