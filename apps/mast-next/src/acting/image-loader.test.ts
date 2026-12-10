import { test } from "node:test";
import { strict as assert } from "node:assert";
import { imageLoader } from "./image-loader.ts";

test("image reads have a concurrency budget and share cached loads", async () => {
  let active = 0, peak = 0, reads = 0;
  const pending: (() => void)[] = [];
  const load = imageLoader(async () => {
    reads++; active++; peak = Math.max(peak, active);
    await new Promise<void>((resolve) => pending.push(resolve));
    active--;
    return { mimeType: "image/png", data: "AA==", nextOffset: 1, done: true };
  });
  const jobs = Array.from({ length: 8 }, (_, i) => load("chat", `image-${i}`));
  assert.equal(load("chat", "image-0"), jobs[0]);
  await Promise.resolve();
  assert.equal(active, 3);
  while (pending.length) { pending.shift()!(); await new Promise((resolve) => setImmediate(resolve)); }
  await Promise.all(jobs);
  assert.equal(peak, 3);
  assert.equal(reads, 8);
});
