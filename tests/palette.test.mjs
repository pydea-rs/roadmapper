// palette.test.mjs — Phase 18: Global Command Palette (Ctrl+K / Cmd+K / `/`).
// Tests index building, HTML stripping, note & source search, fuzzy ranking,
// shortcut input/lock guards, keyboard navigation (ArrowUp/ArrowDown/Enter/Esc),
// and focus restoration.
import { suite } from "./_harness.mjs";

const t = suite("palette");

let JSDOM;
try { ({ JSDOM } = await import("jsdom")); }
catch { t.skip("jsdom not installed (run: npm --prefix tests install)"); }

const dom = new JSDOM(`<!doctype html><html><body>
  <div id="lock" hidden></div>
  <div id="app">
    <button id="opener" type="button">Opener</button>
    <input id="txt" type="text" />
    <textarea id="ta"></textarea>
    <select id="sel"><option>A</option></select>
    <div id="ce" contenteditable="true"></div>
  </div>
</body></html>`, { url: "http://localhost/" });
global.window = dom.window;
global.document = dom.window.document;
global.localStorage = dom.window.localStorage;
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const base = new URL("../public/assets/js/", import.meta.url);
const reg = await import(new URL("registry.js", base).href);
const store = await import(new URL("store.js", base).href);
const pal = await import(new URL("palette.js", base).href);

reg.registerRoadmap({
  slug: "pal-main", title: "<b>Alpha</b> Track", icon: "⚡", accent: "#7c3aed", kind: "main",
  objectives: [{ id: "m", title: "Core", tier: "primary" }],
  library: [
    { id: "ostep", title: "Operating Systems: Three Easy Pieces", by: "Arpaci-Dusseau", kind: "book", free: true, match: ["ostep"] },
  ],
  days: [
    {
      id: "d01", date: "2026-12-20", title: "Day 1: <code>Mutex&lt;T&gt;</code>", theme: "Locking basics", soft: [],
      tasks: [
        { id: "t1", obj: "m", cat: "read", est: 30, label: "Read <i>ch.1</i> ownership" },
        { id: "t2", obj: "m", cat: "code", est: 45, label: "Build spinlock", sub: [
          { id: "s1", est: 20, label: "Write CAS loop" },
        ] },
      ],
    },
  ],
});

reg.registerRoadmap({
  slug: "pal-side", title: "Beta Side", icon: "🧱", accent: "#f59e0b", kind: "side",
  objectives: [{ id: "s", title: "Side", tier: "primary" }],
  days: [],
});

store.resetAll();
store.setNote("pal-main", "d01", "Remember the acquire-release memory ordering nuance");

t.group("buildIndex: views, commands, roadmaps (Cards & Atlas), sources, days, notes, tasks");
{
  const idx = pal.buildIndex();
  t.ok(idx.some(i => i.group === "Commands" && i.title === "Toggle theme"), "includes Toggle theme command");
  t.ok(idx.some(i => i.group === "Commands" && i.title === "Insights: Main only"), "includes Insights: Main only command");
  t.ok(idx.some(i => i.group === "Views" && i.title === "Go to Today"), "includes Today view");
  t.ok(idx.some(i => i.group === "Roadmaps" && i.title === "Alpha Track" && i.badge === "Cards"), "strips HTML & includes Cards entry");
  t.ok(idx.some(i => i.group === "Roadmaps" && i.title === "Alpha Track — Atlas" && i.badge === "Atlas"), "includes Atlas entry");
  t.ok(idx.some(i => i.group === "Sources" && i.title.includes("Three Easy Pieces")), "indexes library sources");
  const day = idx.find(i => i.group === "Days" && i.title.includes("Mutex<T>"));
  t.ok(!!day, "strips HTML entities on day title (Mutex<T>)");
  const task = idx.find(i => i.group === "Tasks" && i.title === "Read ch.1 ownership");
  t.ok(!!task, "strips HTML on task label");
  const sub = idx.find(i => i.group === "Tasks" && i.title === "Write CAS loop");
  t.ok(!!sub, "indexes sub-task labels");
  const note = idx.find(i => i.group === "Notes");
  t.ok(note && note.sub.includes("acquire-release"), "indexes personal day notes");
}

t.group("searchIndex: ranking accuracy, fuzzy matching, note & source search");
{
  const idx = pal.buildIndex();
  const empty = pal.searchIndex(idx, "");
  t.ok(empty.length > 0 && empty.every(i => ["Commands", "Views", "Roadmaps"].includes(i.group)),
    "empty query lists Commands, Views, and Roadmaps");

  const themeRes = pal.searchIndex(idx, "toggle theme");
  t.eq(themeRes[0].title, "Toggle theme", "exact command match ranks #1");

  const noteRes = pal.searchIndex(idx, "acquire-release");
  t.ok(noteRes.some(i => i.group === "Notes"), "finds personal note by content");

  const srcRes = pal.searchIndex(idx, "arpaci");
  t.ok(srcRes.some(i => i.group === "Sources"), "finds library source by author");

  const fuzzyRes = pal.searchIndex(idx, "mtxt");
  t.ok(fuzzyRes.some(i => i.title.includes("Mutex<T>")), "fuzzy subsequence matches Mutex<T>");

  const multiTok = pal.searchIndex(idx, "cas spinlock");
  t.ok(multiTok.some(i => i.title === "Write CAS loop"), "multi-token query matches sub-task + parent context");

  const exactBeatsSub = pal.scoreItem(
    { group: "Tasks", titleLow: "alpha", search: "alpha" },
    "alpha"
  ) > pal.scoreItem(
    { group: "Tasks", titleLow: "read about alpha later", search: "read about alpha later" },
    "alpha"
  );
  t.ok(exactBeatsSub, "exact title match outranks substring match");
}

t.group("shouldIgnoreShortcut: editable elements guarded");
{
  t.eq(pal.shouldIgnoreShortcut(document.getElementById("txt")), true, "ignores <input>");
  t.eq(pal.shouldIgnoreShortcut(document.getElementById("ta")), true, "ignores <textarea>");
  t.eq(pal.shouldIgnoreShortcut(document.getElementById("sel")), true, "ignores <select>");
  // jsdom doesn't always implement element.isContentEditable; test attribute selector too
  t.eq(pal.shouldIgnoreShortcut(document.getElementById("ce")), true, "ignores [contenteditable]");
  t.eq(pal.shouldIgnoreShortcut(document.getElementById("opener")), false, "allows <button>");
}

t.group("overlay UI: shortcut gate, keyboard navigation, Enter execute, Escape & focus return");
{
  pal.installPaletteShortcut();
  const opener = document.getElementById("opener");
  opener.focus();

  // Locked gate blocks opening
  document.getElementById("lock").hidden = false;
  document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
  t.eq(pal.isPaletteOpen(), false, "does not open while lock gate is visible");
  document.getElementById("lock").hidden = true;

  // '/' inside an input does not open palette
  document.getElementById("txt").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "/", bubbles: true }));
  t.eq(pal.isPaletteOpen(), false, "'/' ignored inside input");

  // Ctrl+K opens palette and focuses search input
  document.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));
  t.eq(pal.isPaletteOpen(), true, "Ctrl+K opens palette");
  const inp = document.querySelector(".pal-input");
  t.ok(inp && document.activeElement === inp, "search input is focused on open");

  // ArrowDown / ArrowUp move active highlight
  const firstActive = document.querySelector(".pal-item.active")?.dataset.idx;
  t.eq(firstActive, "0", "first item active initially");
  inp.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  t.eq(document.querySelector(".pal-item.active")?.dataset.idx, "1", "ArrowDown moves selection to index 1");
  inp.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  t.eq(document.querySelector(".pal-item.active")?.dataset.idx, "0", "ArrowUp moves selection back to index 0");

  // Escape closes palette and returns focus to opener
  inp.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  t.eq(pal.isPaletteOpen(), false, "Escape closes palette");
  t.eq(document.activeElement, opener, "focus returns to previously focused element");

  // '/' opens palette, filter to day, Enter navigates to #/pal-main/d01
  opener.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "/", bubbles: true }));
  t.eq(pal.isPaletteOpen(), true, "'/' opens palette when not typing");
  const inp2 = document.querySelector(".pal-input");
  inp2.value = "Mutex<T>";
  inp2.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  inp2.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  t.eq(pal.isPaletteOpen(), false, "Enter closes palette after executing");
  t.eq(dom.window.location.hash, "#/pal-main/d01", "Enter navigates to selected day hash");

  // invalidatePaletteIndex picks up newly added notes
  store.setNote("pal-main", "d01", "brand new unique phrase xyz987");
  pal.invalidatePaletteIndex();
  pal.openPalette();
  const inp3 = document.querySelector(".pal-input");
  inp3.value = "xyz987";
  inp3.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  t.ok(document.querySelector(".pal-item")?.textContent.includes("Note: Day 1"), "rebuilds index with fresh note after invalidation");
  pal.closePalette();

  // Regression: exact-match roadmap hash avoids double onRepaint when leaving #/pal-main/d01
  let repaints = 0;
  dom.window.location.hash = "#/pal-main/d01";
  const idxHooks = pal.buildIndex({ onRepaint: () => { repaints++; } });
  idxHooks.find(i => i.group === "Roadmaps" && i.title === "Alpha Track — Atlas").action();
  t.eq(dom.window.location.hash, "#/pal-main", "Atlas roadmap command navigates to #/pal-main");
  t.eq(repaints, 0, "does not double-fire onRepaint when navigating from a day sub-route");
  idxHooks.find(i => i.group === "Roadmaps" && i.title === "Alpha Track").action();
  t.eq(repaints, 1, "does call onRepaint when already on exact #/pal-main hash");

  // Regression: moved task routes to its currentDay instead of stale origin day
  reg.registerRoadmap({
    slug: "pal-move", title: "Move Track", icon: "🔀", kind: "main",
    objectives: [{ id: "m", title: "M", tier: "primary" }],
    days: [
      { id: "d01", date: "2026-12-20", title: "Origin", soft: [], tasks: [{ id: "t1", obj: "m", est: 20, label: "Movable task xyz" }] },
      { id: "d02", date: "2026-12-22", title: "Dest", soft: [], tasks: [] },
    ],
  });
  store.setMove("pal-move", "d01.t1", "d02");
  const movedIdx = pal.buildIndex();
  movedIdx.find(i => i.group === "Tasks" && i.title === "Movable task xyz").action();
  t.eq(dom.window.location.hash, "#/pal-move/d02", "moved task jumps to its current day (d02)");
  store.resetAll();
}

t.done();
