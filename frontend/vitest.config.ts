import vue from "@vitejs/plugin-vue";
import * as path from "path";
import { defineConfig } from "vitest/config";

// Minimal smoke-test config, deliberately separate from vite.config.ts so
// tests do not load the PWA / style-import / svg-icons build plugins.
// vitest 4 matches the backend workspace; jsdom 26 keeps Node >= 18
// support (jsdom 27 requires Node ^22.12).
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
    // Match the production build's ESM-first resolution. The vendored
    // editCode/link package has both cjs/ and esm/ entries; resolving
    // its CJS entry pulls a second @codemirror/state instance and
    // EditorState.create rejects the hyperLink extension.
    mainFields: ["module", "main"],
  },
  define: {
    // Match the production build's CSP-safe i18n mode (see vite.config.ts).
    __INTLIFY_JIT_COMPILATION__: true,
    __INTLIFY_DROP_MESSAGE_COMPILER__: false,
  },
  test: {
    environment: "jsdom",
    css: false,
    include: ["tests/**/*.spec.ts"],
    coverage: {
      provider: "v8",
      // text for the terminal/CI log, json-summary for tooling to read
      // the totals without parsing the log. coverage/ is gitignored.
      reporter: ["text", "json-summary"],
      reportsDirectory: "./coverage",
      // Measure the whole app, not only files a test happened to import:
      // large untested views must show up as uncovered, not vanish.
      // Locale bundles are translation data, not logic.
      include: ["src/**/*.{ts,vue}"],
      exclude: ["src/locales/**", "src/**/*.d.ts", "src/assets/**"],
      // Ratchet, not an aspiration: set just below the measured totals
      // (2026-12-28: statements 14, branches 14, functions 11, lines 14;
      // the large views are still mostly untested) so CI fails on a
      // coverage regression but the gate itself passes today. Raise as
      // tests land; never lower to go green.
      thresholds: {
        statements: 13,
        branches: 13,
        functions: 10,
        lines: 13,
      },
    },
    server: {
      deps: {
        // CodeMirror packages must go through Vite like the app code:
        // externalized, Node loads a second @codemirror/state instance
        // and EditorState.create rejects extensions from the other copy
        // ("Unrecognized extension value ... multiple instances").
        inline: [/@codemirror\//, /@replit\/codemirror-/],
      },
    },
  },
});
