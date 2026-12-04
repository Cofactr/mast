import { expect, test } from '@playwright/test';

test('a decision patch supplies the revision for the next resolve', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    let receive: ((event: { data: string }) => void) | null = null;
    let request: Record<string, unknown> | undefined;
    class FakeEventSource {
      set onmessage(callback: (event: { data: string }) => void) { receive = callback; }
      close() {}
    }
    (window as unknown as { EventSource: unknown }).EventSource = FakeEventSource;
    window.fetch = async (_input, init) => {
      request = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ status: 'resolved' }), { status: 200 });
    };
    const { engineApi } = await import('/src/api/engine.ts');
    const stop = engineApi.subscribe(() => {});
    const send = (value: unknown) => (receive as unknown as (event: { data: string }) => void)({ data: JSON.stringify(value) });
    const decision = { id: 'request-a', revision: 'before' };
    send({ contractVersion: 1, type: 'snapshot', seq: 4, snapshot: { decisions: [decision] } });
    send({ contractVersion: 1, type: 'patch', seq: 5, upserts: { decisions: [{ ...decision, revision: 'after' }] }, removes: { decisions: [] } });
    await engineApi.resolveDecision('request-a', 'approved');
    stop();
    return request;
  });
  expect(result?.revision).toBe('after');
});

test('a sequence gap refuses a decision until a full snapshot arrives', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    let receive: ((event: { data: string }) => void) | null = null;
    class FakeEventSource {
      set onmessage(callback: (event: { data: string }) => void) { receive = callback; }
      close() {}
    }
    (window as unknown as { EventSource: unknown }).EventSource = FakeEventSource;
    const { engineApi } = await import('/src/api/engine.ts');
    const stop = engineApi.subscribe(() => {});
    const send = (value: unknown) => (receive as unknown as (event: { data: string }) => void)({ data: JSON.stringify(value) });
    send({ contractVersion: 1, type: 'snapshot', seq: 1, snapshot: { decisions: [{ id: 'request-a', revision: 'before' }] } });
    send({ contractVersion: 1, type: 'patch', seq: 3, upserts: { decisions: [] }, removes: { decisions: [] } });
    try { await engineApi.resolveDecision('request-a', 'approved'); return 'accepted'; }
    catch (error) { return String(error); }
    finally { stop(); }
  });
  expect(result).toContain('no longer available');
});
