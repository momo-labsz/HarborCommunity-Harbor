import { createHandoffSession } from "../src/lib/tv-handoff/handoff-session.ts";
import { createHandoffClient } from "../src/lib/tv-handoff/handoff-client.ts";
import { startHandoffHost } from "../src/lib/tv-handoff/handoff-host.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { once } from "node:events";
import test from "node:test";
import WebSocket from "ws";

const require = createRequire(import.meta.url);
test(
  "webOS setup serves the setup page only during the TV subscription",
  { timeout: 5000 },
  async (t) => {
    const methods = {};
    class Service {
      register(name, call, cancel) {
        methods[name] = { call, cancel };
      }
    }
    const src = readFileSync(new URL("../webos/setup/service.cjs", import.meta.url), "utf8");
    const http = require("node:http");
    let server;
    const modules = {
      "webos-service": Service,
      fs: { createReadStream: () => Readable.from(["Setup page"]) },
      os: {
        networkInterfaces: () => ({
          eth0: [{ family: "IPv4", address: "192.168.1.2", internal: false }],
        }),
      },
      http: {
        createServer(fn) {
          server = http.createServer(fn);
          const bind = server.listen.bind(server);
          server.listen = (_port, _host, ready) => bind(0, "127.0.0.1", ready);
          return server;
        },
      },
    };
    new Function("require", "__dirname", src)(
      (id) => modules[id] ?? require(id),
      "/services/app.harbor.tv.setup",
    );
    const replies = [];
    let received;
    const incoming = new Promise((resolve) => {
      received = resolve;
    });
    const message = {
      sender: "app.harbor.tv",
      uniqueToken: "tv1",
      isSubscription: true,
      respond: (r) => {
        replies.push(r);
        if (r.event === "frame") received(r);
      },
    };
    methods.open.call({ ...message, sender: "other" });
    assert.equal(replies.pop().returnValue, false);
    methods.open.call(message);
    t.after(() => methods.open.cancel(message));
    await once(server, "listening");
    assert.equal(replies.at(-1).event, "ready");
    const url = "127.0.0.1:" + server.address().port;
    const page = await fetch("http://" + url + "/setup?setup=TEST");
    assert.equal(await page.text(), "Setup page");
    assert.equal((await fetch("http://" + url + "/services.json")).status, 404);
    const headers = { host: "192.168.1.2:11471" };
    const invalid = new WebSocket("ws://" + url + "/api/remote", {
      headers,
      origin: "https://example.org",
    });
    await once(invalid, "error");
    const valid = new WebSocket("ws://" + url + "/api/remote", {
      headers,
      origin: "http://192.168.1.2:11471",
    });
    await once(valid, "open");
    assert.equal(replies.at(-1).event, "join");
    const raw = JSON.stringify({
      t: "harborSetup",
      proto: 1,
      cmd: { kind: "hello" },
      nonce: "test",
    });
    valid.send(raw);
    assert.equal((await incoming).raw, raw);
    const frame = { t: "harborSetup", proto: 1, offer: null };
    const response = once(valid, "message");
    methods.publish.call({ ...message, payload: { frame } });
    assert.deepEqual(JSON.parse(String((await response)[0])), frame);
    const closed = once(valid, "close");
    methods.open.cancel(message);
    await closed;
    assert.equal(server.listening, false);
  },
);

test("phone setup applies only a claimed phone's delivery and retires a replaced code", async (t) => {
  const oldWindow = globalThis.window;
  globalThis.window = globalThis;

  const applied = [];
  let finishes = 0;
  let receive, ack;
  const transport = {
    subscribe(fn) {
      receive = fn;
      return () => {
        receive = null;
      };
    },
    publish(frame) {
      if (frame.ack) ack(frame.ack);
    },
  };
  const host = startHandoffHost({
    transport,
    steps: ["tmdb", "stremio"],
    onPayload: (p) => applied.push(p),
    onChange() {},
    onFinish: () => finishes++,
  });
  t.after(() => {
    host.stop();
    if (oldWindow === undefined) delete globalThis.window;
    else globalThis.window = oldWindow;
  });
  const token = host.token();
  const send = (clientId, cmd) =>
    new Promise((resolve) => {
      ack = resolve;
      receive({
        clientId,
        event: "frame",
        raw: JSON.stringify({ t: "harborSetup", proto: 1, nonce: "TEST1234", cmd }),
      });
    });
  const payload = { step: "tmdb", key: "example123" };
  assert.equal((await send(1, { kind: "claim", token })).ok, true);
  assert.equal((await send(2, { kind: "deliver", token, payload })).ok, false);
  assert.deepEqual(applied, []);
  assert.equal((await send(1, { kind: "deliver", token, payload })).ok, true);
  assert.deepEqual(applied, [payload]);
  assert.equal((await send(2, { kind: "finish", token })).reason, "boundElsewhere");
  assert.equal((await send(1, { kind: "abandon", token })).ok, true);
  assert.equal((await send(1, { kind: "finish", token })).reason, "notBound");
  assert.equal(finishes, 0);
  assert.deepEqual(host.offer().pending, ["stremio"]);
  host.restart();
  assert.equal((await send(1, { kind: "claim", token })).reason, "expired");
  assert.deepEqual(host.offer().done, ["tmdb"]);
  const fresh = host.token();
  assert.equal((await send(1, { kind: "claim", token: fresh })).ok, true);
  assert.equal((await send(1, { kind: "finish", token })).reason, "expired");
  assert.equal(finishes, 0);
  for (let i = 0; i < 2; i++) {
    assert.equal((await send(1, { kind: "finish", token: fresh })).ok, true);
  }
  assert.equal(finishes, 1);
  assert.equal(host.offer().state, "complete");
  assert.deepEqual(host.offer().pending, []);
  assert.deepEqual(host.offer().done, ["tmdb"]);
  assert.deepEqual(applied, [payload]);
});

test("a late scan starts one fixed half hour, including reconnects and completed steps", () => {
  const minute = 60 * 1000;
  let now = 0;
  const session = createHandoffSession(["tmdb", "harbor"], { now: () => now });
  assert.equal(session.expiresAt, 10 * minute);
  now = 10 * minute - 1;
  assert.equal(session.claim(1, session.token).ok, true);
  const deadline = now + 30 * minute;
  assert.equal(session.offer().expiresAt, deadline);
  now += 12 * minute;
  session.releaseClient(1);
  assert.equal(session.claim(2, session.token).ok, true);
  assert.equal(session.expiresAt, deadline);
  session.commitDeliver({ step: "tmdb", key: "ExampleKey" });
  assert.equal(session.expiresAt, deadline);
  now = deadline - 1;
  const payload = { step: "harbor", session: "exampleSession", handle: "harborTest" };
  assert.equal(session.checkDeliver(2, session.token, payload).ok, true);
  now = deadline;
  assert.equal(session.needsRemint(), true);
  assert.deepEqual(session.checkDeliver(2, session.token, payload), {
    ok: false,
    reason: "expired",
  });
});

test("an expired unclaimed code cannot be revived", () => {
  let now = 0;
  const session = createHandoffSession(["harbor"], { now: () => now, ttlMs: 100 });
  now = 100;
  assert.deepEqual(session.claim(1, session.token), { ok: false, reason: "expired" });
});

test("a replacement QR invalidates the phone before sign-in can send a session", async (t) => {
  const original = globalThis.WebSocket;
  const frames = [];
  let socket;
  class TestSocket {
    static OPEN = 1;
    readyState = 1;
    constructor() {
      socket = this;
    }
    send(raw) {
      frames.push(JSON.parse(raw));
    }
    close() {}
  }
  globalThis.WebSocket = TestSocket;
  const client = createHandoffClient("ABCDE1234567", "127.0.0.1");
  t.after(() => {
    client.close();
    globalThis.WebSocket = original;
  });
  socket.onopen();
  const offer = {
    offerId: "original",
    expiresAt: Date.now() + 1000,
    state: "claimed",
    pending: ["harbor"],
    done: [],
  };
  const emit = (offer, ack) =>
    socket.onmessage({ data: JSON.stringify({ t: "harborSetup", proto: 1, offer, ack }) });
  emit(offer, { nonce: frames[0].nonce, ok: true, reason: null });
  await Promise.resolve();
  assert.equal(client.state().bound, true);
  emit({ ...offer, offerId: "replaced", state: "open" });
  assert.equal(client.state().bound, false);
  assert.equal(client.state().lastReject, "expired");
  assert.deepEqual(
    await client.deliver({ step: "harbor", session: "exampleSession", handle: "harborTest" }),
    { ok: false, reason: "expired" },
  );
  assert.equal(frames.length, 1);
});
