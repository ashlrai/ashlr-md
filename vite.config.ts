import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react()],
  // Match the root KaTeX CSS even if an older install has nested renderers.
  resolve: { dedupe: ["katex"] },

  // Milkdown depends on ProseMirror (CJS); pre-bundle so dev doesn't choke.
  optimizeDeps: {
    include: [
      "prosemirror-model",
      "prosemirror-state",
      "prosemirror-view",
      "prosemirror-transform",
      "prosemirror-keymap",
      "prosemirror-commands",
      "prosemirror-inputrules",
      "prosemirror-history",
      "prosemirror-schema-list",
      "prosemirror-gapcursor",
    ],
  },

  build: {
    chunkSizeWarningLimit: 700,
    // No manualChunks: hand-written groups (mermaid, katex, milkdown,
    // codemirror, markdown) formed an import cycle through shared helpers
    // (lodash-es, @lezer/common), so index.html modulepreloaded ~7.6 MB of
    // them on every cold start. Rollup's own dynamic-import split keeps
    // mermaid, katex, the editors and each shiki grammar off the startup path.
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
