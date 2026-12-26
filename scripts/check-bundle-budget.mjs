// Run after `npm run build`; compares generated artifacts, not network transfer.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
const dist = process.argv[2] || 'dist';
if (!existsSync(join(dist,'index.html'))) throw new Error('Run npm run build first');
const assets = join(dist,'assets');
// The redesign build awaits preview and its states dependency before the first screen.
const files = readdirSync(assets).filter(x => /^(index|preview|states)-.*\.(js|css)$/.test(x));
function total(ext) {
  const selected = files.filter(f=>f.endsWith(ext));
  if (!selected.length) throw new Error(`No ${ext} assets found`);
  return selected.reduce((out,f)=>{const bytes=readFileSync(join(assets,f));out.raw+=bytes.length;out.gzip+=gzipSync(bytes).length;return out;},{raw:0,gzip:0});
}
const js=total('.js'), css=total('.css');
const recipes=statSync(join(dist,'nutrix_db_lite_5500.json')).size;
const research = new Set(['legacy-ingredients.json','legacy-recipe-links.json','plan-quality-baseline.json']);
function checkResearchFiles(dir) {
  for (const entry of readdirSync(dir, {withFileTypes:true})) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) checkResearchFiles(path);
    else if (research.has(entry.name)) throw new Error(`Research-only file was bundled: ${path}`);
  }
}
checkResearchFiles(dist);
const budgets={jsRaw:600000,jsGzip:180000,cssRaw:200000,recipeDbRaw:2300000};
console.log(JSON.stringify({js,css,recipeDbRaw:recipes,budgets,researchFilesBundled:false},null,2));
if(js.raw>budgets.jsRaw || js.gzip>budgets.jsGzip || css.raw>budgets.cssRaw || recipes>budgets.recipeDbRaw) throw new Error('Bundle budget exceeded; review the size impact before release');
