import vue from "@vitejs/plugin-vue";
import * as path from "path";
import fs from "fs";
import { ConfigEnv, defineConfig, loadEnv } from "vite";
import { createStyleImportPlugin } from "vite-plugin-style-import";
import { createSvgIconsPlugin } from "vite-plugin-svg-icons";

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
    transformIndexHtml(html: string, ctx: any) {
      let out = html.replace(/__SUB_STORE_FRONT_END_VERSION__/g, version);
      // The initial locale chunk is a dynamic import awaited before
      // mount; preload it so it downloads with the entry instead of
      // after main evaluates. zh is the default/fallback locale.
      const zhChunk = ctx?.bundle
        ? Object.keys(ctx.bundle).find((name) => /^chunks\/zh-[^/]+\.js$/.test(name))
        : undefined;
      // Inline the entry stylesheets into index.html. External CSS
      // either blocks first paint (blank page, skeleton included,
      // until it arrives) or, shipped async with a mount gate,
      // flashes unstyled / strands the skeleton in some iOS
      // browsers. Inlined, the skeleton and the app are styled the
      // moment the HTML parses — no extra request, no gate, no
      // FOUC. Lazy route-chunk CSS stays external. CSP style-src
      // already allows 'unsafe-inline'. The external files stay in
      // dist: lazy chunks still name them (nutui) in their dep
      // lists, and their dynamic <link> injection must not 404.
      if (ctx?.bundle) {
        out = out.replace(
          /<link rel="stylesheet"[^>]*?href="\/?([^"]+\.css)"[^>]*?>/g,
          (tag: string, href: string) => {
            const asset: any = ctx.bundle[href];
            if (!asset || asset.type !== "asset") return tag;
            const css = String(asset.source).replace(/<\/style/gi, "<\\/style");
            return `<style>${css}</style>`;
          },
        );
      }
      if (zhChunk && !out.includes(zhChunk)) {
        out = out.replace(
          "</head>",
          `  <link rel="modulepreload" crossorigin href="/${zhChunk}">\n</head>`,
        );
      }
      return out;
    },
  };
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
      // es2022 floor: Chrome/Edge 94+, Firefox 93+, Safari 15.4+
      // (static class blocks, if a dependency ships them, need
      // Safari 16.4). The UI already relies on newer CSS (:has,
      // color-mix), so this drops esbuild's es2020 lowering of
      // logical assignment / class fields / top-level await etc.
      // without raising the effective browser floor.
      target: "es2022",
      cssTarget: "es2022",
      minify: "esbuild",
      rollupOptions: {
        output: {
          // Hashed entry/CSS names: unhashed index.js + css/main.css let a
          // stale HTTP cache mix old CSS with new JS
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
