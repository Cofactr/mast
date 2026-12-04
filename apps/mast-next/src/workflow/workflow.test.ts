import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { renderProse, managedInstructions, boardColumns, reviewPosition, requestKey, parseRequestKey, type Definition } from './index.ts';
const root = new URL('../../../../crates/workflow/tests/fixtures/', import.meta.url);
for (const name of ['project', 'issues', 'coordinator', 'review']) test(`${name} snapshots`, async () => {
  const d: Definition = JSON.parse(await readFile(new URL(`${name}.json`, root), 'utf8'));
  assert.equal(renderProse(d), await readFile(new URL(`${name}.prose.txt`, root), 'utf8'));
  assert.equal(managedInstructions(d), await readFile(new URL(`${name}.instructions.txt`, root), 'utf8'));
  if (name === 'project') { assert.deepEqual(boardColumns(d, 'items'), ['Design', 'Build', 'Review']); assert.equal(reviewPosition(d, 'review'), 'afterPr'); }
  if (name === 'issues') assert.equal(reviewPosition(d, 'review'), 'beforePr');
});
test('request keys', async () => { const key = await requestKey('a'.repeat(200), 'node:one', 'item'); assert.equal(key, 'wf:5e49e11f8fafe002989:5e5cc658440f0f78234:item'); assert.ok(key.length <= 64); assert.ok(parseRequestKey(key)); });
