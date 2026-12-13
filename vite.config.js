import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig({
    base: "./",
    plugins: [{
        name: "nutrix-offline-assets",
        apply: "build",
        generateBundle(_, bundle) {
            const assets = Object.keys(bundle).filter(path => /\.(js|css)$/.test(path));
            const template = readFileSync(new URL("./public/sw.js", import.meta.url), "utf8");
            const source = template.replace("/* build assets */", assets.map(path => JSON.stringify("./" + path) + ",").join("\n"));
            this.emitFile({ type: "asset", fileName: "sw.js", source });
        }
    }],
    server: {
        host: "0.0.0.0",
        allowedHosts: [".e2b.app"]
    },
    build: {
        outDir: "dist",
        assetsDir: "assets",
        sourcemap: false,
        target: "es2018"
    }
});
