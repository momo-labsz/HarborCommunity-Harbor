import assert from "node:assert/strict";
import test from "node:test";
import { hookHarness } from "./helpers/hook-harness.ts";
import * as chrome from "../src/lib/player-chrome.ts";
import * as profiles from "../src/lib/player-chrome-profiles.ts";
import * as configHelpers from "../src/views/settings/player-layout-panel/config-helpers.ts";
import { t } from "../src/lib/i18n/index.ts";

const { readPlayerChromeConfig, writePlayerChromeConfig } = chrome;
const {
  PROFILE_DB_KEY,
  createProfile,
  exportProfileJson,
  getActiveProfile,
  importProfileJson,
  renameProfile,
} = profiles;
const { placeControl } = configHelpers;

const STORAGE_FULL = t(
  "Your browser's storage is full. Remove custom icons or delete profiles to free up space, then try again.",
);
// Real keys: the OMDb rating and scroll caches are on storage-recovery's rebuildable list, a
// saved Continue Watching frame is spent only after every cache, the watchlist is the user's own
// data, and the Nuvio watched mirror is large and never pruned.
const CACHE_KEY = "harbor.omdb.v1";
const SECOND_CACHE_KEY = "harbor.scroll.v1";
const FRAME_KEY = "harbor.snap.tt0111161";
const FRAME_INDEX_KEY = "harbor.snap.index";
const WATCHLIST_KEY = "harbor.watchlist.v1";
const MIRROR_KEY = "harbor.nuvio.watched_items.account.slot.1";
const WATCHLIST = JSON.stringify([{ id: "tt0111161", type: "movie" }]);
const MIRROR = "w".repeat(20_000);

type Seed = Array<[string, string]>;
type QuotaStorage = ReturnType<typeof quotaStorage>;

const chars = (seed: Seed) => seed.reduce((n, [k, v]) => n + k.length + v.length, 0);

/**
 * localStorage with Chromium's quota rule (WebView2): a write that grows the store past `limit`
 * characters throws QuotaExceededError, while a write that does not grow its entry always lands.
 */
function quotaStorage(seed: Seed, limit: number) {
  const values = new Map(seed);
  return {
    values,
    get length() {
      return values.size;
    },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, raw: string) {
      const value = String(raw);
      const old = values.get(key);
      const before = old === undefined ? 0 : key.length + old.length;
      const after = key.length + value.length;
      if (after > before && chars([...values]) - before + after > limit) {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    clear: () => values.clear(),
  };
}

function withStorage<T>(storage: QuotaStorage, run: () => T): T {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  try {
    return run();
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

/** The stored profile list of someone who has saved their layout once. */
function savedLayoutDb(): string {
  const roomy = quotaStorage([], Number.MAX_SAFE_INTEGER);
  return withStorage(roomy, () => {
    assert.deepEqual(writePlayerChromeConfig("default", readPlayerChromeConfig("default")), {
      ok: true,
    });
    return roomy.getItem(PROFILE_DB_KEY) as string;
  });
}

/** A store filled to the last character, as WebView2 leaves it once caches and mirrors fill it. */
function fullStore(seed: Seed): QuotaStorage {
  const storage = quotaStorage(seed, chars(seed));
  assert.throws(() => storage.setItem("probe", "x"), { name: "QuotaExceededError" });
  return storage;
}

/** The edit from the report: drag "Edit player layout" from the hidden tray into bottom-left. */
function showEditButton(config: chrome.PlayerChromeConfig): chrome.PlayerChromeConfig {
  const edited = placeControl(config, "edit-layout", "bottom-left", null);
  // A write that does not grow the stored list fits a full store anyway and would prove nothing.
  assert.ok(JSON.stringify(edited).length > JSON.stringify(config).length);
  return edited;
}

function storedEditButton(storage: QuotaStorage) {
  const db = JSON.parse(storage.getItem(PROFILE_DB_KEY) as string) as profiles.ProfileDb;
  return db.profiles[0].config.controls.find((c) => c.id === "edit-layout");
}

test("a full store spends a rebuildable cache so the edited layout saves", () => {
  const seed: Seed = [
    [PROFILE_DB_KEY, savedLayoutDb()],
    [WATCHLIST_KEY, WATCHLIST],
    [MIRROR_KEY, MIRROR],
    [CACHE_KEY, "c".repeat(2_000)],
  ];
  const storage = fullStore(seed);
  withStorage(storage, () => {
    const edited = showEditButton(readPlayerChromeConfig("default"));
    assert.deepEqual(writePlayerChromeConfig("default", edited), { ok: true });
    const shown = readPlayerChromeConfig("default").controls.find((c) => c.id === "edit-layout");
    assert.equal(shown?.slot, "bottom-left");
    assert.equal(shown?.hidden, false);
    assert.equal(storage.getItem(CACHE_KEY), null, "the rebuildable cache made the room");
    assert.equal(storage.getItem(WATCHLIST_KEY), WATCHLIST, "the user's own data stays");
    assert.equal(storage.getItem(MIRROR_KEY), MIRROR, "data that is never pruned stays");
  });
});

test("a full store spends only what the save needs", () => {
  const frame = `data:image/jpeg;base64,${"f".repeat(5_000)}`;
  const frameIndex = JSON.stringify([{ id: "tt0111161", t: 1 }]);
  const storage = fullStore([
    [PROFILE_DB_KEY, savedLayoutDb()],
    [WATCHLIST_KEY, WATCHLIST],
    [MIRROR_KEY, MIRROR],
    [CACHE_KEY, "c".repeat(2_000)],
    [SECOND_CACHE_KEY, "s".repeat(3_000)],
    [FRAME_KEY, frame],
    [FRAME_INDEX_KEY, frameIndex],
  ]);
  withStorage(storage, () => {
    const edited = showEditButton(readPlayerChromeConfig("default"));
    assert.deepEqual(writePlayerChromeConfig("default", edited), { ok: true });
    const cachesLeft = [CACHE_KEY, SECOND_CACHE_KEY].filter((key) => storage.getItem(key) !== null);
    assert.equal(cachesLeft.length, 1, "either cache alone makes the room, so one of them stays");
    assert.equal(
      storage.getItem(FRAME_KEY),
      frame,
      "the saved frame is not spent while a cache was enough",
    );
    assert.equal(storage.getItem(FRAME_INDEX_KEY), frameIndex);
    assert.equal(storage.getItem(WATCHLIST_KEY), WATCHLIST);
    assert.equal(storage.getItem(MIRROR_KEY), MIRROR);
  });
});

test("with nothing rebuildable the save fails, keeps the saved layout and deletes nothing", () => {
  const seed: Seed = [
    [PROFILE_DB_KEY, savedLayoutDb()],
    [WATCHLIST_KEY, WATCHLIST],
    [MIRROR_KEY, MIRROR],
  ];
  const storage = fullStore(seed);
  withStorage(storage, () => {
    const edited = showEditButton(readPlayerChromeConfig("default"));
    assert.deepEqual(writePlayerChromeConfig("default", edited), {
      ok: false,
      error: STORAGE_FULL,
    });
    assert.deepEqual(
      [...storage.values],
      seed,
      "every entry, the saved layout included, is as it was",
    );
  });
});

test("a store with room saves without deleting any cache", () => {
  const cache = "c".repeat(2_000);
  const seed: Seed = [
    [PROFILE_DB_KEY, savedLayoutDb()],
    [MIRROR_KEY, MIRROR],
    [CACHE_KEY, cache],
  ];
  const storage = quotaStorage(seed, chars(seed) + 10_000);
  withStorage(storage, () => {
    const edited = showEditButton(readPlayerChromeConfig("default"));
    assert.deepEqual(writePlayerChromeConfig("default", edited), { ok: true });
    assert.equal(storedEditButton(storage)?.slot, "bottom-left");
    assert.equal(storage.getItem(CACHE_KEY), cache);
  });
});

test("Save as new, rename and import make room on a full store the same way", () => {
  const actions: Array<[string, () => { ok: boolean }]> = [
    [
      "save as new",
      () => createProfile("default", "Movie night", readPlayerChromeConfig("default")),
    ],
    [
      "rename",
      () => renameProfile(getActiveProfile("default")!.id, "My layout for the living room TV"),
    ],
    ["import", () => importProfileJson(exportProfileJson(getActiveProfile("default")!.id)!)],
  ];
  for (const [name, action] of actions) {
    const storage = fullStore([
      [PROFILE_DB_KEY, savedLayoutDb()],
      [MIRROR_KEY, MIRROR],
      [CACHE_KEY, "c".repeat(10_000)],
    ]);
    withStorage(storage, () => {
      assert.equal(action().ok, true, name);
      assert.equal(storage.getItem(CACHE_KEY), null, name);
      assert.equal(storage.getItem(MIRROR_KEY), MIRROR, name);
    });
  }
});

test("a storage error that is not about space keeps its own reason and deletes nothing", () => {
  const cache = "c".repeat(2_000);
  const storage = quotaStorage(
    [
      [PROFILE_DB_KEY, savedLayoutDb()],
      [CACHE_KEY, cache],
    ],
    Number.MAX_SAFE_INTEGER,
  );
  const plainSetItem = storage.setItem;
  storage.setItem = (key: string, value: string) => {
    if (key === PROFILE_DB_KEY) throw new DOMException("Access is denied", "SecurityError");
    plainSetItem(key, value);
  };
  withStorage(storage, () => {
    const edited = showEditButton(readPlayerChromeConfig("default"));
    assert.deepEqual(writePlayerChromeConfig("default", edited), {
      ok: false,
      error: t("Save failed: {error}", { error: "Access is denied" }),
    });
    assert.equal(storage.getItem(CACHE_KEY), cache);
  });
});

function layoutEditor(alerts: unknown[]) {
  return hookHarness(
    "src/views/settings/player-layout-panel/use-layout-editor.ts",
    "useLayoutEditor",
    {
      "@/lib/dialog": {
        alertDialog: async (message: unknown) => {
          alerts.push(message);
        },
        confirmDialog: async () => true,
      },
      "@/lib/player-chrome": chrome,
      "@/lib/player-chrome-profiles": profiles,
      "@/lib/i18n": {
        useT: () => (key: string, vars?: Record<string, unknown>) => ({ key, vars }),
      },
      "./config-helpers": configHelpers,
      "./use-chrome-edits": { useChromeEdits: () => ({}) },
    },
    { window: { addEventListener() {}, removeEventListener() {}, setTimeout: () => 0 } },
  );
}

test("the editor's Save makes room on a full store instead of showing the dialog", () => {
  const storage = fullStore([
    [PROFILE_DB_KEY, savedLayoutDb()],
    [MIRROR_KEY, MIRROR],
    [CACHE_KEY, "c".repeat(2_000)],
  ]);
  const alerts: unknown[] = [];
  withStorage(storage, () => {
    const editor = layoutEditor(alerts);
    let state = editor.render("default");
    state.setDraft(showEditButton(state.draft));
    state = editor.render("default");
    assert.equal(state.dirty, true);
    state.onSave();
    state = editor.render("default");
    assert.deepEqual(alerts, []);
    assert.equal(state.dirty, false);
    assert.equal(storedEditButton(storage)?.slot, "bottom-left");
    assert.equal(storedEditButton(storage)?.hidden, false);
    assert.equal(storage.getItem(CACHE_KEY), null);
    editor.unmount();
  });
});

test("when nothing can be freed the editor's Save says why and keeps the unsaved edit", () => {
  const seed: Seed = [
    [PROFILE_DB_KEY, savedLayoutDb()],
    [MIRROR_KEY, MIRROR],
  ];
  const storage = fullStore(seed);
  const alerts: unknown[] = [];
  withStorage(storage, () => {
    const editor = layoutEditor(alerts);
    let state = editor.render("default");
    state.setDraft(showEditButton(state.draft));
    state = editor.render("default");
    state.onSave();
    state = editor.render("default");
    assert.deepEqual(alerts, [
      { key: "Couldn't save your layout. {error}", vars: { error: STORAGE_FULL } },
    ]);
    assert.equal(state.dirty, true, "the edit stays in the editor to try again");
    assert.deepEqual([...storage.values], seed);
    editor.unmount();
  });
});
