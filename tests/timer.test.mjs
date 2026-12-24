// timer.test.mjs — Phase 13: Interactive Session Timer (Stopwatch / Pomodoro),
// actual_min:<leafId> persistence, reconcile aliasing/pruning, reserved prefix,
// floating mini-pill UI, and Estimation accuracy aggregation in Insights.
import { suite } from "./_harness.mjs";

const t = suite("timer");

let JSDOM;
try { ({ JSDOM } = await import("jsdom")); }
catch { t.skip("jsdom not installed (run: npm --prefix tests install)"); }

const dom = new JSDOM(`<!doctype html><html><head><title>Roadmaps</title></head><body>
  <div id="app"><main id="main"><div id="view"></div></main></div>
  <div id="modal-root"></div>
  <div id="toast-root"></div>
</body></html>`, { url: "http://localhost/" });
global.window = dom.window;
global.document = dom.window.document;
global.localStorage = dom.window.localStorage;
global.requestAnimationFrame = fn => setTimeout(fn, 0);
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const base = new URL("../public/assets/js/", import.meta.url);
const reg = await import(new URL("registry.js", base).href);
const store = await import(new URL("store.js", base).href);
const rec = await import(new URL("reconcile.js", base).href);
const stats = await import(new URL("stats.js", base).href);
const timer = await import(new URL("timer.js", base).href);
const insights = await import(new URL("insights.js", base).href);

const T0 = 1766600000000;

t.group("timer state transitions: start, pause, resume, reset, mode switch, log");
{
  store.resetAll();
  localStorage.clear();

  const st0 = timer.startTimer({ slug: "tm-rm", leafId: "d01.t1", label: "<b>Read</b> ch1", estMins: 30, mode: "stopwatch" }, T0);
  t.eq(st0.running, true, "starts running");
  t.eq(st0.label, "Read ch1", "strips HTML from timer label");
  t.ok(!!document.getElementById("focus-timer"), "mounts singleton floating mini-pill");
  t.eq(timer.displayClock(st0, T0 + 125000), "02:05", "stopwatch formats MM:SS");

  // Pause after 10 minutes
  const paused = timer.pauseTimer(T0 + 600000);
  t.eq(paused.running, false, "pause stops timer");
  t.eq(paused.elapsedMs, 600000, "accumulates 10m elapsedMs");
  t.eq(timer.elapsedMsNow(paused, T0 + 999999), 600000, "paused clock does not advance");

  // Resume for another 5 minutes, switch to Pomodoro, verify focus time preserved
  timer.resumeTimer(T0 + 700000);
  const pomo = timer.setTimerMode("pomodoro", T0 + 1000000);
  t.eq(pomo.mode, "pomodoro", "switches to pomodoro mode");
  t.eq(pomo.focusLoggedMs, 900000, "carries 15m prior focus time across mode switch");
  t.eq(timer.displayClock(pomo, T0 + 1000000), "25:00", "pomodoro starts counting down from 25:00");
  t.eq(timer.displayClock(pomo, T0 + 1060000), "24:00", "pomodoro counts down 1 minute");

  // Log & stop after 2m in pomodoro (total 17m focus)
  const logged = timer.logAndStopTimer({ markDone: false, nowMs: T0 + 1120000 });
  t.eq(logged.logged, true, "logs session >= 30s");
  t.eq(logged.mins, 17, "logs combined 15m + 2m = 17m");
  t.eq(timer.getActualMins("tm-rm", "d01.t1"), 17, "persists actual_min:d01.t1 = 17 in store");
  t.eq(store.getCell("tm-rm", "actual_min:d01.t1")?.kind, "meta", "stored as kind='meta'");
  t.eq(document.getElementById("focus-timer"), null, "removes pill on stop");
  t.eq(localStorage.getItem(timer.TIMER_STORAGE_KEY), null, "clears localStorage on stop");

  // Second session accumulates cleanly on top of 17m
  timer.startTimer({ slug: "tm-rm", leafId: "d01.t1", label: "Read ch1", estMins: 30 }, T0);
  const res2 = timer.logAndStopTimer({ markDone: true, nowMs: T0 + 300000 }); // +5m
  t.eq(res2.mins, 5, "second session logs 5m");
  t.eq(timer.getActualMins("tm-rm", "d01.t1"), 22, "accumulates to 22m total");
  t.eq(store.isDone("tm-rm", "d01.t1"), true, "markDone ticks task done");

  // Ultra-short session (<30s) logs 0m
  timer.startTimer({ slug: "tm-rm", leafId: "d01.t2", label: "Quick", estMins: 20 }, T0);
  const tiny = timer.logAndStopTimer({ markDone: false, nowMs: T0 + 10000 });
  t.eq(tiny.logged, false, "session under 30s is not logged");
  t.eq(timer.getActualMins("tm-rm", "d01.t2"), 0, "no row written for <30s session");

  // Regression: resetTimer() must clear focusLoggedMs + phase too
  timer.startTimer({ slug: "tm-rm", leafId: "d01.t3", label: "Reset test", estMins: 30, mode: "stopwatch" }, T0);
  timer.setTimerMode("pomodoro", T0 + 600000); // 10m carried into focusLoggedMs
  const resetSt = timer.resetTimer();
  t.eq(resetSt.focusLoggedMs, 0, "reset clears carried focusLoggedMs");
  t.eq(resetSt.phase, "focus", "reset returns phase to focus");
  t.eq(resetSt.elapsedMs, 0, "reset clears elapsedMs");

  // Regression: checkPomodoroRollover returns true and switches to break with 25m logged
  timer.resumeTimer(T0);
  const rolled = timer.checkPomodoroRollover(T0 + 25 * 60 * 1000);
  t.eq(rolled, true, "Pomodoro rollover signals true on phase transition");
  const brkSt = timer.getTimerState();
  t.eq(brkSt.phase, "break", "switches to break phase");
  t.eq(brkSt.focusLoggedMs, 25 * 60 * 1000, "preserves completed 25m focus block");

  // hideTimerForLock removes pill without losing elapsed time in localStorage
  timer.hideTimerForLock();
  t.eq(document.getElementById("focus-timer"), null, "hideTimerForLock hides floating pill");
  t.ok(!!localStorage.getItem(timer.TIMER_STORAGE_KEY), "hideTimerForLock preserves state for re-login");
  timer.dismissTimer();
  store.resetAll();
}

t.group("reconcile & registry: actual_min: aliasing, pruning, reserved prefix");
{
  store.resetAll();
  t.eq(JSON.stringify(rec.referentOf("actual_min:d01.t1")), JSON.stringify({ kind: "task", id: "d01.t1" }),
    "referentOf maps actual_min:<leafId> to task");
  reg.registerRoadmap({
    slug: "tm-rec", title: "TM Rec", kind: "main",
    objectives: [{ id: "m", title: "M", tier: "primary" }],
    aliases: { "d01.old": "d01.new" },
    days: [{ id: "d01", date: "2026-12-20", title: "D1", soft: [], tasks: [
      { id: "new", obj: "m", cat: "read", est: 30, label: "New task" },
    ] }],
  });
  timer.addActualMins("tm-rec", "d01.old", 25);
  timer.addActualMins("tm-rec", "d01.gone", 15);
  const r = rec.reconcile(reg.getRoadmap("tm-rec"));
  t.eq(r.aliased, 1, "aliases actual_min:d01.old → actual_min:d01.new");
  t.eq(r.pruned, 1, "prunes orphaned actual_min:d01.gone");
  t.eq(timer.getActualMins("tm-rec", "d01.new"), 25, "aliased actual minutes preserved");
  t.eq(timer.getActualMins("tm-rec", "d01.gone"), 0, "orphaned actual minutes pruned");

  reg.registerRoadmap({
    slug: "tm-bad", title: "Bad", objectives: [{ id: "o" }],
    days: [{ id: "d01", date: "2026-12-20", tasks: [{ id: "actual_min:t1", obj: "o", est: 10, label: "bad" }], soft: [] }],
  });
  t.ok(reg.validateAll().some(p => /actual_min:t1/.test(p) || /reserved/i.test(p)),
    "registry forbids task ids starting with reserved 'actual_min:' prefix");
  store.resetAll();
}

t.group("Insights Estimation accuracy chart: hidden < 3 tasks, appears >= 3, stats.js untouched");
{
  store.resetAll();
  reg.registerRoadmap({
    slug: "tm-ins", title: "TM Ins", kind: "main",
    objectives: [{ id: "m", title: "M", tier: "primary" }],
    days: [{ id: "d01", date: "2026-12-20", title: "D1", soft: [], tasks: [
      { id: "t1", obj: "m", cat: "read", est: 30, label: "R1" },
      { id: "t2", obj: "m", cat: "read", est: 30, label: "R2" },
      { id: "t3", obj: "m", cat: "code", est: 40, label: "C1" },
    ] }],
  });
  const rm = reg.getRoadmap("tm-ins");
  const view = document.getElementById("view");
  localStorage.setItem("roadmaps_insights_scope", "tm-ins");

  // Only 2 logged → chart stays hidden
  timer.addActualMins("tm-ins", "d01.t1", 45);
  timer.addActualMins("tm-ins", "d01.t2", 45);
  insights.renderInsights(view);
  t.ok(![...view.querySelectorAll(".ins-card h3")].some(h => h.textContent === "Estimation accuracy"),
    "Estimation accuracy hidden when fewer than 3 tasks logged");

  // 3rd logged → chart appears and computes category deltas
  timer.addActualMins("tm-ins", "d01.t3", 30);
  const acc = insights.estimationAccuracy(insights.collectLeaves("tm-ins"));
  t.eq(acc.count, 3, "counts 3 logged tasks");
  const readRow = acc.rows.find(r => r.cat === "read");
  const codeRow = acc.rows.find(r => r.cat === "code");
  t.eq(readRow.deltaPct, 50, "read: 90m actual vs 60m est = +50%");
  t.eq(codeRow.deltaPct, -25, "code: 30m actual vs 40m est = -25%");

  insights.renderInsights(view);
  t.ok([...view.querySelectorAll(".ins-card h3")].some(h => h.textContent === "Estimation accuracy"),
    "Estimation accuracy renders once >= 3 tasks have logged actual minutes");

  // stats.js invested/remaining remain strictly authored-estimate based
  store.setTask("tm-ins", "d01.t1", true);
  const s = stats.computeAll(rm);
  t.eq(s.invested, 30, "stats.js invested uses authored est (30m), NOT actual_min (45m)");
  t.eq(s.remaining, 70, "stats.js remaining uses authored est (70m)");
  store.resetAll();
}

t.done();
