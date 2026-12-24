// rebalance.test.mjs — Phase 12: Adaptive Catch-up Planner.
// Tests cross-roadmap 180m ceiling enforcement, authored-order monotonicity,
// bonus exclusion, overflow reporting, partial checkbox selection, Undo
// snapshot restoration, and Today/Horizon UI entry points.
import { suite } from "./_harness.mjs";

const t = suite("rebalance");

let JSDOM;
try { ({ JSDOM } = await import("jsdom")); }
catch { t.skip("jsdom not installed (run: npm --prefix tests install)"); }

const dom = new JSDOM(`<!doctype html><html><body>
  <div id="app"><main id="main"><div id="view"></div></main></div>
  <div id="modal-root"></div>
  <div id="toast-root"></div>
</body></html>`, { url: "http://localhost/" });
global.window = dom.window;
global.document = dom.window.document;
global.localStorage = dom.window.localStorage;
global.requestAnimationFrame = fn => setTimeout(fn, 0);
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(2026, 11, 25, 12, 0, 0); }
  static now() { return new RealDate(2026, 11, 25, 12, 0, 0).getTime(); }
}
global.Date = FakeDate; globalThis.Date = FakeDate;
const TODAY = "2026-12-25";

const base = new URL("../public/assets/js/", import.meta.url);
const reg = await import(new URL("registry.js", base).href);
const store = await import(new URL("store.js", base).href);
const reb = await import(new URL("rebalance.js", base).href);
const stats = await import(new URL("stats.js", base).href);

reg.registerRoadmap({
  slug: "reb-a", title: "Roadmap A", icon: "⚡", kind: "main",
  objectives: [{ id: "m", title: "Core", tier: "primary" }],
  days: [
    { id: "d01", date: "2026-12-20", title: "Past 1", soft: [], tasks: [
      { id: "t1", obj: "m", est: 60, label: "Overdue 1" },
      { id: "b1", obj: "m", est: 50, label: "Overdue bonus", optional: true },
    ] },
    { id: "d02", date: "2026-12-22", title: "Past 2", soft: [], tasks: [
      { id: "t1", obj: "m", est: 80, label: "Overdue 2" },
      { id: "t2", obj: "m", est: 100, label: "Overdue 3 (overflow)" },
    ] },
    { id: "d03", date: "2026-12-25", title: "Today A", soft: [], tasks: [
      { id: "t1", obj: "m", est: 60, label: "Today req" },
    ] },
    { id: "d04", date: "2026-12-26", title: "Tomorrow A", soft: [], tasks: [
      { id: "t1", obj: "m", est: 80, label: "Tomorrow req" },
    ] },
  ],
});

reg.registerRoadmap({
  slug: "reb-b", title: "Roadmap B", icon: "🧱", kind: "side",
  objectives: [{ id: "s", title: "Side", tier: "primary" }],
  days: [
    // Occupies 70m on 2026-12-25 → total on Dec 25 across A+B = 60 + 70 = 130m (only 50m left!)
    { id: "d01", date: "2026-12-25", title: "Today B", soft: [], tasks: [
      { id: "t1", obj: "s", est: 70, label: "Shared day load" },
    ] },
    // Occupies 20m on 2026-12-26 → total on Dec 26 across A+B = 80 + 20 = 100m (80m left!)
    { id: "d02", date: "2026-12-26", title: "Tomorrow B", soft: [], tasks: [
      { id: "t1", obj: "s", est: 20, label: "Shared tomorrow" },
    ] },
  ],
});

const rmA = reg.getRoadmap("reb-a");
const rmB = reg.getRoadmap("reb-b");

t.group("planRebalance: cross-roadmap 180m ceiling, authored order, bonus exclusion, overflow");
{
  store.resetAll();
  const plan = reb.planRebalance({ roadmaps: [rmA], allRoadmaps: [rmA, rmB], today: TODAY, windowDays: 14, cap: 180 });
  t.eq(plan.beforeLoad.get("2026-12-25"), 130, "baseline load counts BOTH roadmaps on Dec 25 (60+70=130)");
  t.eq(plan.beforeLoad.get("2026-12-26"), 100, "baseline load counts BOTH roadmaps on Dec 26 (80+20=100)");
  t.eq(plan.overdue.length, 3, "gathers 3 overdue required tasks (bonus excluded)");
  t.ok(plan.overdue.every(x => x.taskId !== "d01.b1"), "bonus task is excluded");

  // Overdue 1 (60m) doesn't fit on Dec 25 (130+60=190 > 180) → lands on Dec 26 (100+60=160 <= 180)
  // Overdue 2 (80m) cannot fit on Dec 26 (160+80=240 > 180) and no later card exists → overflow
  // Overdue 3 (100m) cannot fit → overflow
  t.eq(plan.placed.length, 1, "places exactly 1 task strictly under 180m ceiling");
  t.eq(plan.placed[0].taskId, "d01.t1", "first authored overdue task placed first");
  t.eq(plan.placed[0].toDayId, "d04", "skips full Dec 25 and lands on Dec 26 (d04)");
  t.eq(plan.overflow.length, 2, "reports 2 unplaceable overflow tasks transparently");
  t.eq(plan.afterLoad.get("2026-12-26"), 160, "afterLoad stays <= 180m (160m)");
}

t.group("authored-order monotonicity & partial selection preview");
{
  store.resetAll();
  reg.registerRoadmap({
    slug: "reb-ord", title: "Order Test", kind: "main",
    objectives: [{ id: "m", title: "M", tier: "primary" }],
    days: [
      { id: "d01", date: "2026-12-20", title: "P1", soft: [], tasks: [
        { id: "t1", obj: "m", est: 90, label: "First" },
        { id: "t2", obj: "m", est: 40, label: "Second" },
      ] },
      { id: "d02", date: "2026-12-25", title: "Today", soft: [], tasks: [{ id: "t1", obj: "m", est: 100, label: "Base" }] },
      { id: "d03", date: "2026-12-26", title: "Tmr", soft: [], tasks: [] },
    ],
  });
  const rmO = reg.getRoadmap("reb-ord");
  const plan = reb.planRebalance({ roadmaps: [rmO], allRoadmaps: [rmO], today: TODAY, windowDays: 14, cap: 180 });
  // First (90m) skips Dec 25 (100+90=190>180) and lands on Dec 26.
  // Second (40m) WOULD fit on Dec 25 (100+40=140<=180), but MUST NOT leapfrog First!
  t.eq(plan.placed.length, 2, "both tasks placed");
  t.eq(plan.placed[0].toDate, "2026-12-26", "First lands on Dec 26");
  t.eq(plan.placed[1].toDate, "2026-12-26", "Second stays >= Dec 26 (never jumps ahead of prerequisite First)");

  const partial = reb.computePreviewLoads(plan, new Set([`${rmO.slug}:d01.t1`]));
  t.eq(partial.get("2026-12-26"), 90, "partial selection preview counts only checked tasks");
}

t.group("applyRebalanceMoves & restoreRebalanceMoves preserve prevMove and origDate");
{
  store.resetAll();
  const plan = reb.planRebalance({ roadmaps: [rmA], allRoadmaps: [rmA, rmB], today: TODAY, windowDays: 14, cap: 180 });
  const origBefore = stats.dayDate(rmA, rmA.slug, rmA.daysById.get("d01"));
  const snap = reb.applyRebalanceMoves(plan.placed);
  t.eq(store.getMove("reb-a", "d01.t1"), "d04", "apply writes move row d01.t1 → d04");
  t.eq(stats.dayDate(rmA, rmA.slug, rmA.daysById.get("d01")), origBefore,
    "authored day date / origDate is never modified by Catch-up moves");

  reb.restoreRebalanceMoves(snap);
  t.eq(store.getMove("reb-a", "d01.t1"), null, "Undo restores previous null move state");

  // Previous existing move is also restored cleanly on Undo
  store.setMove("reb-a", "d01.t1", "d02");
  const plan2 = reb.planRebalance({ roadmaps: [rmA], allRoadmaps: [rmA, rmB], today: TODAY, windowDays: 14, cap: 180 });
  const snap2 = reb.applyRebalanceMoves(plan2.placed);
  t.eq(store.getMove("reb-a", "d01.t1"), "d04", "re-move writes d04");
  reb.restoreRebalanceMoves(snap2);
  t.eq(store.getMove("reb-a", "d01.t1"), "d02", "Undo restores prior move (d02)");
  store.resetAll();
}

t.group("UI: openCatchupModal renders summary, bars, checkboxes, overflow, and applies with Undo");
{
  store.resetAll();
  reb.openCatchupModal({ roadmaps: [rmA] });
  const modal = document.querySelector("#modal-root .modal");
  t.ok(modal && modal.textContent.includes("Catch-up planner"), "modal renders");
  t.ok(modal.textContent.includes("3 overdue") && modal.textContent.includes("1 placed") && modal.textContent.includes("2 unplaceable"),
    "summary displays 3 overdue · 1 placed · 2 unplaceable");
  t.ok(modal.querySelectorAll(".reb-bar-row").length >= 1, "renders before/after load bars");
  t.eq(modal.querySelectorAll(".reb-task input[type='checkbox']").length, 1, "renders per-task checkbox");
  t.ok(modal.querySelector(".reb-overflow"), "renders overflow section");

  // Click Apply
  modal.querySelector("#reb-apply-btn").click();
  t.eq(store.getMove("reb-a", "d01.t1"), "d04", "clicking Apply writes accepted move");
  const undoBtn = document.querySelector("#toast-root .toast button");
  t.ok(!!undoBtn, "confirmation toast includes Undo action");
  undoBtn.click();
  t.eq(store.getMove("reb-a", "d01.t1"), null, "clicking toast Undo restores original state");
  store.resetAll();
}

t.done();
