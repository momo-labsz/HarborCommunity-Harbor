export type Mp4Slice = { bytes: Uint8Array; size: number };

// Even a successful HTTP response can be an entire movie. Bound the
// actual stream as well as the advertised offsets before handing it off.
export async function fetchMp4Range(
  load: typeof fetch,
  url: string,
  start: number,
  end: number,
  signal: AbortSignal,
): Promise<Mp4Slice> {
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end - start > 2 * 1024 * 1024
  )
    throw Error("Invalid MP4 range");
  const r = await load(url, {
    headers: { Range: `bytes=${start}-${end - 1}` },
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal,
  });
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(r.headers.get("Content-Range") ?? "");
  const size = Number(range?.[3]),
    length = Math.min(size, end) - start;
  if (
    r.status !== 206 ||
    !r.body ||
    !range ||
    !Number.isSafeInteger(size) ||
    length <= 0 ||
    Number(range[1]) !== start ||
    Number(range[2]) !== start + length - 1
  ) {
    void r.body?.cancel().catch(() => {});
    throw Error("MP4 range unavailable");
  }
  const bytes = new Uint8Array(length);
  const reader = r.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes.set(value, offset);
      offset += value.length;
    }
    if (offset !== length) throw Error("Truncated MP4 range");
    return { bytes, size };
  } finally {
    void reader.cancel().catch(() => {});
  }
}
