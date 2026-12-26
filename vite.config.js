import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig({
    base: "./",
    define: {
        __NUTRIX_LEGAL_HTML__: JSON.stringify(readFileSync(new URL("./public/legal.html", import.meta.url), "utf8"))
    },
    plugins: [{
        // Keep the original stylesheet intact in development. Both outputs
        // use the same source, so edits to a screen only need to be made once.
        name: "nutrix-screen-styles",
        enforce: "pre",
        apply: "build",
        transform(source, id) {
            if (id.endsWith("/src/design/screens.js")) {
                return 'import "../styles.css?secondary";\n' + source;
            }
            if (!/\/src\/styles\.css(?:\?secondary)?$/.test(id)) return;
            const parts = source.split(/\/\* (?:begin|end) secondary \*\//);
            if (parts.length < 3 || parts.length % 2 === 0) this.error("Invalid secondary CSS sections");
            const secondary = id.endsWith("?secondary");
            return parts.filter((_, i) => Boolean(i % 2) === secondary).join("\n");
        }
    }, {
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
