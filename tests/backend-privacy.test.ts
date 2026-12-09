import assert from "node:assert/strict";
import test from "node:test";

const store = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    get length() {
      return store.size;
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  },
});

const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
Object.assign(globalThis, {
  fetch: async (url: string, init: RequestInit = {}) => {
    requests.push({ url: String(url), body: init.body ? JSON.parse(String(init.body)) : {} });
    return new Response(JSON.stringify({ ok: true, accepted: true }), { status: 200 });
  },
});

test("scrubber redacts every vector from src-tauri/src/log_privacy.rs", async () => {
  const { scrubText } = await import("../src/lib/diagnostics/scrub");
  for (const input of [
    "Opening https://cdn.torbox.app/download/short-key/file.mkv?token=other-key",
    "https://api.torbox.app/v1/api/torrents/requestdl?token=short&file_id=1",
    "https://user:pass@host.example:8443/d/short/file.mkv#secret",
    "https://real-debrid.example/d/short/file.mkv",
    "https://host.example/%73ecret/file.mkv?api_key=short",
  ]) {
    const out = scrubText(input);
    assert.match(out, /\[REDACTED\]/);
    for (const secret of ["short", "other-key", "user:pass", "%73ecret", "file.mkv"]) {
      assert.ok(!out.includes(secret), out);
    }
  }
  const headers = scrubText(
    "GET /download/short?token=key HTTP/1.1\r\nAuthorization: Bearer tiny\r\nCookie: session=small; other=secret\r\nX-Api-Key: key\r\nHTTP/1.1 403 Forbidden",
  );
  assert.match(headers, /GET \[REDACTED\] HTTP\/1\.1/);
  assert.match(headers, /HTTP\/1\.1 403 Forbidden/);
  for (const secret of ["short", "tiny", "small", "secret", ": key"]) {
    assert.ok(!headers.includes(secret), headers);
  }
  const curl = scrubText(
    [
      "[wall_ms=1794176866229] [curl] trace: > GET /short/key HTTP/1.1",
      "[curl] trace: [HTTP/2] [1] [:path: /short/key]",
      "[curl] trace: < Location: /short/redirect",
      "[curl] trace: > Authorization: Bearer tiny",
      '[curl] trace: * Added cookie sid="small" for domain example.test',
      "[curl] trace: < HTTP/2 206",
      "[curl] trace: > Range: bytes=5199796854-",
      "[curl] trace: < Content-Range: bytes 5199796854-21513062332/21513062333",
    ].join("\n"),
  );
  for (const secret of ["/short", "tiny", "small"]) assert.ok(!curl.includes(secret), curl);
  for (const kept of [
    "wall_ms=1794176866229",
    "HTTP/2 206",
    "Range: bytes=5199796854-",
    "Content-Range: bytes 5199796854-21513062332/21513062333",
  ]) {
    assert.ok(curl.includes(kept), curl);
  }
  assert.equal(scrubText(curl), curl);
  for (const [input, secret] of [
    ["Authorization: Basic dXNlcjpwYXNz", "dXNlcjpwYXNz"],
    ['Authorization: Digest username="u", response="digest-secret"', "digest-secret"],
    ["Authorization:Bearer tight-secret", "tight-secret"],
    ["authorization=bare-secret", "bare-secret"],
    ['{"authorization":"json-secret"}', "json-secret"],
    ["Proxy-Authorization: Basic proxy-secret", "proxy-secret"],
    ["Authorization: 4JmQx2pLw9TzR7bN1cVeK8sD", "4JmQx2pLw9TzR7bN1cVeK8sD"],
  ]) {
    const out = scrubText(input);
    assert.match(out, /\[REDACTED\]/, `${input} -> ${out}`);
    assert.ok(!out.includes(secret), `${input} -> ${out}`);
  }
  assert.equal(
    scrubText("[vo/gpu] Vulkan initialized; dropped frames: 3"),
    "[vo/gpu] Vulkan initialized; dropped frames: 3",
  );
  const ffmpeg = scrubText("[ffmpeg] https://cdn.torbox.app/tiny/file: HTTP error 403");
  assert.ok(ffmpeg.includes("cdn.torbox.app") && ffmpeg.includes("HTTP error 403"), ffmpeg);
  assert.ok(!ffmpeg.includes("tiny"), ffmpeg);
});

test("scrubber removes base64url tokens, emails, user folders and IPs", async () => {
  const { scrubText } = await import("../src/lib/diagnostics/scrub");
  const jwt =
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
  const out = scrubText(
    `invalid jwt ${jwt}\ncookie: sid=abcdef1234567890\nmail someone@example.com from C:\\Users\\alice\\AppData at 192.168.1.20`,
  );
  for (const leaked of [
    "eyJzdWIi",
    "adQssw5c",
    "abcdef1234567890",
    "someone@",
    "alice",
    "192.168",
  ]) {
    assert.ok(!out.includes(leaked), `${leaked} leaked: ${out}`);
  }
});

test("scrubber keeps the app's own stack frames readable on every platform", async () => {
  const { scrubText } = await import("../src/lib/diagnostics/scrub");
  for (const frame of [
    "at PlayerView (http://tauri.localhost/assets/player-Dk2Lm.js:12:3456)",
    "at PlayerView (https://tauri.localhost/assets/player-Dk2Lm.js:12:3456)",
    "at PlayerView (tauri://localhost/assets/player-Dk2Lm.js:12:3456)",
    "at PlayerView (http://localhost:1420/src/views/player.tsx:88:7)",
    "Source: http://tauri.localhost/assets/index-Ab12Cd.js:3:99",
  ]) {
    assert.equal(scrubText(frame), frame);
  }
  assert.equal(
    scrubText("at useResumeAutosave (http://tauri.localhost/assets/a.js:1:2)"),
    "at useResumeAutosave (http://tauri.localhost/assets/a.js:1:2)",
  );
});

test("error capture costs nothing and the report scrubs once", async () => {
  const bug = await import("../src/lib/bug-report");
  store.set("harbor.debrid", JSON.stringify({ apiKey: "stored-secret-value" }));
  const listeners: Record<string, (e: unknown) => void> = {};
  Object.assign(globalThis, {
    window: {
      addEventListener: (type: string, fn: (e: unknown) => void) => (listeners[type] = fn),
    },
  });
  bug.installBugReportErrorCapture();
  listeners.error({ message: "boom stored-secret-value", filename: "" });
  const recent = bug.getRecentErrors();
  assert.ok(recent.at(-1)?.msg.includes("[REDACTED]"));
  assert.ok(!recent.at(-1)?.msg.includes("stored-secret-value"));
});

test("watch sharing follows only the signed-in owner's profile", async () => {
  const auth = await import("../src/lib/theme-auth");
  const sharing = await import("../src/lib/social/watch-sharing");
  const { reportOwnProfile } = await import("../src/lib/social/own-profile-sink");
  assert.equal(sharing.sharesWatchActivity(), false, "signed out shares nothing");
  auth.applyAuthResult({
    token: "t",
    refresh: "r",
    user: { id: "u1", username: "me", handle: "me" },
  });
  assert.equal(sharing.sharesWatchActivity(), false, "unknown state shares nothing");
  reportOwnProfile({ handle: "me", isOwner: false, shareActivity: true });
  assert.equal(sharing.sharesWatchActivity(), false, "not the owner");
  reportOwnProfile({ handle: "someone-else", isOwner: true, shareActivity: true });
  assert.equal(sharing.sharesWatchActivity(), false, "a late reply for another account is ignored");
  reportOwnProfile({ handle: "Me", isOwner: true, shareActivity: true, private: false });
  assert.equal(sharing.sharesWatchActivity(), true);
  reportOwnProfile({ handle: "me", isOwner: true });
  assert.equal(sharing.sharesWatchActivity(), true, "a reply without the field changes nothing");
  reportOwnProfile({ handle: "me", isOwner: true, shareActivity: true, private: true });
  assert.equal(sharing.sharesWatchActivity(), false, "a private profile shares nothing");
  reportOwnProfile({ handle: "me", isOwner: true, shareActivity: true });
  auth.applyAuthResult({
    token: "t2",
    refresh: "r2",
    user: { id: "u2", username: "o", handle: "other" },
  });
  assert.equal(sharing.sharesWatchActivity(), false, "switching account forgets the answer");
});

test("stats and activity uploads wait for sharing", async () => {
  const auth = await import("../src/lib/theme-auth");
  const { reportOwnProfile } = await import("../src/lib/social/own-profile-sink");
  const { pushStats } = await import("../src/lib/social/stats-sync");
  auth.applyAuthResult({
    token: "t3",
    refresh: "r3",
    user: { id: "u3", username: "s", handle: "s" },
  });
  requests.length = 0;
  await pushStats(10, 2, 3, 4, 500);
  assert.equal(
    requests.filter((r) => r.url.includes("/u/me/stats")).length,
    0,
    "unknown: no upload",
  );
  reportOwnProfile({ handle: "s", isOwner: true, shareActivity: false });
  await pushStats(10, 2, 3, 4, 500);
  assert.equal(requests.filter((r) => r.url.includes("/u/me/stats")).length, 0, "off: no upload");
  reportOwnProfile({ handle: "s", isOwner: true, shareActivity: true });
  await pushStats(10, 2, 3, 4, 500);
  assert.equal(requests.filter((r) => r.url.includes("/u/me/stats")).length, 1, "on: one upload");
});

test("crowd sync reports leave out the IMDb id and audio fingerprint", async () => {
  const { reportVerifiedSync } = await import("../src/lib/subtitles/autosync/crowd-db");
  const cues = Array.from({ length: 12 }, (_, i) => [i * 5, i * 5 + 2] as [number, number]);
  const ctx = {
    cues,
    durationSec: 3600,
    moviehash: "0123456789abcdef",
    meta: { imdbId: "tt0111161" },
  };
  requests.length = 0;
  const ok = await reportVerifiedSync(
    ctx as Parameters<typeof reportVerifiedSync>[0],
    { kind: "affine", offsetSec: 1.5, ratio: 1 },
    0.95,
    { baseUrl: "https://sync.example" },
  );
  assert.equal(ok, true);
  const sent = requests.at(-1)?.body ?? {};
  assert.equal(sent.imdbId, undefined);
  assert.equal(sent.chromaprint, undefined);
  assert.equal(sent.moviehash, "0123456789abcdef", "the file hash still identifies the release");
});
