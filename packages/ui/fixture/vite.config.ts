import { resolve } from "node:path";
import { uiNotices } from "../src/asset-notices";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";
export default defineConfig({ root: __dirname, base: "./", plugins: [uiNotices(resolve(__dirname, "../src")), react(), tailwind()], resolve: { dedupe: ["react", "react-dom"] }, build: { outDir: "dist", emptyOutDir: true } });
