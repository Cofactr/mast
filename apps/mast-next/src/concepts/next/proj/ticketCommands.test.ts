import { test } from "node:test";
import { strict as assert } from "node:assert";
import { ticketCommands } from "./ticketCommands.ts";
import type { ProjectSnapshot } from "../../../api/generated/ProjectSnapshot";

test("ticket palette indexes a project only once per snapshot", () => {
  let scans = 0;
  const tickets = new Proxy([{ id: "t", title: "Ticket" }], { get(target, key, receiver) { if (key === "map") scans++; return Reflect.get(target, key, receiver); } });
  const snapshot = { tickets, archivedTickets: ["t"] } as unknown as ProjectSnapshot;
  for (let n = 0; n < 1000; n++) assert.equal(ticketCommands(snapshot)[0].archived, true);
  assert.equal(scans, 1);
});
