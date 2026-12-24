// insights.test.mjs — the Insights analytics view: derivation correctness
// (burn-up cumulative series, on-time vs late summary, Total aggregation) plus a
// jsdom smoke test that the page + charts render and the roadmap selector
// re-paints. Skips cleanly when jsdom is absent (pure-logic asserts still run via
// the DOM they need, so the whole file needs jsdom — mirror render.test.mjs).
import { suite } from "./_harness.mjs";

const t = suite("insights");

let JSDOM;
try { ({ JSDOM } = await import("jsdom")); }
catch { t.skip("jsdom not installed (run: npm --prefix tests install)"); }

const dom = new JSDOM(`<!doctype html><html><body>
  <div id="app"><main id="main"><div id="view"></div></main></div>
</body></html>`, { url: "http://localhost/" });
global.window = dom.window;
global.document = dom.window.document;
global.localStorage = dom.window.localStorage;
global.requestAnimationFrame = fn => setTimeout(fn, 0);
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const RealDate = Date;                       // freeze "now" = 2026-12-07 12:00 local
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(2026, 11, 7, 12, 0, 0); }
  static now() { return new RealDate(2026, 11, 7, 12, 0, 0).getTime(); }
}
global.Date = FakeDate; globalThis.Date = FakeDate;
const TODAY = "2026-12-07";

const base = new URL("../public/assets/js/", import.meta.url);
const rmBase = new URL("../public/roadmaps/", import.meta.url);
const reg = await import(new URL("registry.js", base).href);
await import(new URL("interp-go.js", rmBase).href);
await import(new URL("rust-fastapi.js", rmBase).href);
const store = await import(new URL("store.js", base).href);
const util = await import(new URL("util.js", base).href);
const insights = await import(new URL("insights.js", base).href);

const view = document.getElementById("view");
const rm = reg.getRoadmap("interp-go");
// required PRIMARY leaves — secondary-tier work has its own meter (stats.computeAll)
const reqLeaves = rm.leaves.filter(l => !l.optional && (rm.objById.get(l.obj) || {}).tier !== "secondary");

function doneOnDate(slug, id, dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  store.setTask(slug, id, true);
  store.setCell(slug, `done_at:${id}`, "meta", new RealDate(y, m - 1, d, 12, 0, 0).toISOString());
}

// 4 finished on their scheduled day (on-time), 2 finished late. The late pair is
// stamped as completed TODAY — after their scheduled day (so still "late") but on
// or before the frozen now, so they count as done-by-today. (Using a fixed +N-day
// offset would drift PAST the frozen now as the roadmap start slides later with
// each date-shift; anchoring to TODAY keeps the fixture valid across shifts.)
store.resetAll();
reqLeaves.slice(0, 4).forEach(l => doneOnDate(rm.slug, l.id, l.date));
reqLeaves.slice(4, 6).forEach(l => doneOnDate(rm.slug, l.id, TODAY));

t.group("summarize: on-time vs late vs overdue");
const leaves = insights.collectLeaves(rm.slug);
const sum = insights.summarize(leaves, TODAY);
t.eq(sum.total, reqLeaves.length, "denominator = required primary leaves");
t.ok(rm.leaves.some(l => (rm.objById.get(l.obj) || {}).tier === "secondary"), "(interp-go really has secondary work to exclude)");
t.eq(sum.done, 6, "6 required leaves done");
t.eq(sum.ontime, 4, "4 done on time");
t.eq(sum.lateDone, 2, "2 done late");
t.ok(sum.done === sum.ontime + sum.lateDone, "done splits into on-time + late");
t.ok(sum.pending + sum.overdue === sum.total - sum.done, "undone splits into pending + overdue");
t.eq(sum.puncRate, Math.round((4 / 6) * 100), "punctuality rate = on-time / done");

t.group("Insights agrees with the hero/sidebar numbers (one definition of progress)");
const statsMod = await import(new URL("stats.js", base).href);
const hero = statsMod.computeAll(rm).overall.actual;
t.eq(sum.total, hero.total, `Insights' denominator equals computeAll's (${hero.total})`);
t.eq(sum.done, hero.done, "…and so does its done count");
t.eq(sum.pct, hero.pct, "…so the percentages can never disagree");

t.group("overdue: counted where the work sits NOW, as parent tasks (like the Today digest)");
store.resetAll();
{
  // a subbed task whose day is in the past, then moved to a future day
  const pastTask = rm.days.filter(d => d.date < TODAY).flatMap(d => d.tasks).find(x => !x.optional && x.subs && x.subs.length > 1);
  const futureDay = rm.days.find(d => d.date > TODAY);
  const before = insights.summarize(insights.collectLeaves(rm.slug), TODAY);
  t.ok(before.overdueTasks >= 1 && before.overdue >= before.overdueTasks,
    `leaf-overdue (${before.overdue}) ≥ task-overdue (${before.overdueTasks}) before any move`);
  store.setMove(rm.slug, pastTask.id, futureDay.id);
  const after = insights.summarize(insights.collectLeaves(rm.slug), TODAY);
  t.eq(after.overdueTasks, before.overdueTasks - 1, "moving an overdue task to a future day removes exactly ONE overdue task");
  const isSecondary = (rm.objById.get(pastTask.obj) || {}).tier === "secondary";   // secondary leaves aren't in the donut
  t.eq(after.overdue, before.overdue - (isSecondary ? 0 : pastTask.subs.length),
    "…and its leaves leave the leaf-level overdue slice too");
  store.resetAll();
}
reqLeaves.slice(0, 4).forEach(l => doneOnDate(rm.slug, l.id, l.date));
reqLeaves.slice(4, 6).forEach(l => doneOnDate(rm.slug, l.id, TODAY));

t.group("burnup: cumulative, monotonic, bounded, four params");
const bu = insights.burnup(leaves, TODAY);
t.eq(bu.total, reqLeaves.length, "burn-up total = required leaves");
const mono = arr => arr.every((p, i) => i === 0 || p.y >= arr[i - 1].y - 1e-9);
t.ok(mono(bu.planned), "planned is non-decreasing");
t.ok(mono(bu.original), "original is non-decreasing");
t.ok(mono(bu.actual), "actual is non-decreasing");
t.ok(mono(bu.ontime), "on-time is non-decreasing");
t.ok(bu.planned[bu.planned.length - 1].y <= 100 + 1e-9, "planned tops out at ≤100%");
t.ok(bu.actual.every((p, i) => p.y >= bu.ontime[i].y - 1e-9), "actual ≥ on-time at every day");
t.ok(bu.original.every((p, i) => p.y >= bu.ontime[i].y - 1e-9), "original ≥ on-time at every day");
const lastActual = bu.actual[bu.actual.length - 1].y;
t.ok(Math.abs(lastActual - (6 / bu.total) * 100) < 1e-6, "final actual = done/total%");
t.eq(bu.original.length, bu.actual.length, "original & actual share the same truncated span");
t.ok(bu.actual.length <= bu.planned.length, "completion lines stop at today; planned spans full schedule");

t.group("original diverges from actual for work done off-schedule");
// finish a FUTURE-scheduled task today (ahead of its plan): Actual counts it now,
// Original (attributed to its later original date) does not → actualNow > originalNow.
const future = reqLeaves.filter(l => l.date > TODAY).pop();
t.ok(!!future, "roadmap has a future-scheduled task to pull forward");
doneOnDate(rm.slug, future.id, TODAY);
const bu2 = insights.burnup(insights.collectLeaves(rm.slug), TODAY);
t.ok(bu2.actualNow > bu2.originalNow + 1e-9, "early completion lifts Actual above Original at today");
// On-time is attributed to the ORIGINAL date (like stats.js), so finishing a
// future task early must NOT push On-time above Original — they share one axis.
t.ok(bu2.ontimeNow <= bu2.originalNow + 1e-9, "On-time never exceeds Original at today");
t.ok(bu2.ontime.every((p, i) => p.y <= bu2.original[i].y + 1e-9), "On-time ⊆ Original at every day");
store.setTask(rm.slug, future.id, false);   // undo so later assertions see the original 6 done

t.group("burnup: a completion dated before the first scheduled day is still counted");
// Working ahead on day one (or ticking while the whole roadmap is still in the
// future) yields a doneDate earlier than min(origDate); the cumulative Actual line
// must extend its low end to reach it, not silently drop it.
const early = [
  { optional: false, origDate: "2026-09-01", done: true, doneDate: "2026-08-30", est: 0 },
  { optional: false, origDate: "2026-09-01", done: false, doneDate: null, est: 0 },
];
const be = insights.burnup(early, "2026-09-05");
t.ok(be.first <= "2026-08-30", "window start extends back to the early completion date");
t.ok(Math.abs(be.actualNow - 50) < 1e-6, "the pre-schedule completion is included (1/2 = 50%)");

t.group("Total scope aggregates every roadmap's required work");
const allLeaves = insights.collectLeaves("__all__");
let expected = 0;
for (const r of reg.getRoadmaps()) expected += r.leaves.length;
t.eq(allLeaves.length, expected, "Total collects leaves from all roadmaps");
t.ok(insights.summarize(allLeaves, TODAY).total >= sum.total, "Total required ≥ single roadmap");

t.group("renders: hero, selector, KPIs, charts");
localStorage.setItem("roadmaps_insights_scope", rm.slug);
insights.renderInsights(view);
t.ok(view.querySelector(".insights-view"), "insights view mounts");
const sel = view.querySelector("select.ins-select");
t.ok(sel, "roadmap selector renders");
t.eq(sel.querySelectorAll("option").length, reg.getRoadmaps().length + 1, "one option per roadmap + Total");
t.eq(sel.querySelector("option").value, "__all__", "first option is Total");
t.ok(view.querySelector(".ins-readout"), "pace readout renders");
t.ok(view.querySelectorAll(".ins-kpis .kpi").length >= 5, "KPI strip renders");
t.eq(view.querySelectorAll("svg.linechart .line").length, 4, "burn-up renders 4 lines (Actual/Original/On-time/Planned)");
t.eq(view.querySelector("svg.linechart").style.fontSize, "12px", "wide burn-up uses a small axis font");
t.eq(view.querySelector("svg.barchart").style.fontSize, "26px", "grid bar chart uses a larger axis font");
t.ok(view.querySelector(".ins-highlights .ins-pill"), "highlights pills render");
t.eq(view.querySelectorAll(".seg .seg-btn").length, 3, "daily-effort range toggle has 3 options");
t.ok(view.querySelector(".chart-donut .donut-seg"), "completion donut renders segments");
t.ok(view.querySelector(".barchart .bar"), "a bar chart renders bars");
t.ok(view.querySelector(".hbars .hbar-row"), "objective bars render for a single roadmap");

t.group("selector re-paints; Total shows per-roadmap bars");
sel.value = "__all__";
sel.dispatchEvent(new dom.window.Event("change"));
t.eq(localStorage.getItem("roadmaps_insights_scope"), "__all__", "scope choice persisted");
t.ok(view.querySelector(".hbars .hbar-row"), "Total shows per-roadmap progress bars");
t.ok(view.querySelector(".linechart .line"), "burn-up still renders under Total");

t.group("bonus tasks update Insights bonus KPI and summarize without changing required headline stats");
{
  const bonusLeaf = rm.leaves.find(l => l.optional);
  t.ok(!!bonusLeaf, "interp-go has a bonus leaf");
  const beforeSum = insights.summarize(insights.collectLeaves(rm.slug), TODAY);
  t.eq(beforeSum.bonusDone, 0, "0 bonus done initially");
  t.ok(beforeSum.bonusTotal > 0, "bonusTotal > 0");
  doneOnDate(rm.slug, bonusLeaf.id, TODAY);
  const afterSum = insights.summarize(insights.collectLeaves(rm.slug), TODAY);
  t.eq(afterSum.bonusDone, 1, "bonusDone increments to 1");
  t.eq(afterSum.bonusInvested, bonusLeaf.est || 0, "bonusInvested records bonus est");
  t.eq(afterSum.done, beforeSum.done, "required headline done stays unchanged");
  t.eq(afterSum.pct, beforeSum.pct, "required headline pct stays unchanged");
  localStorage.setItem("roadmaps_insights_scope", rm.slug);
  insights.renderInsights(view);
  const kpis = [...view.querySelectorAll(".ins-kpis .kpi")];
  const bonusKpi = kpis.find(k => k.textContent.includes("Bonus"));
  t.ok(bonusKpi && bonusKpi.textContent.includes(`1/${afterSum.bonusTotal}`),
    "Insights renders Bonus KPI showing 1/total bonus");

  // zero required done + 1 bonus done must not yield NaN anywhere in KPIs/charts
  store.resetAll();
  doneOnDate(rm.slug, bonusLeaf.id, TODAY);
  localStorage.setItem("roadmaps_insights_scope", rm.slug);
  insights.renderInsights(view);
  t.ok(!/\bNaN\b/.test(view.innerHTML), "bonus-only state (0 required done) renders without NaN");
  const zeroCompleteKpi = [...view.querySelectorAll(".ins-kpis .kpi")].find(k => k.querySelector(".k")?.textContent === "Complete");
  t.ok(zeroCompleteKpi && /0%/.test(zeroCompleteKpi.textContent) && /\+1 bonus/.test(zeroCompleteKpi.textContent),
    "Complete stays 0% while surfacing (+1 bonus) subtext");
  store.resetAll();
}

t.group("summarize: secondary required time enters invested (matches stats.js); overdueTasks never collides across roadmaps");
{
  const secLeaf = rm.leaves.find(l => !l.optional && (rm.objById.get(l.obj) || {}).tier === "secondary");
  t.ok(!!secLeaf, "interp-go has a secondary required leaf");
  doneOnDate(rm.slug, secLeaf.id, TODAY);
  const sGo = statsMod.computeAll(rm);
  const sumGo = insights.summarize(insights.collectLeaves(rm.slug), TODAY);
  t.eq(sumGo.invested, sGo.invested, "Insights invested matches stats.js invested (includes secondary required work)");
  t.eq(sumGo.done, 0, "secondary required work still stays off primary headline done count");
  store.resetAll();

  // Register a tiny side roadmap sharing the exact same day/task ID (d01.t1) as interp-go & rust-fastapi
  reg.registerRoadmap({
    slug: "side-test", title: "Side Test", icon: "🧱", kind: "side",
    objectives: [{ id: "s", title: "Side Obj", tier: "primary" }],
    days: [
      { id: "d01", date: "2026-12-01", tasks: [{ id: "t1", obj: "s", est: 20, label: "side past" }], soft: [] },
      { id: "d02", date: "2026-12-10", tasks: [{ id: "t1", obj: "s", est: 25, label: "side future" }], soft: [] },
    ],
  });
  const rustRm = reg.getRoadmap("rust-fastapi");
  const allLs = insights.collectLeaves("__all__");
  const mainLs = insights.collectLeaves("__main__");
  const sumAll = insights.summarize(allLs, TODAY);
  const sumMain = insights.summarize(mainLs, TODAY);
  const expectedAllOverdue = new Set();
  for (const l of allLs) if (!l.optional && !l.done && (l.curDate || l.origDate) < TODAY) expectedAllOverdue.add(`${l.slug}:${l.task || l.id}`);
  t.eq(sumAll.overdueTasks, expectedAllOverdue.size, "overdueTasks counts matching d01.t1 IDs separately across roadmaps");
  t.eq(sumAll.total, sumMain.total + 2, "Total includes side roadmap's 2 leaves; Main excludes them");
  t.eq(sumMain.total, rm.leaves.filter(l => !l.optional && (rm.objById.get(l.obj) || {}).tier !== "secondary").length
    + rustRm.leaves.filter(l => !l.optional && (rustRm.objById.get(l.obj) || {}).tier !== "secondary").length,
    "Main scope sums only rust-fastapi + interp-go primary required leaves");

  // UI: Main option & segmented [All roadmaps | Main only] toggle appear when a side roadmap exists
  localStorage.setItem("roadmaps_insights_scope", "__all__");
  insights.renderInsights(view);
  const sel2 = view.querySelector("select.ins-select");
  const optVals = [...sel2.querySelectorAll("option")].map(o => o.value);
  t.ok(optVals[0] === "__all__" && optVals[1] === "__main__", "selector lists Total first, Main second");
  const modeBtns = [...view.querySelectorAll(".seg.ins-mode .seg-btn")];
  t.eq(modeBtns.length, 2, "toolbar renders [All roadmaps | Main only] mode toggle");
  t.ok(modeBtns[0].classList.contains("on") && !modeBtns[1].classList.contains("on"), "All roadmaps active initially");
  modeBtns[1].click();
  t.eq(localStorage.getItem("roadmaps_insights_scope"), "__main__", "clicking Main only persists __main__ scope");
  t.eq(sel2.value, "__main__", "selector stays synced with mode toggle");
  t.ok(view.querySelector(".ins-readout").textContent.includes("Main roadmaps"), "pace readout labels Main mode");
  const barNames = [...view.querySelectorAll(".hbars .hbar-name")].map(n => n.textContent);
  t.eq(barNames.length, 2, "Main mode hbars show only the 2 main roadmaps");
  t.ok(!barNames.some(n => n.includes("Side Test")), "Side Test is excluded from Main mode hbars");

  // Tick a side task and confirm Main stats ignore it while All reflects it
  doneOnDate("side-test", "d01.t1", "2026-12-01");
  const mainAfterSide = insights.summarize(insights.collectLeaves("__main__"), TODAY);
  const allAfterSide = insights.summarize(insights.collectLeaves("__all__"), TODAY);
  t.eq(mainAfterSide.done, 0, "Main done ignores side-track ticks");
  t.eq(mainAfterSide.invested, 0, "Main invested ignores side-track minutes");
  t.eq(allAfterSide.done, 1, "All done includes side-track ticks");
  t.eq(allAfterSide.invested, 20, "All invested includes side-track minutes");
  t.eq(mainAfterSide.puncRate, 0, "Main on-time rate ignores side-track completions");
  t.eq(allAfterSide.puncRate, 100, "All on-time rate includes side-track on-time completion");

  store.resetAll();
}

t.group("pace readout uses unrounded ±5 pt tolerance (matches stats.js)");
{
  // 100 leaves scheduled on TODAY; 55 done vs 50 done → exact delta check (5.4 > 5 => ahead)
  reg.registerRoadmap({
    slug: "pace-edge", title: "Pace Edge", kind: "main",
    objectives: [{ id: "p", title: "P", tier: "primary" }],
    days: [
      { id: "d01", date: "2026-12-07", tasks: Array.from({ length: 100 }, (_, i) => ({ id: `t${i + 1}`, obj: "p", est: 10, label: `t${i + 1}` })), soft: [] },
      { id: "d02", date: "2026-12-20", tasks: Array.from({ length: 85 }, (_, i) => ({ id: `t${i + 1}`, obj: "p", est: 10, label: `u${i + 1}` })), soft: [] },
    ],
  });
  // plannedNow = 100/185 = 54.054%; tick 110/185 = 59.459% → rawDelta = +5.405 (> 5), Math.round = 5 (would wrongly read "on")
  for (let i = 1; i <= 100; i++) doneOnDate("pace-edge", `d01.t${i}`, "2026-12-07");
  for (let i = 1; i <= 10; i++) doneOnDate("pace-edge", `d02.t${i}`, "2026-12-07");
  const sEdge = statsMod.computeAll(reg.getRoadmap("pace-edge"));
  localStorage.setItem("roadmaps_insights_scope", "pace-edge");
  insights.renderInsights(view);
  t.eq(sEdge.projection.track, "ahead", "stats.js classifies +5.41 pt as ahead");
  t.ok(view.querySelector(".ins-readout").classList.contains("ahead"),
    "Insights pace readout also classifies +5.41 pt as ahead (no rounding discrepancy)");
  store.resetAll();
}

t.group("slippageForecast: rolling 28-day pace, drift signs, and edge cases");
{
  const day = (est, done, doneDate, extra = {}) => ({
    optional: false, secondary: false, origDate: "2026-12-10", est, done, doneDate, ...extra,
  });

  // 280m completed inside [today-27, today] = 10m/day exactly
  const onPlan = [
    day(140, true, util.addDays(TODAY, -27)),   // inclusive window start
    day(140, true, TODAY),                      // inclusive window end
    day(100, false, null),                      // 100 / 10 = 10 days left → 2026-12-17
  ];
  const fcOn = insights.slippageForecast(onPlan, TODAY, "2026-12-17");
  t.eq(fcOn.status, "on", "exact match with planEnd → status 'on'");
  t.eq(fcOn.finish, "2026-12-17", "100m at 10m/day finishes in 10 days");
  t.eq(fcOn.driftDays, 0, "driftDays is 0 when finish === planEnd");
  t.eq(fcOn.activeDays, 2, "counts 2 distinct active days in window");
  t.eq(fcOn.avgMinsPerDay, 10, "avgMinsPerDay = 280 / 28 = 10");

  // Early: planEnd 5 days after forecasted finish
  const fcEarly = insights.slippageForecast(onPlan, TODAY, "2026-12-22");
  t.eq(fcEarly.status, "early", "finish before planEnd → status 'early'");
  t.eq(fcEarly.driftDays, -5, "negative driftDays (-5)");

  // Late: planEnd 4 days before forecasted finish
  const fcLate = insights.slippageForecast(onPlan, TODAY, "2026-12-13");
  t.eq(fcLate.status, "late", "finish after planEnd → status 'late'");
  t.eq(fcLate.driftDays, 4, "positive driftDays (+4)");
  t.eq(fcLate.pastPlanEnd, false, "future planEnd is not marked pastPlanEnd");

  // Plan end already in the past with remaining work
  const fcPast = insights.slippageForecast(onPlan, TODAY, "2026-12-01");
  t.eq(fcPast.status, "late", "past planEnd with remaining work → 'late'");
  t.eq(fcPast.pastPlanEnd, true, "pastPlanEnd flagged true");
  t.eq(fcPast.driftDays, 16, "driftDays measured from past planEnd to finish (16d)");

  // Empty window: work done 29 days ago + stampless done + bonus/secondary inside window
  const emptyWin = [
    day(140, true, util.addDays(TODAY, -28)),                  // just outside 28-day window
    day(60, true, null),                                        // stampless completion
    day(90, true, TODAY, { optional: true }),                   // bonus excluded
    day(90, true, TODAY, { secondary: true }),                  // secondary excluded
    day(100, false, null),
  ];
  const fcIns = insights.slippageForecast(emptyWin, TODAY, "2026-12-20");
  t.eq(fcIns.status, "insufficient", "zero in-window primary mins → 'insufficient'");
  t.eq(fcIns.finish, null, "no bogus finish date");
  t.eq(fcIns.driftDays, null, "no bogus driftDays");
  t.eq(fcIns.recentMins, 0, "excludes out-of-window, stampless, bonus, and secondary mins");
  t.eq(fcIns.remainingMins, 100, "remaining counts only undone primary required work");

  // All complete
  const allDone = [day(60, true, TODAY), day(30, false, null, { optional: true })];
  const fcDone = insights.slippageForecast(allDone, TODAY, "2026-12-20");
  t.eq(fcDone.status, "done", "0 remaining primary leaves → 'done'");
  t.eq(fcDone.driftDays, 0, "done has 0 drift");

  // Zero-estimate remaining leaves fall back to leaf pace
  const zeroEst = [
    day(0, true, TODAY),
    day(0, false, null),
  ];
  const fcZero = insights.slippageForecast(zeroEst, TODAY, "2027-01-10");
  t.eq(fcZero.daysLeft, 28, "zero-est remaining uses leaf pace (1 / (1/28) = 28d)");
  t.eq(fcZero.finish, util.addDays(TODAY, 28), "finish matches leaf-pace projection");

  // Empty required list
  t.eq(insights.slippageForecast([], TODAY, "2026-12-20"), null, "no required leaves → null");

  // Exact integer arithmetic avoids IEEE 754 off-by-one (150 / (150 / 28) → 29 instead of 28)
  const fpExact = insights.slippageForecast([day(150, true, TODAY), day(150, false, null)], TODAY, "2027-01-04");
  t.eq(fpExact.daysLeft, 28, "150m remaining at 150m/28d = exactly 28 days (no float ceil overshoot)");
  t.eq(fpExact.driftDays, 0, "driftDays is 0 when finish lands exactly on planEnd");
}

t.group("slippageForecast UI: renders card, fallback text, and separates __all__ vs __main__");
{
  store.resetAll();
  // No recent effort → fallback copy, never Infinity/NaN
  localStorage.setItem("roadmaps_insights_scope", "__all__");
  insights.renderInsights(view);
  const fcEmptyCard = view.querySelector(".ins-forecast");
  t.ok(fcEmptyCard, "forecast card renders inside Insights");
  t.ok(fcEmptyCard.classList.contains("insufficient"), "insufficient class applied when no recent data");
  t.ok(fcEmptyCard.textContent.includes("Need more recent data"), "shows fallback text instead of Infinity");
  t.ok(!/Infinity|NaN/.test(fcEmptyCard.textContent), "no Infinity or NaN in forecast card");

  // Complete one main task + one side task (side-test has 2 leaves, registered earlier)
  const mainRm = reg.getRoadmap("interp-go");
  const mainLeaf = mainRm.leaves.find(l => !l.optional && (mainRm.objById.get(l.obj) || {}).tier !== "secondary");
  doneOnDate(mainRm.slug, mainLeaf.id, TODAY);
  doneOnDate("side-test", "d01.t1", TODAY);

  const fcAllData = insights.slippageForecast(insights.collectLeaves("__all__"), TODAY, "2027-11-09");
  const fcMainData = insights.slippageForecast(insights.collectLeaves("__main__"), TODAY, "2027-11-09");
  t.eq(fcAllData.recentMins, fcMainData.recentMins + 20, "__all__ forecast includes side-test 20m; __main__ excludes it");
  t.eq(fcAllData.remainingMins, fcMainData.remainingMins + 25, "__all__ remaining includes side-test's undone 25m");

  // Switch UI to __main__ and verify forecast card renders computed date + pace without side-test
  localStorage.setItem("roadmaps_insights_scope", "__main__");
  insights.renderInsights(view);
  const fcMainCard = view.querySelector(".ins-forecast");
  t.ok(fcMainCard && !fcMainCard.classList.contains("insufficient"), "__main__ forecast card computes finish date");
  t.ok(fcMainCard.textContent.includes(util.fmtDateHuman(fcMainData.finish)), "__main__ card displays main forecasted finish date");

  // Confirm stats.js ceiling-based projection is unaffected by Insights forecast
  const projBefore = statsMod.computeAll(mainRm).projection;
  t.ok(typeof projBefore.expectedFinish === "string" && projBefore.expectedFinish.length === 10,
    "stats.js projection.expectedFinish remains intact");
  store.resetAll();
}

t.group("weeklyTrackSplit: Monday bucketing, mutual exclusivity, and Track balance chart");
{
  store.resetAll();
  // Register a tiny side roadmap that also has an optional (bonus) leaf to verify
  // optional takes priority over kind === "side".
  reg.registerRoadmap({
    slug: "side-bonus-test", title: "Side Bonus Test", icon: "🧪", kind: "side",
    objectives: [{ id: "sb", title: "SB", tier: "primary" }],
    days: [{
      id: "d01", date: "2026-12-01", soft: [],
      tasks: [
        { id: "t1", obj: "sb", est: 40, label: "side req" },
        { id: "t2", obj: "sb", est: 15, label: "side bonus", optional: true },
      ],
    }],
  });
  const mainRm = reg.getRoadmap("interp-go");
  const mainReq = mainRm.leaves.find(l => !l.optional && (mainRm.objById.get(l.obj) || {}).tier !== "secondary");
  const mainSec = mainRm.leaves.find(l => !l.optional && (mainRm.objById.get(l.obj) || {}).tier === "secondary");
  const mainBon = mainRm.leaves.find(l => l.optional);

  // Two Monday-anchored weeks:
  //   Week 1 (Mon 2026-11-30): main req + side req + side optional (bonus)
  //   Week 2 (Mon 2026-12-07): main secondary req + main bonus
  doneOnDate(mainRm.slug, mainReq.id, "2026-12-02");     // Wed → week of 2026-11-30
  doneOnDate("side-bonus-test", "d01.t1", "2026-12-06"); // Sun → week of 2026-11-30
  doneOnDate("side-bonus-test", "d01.t2", "2026-12-04"); // Fri → week of 2026-11-30 (bonus!)
  doneOnDate(mainRm.slug, mainSec.id, "2026-12-07");     // Mon → week of 2026-12-07 (main)
  doneOnDate(mainRm.slug, mainBon.id, "2026-12-07");     // Mon → week of 2026-12-07 (bonus)
  // Stampless + future-dated completions must be excluded
  const extraReq = mainRm.leaves.find(l => !l.optional && l.id !== mainReq.id && l.id !== mainSec.id);
  store.setTask(mainRm.slug, extraReq.id, true);
  store.setCell(mainRm.slug, `done_at:${extraReq.id}`, "meta", null); // genuinely stampless
  const futureLeaf = mainRm.leaves.find(l => !l.optional && l.id !== mainReq.id && l.id !== mainSec.id && l.id !== extraReq.id);
  doneOnDate(mainRm.slug, futureLeaf.id, "2026-12-20");  // after TODAY

  const weeks = insights.weeklyTrackSplit(TODAY);
  t.eq(weeks.length, 2, "buckets into 2 Monday-anchored weeks");
  t.eq(weeks[0].week, "2026-11-30", "Wed/Fri/Sun map to Monday 2026-11-30");
  t.eq(weeks[1].week, "2026-12-07", "Mon maps to Monday 2026-12-07");
  t.eq(weeks[0].main, mainReq.est || 0, "week 1 main = mainReq est");
  t.eq(weeks[0].side, 40, "week 1 side = required side task (40m), excluding side optional");
  t.eq(weeks[0].bonus, 15, "side optional leaf routes to bonus (15m)");
  t.eq(weeks[1].main, mainSec.est || 0, "main secondary required task routes to main");
  t.eq(weeks[1].side, 0, "week 2 side = 0");
  t.eq(weeks[1].bonus, mainBon.est || 0, "week 2 bonus = main optional est");
  t.ok(weeks.every(w => w.main + w.side + w.bonus === w.total),
    "mutual exclusivity: main + side + bonus === total for every week");

  // maxWeeks cap keeps only the most recent weeks
  const capped = insights.weeklyTrackSplit(TODAY, 1);
  t.eq(capped.length, 1, "maxWeeks=1 returns 1 week");
  t.eq(capped[0].week, "2026-12-07", "maxWeeks keeps the most recent week");

  // UI renders Track balance inside .ins-grid even when viewing Main only
  localStorage.setItem("roadmaps_insights_scope", "__main__");
  insights.renderInsights(view);
  const cards = [...view.querySelectorAll(".ins-grid .ins-card")];
  const tbCard = cards.find(c => c.querySelector("h3")?.textContent === "Track balance");
  t.ok(!!tbCard, "Track balance card renders inside .ins-grid under Main mode");
  t.ok(tbCard.textContent.includes("All roadmaps"), "card hint clarifies All roadmaps scope");
  const legendText = tbCard.querySelector(".chart-legend")?.textContent || "";
  t.ok(legendText.includes("Main") && legendText.includes("Side") && legendText.includes("Bonus"),
    "legend shows Main, Side, and Bonus");
  const tipTitle = tbCard.querySelector("svg.barchart .bar title")?.textContent || "";
  t.ok(/Week of .*:.*%/.test(tipTitle), "stacked bar tooltip includes week date and % share");
  store.resetAll();
}

t.group("Activity heatmap: renders in Insights, handles empty history, respects scope");
{
  store.resetAll();
  localStorage.setItem("roadmaps_insights_scope", "__all__");
  insights.renderInsights(view);
  const hmCard = [...view.querySelectorAll(".ins-card.wide")].find(c => c.querySelector("h3")?.textContent === "Activity heatmap");
  t.ok(!!hmCard, "Activity heatmap renders as a wide card in Insights");
  t.ok(hmCard.textContent.includes("No activity recorded yet"), "empty history shows friendly summary");
  t.ok(hmCard.querySelectorAll(".hm-cell.lvl-0").length > 360, "empty history renders full trailing-year grid at level 0");

  // Complete a side-track task on TODAY; __all__ lights it up, __main__ stays blank
  doneOnDate("side-bonus-test", "d01.t1", TODAY); // 40m → level 2
  localStorage.setItem("roadmaps_insights_scope", "__all__");
  insights.renderInsights(view);
  const allCell = view.querySelector(`.heatmap .hm-cell[data-date="${TODAY}"]`);
  t.eq(allCell.getAttribute("data-level"), "2", "__all__ heatmap reflects 40m side task as level 2");
  t.ok(/40m · 1 task/.test(allCell.querySelector("title")?.textContent || ""), "cell tooltip shows duration and task count");

  localStorage.setItem("roadmaps_insights_scope", "__main__");
  insights.renderInsights(view);
  const mainCell = view.querySelector(`.heatmap .hm-cell[data-date="${TODAY}"]`);
  t.eq(mainCell.getAttribute("data-level"), "0", "__main__ heatmap excludes side-track task");

  // Clicking a cell queues pendingEffortDate and routes to #/today
  const renderMod = await import(new URL("render.js", base).href);
  const targetDate = util.addDays(TODAY, -3);
  view.querySelector(`.heatmap .hm-cell[data-date="${targetDate}"]`).dispatchEvent(new dom.window.Event("click"));
  t.eq(dom.window.location.hash, "#/today", "clicking heatmap cell navigates to #/today");
  renderMod.renderToday(view);
  t.ok(view.querySelector(".effort-date")?.textContent.includes(util.fmtDateHuman(targetDate)),
    "renderToday consumes queued heatmap date for effort panel");
  store.resetAll();
}

t.done();
