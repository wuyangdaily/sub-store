import vue from "@vitejs/plugin-vue";
import * as path from "path";
import fs from "fs";
import crypto from "crypto";
import { ConfigEnv, defineConfig, loadEnv } from "vite";
import { createStyleImportPlugin } from "vite-plugin-style-import";
import { createSvgIconsPlugin } from "vite-plugin-svg-icons";
import { VitePWA } from "vite-plugin-pwa";

const version = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf-8")).version.trim();

const alias: Record<string, string> = {
  "@": path.resolve(__dirname, "src"),
  // Runtime-only Vue: all templates are precompiled SFCs, so the template
  // compiler (which evaluates generated code with new Function) is not
  // bundled and the CSP needs no 'unsafe-eval' for it.
  vue: "vue/dist/vue.runtime.esm-bundler.js",
  // vuedraggable's UMD bundle carries a webpack global shim that probes
  // with new Function("return this"); its ESM source has no such shim.
  vuedraggable: "vuedraggable/src/vuedraggable.js",
};

const htmlPlugin = () => {
  return {
    name: "html-transform",
    transformIndexHtml(html: string) {
      return html.replace(/__SUB_STORE_FRONT_END_VERSION__/g, version);
    },
  };
};

// Workbox's glob (glob@11 via workbox-build) matches nothing in the build
// environment, so globPatterns silently precached only the manifest icons
// and no JS/CSS. Scan dist ourselves in beforeBuildServiceWorker and pass
// explicit additionalManifestEntries instead. First screen plus the four
// lazy tab pages (File/Share/Archive/My; Sub is in main) so every tab
// opens offline: the lazy editor/shiki/datepicker and editor route chunks
// stay out of the precache (they are HTTP-cached by their hashed names)
// to avoid a multi-MB install.
const PRECACHE_PATTERNS = [
  /^index\.html$/,
  /^index-[^/]+\.js$/,
  /^registerSW\.js$/,
  // zh only: en/ru locale chunks load on demand (HTTP-cached by hashed
  // name after first use) instead of every install downloading all three.
  /^chunks\/(vue-vendor|nutui|i18n|icons|zh)-[^/]+\.js$/,
  // Tab pages and the small shared chunks only they import (from the
  // dynamic-import dep lists); without the deps an offline tab switch
  // still fails on the missing module.
  /^chunks\/(File|Share|Archive|My|codeStore|clashmeta|clashmeta_color|fileType|previewError|useListViewModeSelectionLock)-[^/]+\.js$/,
  /^css\/(index|nutui|File|Share|Archive|My)-[^/]+\.css$/,
  // Only the NutUI iconfont is used on the first screen. The Roboto
  // ('My Roboto') and JetBrains Mono ('JB') @font-face families are not
  // referenced by any font-family, so precaching them was pure waste.
  /^fonts\/3x_static_iconfont-[^/]+\.woff2$/,
  /^(favicon\.svg|favicon\.ico|apple-touch-icon\.png)$/,
];

const collectPrecacheEntries = (distDir: string) => {
  const entries: { url: string; revision: string }[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel);
      else if (PRECACHE_PATTERNS.some((pattern) => pattern.test(rel))) {
        const revision = crypto
          .createHash("md5")
          .update(fs.readFileSync(path.join(dir, entry.name)))
          .digest("hex");
        entries.push({ url: rel, revision });
      }
    }
  };
  walk(distDir, "");
  return entries.sort((a, b) => a.url.localeCompare(b.url));
};

const viteConfig = defineConfig((mode: ConfigEnv) => {
  const env = loadEnv(mode.mode, process.cwd());

  return {
    plugins: [
      htmlPlugin(),
      vue(),
      createStyleImportPlugin({
        libs: [
          {
            libraryName: "@nutui/nutui",
            esModule: true,
            resolveStyle: (name) => {
              name = name.toLowerCase().replace("-", ""); // NutuiResolve官方版目前在linux会造成大小写不一致问题无法加载资源
              if (name === "icon") {
                return "";
              }
              return `@nutui/nutui/dist/packages/${name}/index.scss`;
            },
          },
        ],
      }),
      createSvgIconsPlugin({
        // Only the five icons rendered through <svg-icon> live in sprite/;
        // the rest of assets/icons are <img> imports (or unused) and must
        // not be inlined into the first-screen JS as sprite symbols.
        iconDirs: [path.resolve(process.cwd(), "src/assets/icons/sprite")],
        symbolId: "icon-[name]",
        customDomId: "__svg__icons__dom__",
      }),
      VitePWA({
        strategies: "generateSW",
        registerType: "autoUpdate",
        manifest: {
          name: "Sub-Store",
          short_name: "Sub-Store",
          description: "A sub-converter running in a Progressive Web App",
          id: "/",
          start_url: "/",
          scope: "/",
          lang: "en",
          display: "standalone",
          icons: [
            {
              src: "144x144.png",
              sizes: "144x144",
              type: "image/png",
            },
            {
              src: "168x168.png",
              sizes: "168x168",
              type: "image/png",
            },
            {
              src: "192x192.png",
              sizes: "192x192",
              type: "image/png",
            },
            {
              src: "256x256.png",
              sizes: "256x256",
              type: "image/png",
            },
            {
              src: "512x512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "any",
            },
            {
              src: "maskable-512x512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "maskable",
            },
          ],
        },
        integration: {
          beforeBuildServiceWorker(options: any) {
            const distDir = options.workbox.globDirectory as string;
            const existing = new Set(
              (options.workbox.additionalManifestEntries || []).map(
                (entry: any) => (typeof entry === "string" ? entry : entry.url),
              ),
            );
            options.workbox.additionalManifestEntries = [
              ...(options.workbox.additionalManifestEntries || []),
              ...collectPrecacheEntries(distDir).filter(
                (entry) => !existing.has(entry.url),
              ),
            ];
          },
        },
        workbox: {
          // See collectPrecacheEntries: glob matching is broken in the
          // build environment, entries are supplied explicitly instead.
          globPatterns: [],
          navigateFallback: "/index.html",
          navigateFallbackDenylist: [/(^|\/.+)\/(api|download|share)\/.+/],
          // Activate new SW immediately and take control of open pages so
          // rapid successive deploys never mix old/new JS+CSS chunks.
          skipWaiting: true,
          clientsClaim: true,
          cleanupOutdatedCaches: true,
          // No runtimeCaching for script/style: precache (revisioned)
          // already covers them; CacheFirst/SWR runtime caches served
          // stale unhashed css/main.css + main.js across deploys.
        },
      }),
    ],
    esbuild:
      mode.command === "build"
        ? { drop: ["console", "debugger"], charset: "utf8" }
        : undefined,
    resolve: { alias },
    optimizeDeps: {
      include: ["@codemirror/lang-yaml"],
    },
    base: mode.command === "serve" ? "./" : env.VITE_PUBLIC_PATH,
    server: {
      port: env.VITE_PORT as unknown as number,
      open: env.VITE_OPEN,
    },
    build: {
      assetsInlineLimit: 2048,
      chunkSizeWarningLimit: 2048,
      target: "es2020",
      cssTarget: "es2020",
      minify: "esbuild",
      rollupOptions: {
        output: {
          // Hashed entry/CSS names: unhashed index.js + css/main.css let a
          // stale service worker / HTTP cache mix old CSS with new JS
          // after a deploy (token dialog rendered without overlay/card
          // until refresh).
          entryFileNames: "[name]-[hash].js",
          chunkFileNames: "chunks/[name]-[hash].js",
          assetFileNames: (assetInfo) => {
            const ext = assetInfo.name?.split(".").pop()?.toLowerCase() ?? "";
            if (/^(png|jpe?g|svg|webp|avif|gif|ico)$/.test(ext)) return "images/[name]-[hash].[ext]";
            if (/^(woff2?|ttf|eot|otf)$/.test(ext)) return "fonts/[name]-[hash].[ext]";
            if (ext === "css") return "css/[name]-[hash].[ext]";
            return "[name].[ext]";
          },
          manualChunks(id) {
            if (id.includes("node_modules")) {
              if (id.includes("@nutui/nutui") || (id.includes("@nutui") && !id.includes("@nutui/icons"))) return "nutui";
              // Only the CodeMirror core that cmView imports statically.
              // lang-yaml / legacy-modes / js-beautify are dynamic imports
              // (editorLanguages) and must stay in their own lazy chunks;
              // forcing them here made every editor open download them.
              if (id.includes("@codemirror/lang-yaml") || id.includes("@codemirror/legacy-modes") || id.includes("js-beautify")) return undefined;
              if (id.includes("/codemirror/") || id.includes("@codemirror/") || id.includes("@lezer/") || id.includes("@replit/codemirror")) return "editor";
              if (id.includes("vue-i18n") || id.includes("@intlify/")) return "i18n";
              if (id.includes("@fortawesome/")) return "icons";
              if (id.includes("@vuepic/vue-datepicker")) return "datepicker";
              if (id.includes("/vue/") || id.includes("/vue-router/") || id.includes("/pinia/") || id.includes("@vue/") || id.includes("@vueuse/")) return "vue-vendor";
            }
          },
        },
      },
    },
    css: {
      preprocessorOptions: {
        scss: {
          // 配置 自定义覆盖主题 和 nutui 全局 scss 变量
          additionalData: `@import "@/assets/styles/custom_variables.scss";@import "@nutui/nutui/dist/styles/variables-jdt.scss";@import '@/assets/styles/mixins.scss';`,
          // NutUI 3 仍依赖 Sass 已弃用的 @import / legacy JS API。
          silenceDeprecations: ["import", "legacy-js-api"],
        },
      },
    },
    define: {
      __VUE_I18N_FULL_INSTALL__: true,
      __VUE_I18N_LEGACY_API__: false,
      __INTLIFY_PROD_DEVTOOLS__: false,
      // JIT message compilation: vue-i18n parses messages to an AST and
      // interprets it instead of compileToFunction's new Function, so
      // the CSP can drop 'unsafe-eval'. The message compiler (parser)
      // stays bundled; only code generation/eval is dropped.
      __INTLIFY_JIT_COMPILATION__: true,
      __INTLIFY_DROP_MESSAGE_COMPILER__: false,
      "import.meta.env.PACKAGE_VERSION": JSON.stringify(version),
    },
  };
});

export default viteConfig;
