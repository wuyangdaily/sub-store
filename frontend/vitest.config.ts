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
