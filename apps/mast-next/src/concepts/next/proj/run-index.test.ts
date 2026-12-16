import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { ProjectSnapshot } from "../../../api/generated/ProjectSnapshot";
import { runIndex } from "./run-index.ts";

test("board run index is reused across renders at ticket scale", () => {
  const snapshot = { runs: Array.from({ length: 1000 }, (_, i) => ({ ticketId: `ticket-${i}` })) } as ProjectSnapshot;
  const first = runIndex(snapshot);
  for (let i = 0; i < 1000; i++) assert.equal(runIndex(snapshot), first);
  assert.equal(first.startedTickets.size, 1000);
});
