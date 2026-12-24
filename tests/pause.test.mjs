// pause.test.mjs — Phase 22: Grace-Window / Sick-Day Mode (Non-destructive).
// Covers pure pause math (single/multiple/overlapping/adjacent spans), reconcile
// & registry reservation, stats.dayDate() + daydate: override interaction, streak
// preservation, on-time fairness during a pause, early resume + Undo, end-date
// previews, daymenu gap math, and banner/modal UI integration.
import { suite } from "./_harness.mjs";

const t = suite("pause");

let JSDOM;
try { ({ JSDOM } = await import("jsdom")); }
catch { t.skip("jsdom not installed (run: npm --prefix tests install)"); }

const dom = new JSDOM(`<!doctype html><html><body>
  <div id="app"><main id="main"><div id="view"></div></main></div>
  <div id="modal-root"></div>
  <div id="toast-root"></div>
  <div id="drawer-root"><div id="drawer-body"></div><button id="drawer-close"></button><div class="drawer-scrim"></div></div>
</body></html>`, { url: "http://localhost/" });
global.window = dom.window;
global.document = dom.window.document;
global.localStorage = dom.window.localStorage;
global.getComputedStyle = dom.window.getComputedStyle;
global.HTMLElement = dom.window.HTMLElement;
global.requestAnimationFrame = fn => setTimeout(fn, 0);
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

// Fix "today" to 2027-01-12 so pause spans around Jan 10–17 are deterministic.
const RealDate = Date;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(2027, 0, 12, 12, 0, 0); }
  static now() { return new RealDate(2027, 0, 12, 12, 0, 0).getTime(); }
}
global.Date = FakeDate; globalThis.Date = FakeDate;
const TODAY = "2027-01-12";

const base = new URL("../public/assets/js/", import.meta.url);
const reg = await import(new URL("registry.js", base).href);
const store = await import(new URL("store.js", base).href);
const reconcile = await import(new URL("reconcile.js", base).href);
const pause = await import(new URL("pause.js", base).href);
const stats = await import(new URL("stats.js", base).href);
const daymenu = await import(new URL("daymenu.js", base).href);
const render = await import(new URL("render.js", base).href);
const atlas = await import(new URL("atlas.js", base).href);

reg.registerRoadmap({
  slug: "pz-main", title: "Pause Main", icon: "⚡", kind: "main",
  objectives: [{ id: "m", title: "Core", tier: "primary" }],
  weeks: [
    { id: "w1", title: "Week 1", start: "2027-01-08" },
    { id: "w2", title: "Week 2", start: "2027-01-15" },
  ],
  days: [
    { id: "d01", date: "2027-01-08", week: "w1", title: "Before 1", soft: [], tasks: [
      { id: "t1", obj: "m", est: 60, label: "Day 1 task" },
    ] },
    { id: "d02", date: "2027-01-09", week: "w1", title: "Before 2", soft: [], tasks: [
      { id: "t1", obj: "m", est: 60, label: "Day 2 task" },
    ] },
    { id: "d03", date: "2027-01-11", week: "w1", title: "Inside pause", soft: [], tasks: [
      { id: "t1", obj: "m", est: 60, label: "Day 3 task" },
    ] },
    { id: "d04", date: "2027-01-14", week: "w1", title: "Later w1", soft: [], tasks: [
      { id: "t1", obj: "m", est: 60, label: "Day 4 task" },
    ] },
    { id: "d05", date: "2027-01-18", week: "w2", title: "Week 2 day", soft: [], tasks: [
      { id: "t1", obj: "m", est: 60, label: "Day 5 task" },
    ] },
  ],
  milestones: [
    { id: "ms1", week: "w1", title: "Finish Week 1", rule: { type: "weekPct", min: 100 } },
  ],
});

const rm = reg.getRoadmap("pz-main");
const SLUG = rm.slug;

/* ---------- 1. reconcile & registry invariants ---------- */
t.group("reconcile & registry reserve pause: prefix");
t.eq(reconcile.referentOf("pause:abc123"), null, "pause: rows are never auto-pruned");
t.eq(reconcile.referentOf("pause:2027-01-10"), null, "pause: with date-like id also kept");
reg.registerRoadmap({
  slug: "pz-bad", title: "Bad", objectives: [{ id: "o", title: "O" }],
  days: [{ id: "d01", date: "2027-01-01", tasks: [{ id: "pause:x", obj: "o", est: 10, label: "bad" }] }],
});
const probs = reg.validateAll();
t.ok(probs.some(p => p.includes("pause:x") && p.includes("reserved")), "registry rejects pause: task id");

/* ---------- 2. mergeOverlappingPauses & totalPausedDays ---------- */
t.group("mergeOverlappingPauses merges overlapping and adjacent spans");
t.eq(pause.mergeOverlappingPauses([]).length, 0, "empty input → empty array");
const mOverlap = pause.mergeOverlappingPauses([
  { from: "2027-01-10", days: 7, reason: "sick" },
  { from: "2027-01-14", days: 7, reason: "still sick" },
]);
t.eq(mOverlap.length, 1, "overlapping spans merged into one");
t.eq(mOverlap[0].from, "2027-01-10", "merged start is earliest");
t.eq(mOverlap[0].end, "2027-01-21", "merged exclusive end is latest (Jan 21)");
t.eq(mOverlap[0].days, 11, "overlapping days counted once (11, not 14)");
t.eq(mOverlap[0].reasons.join(","), "sick,still sick", "reasons combined");

const mAdjacent = pause.mergeOverlappingPauses([
  { from: "2027-01-10", days: 5 },
  { from: "2027-01-15", days: 3 },
]);
t.eq(mAdjacent.length, 1, "adjacent spans merge cleanly");
t.eq(mAdjacent[0].days, 8, "adjacent total is 5 + 3 = 8");

const mDisjoint = pause.mergeOverlappingPauses([
  { from: "2027-02-01", days: 3 },
  { from: "2027-01-10", days: 7 },
]);
t.eq(mDisjoint.length, 2, "disjoint spans stay separate");
t.eq(mDisjoint[0].from, "2027-01-10", "sorted ascending by from");
t.eq(pause.totalPausedDays(mDisjoint), 10, "totalPausedDays sums disjoint spans");
t.eq(pause.totalPausedDays(mOverlap), 11, "totalPausedDays does not double-count overlaps");

/* ---------- 3. shiftByPauses — single, multiple, overlapping ---------- */
t.group("shiftByPauses — monotonic, overlap-safe, no card lands inside a pause");
const one = [{ from: "2027-01-10", days: 7 }];
t.eq(pause.shiftByPauses("2027-01-09", one), "2027-01-09", "date before pause untouched");
t.eq(pause.shiftByPauses("2027-01-10", one), "2027-01-17", "date on pause start shifts by full duration");
t.eq(pause.shiftByPauses("2027-01-15", one), "2027-01-22", "date inside pause shifts cleanly past end");
t.eq(pause.shiftByPauses("2027-01-20", one), "2027-01-27", "date after pause shifts by full duration");

const two = [
  { from: "2027-01-10", days: 7 }, // [10, 17)
  { from: "2027-01-20", days: 3 }, // [20, 23)
];
t.eq(pause.shiftByPauses("2027-01-09", two), "2027-01-09", "before both pauses");
t.eq(pause.shiftByPauses("2027-01-10", two), "2027-01-17", "shifted past first, still before second");
t.eq(pause.shiftByPauses("2027-01-13", two), "2027-01-23", "13+7=20 hits second pause → pushed to 23");
t.eq(pause.shiftByPauses("2027-01-25", two), "2027-02-04", "after both → +10 days total");

// Strict monotonicity check across a range with overlapping + disjoint pauses
const complex = [
  { from: "2027-01-10", days: 7 },
  { from: "2027-01-14", days: 7 }, // overlaps → [10, 21) (11d)
  { from: "2027-01-25", days: 4 }, // [25, 29) (4d)
];
let prev = null;
for (let day = 1; day <= 31; day++) {
  const cur = `2027-01-${String(day).padStart(2, "0")}`;
  const shifted = pause.shiftByPauses(cur, complex);
  if (prev) t.ok(shifted > prev, `monotonic: ${cur} -> ${shifted} > ${prev}`);
  t.ok(!(shifted >= "2027-01-10" && shifted < "2027-01-21"), `${shifted} not inside merged pause 1`);
  t.ok(!(shifted >= "2027-01-25" && shifted < "2027-01-29"), `${shifted} not inside pause 2`);
  prev = shifted;
}

/* ---------- 4. Zero regression when no pause exists ---------- */
t.group("zero regression with no active pauses");
store.resetAll();
t.eq(pause.activePauses().length, 0, "no pauses stored initially");
t.eq(pause.currentPause(TODAY), null, "not paused today");
t.eq(stats.dayDate(rm, SLUG, rm.daysById.get("d03")), "2027-01-11", "dayDate returns authored date");
t.eq(stats.planEndDate(rm, SLUG), "2027-01-18", "planEnd matches last authored day");
t.eq(pause.pauseBanner(TODAY), null, "pauseBanner returns null when inactive");

/* ---------- 5. Streak preservation & on-time fairness during a pause ---------- */
t.group("streak preservation, on-time fairness, and milestone deadline under a pause");
store.resetAll();
// Complete d01 (Jan 8) and d02 (Jan 9) on time before the pause.
store.setTask(SLUG, "d01.t1", true);
store.setCell(SLUG, "done_at:d01.t1", "meta", "2027-01-08T18:00:00");
store.setTask(SLUG, "d02.t1", true);
store.setCell(SLUG, "done_at:d02.t1", "meta", "2027-01-09T18:00:00");

// Without pause: today is Jan 12, d03 (Jan 11) is undone past day → streak breaks to 0!
const sBefore = stats.computeAll(rm);
t.eq(sBefore.streak, 0, "without pause, missed Jan 11 breaks streak to 0");
t.eq(sBefore.overall.ontime.done, 2, "2 tasks on time before pause");

// Add a 7-day sick pause covering Jan 10–16 (resumes Jan 17).
const added = pause.addPause({ from: "2027-01-10", days: 7, reason: "flu" });
t.ok(!!added && added.end === "2027-01-17", "pause added for Jan 10..16, resumes Jan 17");
t.eq(stats.dayDate(rm, SLUG, rm.daysById.get("d01")), "2027-01-08", "d01 untouched");
t.eq(stats.dayDate(rm, SLUG, rm.daysById.get("d02")), "2027-01-09", "d02 untouched");
t.eq(stats.dayDate(rm, SLUG, rm.daysById.get("d03")), "2027-01-18", "d03 shifted Jan 11 → Jan 18");
t.eq(stats.dayDate(rm, SLUG, rm.daysById.get("d04")), "2027-01-21", "d04 shifted Jan 14 → Jan 21");
t.eq(stats.dayDate(rm, SLUG, rm.daysById.get("d05")), "2027-01-25", "d05 shifted Jan 18 → Jan 25");
t.eq(stats.planEndDate(rm, SLUG), "2027-01-25", "planEnd shifted +7 days");

const sPaused = stats.computeAll(rm);
t.eq(sPaused.streak, 2, "streak preserved at 2 during pause!");
t.eq(sPaused.milestones[0].status, "risk", "w1 milestone not falsely marked missed during pause");

// Completing d03 on Jan 12 (during pause) counts as ON TIME because effective date is Jan 18!
store.setTask(SLUG, "d03.t1", true);
store.setCell(SLUG, "done_at:d03.t1", "meta", "2027-01-12T10:00:00");
const sAfterDone = stats.computeAll(rm);
t.eq(sAfterDone.overall.ontime.done, 3, "completing paused card during pause counts as on time");
t.eq(sAfterDone.days.d03.ontime.pct, 100, "d03 on-time is 100%");

/* ---------- 6. Interaction with per-card daydate: overrides ---------- */
t.group("per-card daydate: overrides work inside shifted gaps");
// d02 is Jan 9, d03 shifted to Jan 18; pause covers Jan 10..16 so only Jan 17 is free & unpaused.
const free = daymenu.freeDatesFor(rm.daysById.get("d02"), TODAY);
t.deep(free, ["2027-01-17"], "freeDatesFor skips paused days (Jan 12–16) and keeps post-pause Jan 17");

// Setting an override inside the shifted gap is respected.
store.setDayDate(SLUG, "d02", "2027-01-15");
t.eq(stats.dayDate(rm, SLUG, rm.daysById.get("d02")), "2027-01-15", "daydate override inside shifted gap wins");
t.eq(pause.baseDayDate(rm.daysById.get("d02")), "2027-01-09", "baseDayDate stays Jan 9 (pause didn't shift d02)");

// Setting an override inside a paused card's shifted gap (d03 base=18, next=21 → gap 19..20)
store.setDayDate(SLUG, "d03", "2027-01-19");
t.eq(stats.dayDate(rm, SLUG, rm.daysById.get("d03")), "2027-01-19", "override inside paused card's shifted gap wins");
t.eq(pause.baseDayDate(rm.daysById.get("d03")), "2027-01-18", "paused base is Jan 18");

// An out-of-range override (e.g. Jan 12 for d03 whose shifted base is Jan 18) falls back safely.
store.setDayDate(SLUG, "d03", "2027-01-12");
t.eq(stats.dayDate(rm, SLUG, rm.daysById.get("d03")), "2027-01-18", "stale pre-pause override falls back to shifted base");

// Atlas placement carries the pause-shifted date too.
const slotD04 = atlas.placement(rm).get("d04");
t.eq(slotD04.date, "2027-01-21", "atlas.placement uses pause-shifted date (drives Horizon/Rebalance)");

/* ---------- 7. previewEndDates avoids double-counting overlaps ---------- */
t.group("previewEndDates computes truthful deltas");
const prev1 = pause.previewEndDates({ from: "2027-01-10", days: 7 }, [rm]).find(x => x.slug === SLUG);
t.eq(prev1.deltaDays, 0, "adding an identical overlapping pause previews +0d");
const prev2 = pause.previewEndDates({ from: "2027-01-14", days: 7 }, [rm]).find(x => x.slug === SLUG);
t.eq(prev2.deltaDays, 4, "extending pause from Jan 17 → Jan 21 previews +4d (not +7d)");

/* ---------- 8. Early resume & Undo ---------- */
t.group("unpauseEarly, resumeNow, and restorePauseChanges");
const res = pause.unpauseEarly(added.key, TODAY); // today=Jan 12, pause was Jan 10..16 → shortens to Jan 10..11 (2d)
t.ok(!!res && res.action === "shortened", "early resume shortens active pause");
t.eq(res.after.days, 2, "shortened duration is daysBetween(Jan 10, Jan 12) = 2");
t.eq(res.after.end, "2027-01-12", "resumes today (Jan 12)");
t.eq(pause.currentPause(TODAY), null, "no longer paused today after early resume");
t.eq(stats.dayDate(rm, SLUG, rm.daysById.get("d03")), "2027-01-13", "d03 pulled back to Jan 13 (+2d instead of +7d)");

// Undo restores original 7-day pause
pause.restorePauseChanges([res]);
t.eq(stats.dayDate(rm, SLUG, rm.daysById.get("d03")), "2027-01-18", "restorePauseChanges restores +7d shift");

// Early resume on or before start date removes pause completely
const future = pause.addPause({ from: "2027-02-01", days: 5, reason: "trip" });
const remFuture = pause.unpauseEarly(future.key, TODAY);
t.eq(remFuture.action, "removed", "unpausing before start removes pause");
t.eq(store.getCell(pause.PAUSE_SLUG, future.key), null, "cell deleted from store");

// Finished pause is a no-op
const past = pause.addPause({ from: "2027-01-01", days: 3, reason: "old" });
t.eq(pause.unpauseEarly(past.key, TODAY), null, "already-ended pause returns null");
pause.removePause(past.key);

// resumeNow ends ALL overlapping raw pauses covering today
store.resetAll();
pause.addPause({ from: "2027-01-10", days: 6, reason: "a" });
pause.addPause({ from: "2027-01-11", days: 8, reason: "b" });
t.ok(pause.currentPause(TODAY) !== null, "paused today before resumeNow");
const changes = pause.resumeNow(TODAY);
t.eq(changes.length, 2, "resumeNow shortened both overlapping pauses");
t.eq(pause.currentPause(TODAY), null, "no longer paused today after resumeNow");
pause.restorePauseChanges(changes);
t.ok(pause.currentPause(TODAY) !== null, "restorePauseChanges brings overlapping pauses back");

/* ---------- 9. UI: banner on #/today & roadmap hero + pause modal ---------- */
t.group("UI — pause banner and modal");
const view = document.getElementById("view");
render.renderToday(view);
t.ok(view.querySelector(".pause-banner"), "Today view renders active pause banner");
t.ok(view.textContent.includes("Resume now"), "banner includes Resume now button");
t.ok(view.textContent.includes("Manage pauses"), "banner includes Manage pauses button");

render.renderRoadmap(rm, view);
t.ok(view.querySelector(".pause-banner"), "Roadmap hero renders active pause banner");
const pausedCard = view.querySelector('.day[data-day="d03"]');
t.ok(pausedCard && pausedCard.querySelector(".t-paused"), "paused day card shows muted .t-paused tag (not .t-moved)");
t.ok(pausedCard && !pausedCard.classList.contains("moved"), "paused day card does not get .moved class");

// Clicking Resume now clears active pause and triggers repaint
let changedCount = 0;
const standalone = pause.pauseBanner(TODAY, { onChange: () => changedCount++ });
standalone.querySelector(".btn.primary").click();
t.eq(changedCount, 1, "Resume now calls onChange");
t.eq(pause.currentPause(TODAY), null, "Resume now clears active pause");

// Open modal, verify live preview + adding a pause
const modal = pause.openPauseModal({ today: TODAY, onChange: () => changedCount++ });
const modalRoot = document.getElementById("modal-root");
t.ok(modalRoot.querySelector(".pause-modal"), "pause modal mounts");
t.ok(modalRoot.querySelectorAll(".pause-prev-row").length >= 1, "live roadmap preview rendered");
modalRoot.querySelector(".pause-add-btn").click();
t.ok(pause.currentPause(TODAY) !== null, "Add pause button creates active pause");
t.eq(changedCount, 2, "Add pause calls onChange");
modal.close();

// Inactive banner absent on Today & roadmap
store.resetAll();
render.renderToday(view);
t.eq(view.querySelector(".pause-banner"), null, "Today view hides banner when not paused");
render.renderRoadmap(rm, view);
t.eq(view.querySelector(".pause-banner"), null, "Roadmap view hides banner when not paused");

/* ---------- 10. Regression: timeline effective-month grouping & mid-week pause span ---------- */
t.group("timeline effective-month grouping and mid-week pause span");
reg.registerRoadmap({
  slug: "pz-month", title: "Pause Month", icon: "📅", kind: "main",
  objectives: [{ id: "m", title: "Core", tier: "primary" }],
  weeks: [{ id: "w1", title: "Week 1", start: "2027-01-27" }],
  days: [
    { id: "d01", date: "2027-01-27", week: "w1", title: "Before month end", soft: [], tasks: [
      { id: "t1", obj: "m", est: 40, label: "Jan task" },
    ] },
    { id: "d02", date: "2027-01-30", week: "w1", title: "Shifted into Feb", soft: [], tasks: [
      { id: "t1", obj: "m", est: 40, label: "Pushed task" },
    ] },
  ],
});
const rmM = reg.getRoadmap("pz-month");
store.resetAll();
// Pause Jan 28 for 7 days → [Jan 28, Feb 4): d01 stays Jan 27, d02 shifts to Feb 6!
pause.addPause({ from: "2027-01-28", days: 7, reason: "month-cross" });
render.renderRoadmap(rmM, view);
const mHeads = [...view.querySelectorAll(".month-head")].map(h => h.textContent);
t.deep(mHeads, ["January 2027", "February 2027"],
  "timeline groups shifted days into their effective month without duplicate headers");
const mGroups = [...view.querySelectorAll(".month-group")];
t.ok(mGroups[0].querySelector('.day[data-day="d01"]') && !mGroups[0].querySelector('.day[data-day="d02"]'),
  "January bucket contains only d01");
t.ok(mGroups[1].querySelector('.day[data-day="d02"]'),
  "February bucket contains pause-shifted d02");

// Mid-week pause span in Atlas plate & render currentWeekStats (fake today = 2027-01-12)
store.resetAll();
pause.addPause({ from: "2027-01-10", days: 7, reason: "mid-week" });
// On pz-main: w1 starts Jan 8, d04 shifts Jan 14 -> Jan 21 → plate range must show Jan 8 – Jan 21
const S = stats.computeAll(rm);
const board = atlas.atlasBoard(rm, S);
const w1Plate = board.querySelector('[data-atlas-week="w1"]');
t.ok(w1Plate && w1Plate.querySelector(".plate-range")?.textContent.includes("Jan 21"),
  "Atlas plate range stretches to cover mid-week pause-shifted tail (Jan 21)");
t.ok(w1Plate && w1Plate.classList.contains("now"),
  "Atlas plate stays marked .now during a mid-week pause");
// Today is Jan 12 (inside w1's stretched [Jan 8, Jan 21] span) → This week KPI is active (not "—")
render.renderRoadmap(rm, view);
const wkKpi = [...view.querySelectorAll(".stats-strip .kpi")].find(k => k.querySelector(".k")?.textContent === "This week");
t.ok(wkKpi && wkKpi.querySelector(".v")?.textContent !== "—",
  "This week KPI recognizes mid-week pause-stretched span");
store.resetAll();

t.done();
