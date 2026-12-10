import { test } from "node:test";
import { strict as assert } from "node:assert";
import { workingChatsByProject } from "./workingChats.ts";
import type { Chat } from "../../api/generated/Chat";

test("map regions share one scan per chat snapshot", () => {
  let scans = 0;
  const source = [{ projectId: "p", state: "working", waitingOnAskId: null }, { projectId: "p", state: "working", waitingOnAskId: "ask" }] as Chat[];
  const chats = new Proxy(source, { get(target, key, receiver) { if (key === Symbol.iterator) scans++; return Reflect.get(target, key, receiver); } });
  for (let index = 0; index < 1000; index++) assert.equal(workingChatsByProject(chats).get("p"), 1);
  assert.equal(scans, 1);
});
