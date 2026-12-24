import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import kp from './scripts/eslint-kp.mjs'

// Flat config. Mirrors the backend's ruff gate: the build/CI runs `pnpm lint`.
// The high-value rule for this codebase is react-hooks (rules-of-hooks as an error,
// exhaustive-deps as a warning so the intentional one-time-init suppressions stay
// explicit). TS/style findings are warnings — they surface without wedging CI.
// The UI reaches the backend through ONE door, src/lib/incidents (see its header).
const API_DOOR = {
  regex: '/lib/api/(incidents|workspace|workspaceSync|events|media|divera|personnel|geo|objects|reference)$',
  message: "Import it from 'lib/incidents' – the UI's one entry point to the backend calls.",
}
// Base UI is wrapped once, in src/lib/overlays: focus, scroll-lock, Esc and theming live there.
const OVERLAY_DOOR = {
  group: ['@base-ui/react', '@base-ui/react/*'],
  message: 'Use the wrappers in src/lib/overlays (Sheet, Overlay, ConfirmCard, Menu, Popover) – docs/ui-conventions.md · Overlays.',
}
const TESTS = ['src/**/*.test.{ts,tsx}', 'src/**/*.setup.tsx']

export default tseslint.config(
  // `.claude` holds transient agent worktrees (full repo copies) that must not be linted.
  // `src/lib/api/schema.d.ts` is generated (`pnpm openapi:types`) and checked by its own test.
  { ignores: ['dist', 'dist-app', 'dist-android', 'dev-dist', 'android/**/build', 'android/app/src/main/assets/public', 'ios/App/App/public', 'coverage', 'reports', '.x-stryker-tmp', 'node_modules', '.claude', 'src/lib/api/schema.d.ts'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.es2021 },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
      kp,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // rules-of-hooks is the non-negotiable correctness rule → stays an error.
      'react-hooks/rules-of-hooks': 'error',
      // exhaustive-deps + the React-Compiler static rules (immutability, purity,
      // set-state-in-effect, refs, preserve-manual-memoization) flag real cleanup. They are
      // warnings, and the per-rule ratchet holds their counts (scripts/lint-ratchet.mjs ·
      // scripts/eslint-baseline.json): a count may go down, never up.
      'react-hooks/exhaustive-deps': 'warn',
      'react-hooks/immutability': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/preserve-manual-memoization': 'warn',
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      // console.error/warn are intentional (ErrorBoundary, load failures); ban only log/debug.
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      // the codebase deliberately uses side-effecting ternaries / short-circuits as statements.
      '@typescript-eslint/no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
      // only flag when EVERY destructured binding could be const (some share a let reassignment).
      'prefer-const': ['error', { destructuring: 'all' }],
      // a warning the ratchet counts (scripts/eslint-baseline.json) – surface, don't block.
      '@typescript-eslint/no-explicit-any': 'warn',
      // a `!` is a cast the compiler cannot check; lint is not type-aware, so nothing else counts
      // them – the ratchet holds the number (sweep 23.10.2026, B.13). Tests are exempt below.
      '@typescript-eslint/no-non-null-assertion': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      // every minted id carries its kind and sorts by time – docs/sync-and-offline.md
      'no-restricted-properties': ['error', { property: 'randomUUID', message: 'Mint ids with newId(prefix) from src/lib/ids.ts – docs/sync-and-offline.md.' }],
      'kp/disable-reason': 'warn',
    },
  },
  // Product code (not src/lib, not tests): effects and timers go through named src/lib helpers
  // (ratcheted warnings), screen text through appConfig.copy (an error since its count hit 0,
  // 22.11.2026) – scripts/eslint-kp.mjs.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/lib/**', ...TESTS],
    rules: { 'kp/no-raw-effect': 'warn', 'kp/no-raw-timer': 'warn' },
  },
  {
    files: ['src/**/*.tsx'],
    ignores: TESTS,
    rules: { 'kp/no-literal-copy': 'error' },
  },
  // A field that writes on blur writes its draft when it goes without one, too (lib/useFieldDraft;
  // UX pattern sweep 29.11.2026) – a ratcheted warning while older fields remain.
  {
    files: ['src/**/*.tsx'],
    ignores: TESTS,
    rules: { 'kp/blur-commit-draft': 'warn' },
  },
  // Where a Trupp stands is asked in one place. The merge weighs two versions of the raw fields.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/lib/truppPhase.ts', 'src/lib/mergeWorkspace.ts', ...TESTS],
    rules: { 'kp/trupp-phase': 'error' },
  },
  // test files run under node + vitest globals
  {
    files: ['**/*.test.{ts,tsx}'],
    languageOptions: { globals: { ...globals.node } },
    // a fixture's `!` asserts what the test just arranged; a wrong one fails the test itself
    rules: { '@typescript-eslint/no-non-null-assertion': 'off' },
  },
  // The two doors. src/lib/overlays is the one importer of Base UI, tests included. src/lib is the
  // data layer and imports lib/api/* directly, and a test may import its module under test from
  // anywhere. The second block overrides the first (same rule) where both match, so it names both.
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/lib/overlays/**'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [OVERLAY_DOOR] }],
      // no-restricted-imports does not see `import()`
      'no-restricted-syntax': ['error', { selector: 'ImportExpression[source.value=/^@base-ui\\u002Freact/]', message: OVERLAY_DOOR.message }],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/lib/**', ...TESTS],
    rules: { 'no-restricted-imports': ['error', { patterns: [API_DOOR, OVERLAY_DOOR] }] },
  },
  // The Node scripts (CI gates, the house plugin, the ratchets): plain JS, so the recommended rules
  // only; the root build configs are .ts and go through the first block.
  {
    files: ['scripts/**/*.mjs'],
    extends: [js.configs.recommended],
    languageOptions: { ecmaVersion: 2024, globals: { ...globals.node } },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }] },
  },
  // Playwright e2e: node, and a fixture's `use` callback is Playwright's, not React's hook
  {
    files: ['e2e/**/*.ts'],
    languageOptions: { globals: { ...globals.node } },
    rules: { 'react-hooks/rules-of-hooks': 'off' },
  },
  // Every spec takes `test` from ./helpers: that one carries the client-error guard (e2e/guard.ts),
  // and a spec on the bare Playwright `test` would pass through a render storm unnoticed.
  {
    files: ['e2e/**/*.ts'],
    ignores: ['e2e/guard.ts'], // the one file that extends the bare `test`
    rules: {
      'no-restricted-imports': ['error', { paths: [{
        // `default` too: the package's default export IS `test`
        name: '@playwright/test', importNames: ['test', 'default'],
        message: "Import `test` from './helpers' — it carries the client-error guard (e2e/guard.ts).",
      }] }],
    },
  },
)
