import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import prettier from 'eslint-config-prettier'

export default tseslint.config(
  // Generated ShadCN components and build output are not ours to lint.
  { ignores: ['dist', 'src/components/ui'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      // Enforce the frontend standard (docs/frontend.md §10).
      // §4: server calls go through the typed client in src/lib/api, never raw fetch.
      'no-restricted-globals': [
        'error',
        {
          name: 'fetch',
          message: 'Use the typed api client in src/lib/api, not fetch. See docs/frontend.md §4.',
        },
      ],
      // §8: never vh units - they break mobile/iPad layouts; use dvh/svh.
      // Best-effort: matches string-literal classNames; template literals are review-enforced.
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Literal[value=/(^|\\s)(h|min-h|max-h)-screen(\\s|$)/]',
          message: 'Never use vh/h-screen - use dvh/svh. See docs/frontend.md §8.',
        },
        {
          selector: 'Literal[value=/\\[[0-9.]+vh\\]/]',
          message: 'Never use vh units - use dvh/svh. See docs/frontend.md §8.',
        },
      ],
    },
  },
  // §3: named exports only in our components and pages (ui/ is generated and ignored).
  // Repeats the vh selectors because ESLint replaces (not merges) a rule's options.
  {
    files: ['src/components/**/*.{ts,tsx}', 'src/pages/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ExportDefaultDeclaration',
          message: 'Use a named export, not a default export. See docs/frontend.md §3.',
        },
        {
          selector: 'Literal[value=/(^|\\s)(h|min-h|max-h)-screen(\\s|$)/]',
          message: 'Never use vh/h-screen - use dvh/svh. See docs/frontend.md §8.',
        },
        {
          selector: 'Literal[value=/\\[[0-9.]+vh\\]/]',
          message: 'Never use vh units - use dvh/svh. See docs/frontend.md §8.',
        },
      ],
    },
  },
  // The api client is the one place fetch is allowed.
  {
    files: ['src/lib/api/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-globals': 'off',
    },
  },
  // Turn off formatting rules that Prettier owns.
  prettier,
)
