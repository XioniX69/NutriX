// Isolated UI demo only. Never use this output for a real-user production launch.
import { build } from 'vite';
import { rm } from 'node:fs/promises';
process.env.VITE_NUTRIX_TEST_MODE = 'true';
await build({ build: { outDir: 'dist-telegram-demo', emptyOutDir: true } });
// Never publish unapproved draft documents or the production service worker in a demo.
for (const name of ['legal.html', 'pd-consent.html', 'sw.js']) {
    await rm(new URL(`../dist-telegram-demo/${name}`, import.meta.url), { force: true });
}
console.log('Изолированная демонстрационная сборка: dist-telegram-demo. Не для реальных данных.');
