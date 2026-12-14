import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import { JSDOM } from "jsdom";
import * as React from "react";
import * as jsx from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import "./_localstorage-stub.ts";
import * as christmas from "../src/lib/christmas.ts";
import * as christmasSeason from "../src/lib/christmas-season.ts";
import * as christmasMusic from "../src/lib/christmas-music.ts";
import * as sourceConsent from "../src/lib/music/source-consent.ts";
import * as spooktoberSeason from "../src/lib/spooktober-season.ts";

/** Runs a view's source with listed imports only; `globals` apply inside that module alone. */
function load(file, mocks, globals = {}) {
  const code = ts.transpileModule(
    readFileSync(new URL(`../src/views/${file}`, import.meta.url), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  ).outputText;
  const exports = {};
  new Function("require", "exports", ...Object.keys(globals), code)(
    (name) => {
      if (name === "react") return React;
      if (name === "react/jsx-runtime") return jsx;
      if (name.endsWith(".css")) return {};
      if (name in mocks) return mocks[name];
      throw new Error(`Unexpected import ${name}`);
    },
    exports,
    ...Object.values(globals),
  );
  return exports;
}

/** Timers of the module under test: they are kept here and run only when a test fires them. */
function fakeTimers() {
  const pending = new Map();
  let next = 1;
  return {
    pending,
    setTimeout(run, delay) {
      pending.set(next, { run, delay });
      return next++;
    },
    clearTimeout: (id) => pending.delete(id),
    fire: () =>
      React.act(() => {
        const due = [...pending.values()];
        pending.clear();
        for (const timer of due) timer.run();
      }),
  };
}

/** A clock that reads "now" from the test's state; a date given explicitly is kept. */
function clockOf(state) {
  return class Clock extends Date {
    constructor(...args) {
      if (args.length > 0) super(...args);
      else super(state.now);
    }
  };
}

/** The real local-day hook, run on the given clock and timers. */
function localDay(clock, timers, delay) {
  return load(
    "../hooks/use-local-day.ts",
    { "@/lib/local-day": { msUntilNextLocalDay: () => delay } },
    { Date: clock, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout },
  );
}

/** Translation keys stand in for texts: a test never pins wording. */
const t = (key, vars) => (vars ? `${key}${JSON.stringify(vars)}` : key);
const i18n = { useT: () => t, useUiLanguage: () => "en" };

/** One page per test; every mount gets its own root in it and is unmounted when the test ends. */
async function mount(t, element) {
  if (!pages.has(t)) {
    const dom = new JSDOM("<body></body>", { url: "http://localhost/", pretendToBeVisual: true });
    const names = [
      "window",
      "document",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "IS_REACT_ACT_ENVIRONMENT",
    ];
    const previous = Object.fromEntries(names.map((name) => [name, globalThis[name]]));
    Object.assign(globalThis, {
      window: dom.window,
      document: dom.window.document,
      requestAnimationFrame: (run) => setTimeout(run, 0),
      cancelAnimationFrame: (id) => clearTimeout(id),
      IS_REACT_ACT_ENVIRONMENT: true,
    });
    const roots = [];
    pages.set(t, { dom, roots });
    t.after(async () => {
      for (const root of roots) await React.act(() => root.unmount());
      dom.window.close();
      Object.assign(globalThis, previous);
    });
  }
  const { dom, roots } = pages.get(t);
  const host = dom.window.document.body.appendChild(dom.window.document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  const render = (next) => React.act(() => root.render(next));
  await render(element);
  const click = (target) =>
    React.act(() =>
      target.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true })),
    );
  const signal = (target, type) =>
    React.act(() => target.dispatchEvent(new dom.window.Event(type)));
  const unmount = () => {
    roots.splice(roots.indexOf(root), 1);
    return React.act(() => root.unmount());
  };
  return { host, document: dom.window.document, render, click, signal, unmount };
}
const pages = new WeakMap();

const image = load("christmas/christmas-image.tsx", {});

const { ChristmasAdvent } = load("christmas/christmas-advent.tsx", {
  "@/lib/christmas": christmas,
  "@/lib/i18n": i18n,
  "@/lib/settings": { useSettings: () => ({ settings: { rowTitleScale: 1 } }) },
  "./christmas-image": image,
});

async function advent(t, date, onOpen = () => {}) {
  const page = await mount(t, React.createElement(ChristmasAdvent, { date, onOpen }));
  const doors = [...page.host.querySelectorAll(".christmas-advent-grid > li > *")];
  return { ...page, doors, open: doors.filter((door) => door.tagName === "BUTTON") };
}

test("the calendar opens one door a day and marks only today's door", async (t) => {
  const opened = [];
  const { doors, open, click } = await advent(t, new Date(2026, 11, 8, 12), (meta) =>
    opened.push(meta.id),
  );
  assert.equal(doors.length, 24);
  assert.deepEqual(
    doors.map((door) => door.tagName),
    [...Array(8).fill("BUTTON"), ...Array(16).fill("SPAN")],
  );
  assert.deepEqual(
    open.map((door) => door.hasAttribute("data-today")),
    [false, false, false, false, false, false, false, true],
  );
  // Today's door is also marked for a screen reader, which is not shown the "Today" label.
  assert.deepEqual(
    open.map((door) => door.getAttribute("aria-current")),
    [null, null, null, null, null, null, null, "date"],
  );
  for (const [index, door] of open.entries()) {
    assert.equal(
      door.getAttribute("aria-label"),
      `christmas.advent.door${JSON.stringify({ day: index + 1, name: christmas.CHRISTMAS_ADVENT[index].name })}`,
    );
    assert.ok(
      door.querySelector("img").getAttribute("src").includes(christmas.CHRISTMAS_ADVENT[index].id),
    );
    // 24 posters below the header: they load as they come into view.
    assert.equal(door.querySelector("img").getAttribute("loading"), "lazy");
  }
  await click(open[2]);
  assert.deepEqual(opened, [christmas.CHRISTMAS_ADVENT[2].id]);
});

test("an open door still names its title when the poster cannot be loaded", async (t) => {
  const { open, signal } = await advent(t, new Date(2026, 11, 3, 12));
  const door = open[1];
  assert.equal(door.querySelectorAll("img").length, 1);
  await signal(door.querySelector("img"), "error");
  assert.equal(door.querySelectorAll("img").length, 0);
  assert.equal(
    door.querySelector(".christmas-door-name").textContent,
    christmas.CHRISTMAS_ADVENT[1].name,
  );
  // The other doors keep their posters.
  assert.equal(open[0].querySelectorAll("img").length, 1);
});

test("a shut door says when it opens and gives nothing away", async (t) => {
  const { doors } = await advent(t, new Date(2026, 11, 8, 12));
  const shut = doors.slice(8);
  for (const [index, door] of shut.entries()) {
    const day = index + 9;
    const date = new Intl.DateTimeFormat("en", { day: "numeric", month: "long" }).format(
      new Date(2026, 11, day),
    );
    assert.equal(door.getAttribute("role"), "img");
    assert.equal(
      door.getAttribute("aria-label"),
      `christmas.advent.locked${JSON.stringify({ date })}`,
    );
    assert.equal(door.querySelectorAll("img").length, 0);
    assert.equal(door.textContent, String(day));
    assert.equal(door.outerHTML.includes(christmas.CHRISTMAS_ADVENT[day - 1].name), false);
    assert.equal(door.outerHTML.includes(christmas.CHRISTMAS_ADVENT[day - 1].id), false);
  }
});

test("the calendar is shut before December and fully open from Christmas Eve on", async (t) => {
  assert.equal((await advent(t, new Date(2026, 10, 30, 23, 59))).open.length, 0);
  const eve = await advent(t, new Date(2026, 11, 24, 0, 1));
  assert.equal(eve.open.length, 24);
  assert.deepEqual(
    eve.open.flatMap((door, index) => (door.hasAttribute("data-today") ? [index + 1] : [])),
    [24],
  );
  const after = await advent(t, new Date(2026, 11, 28, 12));
  assert.equal(after.open.length, 24);
  assert.equal(
    after.open.some((door) => door.hasAttribute("data-today")),
    false,
  );
});

function section(state) {
  const calls = { dismiss: [], update: [], pageDefault: 0 };
  const isDismissed = (key) => key === "christmas" && state.dismissed;
  const dismiss = (key) => calls.dismiss.push(key);
  const update = (patch) => calls.update.push(patch);
  const timers = fakeTimers();
  const { useChristmasSection } = load("christmas/christmas-home.tsx", {
    "@/lib/christmas": christmas,
    "@/hooks/use-local-day": localDay(clockOf(state), timers, 3_600_000),
    "@/lib/christmas-season": christmasSeason,
    "@/lib/keyboard-navigation": { focusTvPageDefault: () => calls.pageDefault++ },
    "@/lib/onboarding": { useOnboarding: () => ({ isDismissed, dismiss }) },
    "@/lib/settings": { useSettings: () => ({ settings: state.settings, update }) },
    "@/views/home/home-types": {},
    "./christmas-entry": {
      ChristmasInvitation: ({ onOpen, onDismiss, collapsed }) =>
        React.createElement(
          "div",
          { "data-collapsed": String(collapsed) },
          React.createElement("button", { "data-christmas-invitation": "", onClick: onOpen }),
          React.createElement("button", { "data-dismiss": "", onClick: onDismiss }),
        ),
    },
    "./christmas-view": {
      ChristmasView: ({ active, onBack }) =>
        React.createElement("button", {
          "data-christmas-page": "",
          "data-active": String(active),
          onClick: onBack,
        }),
    },
  });
  const seen = [];
  function Probe() {
    const result = useChristmasSection(state.active ?? true);
    seen.push(result);
    // Home draws the invitation; `withoutBanner` stands for a Home that shows none.
    const invitation = state.withoutBanner ? null : result.invitation;
    return React.createElement(React.Fragment, null, invitation, result.surface);
  }
  return { Probe, seen, calls, timers };
}

const DECEMBER = new Date(2026, 11, 9, 12);
const NOVEMBER = new Date(2026, 10, 30, 12);
const settings = (patch = {}) => ({ christmasBanner: undefined, homeMode: "modern", ...patch });

test("Home gets the Christmas row in season, as one stable list", async (t) => {
  const state = { now: DECEMBER, dismissed: false, settings: settings() };
  const { Probe, seen } = section(state);
  const page = await mount(t, React.createElement(Probe));
  const rows = seen.at(-1).homeRows;
  assert.deepEqual(
    rows.map((row) => [row.key, row.name, row.type, row.hasMore, row.noDedup]),
    [["christmas-picks", "Christmas Picks", "movie", false, true]],
  );
  assert.deepEqual(
    rows[0].metas.map((meta) => meta.id),
    christmas.CHRISTMAS_HOME_PICKS.map((meta) => meta.id),
  );
  assert.equal(rows[0].fetcher, undefined);
  await page.render(React.createElement(Probe));
  // Home is memoized on this prop: a new array each render would redraw every row.
  assert.equal(seen.at(-1).homeRows, rows);
  assert.equal(seen.at(-1).placement, "small");
});

test("no Christmas row when the season is over, Christmas is switched off or Home is classic", async (t) => {
  for (const [label, state] of [
    ["out of season", { now: NOVEMBER, settings: settings() }],
    ["switched off", { now: DECEMBER, settings: settings({ christmasBanner: "disabled" }) }],
    ["classic Home", { now: DECEMBER, settings: settings({ homeMode: "classic" }) }],
  ]) {
    const { Probe, seen } = section({ dismissed: false, ...state });
    await mount(t, React.createElement(Probe));
    assert.deepEqual(seen.at(-1).homeRows, [], label);
  }
  const off = section({ now: NOVEMBER, dismissed: false, settings: settings() });
  const offPage = await mount(t, React.createElement(off.Probe));
  assert.equal(off.seen.at(-1).invitation, undefined);
  assert.equal(offPage.host.innerHTML, "");
  const hidden = section({
    now: DECEMBER,
    dismissed: false,
    settings: settings({ christmasBanner: "disabled" }),
  });
  await mount(t, React.createElement(hidden.Probe));
  assert.equal(hidden.seen.at(-1).invitation, undefined);
  // Classic Home keeps the banner: only the extra row is left out there.
  const classic = section({
    now: DECEMBER,
    dismissed: false,
    settings: settings({ homeMode: "classic" }),
  });
  await mount(t, React.createElement(classic.Probe));
  assert.notEqual(classic.seen.at(-1).invitation, undefined);
});

test("the invitation opens the Christmas page and Back returns to Home", async (t) => {
  const state = {
    now: DECEMBER,
    dismissed: false,
    settings: settings({ christmasBanner: "below-hero" }),
  };
  const { Probe, seen } = section(state);
  const { document, click } = await mount(t, React.createElement(Probe));
  assert.equal(seen.at(-1).open, false);
  assert.equal(seen.at(-1).placement, "below-hero");
  assert.equal(document.querySelector("[data-christmas-surface]"), null);
  await click(document.querySelector("[data-christmas-invitation]"));
  // The page is loaded on first use.
  await React.act(() => new Promise((done) => setTimeout(done, 0)));
  const surface = document.querySelector("[data-christmas-surface]");
  assert.equal(seen.at(-1).open, true);
  assert.equal(surface.hidden, false);
  assert.equal(surface.querySelector("[data-christmas-page]").dataset.active, "true");
  await click(surface.querySelector("[data-christmas-page]"));
  await React.act(() => new Promise((done) => setTimeout(done, 5)));
  assert.equal(seen.at(-1).open, false);
  // Kept mounted but out of reach, so the page keeps its place for the next visit.
  assert.equal(surface.hidden, true);
  assert.equal(surface.hasAttribute("inert"), true);
  assert.equal(surface.querySelector("[data-christmas-page]").dataset.active, "false");
  // Compared by attribute: a failed comparison of two DOM nodes takes minutes to print.
  assert.equal(document.activeElement?.hasAttribute("data-christmas-invitation"), true);
});

test("dismissing the banner keeps a small chip instead of switching Christmas off", async (t) => {
  const state = {
    now: DECEMBER,
    dismissed: false,
    settings: settings({ christmasBanner: "below-hero" }),
  };
  const { Probe, calls } = section(state);
  const { document, click, render } = await mount(t, React.createElement(Probe));
  assert.equal(document.querySelector("[data-collapsed]").dataset.collapsed, "false");
  await click(document.querySelector("[data-dismiss]"));
  assert.deepEqual(calls.dismiss, ["christmas"]);
  assert.deepEqual(calls.update, [{ christmasBanner: "small" }]);
  state.dismissed = true;
  state.settings = settings({ christmasBanner: "small" });
  const again = section(state);
  await render(React.createElement(again.Probe));
  assert.equal(document.querySelector("[data-collapsed]").dataset.collapsed, "true");
  assert.equal(again.seen.at(-1).homeRows.length, 1);
});

test("the season ending closes the Christmas page and takes Christmas off Home", async (t) => {
  const state = { now: DECEMBER, dismissed: false, settings: settings() };
  const { Probe, seen, calls, timers } = section(state);
  const { document, click, signal, unmount } = await mount(t, React.createElement(Probe));
  await click(document.querySelector("[data-christmas-invitation]"));
  await React.act(() => new Promise((done) => setTimeout(done, 0)));
  assert.equal(seen.at(-1).open, true);
  // One check waits, as far ahead as the season clock says.
  assert.deepEqual(
    [...timers.pending.values()].map((timer) => timer.delay),
    [3_600_000],
  );
  state.now = new Date(2027, 0, 1, 0, 0, 1);
  await timers.fire();
  await React.act(() => new Promise((done) => setTimeout(done, 5)));
  assert.equal(seen.at(-1).open, false);
  // The page was on screen, so focus goes to Home's default instead of staying on a hidden page.
  assert.equal(calls.pageDefault, 1);
  assert.equal(seen.at(-1).invitation, undefined);
  assert.deepEqual(seen.at(-1).homeRows, []);
  assert.equal(document.querySelector("[data-christmas-surface]").hidden, true);
  assert.equal(timers.pending.size, 1);
  // The window coming back checks at once: a sleeping computer does not run the timer on time.
  state.now = new Date(2027, 11, 1, 9);
  await signal(document, "visibilitychange");
  assert.notEqual(seen.at(-1).invitation, undefined);
  assert.equal(seen.at(-1).homeRows.length, 1);
  assert.equal(seen.at(-1).open, false);
  assert.equal(timers.pending.size, 1);
  await unmount();
  assert.equal(timers.pending.size, 0);
  await signal(document, "visibilitychange");
  assert.equal(timers.pending.size, 0);
});

const SIGNED_IN_SOURCE = {
  id: "spotify",
  status: "connected",
  capabilities: ["play"],
  anonymous: false,
};

function music(sources = { status: "ready", connections: [SIGNED_IN_SOURCE] }) {
  const asked = [];
  const played = [];
  const queued = [];
  const picked = [];
  const explored = [];
  const views = [];
  const artists = [];
  const backs = [];
  const now = { phase: "idle", id: null };
  const exports = load("christmas/christmas-music.tsx", {
    "@/components/music/music-collection-controls": {
      MusicCollectionControls: ({ tracks, onPlay }) =>
        React.createElement("button", {
          "data-collection": tracks.map((track) => track.id).join(","),
          onClick: () => onPlay(tracks[0], tracks),
        }),
    },
    "@/components/music/music-connections": {
      useMusicConnections: () => ({ ...sources, openConnections: () => asked.push("sources") }),
    },
    "@/lib/music/source-consent": sourceConsent,
    "@/components/music/music-navigate": {
      useMusicNavigate: () => ({ goToArtist: (name, track) => artists.push([name, track.id]) }),
    },
    "@/components/music/music-playlist-picker": {
      useMusicPlaylistPicker: () => ({ openPlaylistPicker: (track) => picked.push(track.id) }),
    },
    "@/components/music/music-track-row": {
      MusicTrackRow: (props) =>
        React.createElement(
          "div",
          {
            "data-track": props.track.id,
            "data-index": props.index,
            "data-now": String(props.nowPlaying),
            "data-paused": String(props.paused),
            "data-loading": String(props.loading),
            "data-duration": String(props.showDuration),
          },
          ...[
            "onPlay",
            "onAddToQueue",
            "onAddToPlaylist",
            "onGoToArtist",
            "onGoToAlbum",
            "onMoreLikeThis",
          ].map((name) =>
            React.createElement("button", { key: name, "data-do": name, onClick: props[name] }),
          ),
        ),
    },
    "@/lib/christmas-music": christmasMusic,
    "@/lib/i18n": i18n,
    "./christmas-image": image,
    "@/lib/music/navigation": {
      requestMusicExplore: (request) => explored.push([request.kind, request.track.id]),
    },
    "@/lib/music/now-playing-key": { nowPlayingMatches: (state, track) => state.id === track.id },
    "@/lib/music/player": { enqueueMusic: (track) => queued.push(track.id) },
    "@/lib/music/use-now-playing": { useMusicNowPlaying: () => now },
    "@/lib/section-back": { useSectionBack: (onBack, active) => backs.push([onBack, active]) },
    "@/lib/settings": { useSettings: () => ({ settings: { rowTitleScale: 1 } }) },
    "@/lib/view": { useView: () => ({ setView: (view) => views.push(view) }) },
    "@/views/spooktober/spooktober-playlist": {
      useSpooktoberMusicPlayback: () => ({
        play: (track, queue) => played.push([track.id, queue.map((item) => item.id)]),
      }),
    },
  });
  return { ...exports, asked, played, queued, picked, explored, views, artists, backs, now };
}

test("the music shelf offers every playlist and opens the one that is picked", async (t) => {
  const { ChristmasMusic } = music();
  const opened = [];
  const { document, click } = await mount(
    t,
    React.createElement(ChristmasMusic, { onOpen: (id) => opened.push(id) }),
  );
  const cards = [...document.querySelectorAll("button[data-christmas-mix]")];
  assert.deepEqual(
    cards.map((card) => card.dataset.christmasMix),
    christmasMusic.CHRISTMAS_PLAYLISTS.map((playlist) => playlist.id),
  );
  for (const [index, card] of cards.entries()) {
    const playlist = christmasMusic.CHRISTMAS_PLAYLISTS[index];
    assert.ok(card.textContent.includes(`christmas.playlist.${playlist.id}.title`));
    assert.ok(card.textContent.includes(`christmas.playlist.${playlist.id}.description`));
    assert.ok(
      card.textContent.includes(
        `music.trackCount${JSON.stringify({ count: playlist.tracks.length })}`,
      ),
    );
    assert.deepEqual(
      [...card.querySelectorAll("img")].map((image) => image.getAttribute("src")),
      playlist.tracks.slice(0, 4).map((track) => track.artwork),
    );
  }
  await click(cards[1]);
  assert.deepEqual(opened, [christmasMusic.CHRISTMAS_PLAYLISTS[1].id]);
});

test("a cover that cannot be loaded leaves its quarter empty and the others in place", async (t) => {
  const { ChristmasMusic } = music();
  const { document, signal } = await mount(t, React.createElement(ChristmasMusic, { onOpen() {} }));
  const covers = document.querySelector(".christmas-mix-covers");
  const artwork = christmasMusic.CHRISTMAS_PLAYLISTS[0].tracks.map((track) => track.artwork);
  await signal(covers.querySelectorAll("img")[1], "error");
  assert.deepEqual(
    [...covers.children].map((quarter) => quarter.querySelector("img")?.getAttribute("src")),
    [artwork[0], undefined, artwork[2], artwork[3]],
  );
});

test("today's pick opens its title and keeps its name when the picture cannot be loaded", async (t) => {
  const { ChristmasPick } = load("christmas/christmas-pick.tsx", {
    "lucide-react": { ArrowRight: () => null },
    "@/lib/i18n": i18n,
    "./christmas-image": image,
  });
  const [first, second] = christmas.CHRISTMAS_ADVENT;
  const opened = [];
  const onOpen = (meta) => opened.push(meta.id);
  const { host, render, click, signal } = await mount(
    t,
    React.createElement(ChristmasPick, { meta: first, onOpen }),
  );
  const pick = host.querySelector("button");
  assert.equal(pick.querySelector("img").getAttribute("src"), first.background);
  // The pick is the first thing on the page: its picture is not held back.
  assert.equal(pick.querySelector("img").hasAttribute("loading"), false);
  assert.ok(pick.textContent.includes("christmas.pick.eyebrow"));
  await signal(pick.querySelector("img"), "error");
  assert.equal(pick.querySelector("img"), null);
  assert.equal(pick.querySelector("strong").textContent, first.name);
  // The next day's pick is a new picture: one failure must not hide every later one.
  await render(React.createElement(ChristmasPick, { meta: second, onOpen }));
  assert.equal(pick.querySelector("img").getAttribute("src"), second.background);
  assert.equal(pick.querySelector("strong").textContent, second.name);
  await click(pick);
  assert.deepEqual(opened, [second.id]);
});

test("a playlist lists its songs in order and plays a song with the whole list queued", async (t) => {
  const kit = music();
  const playlist = christmasMusic.CHRISTMAS_PLAYLISTS[2];
  const ids = playlist.tracks.map((track) => track.id);
  const onBack = () => {};
  const { document, click } = await mount(
    t,
    React.createElement(kit.ChristmasPlaylistPage, {
      playlistId: playlist.id,
      active: true,
      onBack,
    }),
  );
  const rows = [...document.querySelectorAll(".christmas-playlist-rows > li > [data-track]")];
  assert.deepEqual(
    rows.map((row) => row.dataset.track),
    ids,
  );
  assert.deepEqual(
    rows.map((row) => Number(row.dataset.index)),
    ids.map((_, index) => index + 1),
  );
  assert.ok(rows.every((row) => row.dataset.duration === "true" && row.dataset.now === "false"));
  assert.equal(document.querySelector("[data-collection]").dataset.collection, ids.join(","));
  assert.equal(document.querySelector("h1").textContent, `christmas.playlist.${playlist.id}.title`);
  assert.equal(document.activeElement?.id, "christmas-playlist-title");
  assert.deepEqual(kit.backs.at(-1), [onBack, true]);

  const act = (row, name) => click(rows[row].querySelector(`[data-do="${name}"]`));
  await act(3, "onPlay");
  assert.deepEqual(kit.played, [[ids[3], ids]]);
  await click(document.querySelector("[data-collection]"));
  assert.deepEqual(kit.played.at(-1), [ids[0], ids]);
  await act(4, "onAddToQueue");
  await act(5, "onAddToPlaylist");
  await act(6, "onGoToArtist");
  await act(7, "onGoToAlbum");
  await act(8, "onMoreLikeThis");
  assert.deepEqual(kit.queued, [ids[4]]);
  assert.deepEqual(kit.picked, [ids[5]]);
  assert.deepEqual(kit.artists, [[playlist.tracks[6].artist, ids[6]]]);
  assert.deepEqual(kit.explored, [
    ["album", ids[7]],
    ["similar", ids[8]],
  ]);
  assert.deepEqual(kit.views, ["music", "music"]);
});

test("the song that is playing is marked in its playlist, and a parked playlist is out of reach", async (t) => {
  const kit = music();
  const playlist = christmasMusic.CHRISTMAS_PLAYLISTS[0];
  kit.now.id = playlist.tracks[1].id;
  kit.now.phase = "resolving";
  const props = { playlistId: playlist.id, onBack: () => {} };
  const { document, render } = await mount(
    t,
    React.createElement(kit.ChristmasPlaylistPage, { ...props, active: true }),
  );
  const marks = () =>
    [...document.querySelectorAll("[data-track]")].flatMap((row) =>
      row.dataset.now === "true"
        ? [[row.dataset.track, row.dataset.loading, row.dataset.paused]]
        : [],
    );
  assert.deepEqual(marks(), [[playlist.tracks[1].id, "true", "false"]]);
  // Only that song shows the loading mark while its source is looked up.
  assert.deepEqual(
    [...document.querySelectorAll("[data-track]")].filter((row) => row.dataset.loading === "true")
      .length,
    1,
  );
  kit.now.phase = "paused";
  await render(React.createElement(kit.ChristmasPlaylistPage, { ...props, active: true }));
  assert.deepEqual(marks(), [[playlist.tracks[1].id, "false", "true"]]);
  await render(React.createElement(kit.ChristmasPlaylistPage, { ...props, active: false }));
  assert.equal(document.querySelector(".christmas-playlist").hasAttribute("inert"), true);
  assert.equal(kit.backs.at(-1)[1], false);
});

function christmasPage(state) {
  const calls = { grids: [], metas: [], backs: [], scrolls: [], dates: [] };
  const timers = fakeTimers();
  class Clock extends Date {
    constructor(...args) {
      if (args.length > 0) super(...args);
      else super(state.now);
    }
  }
  const stub = (name, props, ...children) => React.createElement(name, props, ...children);
  const { ChristmasView } = load(
    "christmas/christmas-view.tsx",
    {
      "@/components/back-to-top": { BackToTop: () => null },
      "@/components/pick-card": { PickCard: ({ meta }) => stub("i", { "data-card": meta.id }) },
      "@/hooks/use-local-day": localDay(Clock, timers, 60_000),
      "@/components/row": {
        Row: ({ title, scrollKey, onViewAll, children }) =>
          stub(
            "section",
            { "data-row": scrollKey, "data-title": title },
            stub("button", { "data-view-all": "", onClick: onViewAll }),
            children,
          ),
        ScrollRootContext: React.createContext(null),
        usePosterRow: () => ({}),
      },
      "@/lib/christmas": christmas,
      "@/lib/features/install": {
        useInstallFeatures: () => ({ music: state.music }),
        useInstallFeaturesReady: () => state.ready,
      },
      "@/lib/i18n": i18n,
      "@/lib/section-back": {
        useSectionBack: (onBack, active) => calls.backs.push([onBack, active]),
      },
      "@/lib/view": {
        useScrollMemory: () => {},
        useView: () => ({
          openGrid: (spec) => calls.grids.push(spec),
          openMeta: (meta) => calls.metas.push(meta.id),
        }),
      },
      "@/views/spooktober/spooktober-playlist": {
        SpooktoberMusicProvider: ({ active, children }) =>
          stub("div", { "data-music-provider": String(active) }, children),
      },
      "./christmas-music": {
        ChristmasMusic: ({ onOpen }) =>
          stub("button", { "data-christmas-mix": "pop", onClick: () => onOpen("pop") }),
        ChristmasPlaylistPage: ({ playlistId, active, onBack }) =>
          stub("button", {
            "data-playlist": playlistId,
            "data-active": String(active),
            onClick: onBack,
          }),
      },
      "@/lib/christmas-festival": { FESTIVAL: { shows: [] }, festivalFilms: () => [] },
      "./christmas-art": { ChristmasPageSnow: () => null },
      "./christmas-festival": {
        FestivalHero: ({ date, onOpen }) =>
          stub("button", {
            "data-pick": christmas.christmasPick(date).id,
            onClick: () => onOpen(christmas.christmasPick(date)),
          }),
        FestivalAdvent: ({ date, onOpen }) => {
          calls.dates.push(date);
          return stub("button", {
            "data-calendar": `${date.getMonth() + 1}-${date.getDate()}`,
            onClick: () => onOpen(christmas.CHRISTMAS_ADVENT[0]),
          });
        },
        FestivalLaunch: () => stub("nav", { "data-launch": "" }),
        NightPlanner: () => stub("section", { "data-plan": "" }),
        FestivalCreators: () => stub("section", { "data-makers": "" }),
        FestivalShelf: ({ title, items }) =>
          stub(
            "section",
            { "data-title": title },
            ...items.map((meta) => stub("i", { "data-card": meta.id, key: meta.id })),
          ),
        FestivalCollections: () => stub("section", { "data-collections": "" }),
        FestivalStars: () => null,
        FestivalPostcards: () => null,
        FestivalCarol: () => null,
        FestivalSpecials: () => null,
        FestivalAfterDark: () => null,
        FestivalReading: () => null,
      },
    },
    { Date: Clock, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout },
  );
  return { ChristmasView, calls, timers };
}

const pageState = (patch = {}) => ({
  now: new Date(2026, 11, 8, 12),
  ready: true,
  music: true,
  ...patch,
});

test("the Christmas page has its music only when the music component is installed", async (t) => {
  const filmRows = christmas.CHRISTMAS_ROWS.map((row) => row.title);
  for (const [label, state, shown] of [
    ["not installed", pageState({ music: false }), false],
    ["not known yet", pageState({ ready: false }), false],
    ["installed", pageState(), true],
  ]) {
    const kit = christmasPage(state);
    const { host } = await mount(
      t,
      React.createElement(kit.ChristmasView, { active: true, onBack() {} }),
    );
    assert.equal(host.querySelectorAll("[data-christmas-mix]").length, shown ? 1 : 0, label);
    assert.equal(host.querySelectorAll("[data-music-provider]").length, shown ? 1 : 0, label);
    assert.ok(host.querySelector("[data-launch]"));
    assert.ok(host.querySelector("[data-calendar]"));
    assert.ok(host.querySelector("[data-plan]"));
    assert.ok(host.querySelector("[data-makers]"));
    assert.ok(host.querySelector("[data-collections]"));
    assert.ok(filmRows.every((key) => typeof key === "string"));
  }
});

test("native Christmas page passes the full classics catalog and today's title to its sections", async (t) => {
  const kit = christmasPage(pageState());
  const { host, click } = await mount(
    t,
    React.createElement(kit.ChristmasView, { active: true, onBack() {} }),
  );
  const row = christmas.CHRISTMAS_ROWS.find((row) => row.id === "classics");
  const shown = host.querySelector(`[data-title="${row.title}"]`);
  assert.deepEqual(
    [...shown.querySelectorAll("[data-card]")].map((card) => card.dataset.card),
    row.metas.map((meta) => meta.id),
  );
  const pick = christmas.christmasPick(new Date(2026, 11, 8, 12));
  await click(host.querySelector(`[data-pick="${pick.id}"]`));
  await click(host.querySelector("[data-calendar]"));
  assert.deepEqual(kit.calls.metas, [pick.id, christmas.CHRISTMAS_ADVENT[0].id]);
});

test("Back leaves an open playlist first, then the page, which starts at the top next time", async (t) => {
  const kit = christmasPage(pageState());
  let left = 0;
  const { host, document, click } = await mount(
    t,
    React.createElement(kit.ChristmasView, { active: true, onBack: () => left++ }),
  );
  const main = host.querySelector("main");
  main.scrollTo = (to) => kit.calls.scrolls.push(to.top);
  assert.equal(kit.calls.backs.at(-1)[1], true);
  assert.equal(host.querySelector("[data-playlist]"), null);

  await click(host.querySelector("[data-christmas-mix]"));
  const playlist = host.querySelector("[data-playlist]");
  assert.equal(playlist.dataset.playlist, "pop");
  assert.equal(playlist.dataset.active, "true");
  // The page waits under the playlist, out of reach: Back now belongs to the playlist alone.
  assert.equal(main.hasAttribute("inert"), true);
  assert.equal(main.hasAttribute("data-covered"), true);
  assert.equal(kit.calls.backs.at(-1)[1], false);
  assert.equal(left, 0);

  await click(playlist);
  await React.act(() => new Promise((done) => setTimeout(done, 5)));
  assert.equal(host.querySelector("[data-playlist]"), null);
  assert.equal(main.hasAttribute("inert"), false);
  assert.equal(main.hasAttribute("data-covered"), false);
  assert.equal(document.activeElement?.dataset.christmasMix, "pop");
  assert.equal(kit.calls.backs.at(-1)[1], true);
  assert.deepEqual(kit.calls.scrolls, []);

  await React.act(() => kit.calls.backs.at(-1)[0]());
  assert.equal(left, 1);
  assert.deepEqual(kit.calls.scrolls, [0]);
});

test("a parked Christmas page gives Back away and stops watching the clock", async (t) => {
  const kit = christmasPage(pageState());
  const { render, document, signal } = await mount(
    t,
    React.createElement(kit.ChristmasView, { active: true, onBack() {} }),
  );
  assert.equal(kit.timers.pending.size, 1);
  await render(React.createElement(kit.ChristmasView, { active: false, onBack() {} }));
  assert.equal(kit.calls.backs.at(-1)[1], false);
  assert.equal(kit.timers.pending.size, 0);
  await signal(document, "visibilitychange");
  assert.equal(kit.timers.pending.size, 0);
});

test("the page moves to the next day at midnight and when the window comes back", async (t) => {
  const state = pageState({ now: new Date(2026, 11, 8, 23, 59, 30) });
  const kit = christmasPage(state);
  const { host, document, signal } = await mount(
    t,
    React.createElement(kit.ChristmasView, { active: true, onBack() {} }),
  );
  const shows = () => [
    host.querySelector("[data-calendar]").dataset.calendar,
    host.querySelector("[data-pick]").dataset.pick,
  ];
  const pick = (day) => christmas.christmasPick(new Date(2026, 11, day, 12)).id;
  assert.deepEqual(shows(), ["12-8", pick(8)]);
  assert.deepEqual(
    [...kit.timers.pending.values()].map((timer) => timer.delay),
    [60_000],
  );

  // The same day again: the page keeps the very same date, so nothing is drawn anew.
  const before = kit.calls.dates.length;
  await signal(document, "visibilitychange");
  assert.equal(kit.calls.dates.length, before);
  assert.equal(kit.timers.pending.size, 1);

  state.now = new Date(2026, 11, 9, 0, 0, 1);
  await kit.timers.fire();
  assert.deepEqual(shows(), ["12-9", pick(9)]);
  assert.equal(kit.timers.pending.size, 1);

  // A computer that slept through midnight: no timer ran, the window just shows again.
  state.now = new Date(2026, 11, 10, 7);
  await signal(document, "visibilitychange");
  assert.deepEqual(shows(), ["12-10", pick(10)]);
  assert.equal(kit.timers.pending.size, 1);
});

test("switching Christmas off in Settings closes its page as well", async (t) => {
  const state = { now: DECEMBER, dismissed: false, settings: settings() };
  const { Probe, seen, calls } = section(state);
  const { document, click, render } = await mount(t, React.createElement(Probe));
  await click(document.querySelector("[data-christmas-invitation]"));
  await React.act(() => new Promise((done) => setTimeout(done, 0)));
  const surface = document.querySelector("[data-christmas-surface]");
  assert.equal(seen.at(-1).open, true);
  // Home stays mounted, inactive, while Settings is on top, so the choice reaches an open page.
  state.active = false;
  state.settings = settings({ christmasBanner: "disabled" });
  await render(React.createElement(Probe));
  await React.act(() => new Promise((done) => setTimeout(done, 5)));
  assert.equal(seen.at(-1).open, false);
  // Focus stays in Settings, where the user is.
  assert.equal(calls.pageDefault, 0);
  assert.equal(surface.hidden, true);
  assert.equal(surface.hasAttribute("inert"), true);
  assert.equal(surface.querySelector("[data-christmas-page]").dataset.active, "false");
  // Switched on again, Home is back as it was and the page stays closed.
  state.settings = settings();
  await render(React.createElement(Probe));
  assert.equal(seen.at(-1).open, false);
  assert.notEqual(seen.at(-1).invitation, undefined);
});

test("Back from the page hands focus to the page's default when the banner is gone", async (t) => {
  const state = { now: DECEMBER, dismissed: false, settings: settings() };
  const { Probe, calls } = section(state);
  const { document, click, render } = await mount(t, React.createElement(Probe));
  await click(document.querySelector("[data-christmas-invitation]"));
  await React.act(() => new Promise((done) => setTimeout(done, 0)));
  state.withoutBanner = true;
  await render(React.createElement(Probe));
  await click(document.querySelector("[data-christmas-page]"));
  await React.act(() => new Promise((done) => setTimeout(done, 5)));
  assert.equal(calls.pageDefault, 1);
});

test("a dismissed banner placed below the hero still shows in full", async (t) => {
  const state = {
    now: DECEMBER,
    dismissed: true,
    settings: settings({ christmasBanner: "below-hero" }),
  };
  const { Probe, seen } = section(state);
  const { document } = await mount(t, React.createElement(Probe));
  assert.equal(seen.at(-1).placement, "below-hero");
  assert.equal(document.querySelector("[data-collapsed]").dataset.collapsed, "false");
});

test("with no music source on, a song asks to turn one on instead of playing", async (t) => {
  const playlist = christmasMusic.CHRISTMAS_PLAYLISTS[0];
  for (const [label, sources, asked, played] of [
    ["none on", { status: "ready", connections: [] }, ["sources", "sources"], 0],
    ["one on", { status: "ready", connections: [SIGNED_IN_SOURCE] }, [], 2],
    // Until the sources are known a press plays, as it did before.
    ["still loading", { status: "loading", connections: [] }, [], 2],
  ]) {
    const kit = music(sources);
    const { host, click } = await mount(
      t,
      React.createElement(kit.ChristmasPlaylistPage, {
        playlistId: playlist.id,
        active: true,
        onBack() {},
      }),
    );
    await click(host.querySelector("[data-collection]"));
    await click(host.querySelector('[data-track] [data-do="onPlay"]'));
    assert.deepEqual(kit.asked, asked, label);
    assert.equal(kit.played.length, played, label);
  }
});

function spooktoberHome(state) {
  const homes = [];
  const timers = fakeTimers();
  const { SpooktoberHome } = load(
    "spooktober/spooktober-home.tsx",
    {
      "@/views/home": {
        Home: (props) => {
          homes.push(props);
          return null;
        },
      },
      "@/lib/spooktober-season": {
        isSpooktoberSeason: () => false,
        nextSpooktoberDateCheck: () => 60_000,
      },
      "@/lib/view": { useView: () => ({ setView() {} }) },
      "@/lib/spooktober-navigation": {
        SPOOKTOBER_PLAYLIST_EVENT: "spooktober-playlist",
        takeSpooktoberPlaylistRequest: () => null,
      },
      "@/views/christmas/christmas-home": { useChristmasSection: () => state.christmas },
      "./spooktober-entry": { SpooktoberInvitation: () => null },
      "./spooktober-loading": { SpooktoberLoadingScene: () => null },
      "@/lib/onboarding": { useOnboarding: () => ({ isDismissed: () => false, dismiss() {} }) },
      "@/lib/settings": { useSettings: () => ({ settings: {}, update() {} }) },
    },
    { setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout },
  );
  return { SpooktoberHome, homes };
}

test("Home is out of reach while the Christmas page covers it", async (t) => {
  const christmasSection = (open) => ({
    open,
    invitation: undefined,
    placement: "small",
    homeRows: [],
    surface: null,
  });
  const state = { christmas: christmasSection(false) };
  const kit = spooktoberHome(state);
  const { host, render } = await mount(
    t,
    React.createElement(kit.SpooktoberHome, { active: true }),
  );
  const base = host.querySelector(".spooktober-home-base");
  assert.equal(kit.homes.at(-1).active, true);
  assert.equal(base.hasAttribute("inert"), false);
  state.christmas = christmasSection(true);
  await render(React.createElement(kit.SpooktoberHome, { active: true }));
  assert.equal(kit.homes.at(-1).active, false);
  assert.equal(base.hasAttribute("inert"), true);
  assert.equal(base.style.visibility, "hidden");
});

/** Settings' "Seasonal events" group on the state's day, with the stored choices in `state`. */
function seasonalSettings(state) {
  const h = React.createElement;
  return load("settings/theme-panel/seasonal-section.tsx", {
    "@/components/dropdown": {
      Dropdown: ({ value, options, onChange }) =>
        h(
          "div",
          { "data-value": value },
          options.map((option) =>
            h("button", { key: option.value, onClick: () => onChange(option.value) }, option.value),
          ),
        ),
    },
    "@/lib/christmas-season": {
      isChristmasSeason: () => christmasSeason.isChristmasSeason(state.now),
    },
    "@/lib/spooktober-season": {
      isSpooktoberSeason: () => spooktoberSeason.isSpooktoberSeason(state.now),
    },
    "@/lib/i18n": i18n,
    "@/lib/settings": {
      useSettings: () => ({
        settings: state.settings,
        update: (patch) => state.updates.push(patch),
      }),
    },
    "../icons": { Moon: () => null, Snowflake: () => null },
    "../kit": {
      SettingGroup: ({ children }) => h("div", null, children),
      SettingRow: ({ label, children }) => h("div", { "data-row": label }, children),
    },
    "../shared": { Section: ({ title, children }) => h("section", { title }, children) },
  }).SeasonalEventsSection;
}

test("Settings offers the Christmas banner only in December", async (t) => {
  const state = { now: DECEMBER, settings: settings(), updates: [] };
  const Section = seasonalSettings(state);
  const page = await mount(t, React.createElement(Section));
  const rows = () => [...page.host.querySelectorAll("[data-row]")].map((row) => row.dataset.row);
  assert.deepEqual(rows(), ["christmas.settings.banner"]);
  assert.equal(page.host.querySelector("[data-value]").dataset.value, "small");
  await page.click(
    [...page.host.querySelectorAll("button")].find((b) => b.textContent === "below-hero"),
  );
  assert.deepEqual(state.updates, [{ christmasBanner: "below-hero" }]);
  for (const day of [new Date(2026, 11, 1), new Date(2026, 11, 31, 23, 59)]) {
    state.now = day;
    await page.render(React.createElement(Section));
    assert.deepEqual(rows(), ["christmas.settings.banner"], day.toDateString());
  }
  state.settings = settings({ christmasBanner: "disabled" });
  await page.render(React.createElement(Section));
  assert.equal(page.host.querySelector("[data-value]").dataset.value, "disabled");
  // Out of December the group has no Christmas row; in October it holds Spooktober's alone.
  state.now = new Date(2026, 9, 15, 12);
  await page.render(React.createElement(Section));
  assert.deepEqual(rows(), ["Spooktober banner"]);
  for (const day of [NOVEMBER, new Date(2027, 0, 1), new Date(2027, 5, 1)]) {
    state.now = day;
    await page.render(React.createElement(Section));
    assert.ok(!page.host.querySelector("section"), day.toDateString());
  }
});
