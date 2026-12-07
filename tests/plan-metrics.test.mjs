import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('regression benchmark records each macro and preserves incompatible fixed meals', {timeout:45000}, () => {
  const dir=mkdtempSync(join(tmpdir(),'nutrix-metrics-'));
  try {
    const file=join(dir,'metrics.json');
    execFileSync(process.execPath,['scripts/measure-plan-quality.mjs',file],{stdio:'pipe',timeout:40000});
    const result=JSON.parse(readFileSync(file,'utf8'));
    assert.equal(result.results.length,4);
    assert.ok(result.incompatible.fixedUnchanged);
    for(const scenario of result.results) {
      assert.equal(scenario.days.length,7);
      assert.ok(scenario.days.every(day=>day.violations===0));
      assert.ok(scenario.days.every(day=>['kcal','protein','fat','carbs'].every(key=>Number.isFinite(day.relativePercent[key]))));
    }
    // Regression threshold for this one deterministic scenario only, not a universal guarantee.
    const restricted=result.results.find(x=>x.id==='exclude-fish');
    assert.ok(Math.max(...restricted.days.flatMap(d=>Object.values(d.relativePercent))) <= 10);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
