type Chunk = { mimeType: string; data: string; nextOffset: number; done: boolean };
type Read = (chatId: string, path: string, offset: number) => Promise<Chunk>;

/** Bound concurrent image reads and retain a small cache across transcript redraws. */
export function imageLoader(read: Read) {
  let active = 0;
  const waiting: (() => void)[] = [];
  const cache = new Map<string, Promise<string>>();
  const release = () => { active--; waiting.shift()?.(); };
  const acquire = () => new Promise<void>((resolve) => {
    const start = () => { active++; resolve(); };
    if (active < 3) start(); else waiting.push(start);
  });
  return (chatId: string, path: string): Promise<string> => {
    const key = JSON.stringify([chatId, path]);
    const existing = cache.get(key);
    if (existing) return existing;
    const load = (async () => {
      await acquire();
      try {
        let offset = 0, data = "";
        for (let index = 0; index < 1000; index++) {
          const chunk = await read(chatId, path, offset);
          if (!/^image\/(png|jpeg|gif|webp|bmp|tiff|avif|heic|svg\+xml)$/.test(chunk.mimeType)) throw new Error("Unsupported image");
          data += chunk.data;
          if (data.length > 32 * 1024 * 1024) throw new Error("Image too large");
          if (chunk.done) return `data:${chunk.mimeType};base64,${data}`;
          if (chunk.nextOffset <= offset) throw new Error("Invalid image offset");
          offset = chunk.nextOffset;
        }
        throw new Error("Image too large");
      } finally { release(); }
    })();
    cache.set(key, load);
    if (cache.size > 32) cache.delete(cache.keys().next().value!);
    void load.then((value) => { if (value.length > 2 * 1024 * 1024 && cache.get(key) === load) cache.delete(key); }, () => { if (cache.get(key) === load) cache.delete(key); });
    return load;
  };
}
