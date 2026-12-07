import { defineConfig } from "vite";

export default defineConfig({
    base: "./",
    server: {
        host: "0.0.0.0",
        allowedHosts: [".e2b.app"]
    },
    build: {
        outDir: "dist",
        assetsDir: "assets",
        sourcemap: false,
        target: "es2020"
    }
});
