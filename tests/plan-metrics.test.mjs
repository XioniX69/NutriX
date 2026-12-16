import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('all 28 benchmark days match the four targets and incompatible fixed meals are preserved', {timeout:45000}, () => {
  const dir=mkdtempSync(join(tmpdir(),'nutrix-metrics-'));
  try {
    const file=join(dir,'metrics.json');
    execFileSync(process.execPath,['scripts/measure-plan-quality.mjs',file],{stdio:'pipe',timeout:40000});
    const result=JSON.parse(readFileSync(file,'utf8'));
    assert.equal(result.results.length,4);
    assert.ok(result.incompatible.fixedUnchanged);
    for(const scenario of result.results) {
      assert.equal(scenario.days.length,7);
      for (const [index, day] of scenario.days.entries()) {
        const label = `${scenario.id}, день ${index + 1}`;
        assert.equal(day.violations, 0, label);
        assert.deepEqual(day.planned, day.goal, label);
      }
    }
  } finally {rmSync(dir,{recursive:true,force:true});}
});
