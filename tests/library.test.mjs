// library.test.mjs — Phase 15: Global Reading Queue / Unified Library (#/library).
// Tests leaf-to-source aggregation, cross-roadmap deduplication, (k/n) split-task
// continuation inheritance, track/kind/free/paid filters, expandable checklist,
// sidebar link, and reserved route validation.
import { suite } from "./_harness.mjs";

const t = suite("library");

let JSDOM;
try { ({ JSDOM } = await import("jsdom")); }
catch { t.skip("jsdom not installed (run: npm --prefix tests install)"); }

const dom = new JSDOM(`<!doctype html><html><body>
  <div id="app">
    <nav id="sb"><div id="sb-list"></div></nav>
    <main id="main"><div id="view"></div></main>
  </div>
</body></html>`, { url: "http://localhost/" });
global.window = dom.window;
global.document = dom.window.document;
global.localStorage = dom.window.localStorage;
global.location = dom.window.location;
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const base = new URL("../public/assets/js/", import.meta.url);
const reg = await import(new URL("registry.js", base).href);
const store = await import(new URL("store.js", base).href);
const lib = await import(new URL("library.js", base).href);
const daymenu = await import(new URL("daymenu.js", base).href);
const ui = await import(new URL("ui.js", base).href);

reg.registerRoadmap({
  slug: "lib-main", title: "Lib Main", icon: "⚡", accent: "#7c3aed", kind: "main",
  objectives: [{ id: "m", title: "Core", tier: "primary" }],
  library: [
    { id: "ddia", title: "Designing Data-Intensive Applications", by: "Martin Kleppmann", edition: "1st ed",
      kind: "book", free: false, url: "https://dataintensive.net", match: ["DDIA"] },
  ],
  days: [
    {
      id: "d01", date: "2026-12-20", title: "Part 1", soft: [],
      tasks: [{
        id: "t1", obj: "m", cat: "read", est: 40,
        lead: "Read DDIA Ch 5 (1/2)",
        sub: [
          { id: "s1", est: 20, label: "Read DDIA Ch 5 replication" },
          { id: "s2", est: 20, label: "Summarize leader-follower tradeoffs" }, // continuation inherit!
        ],
      }],
    },
    {
      id: "d02", date: "2026-12-22", title: "Part 2", soft: [],
      tasks: [{
        id: "t1", obj: "m", cat: "read", est: 30,
        label: "Read DDIA Ch 5 (2/2)", // no match in sub/leaf, inherits via (k/n) family!
        sub: [{ id: "s1", est: 30, label: "Wrap up takeaway notes" }],
      }],
    },
  ],
});

reg.registerRoadmap({
  slug: "lib-side", title: "Lib Side", icon: "🧱", accent: "#f59e0b", kind: "side",
  objectives: [{ id: "s", title: "Side", tier: "primary" }],
  library: [
    // Same URL as lib-main's DDIA → merges into one unified card with both roadmaps
    { id: "ddia-side", title: "Designing Data-Intensive Applications", by: "Martin Kleppmann",
      kind: "book", free: false, url: "https://dataintensive.net", match: ["DDIA"] },
    { id: "ostep", title: "Operating Systems: Three Easy Pieces", by: "Arpaci-Dusseau",
      kind: "book", free: true, url: "https://pages.cs.wisc.edu/~remzi/OSTEP/", match: ["OSTEP"] },
    { id: "rfc", title: "HTTP Semantics RFC", by: "IETF",
      kind: "spec", free: true, match: ["RFC 9110"] },
  ],
  days: [
    {
      id: "d01", date: "2026-12-21", title: "OS Intro", soft: [],
      tasks: [
        { id: "t1", obj: "s", cat: "read", est: 25, label: "OSTEP Ch 4 processes" },
        { id: "t2", obj: "s", cat: "read", est: 15, label: "Check DDIA appendix" },
      ],
    },
  ],
});

t.group("daymenu re-export shares single source-matching engine with library.js");
t.eq(daymenu.daySources, lib.daySources, "daymenu.daySources is literally library.daySources");

t.group("buildLibraryIndex: aggregation, cross-roadmap merge, (k/n) inheritance");
{
  store.resetAll();
  store.setTask("lib-main", "d01.t1.s1", true); // 20m done of DDIA
  const idx = lib.buildLibraryIndex([reg.getRoadmap("lib-main"), reg.getRoadmap("lib-side")]);
  t.eq(idx.length, 3, "merges shared DDIA URL into 1 card (3 unique sources total)");

  const ddia = idx.find(s => s.url === "https://dataintensive.net");
  t.eq(ddia.roadmaps.length, 2, "DDIA links both lib-main and lib-side");
  t.eq(ddia.tracks.length, 2, "DDIA spans both main and side tracks");
  t.eq(ddia.totalLeaves, 4, "DDIA matches s1 + continuation s2 + (2/2) family s1 + side t2");
  t.eq(ddia.doneLeaves, 1, "1 DDIA leaf completed");
  t.eq(ddia.totalMins, 85, "DDIA total = 20 + 20 + 30 + 15 = 85m");
  t.eq(ddia.doneMins, 20, "DDIA done = 20m");
  t.eq(ddia.remainingMins, 65, "DDIA remaining = 65m");
  t.eq(ddia.nextItem.slug, "lib-main", "earliest undone DDIA entry is on lib-main");
  t.eq(ddia.nextItem.dayId, "d01", "next scheduled jumps to d01");

  const rfc = idx.find(s => s.id === "rfc");
  t.eq(rfc.totalLeaves, 0, "unmatched catalogued source still appears with 0 entries");
  t.eq(rfc.nextItem, null, "unmatched source has nextItem = null");

  // Regression: moving a task updates its Library entry & nextItem to the destination day
  store.setMove("lib-main", "d01.t1", "d02");
  const movedIdx = lib.buildLibraryIndex([reg.getRoadmap("lib-main"), reg.getRoadmap("lib-side")]);
  const movedDdia = movedIdx.find(s => s.url === "https://dataintensive.net");
  t.eq(movedDdia.nextItem.slug, "lib-side", "after moving lib-main d01.t1 → d02 (Dec 22), earliest undone is lib-side d01 (Dec 21)");
  t.eq(movedDdia.items.filter(i => i.slug === "lib-main" && i.leafId === "d01.t1.s2")[0].dayId, "d02",
    "moved leaf points to its destination dayId (d02)");
  store.resetAll();
}

t.group("renderLibrary UI: filters, search, expandable entry checklist");
{
  const view = document.getElementById("view");
  lib.renderLibrary(view);
  t.ok(view.querySelector(".library-view"), "renders #/library view");
  t.ok(view.querySelectorAll(".lib-card").length >= 3, "renders source cards");

  // Filter Free
  const freeBtn = [...view.querySelectorAll('.lib-chip-grp[aria-label="Access"] .lib-chip')]
    .find(b => b.dataset.val === "free");
  freeBtn.click();
  t.ok([...view.querySelectorAll(".lib-card")].every(c => c.querySelector(".lib-tag.is-free")),
    "Free filter shows only free sources");

  // Filter Kind = Spec
  const specBtn = [...view.querySelectorAll('.lib-chip-grp[aria-label="Kind"] .lib-chip')]
    .find(b => b.dataset.val === "spec");
  specBtn.click();
  t.ok(view.querySelectorAll(".lib-card").length >= 1 &&
    view.querySelector('[data-source="rfc"]'), "Spec filter narrows to RFC source");

  // Reset filters and search 'kleppmann'
  view.querySelector('.lib-chip-grp[aria-label="Access"] .lib-chip[data-val="all"]').click();
  view.querySelector('.lib-chip-grp[aria-label="Kind"] .lib-chip[data-val="all"]').click();
  const search = view.querySelector(".lib-search");
  search.value = "kleppmann";
  search.dispatchEvent(new dom.window.Event("input"));
  t.eq(view.querySelectorAll(".lib-card").length, 1, "author search isolates Kleppmann book");

  // Expand checklist
  const expBtn = view.querySelector(".lib-expand");
  t.ok(!!expBtn, "renders expandable entries toggle");
  expBtn.click();
  t.eq(view.querySelectorAll(".lib-entry").length, 4, "expanding reveals all 4 matched DDIA entries");
  t.ok(view.querySelector('.lib-next[href="#/lib-main/d01"]'), "Next scheduled link points to #/lib-main/d01");
}

t.group("sidebar link & reserved route");
{
  location.hash = "#/library";
  ui.renderSidebar({
    roadmaps: [reg.getRoadmap("lib-main")],
    active: null, expandedSlug: null,
    statsFor: () => ({ pct: 0, track: "on" }),
    onNavigate() {},
  });
  const link = document.querySelector(".sb-library");
  t.ok(link && link.getAttribute("href") === "#/library", "sidebar links to #/library");
  t.ok(link.classList.contains("active"), "sidebar marks Library active on #/library");

  reg.registerRoadmap({ slug: "library", title: "Bad", objectives: [{ id: "o" }], days: [] });
  t.ok(reg.validateAll().some(p => /\[library\].*reserved route/.test(p)),
    "registry forbids roadmap taking the reserved 'library' route");
}

t.done();
