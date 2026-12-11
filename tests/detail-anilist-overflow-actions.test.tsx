import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { JSDOM } from "jsdom";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import * as icons from "lucide-react";
import { createRoot } from "react-dom/client";
import * as anilistErrors from "../src/lib/anilist/errors.ts";

function compile(file: string): string {
  return ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
}

function evaluate(code: string, require: (id: string) => unknown): Record<string, any> {
  const exports: Record<string, any> = {};
  new Function("require", "module", "exports", code)(require, { exports }, exports);
  return exports;
}

const compiled = compile("src/views/detail/overflow-sync-items.tsx");
const entryLoadCode = compile("src/lib/anilist/use-anilist-entry.ts");
const loadRetry = evaluate(compile("src/lib/anilist/load-retry.ts"), () => ({}));

type Status = "CURRENT" | "PLANNING" | "COMPLETED" | "PAUSED" | "DROPPED" | "REPEATING";

function harness(
  input: {
    connected?: boolean;
    resolvedId?: number | null;
    resolveFails?: boolean;
    status?: Status | null;
    saveFails?: boolean;
    deleteFails?: boolean;
    fetchFails?: boolean;
    fetchNotFound?: boolean;
    /** One answer per list entry request, the last one repeating; overrides the flags. */
    fetchScript?: Array<() => unknown>;
    knownWithoutId?: boolean;
    /** The id lookup never answers, so only the first frame's state is seen. */
    resolvePending?: boolean;
    /** Replaces the shared loader with what this returns on each render. */
    entryLoad?: () => unknown;
  } = {},
) {
  const dom = new JSDOM("<body><div id='app'></div>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    CustomEvent: dom.window.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  // Timers are the window's own, replaced by a clock the test moves by hand.
  let now = 0;
  let nextTimer = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  Object.assign(dom.window, {
    setTimeout: (fn: () => void, delay = 0) => {
      const id = nextTimer++;
      timers.set(id, { at: now + delay, fn });
      return id;
    },
    clearTimeout: (id: number) => timers.delete(id),
  });
  let version = 0;
  let fetches = 0;
  const calls: string[] = [];
  const connected = input.connected ?? true;
  const resolved = input.resolvedId === undefined ? 21450 : input.resolvedId;
  const dependencies: Record<string, unknown> = {
    react: React,
    "react/jsx-runtime": jsx,
    "lucide-react": icons,
    "@/lib/i18n": { useT: () => (s: string) => s },
    "@/lib/anilist/provider": { useAnilist: () => ({ isConnected: connected }) },
    "@/lib/anilist/sync": {
      resolveAnilistMediaIdStrict: async (id: string) => {
        calls.push("resolve:" + id);
        if (input.resolvePending) return new Promise(() => {});
        if (input.resolveFails) throw Error("mapping service unavailable");
        return resolved;
      },
      knownWithoutAnilistId: () => input.knownWithoutId === true,
    },
    "@/lib/anilist/errors": anilistErrors,
    "@/lib/anilist/mutations": {
      fetchListEntry: async (id: number) => {
        calls.push("fetch:" + id);
        const script = input.fetchScript;
        if (script) return script[Math.min(fetches++, script.length - 1)]();
        if (input.fetchFails) throw Error("network unavailable");
        if (input.fetchNotFound)
          throw new anilistErrors.AnilistApiError(404, '{"errors":[{"message":"Not Found."}]}');
        return { entry: input.status == null ? null : { id: 900, status: input.status } };
      },
      saveListEntry: async ({ mediaId, status }: { mediaId: number; status: Status }) => {
        calls.push("save:" + mediaId + ":" + status);
        if (input.saveFails) throw Error("request rejected");
        return { id: 900, status };
      },
      deleteListEntry: async (id: number) => {
        calls.push("remove:" + id);
        return !input.deleteFails;
      },
    },
    "@/lib/tracker-status-events": {
      useTrackerStatusVersion: () => version,
      notifyTrackerStatusChanged: () => calls.push("notify"),
    },
  };
  const loaderDependencies: Record<string, unknown> = {
    react: React,
    "@/lib/tracker-status-events": dependencies["@/lib/tracker-status-events"],
    "./provider": dependencies["@/lib/anilist/provider"],
    "./sync": dependencies["@/lib/anilist/sync"],
    "./mutations": dependencies["@/lib/anilist/mutations"],
    "./errors": anilistErrors,
    "./load-retry": loadRetry,
  };
  dependencies["@/lib/anilist/use-anilist-entry"] = input.entryLoad
    ? { useAnilistEntry: input.entryLoad }
    : evaluate(entryLoadCode, (id) => {
        assert.ok(id in loaderDependencies, "Unexpected import: " + id);
        return loaderDependencies[id];
      });
  const exports = evaluate(compiled, (id: string) => {
    if (id.includes("/assets/")) return "test-logo";
    return dependencies[id] ?? {};
  });
  const AnilistMenuItems = exports.AnilistMenuItems as React.ComponentType<{
    harborId: string;
    onAction: () => void;
  }>;
  assert.ok(AnilistMenuItems, "AniList overflow items are exported");
  const root = createRoot(document.getElementById("app")!);
  const find = (label: string): HTMLButtonElement | undefined =>
    Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
      (item) => item.textContent?.trim() === label,
    );
  return {
    calls,
    find,
    status: () => document.querySelector('[role="status"]')?.textContent?.trim() ?? null,
    pendingTimers: () => timers.size,
    /** Moves the clock, running every timer that comes due on the way. */
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const due = [...timers].filter(([, timer]) => timer.at <= target);
        if (due.length === 0) break;
        const [id, timer] = due.sort((a, b) => a[1].at - b[1].at)[0];
        timers.delete(id);
        now = timer.at;
        await React.act(async () => timer.fn());
      }
      now = target;
    },
    /** What coming back from the player does: every tracker item reloads. */
    async trackerStatusChanged() {
      version += 1;
      await this.render();
    },
    async render() {
      await React.act(async () => {
        root.render(
          jsx.jsx(AnilistMenuItems, {
            harborId: "kitsu:11459",
            onAction: () => calls.push("close"),
          }),
        );
      });
    },
    async click(label: string) {
      const item = find(label);
      assert.ok(item, "Expected menu item: " + label);
      await React.act(async () => item.click());
    },
    async dispose() {
      await React.act(async () => root.unmount());
      dom.window.close();
    },
  };
}

test("AniList overflow menu is hidden for disconnected accounts", async () => {
  const h = harness({ connected: false });
  try {
    await h.render();
    assert.equal(h.find("Add to AniList"), undefined);
    assert.deepEqual(h.calls, []);
  } finally {
    await h.dispose();
  }
});

test("AniList overflow menu resolves the native season owner and displays its status", async () => {
  const h = harness({ status: "COMPLETED" });
  try {
    await h.render();
    assert.ok(h.find("AniList · Completed"));
    assert.deepEqual(h.calls, ["resolve:kitsu:11459", "fetch:21450"]);
    await h.click("AniList · Completed");
    assert.ok(h.find("Watching"));
    assert.ok(h.find("Remove from list"));
    assert.deepEqual(
      h.calls,
      ["resolve:kitsu:11459", "fetch:21450"],
      "opening a status submenu must never write to AniList",
    );
  } finally {
    await h.dispose();
  }
});

test("AniList overflow update confirms success before closing the menu", async () => {
  const h = harness({ status: "CURRENT" });
  try {
    await h.render();
    await h.click("AniList · Watching");
    await h.click("Completed");
    assert.deepEqual(h.calls.slice(-3), ["save:21450:COMPLETED", "notify", "close"]);
    assert.ok(h.find("AniList · Completed"));
  } finally {
    await h.dispose();
  }
});

test("AniList overflow add and removal confirm success before closing", async () => {
  const add = harness();
  try {
    await add.render();
    await add.click("Add to AniList");
    assert.deepEqual(add.calls.slice(-3), ["save:21450:PLANNING", "notify", "close"]);
  } finally {
    await add.dispose();
  }
  const remove = harness({ status: "PAUSED" });
  try {
    await remove.render();
    await remove.click("AniList · On Hold");
    await remove.click("Remove from list");
    assert.deepEqual(remove.calls.slice(-3), ["remove:900", "notify", "close"]);
  } finally {
    await remove.dispose();
  }
});

test("failed AniList mutations keep the menu open, restore status and explain failure", async () => {
  const h = harness({ status: "CURRENT", saveFails: true, deleteFails: true });
  try {
    await h.render();
    await h.click("AniList · Watching");
    await h.click("Completed");
    assert.ok(h.find("AniList · Watching"));
    assert.ok(document.querySelector('[role="alert"]')?.textContent?.includes("failed"));
    assert.equal(h.calls.includes("close"), false);
    assert.equal(h.calls.includes("notify"), false);
    await h.click("Remove from list");
    assert.ok(h.find("AniList · Watching"));
    assert.equal(h.calls.includes("close"), false);
  } finally {
    await h.dispose();
  }
});

test("failed lookup shows an explicit retry action rather than disappearing indefinitely", async () => {
  const h = harness({ fetchFails: true });
  try {
    await h.render();
    assert.ok(h.find("Unable to load AniList status. Retry."));
    assert.equal(h.find("Add to AniList"), undefined);
    assert.equal(h.calls.includes("close"), false);
  } finally {
    await h.dispose();
  }
});

test("a title with no AniList entry leaves the overflow menu without an AniList item", async () => {
  const h = harness({ resolvedId: null });
  try {
    await h.render();
    assert.equal(document.querySelectorAll('[role="menuitem"], [role="status"]').length, 0);
    assert.deepEqual(h.calls, ["resolve:kitsu:11459"]);
  } finally {
    await h.dispose();
  }
});

test("an AniList id lookup that could not be completed offers a retry", async () => {
  const h = harness({ resolveFails: true });
  try {
    await h.render();
    assert.ok(h.find("Unable to resolve AniList entry. Retry."));
    await h.click("Unable to resolve AniList entry. Retry.");
    assert.deepEqual(h.calls, ["resolve:kitsu:11459", "resolve:kitsu:11459"]);
  } finally {
    await h.dispose();
  }
});

test("a list entry AniList answers 'not found' for leaves the menu without an AniList item", async () => {
  const h = harness({ fetchNotFound: true });
  try {
    await h.render();
    assert.equal(document.querySelectorAll('[role="menuitem"], [role="status"]').length, 0);
    assert.deepEqual(h.calls, ["resolve:kitsu:11459", "fetch:21450"]);
  } finally {
    await h.dispose();
  }
});

const rateLimited = () => {
  throw new anilistErrors.AnilistApiError(429, "rate limited", 40_000);
};
const unreachable = () => {
  throw Error("network unavailable");
};
const onList = (status: Status) => () => ({ entry: { id: 900, status } });

test("the AniList item waits out a rate limit as loading, then loads by itself", async () => {
  const h = harness({ fetchScript: [rateLimited, onList("CURRENT")] });
  try {
    await h.render();
    assert.equal(h.status(), "Loading AniList...");
    assert.equal(h.find("Unable to load AniList status. Retry."), undefined);
    await h.advance(40_000);
    assert.equal(h.calls.filter((call) => call.startsWith("fetch")).length, 1);
    await h.advance(1_000);
    assert.ok(h.find("AniList · Watching"));
  } finally {
    await h.dispose();
  }
});

test("a failed AniList item load is retried twice by itself, then left to the retry action", async () => {
  const h = harness({ fetchScript: [unreachable] });
  const fetches = () => h.calls.filter((call) => call.startsWith("fetch")).length;
  try {
    await h.render();
    assert.ok(h.find("Unable to load AniList status. Retry."));
    await h.advance(15_000);
    assert.equal(fetches(), 2);
    await h.advance(15_000);
    assert.equal(fetches(), 3);
    assert.equal(h.pendingTimers(), 0);
    await h.advance(600_000);
    assert.equal(fetches(), 3);
    assert.ok(h.find("Unable to load AniList status. Retry."));
  } finally {
    await h.dispose();
  }
});

test("a title known to have no AniList id has no AniList item from the first frame", async () => {
  const h = harness({ knownWithoutId: true, resolvePending: true });
  try {
    await h.render();
    assert.equal(document.querySelectorAll('[role="menuitem"], [role="status"]').length, 0);
  } finally {
    await h.dispose();
  }
});

test("a reload of the AniList item that answers at once shows the new status", async () => {
  const h = harness({ fetchScript: [onList("CURRENT"), onList("COMPLETED")] });
  try {
    await h.render();
    assert.ok(h.find("AniList · Watching"));
    await h.trackerStatusChanged();
    assert.ok(h.find("AniList · Completed"));
  } finally {
    await h.dispose();
  }
});

test("the AniList item starts from each new load's answer", async () => {
  // Two loads in a row with no loading render between them, as when both answer from cache.
  let current = { state: "ready", mediaId: 21450, info: onList("CURRENT")(), loadId: 1 };
  const h = harness({ entryLoad: () => ({ load: current, retry() {} }) });
  try {
    await h.render();
    assert.ok(h.find("AniList · Watching"));
    current = { state: "ready", mediaId: 21450, info: onList("COMPLETED")(), loadId: 2 };
    await h.render();
    assert.ok(h.find("AniList · Completed"));
  } finally {
    await h.dispose();
  }
});
