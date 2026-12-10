import { test } from "node:test";
import { strict as assert } from "node:assert";
import { startQueueRenewal } from "./queue-renewal.ts";

test("an editor has one renewal timer, no overlapping calls, and stops on failure", async () => {
  let tick: () => void = () => {};
  let scheduled = 0, cancelled = 0, calls = 0, failures = 0;
  let reject!: (error: Error) => void;
  const schedule = ((callback: () => void, delay: number) => { scheduled++; assert.equal(delay, 30_000); tick = callback; return 1; }) as unknown as typeof setInterval;
  const cancel = (() => { cancelled++; }) as typeof clearInterval;
  const stop = startQueueRenewal(() => { calls++; return new Promise<void>((_, no) => { reject = no; }); }, () => { failures++; }, schedule, cancel);
  tick(); tick();
  assert.equal(scheduled, 1);
  assert.equal(calls, 1);
  reject(new Error("lost"));
  await new Promise(resolve => setImmediate(resolve));
  tick();
  assert.equal(calls, 1);
  assert.equal(failures, 1);
  assert.equal(cancelled, 1);
  stop();
});
