import { test } from "node:test";
import { strict as assert } from "node:assert";
import { watchTranscript } from "./transcripts.ts";

test("native transcript watch delivers frames and unsubscribes", async () => {
  const calls: string[] = [];
  let emit: (event: { payload: { watchId: number; frame: unknown } }) => void = () => {};
  const native = {
    core: { invoke: async <T>(command: string): Promise<T> => {
      calls.push(command);
      if (command === "next_watch_transcript") {
        emit({ payload: { watchId: 12, frame: { reset: [], contextUsage: null } } });
        return 12 as T;
      }
      return undefined as T;
    } },
    event: { listen: async <T>(_event: string, callback: (event: { payload: T }) => void) => {
      emit = callback as typeof emit;
      return () => calls.push("unlisten");
    } },
  };
  const frames: unknown[] = [];
  const errors: string[] = [];
  const stop = watchTranscript(native, "", "chat", (frame) => frames.push(frame), (message) => errors.push(message));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(frames, [{ reset: [], contextUsage: null }]);
  emit({ payload: { watchId: 99, frame: { reset: [] } } });
  assert.equal(frames.length, 1);
  stop();
  assert.deepEqual(calls, ["next_watch_transcript", "unlisten", "next_stop_transcript"]);
  assert.deepEqual(errors, []);
});

test("native transcript subscription reports failures", async () => {
  const errors: string[] = [];
  const native = {
    core: { invoke: async <T>(): Promise<T> => { throw new Error("missing chat"); } },
    event: { listen: async <T>(_event: string, _callback: (event: { payload: T }) => void) => () => {} },
  };
  watchTranscript(native, "", "missing", () => {}, (message) => errors.push(message));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.match(errors[0], /missing chat/);
});

test("browser transcript watch forwards frames and closes on error", () => {
  const previous = globalThis.EventSource;
  let source: FakeEventSource;
  class FakeEventSource {
    onmessage?: (event: { data: string }) => void;
    onerror?: () => void;
    closed = false;
    url: string;
    constructor(url: string) { this.url = url; source = this; }
    close() { this.closed = true; }
  }
  globalThis.EventSource = FakeEventSource as unknown as typeof EventSource;
  try {
    const frames: unknown[] = [];
    const errors: string[] = [];
    const stop = watchTranscript(undefined, "http://example", "chat/a", (frame) => frames.push(frame), (error) => errors.push(error));
    assert.equal(source!.url, "http://example/next/chats/chat%2Fa/transcript/events");
    source!.onmessage?.({ data: JSON.stringify({ reset: [], contextUsage: null }) });
    assert.equal(frames.length, 1);
    source!.onerror?.();
    assert.equal(source!.closed, true);
    assert.deepEqual(errors, ["Transcript stream interrupted."]);
    stop();
  } finally {
    globalThis.EventSource = previous;
  }
});
