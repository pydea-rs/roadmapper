// render.test.mjs — a DOM smoke test under jsdom: render both real roadmaps and
// the cross-roadmap Today view (incl. the new "Your effort" panel), then tick a
// task from Today and confirm nothing throws. Requires jsdom; if it is not
// installed this file SKIPS cleanly (the pure-logic suites carry the coverage).
import { suite } from "./_harness.mjs";

const t = suite("render");

let JSDOM;
try { ({ JSDOM } = await import("jsdom")); }
catch { t.skip("jsdom not installed (run: npm --prefix tests install)"); }

// --- DOM + a fixed "today" so the Today view has schedule context ---
const dom = new JSDOM(`<!doctype html><html><body>
  <div id="app"><main id="main"><div id="view"></div></main></div>
  <div id="toast-root"></div><div id="modal-root"></div>
</body></html>`, { url: "http://localhost/" });
global.window = dom.window;
global.document = dom.window.document;
global.localStorage = dom.window.localStorage;
global.CSS = dom.window.CSS;
global.getComputedStyle = (...a) => dom.window.getComputedStyle(...a);   // slideshow geom() reads gap
global.requestAnimationFrame = fn => setTimeout(fn, 0);
dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const RealDate = Date;                       // freeze "now" = 2026-12-04 12:00 local
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(2026, 11, 4, 12, 0, 0); }
  static now() { return new RealDate(2026, 11, 4, 12, 0, 0).getTime(); }
}
global.Date = FakeDate; globalThis.Date = FakeDate;

const base = new URL("../public/assets/js/", import.meta.url);
const rmBase = new URL("../public/roadmaps/", import.meta.url);
const reg = await import(new URL("registry.js", base).href);
await import(new URL("rust-fastapi.js", rmBase).href);
await import(new URL("interp-go.js", rmBase).href);
await import(new URL("_fixture-side.js", rmBase).href);   // a SIDE-track roadmap
const store = await import(new URL("store.js", base).href);  // registers the write-through sink path
const render = await import(new URL("render.js", base).href);
const finder = await import(new URL("finder.js", base).href);

const view = document.getElementById("view");

t.group("roadmap view renders");
for (const rm of reg.getRoadmaps()) {
  render.renderRoadmap(rm, view);
  t.ok(view.querySelector(".timeline"), `${rm.slug}: timeline rendered`);
}

t.group("the hero's projection leads with the PLAN's own end date");
// The pace estimate assumes the whole 3h daily ceiling is spent every active day, while
// the plan averages well under it — so it lands months early. Read first it looks like it
// contradicts the calendar, so the plan's own date leads and the estimate follows as the
// what-if it is.
for (const rm of reg.getRoadmaps()) {
  render.renderRoadmap(rm, view);
  const line = view.querySelector(".projection");
  t.ok(line, `${rm.slug}: the hero carries a projection line`);
  const planEnd = [...rm.days].map(d => d.date).sort().pop();
  const chip = line && line.querySelector(".chip");
  t.ok(chip && chip.textContent.includes(planEnd.slice(0, 4)),
    `${rm.slug}: the leading chip carries the plan's end year`);
  t.ok(line && line.textContent.startsWith("Plan ends "),
    `${rm.slug}: the line opens with the plan's own end date`);
  const pace = line.querySelector(".proj-pace");
  t.ok(pace, `${rm.slug}: the pace estimate is still offered`);
  t.ok(pace && /what-if/i.test(pace.getAttribute("title") || ""),
    `${rm.slug}: …and says, on hover, that it is a what-if rather than the plan`);
  // the plan's date must come FIRST in the DOM, not after the estimate
  t.ok(chip && pace && (chip.compareDocumentPosition(pace) & 4),
    `${rm.slug}: the plan's date precedes the pace estimate`);
}

t.group("day cards show three progress rings (actual / original / on-time)");
render.renderRoadmap(reg.getRoadmap("interp-go"), view);   // has past days at the frozen now
t.ok(view.querySelector(".day-ring.actual"), "the Actual ring renders");
t.ok(view.querySelector(".day-ring.orig"), "the Original ring renders on reached days");
t.ok(view.querySelector(".day-ring.ontime"), "the On-time ring renders on reached days");
t.ok(view.querySelector(".ring-cell .ring-cap"), "each ring carries a caption");

t.group("a week straddling a month boundary renders its header/figures only once");
render.renderRoadmap(reg.getRoadmap("interp-go"), view);   // interp-go has weeks crossing Aug→Sep, Dec→Jan
const totalWeekGroups = view.querySelectorAll(".week-group").length;
const contGroups = view.querySelectorAll(".week-group.cont").length;
t.ok(contGroups > 0, "continuation slices exist (some weeks span two calendar months)");
t.eq(view.querySelectorAll(".week-dual").length, totalWeekGroups - contGroups,
  "the figures block renders exactly once per week, never duplicated on a continuation slice");
t.eq(view.querySelectorAll(".week-group.cont .week-dual, .week-group.cont .wk-milestone").length, 0,
  "continuation slices carry no percentages or milestone chip");

t.group("Today view + the 'Your effort' panel");
render.renderToday(view);
t.ok(view.querySelector(".today-view"), "today view rendered");
t.ok(view.querySelector(".effort"), "effort panel present");
t.eq(view.querySelectorAll(".effort-chart:not(.mini) .ec-col").length, 14, "main effort chart has 14 day-bars");

t.group("Side track surfaces separately");
t.ok(view.querySelector(".effort-side"), "effort panel shows a Side track section");
t.eq(view.querySelectorAll(".effort-side .effort-chart.mini .ec-col").length, 14, "side mini-chart has 14 day-bars");
t.ok(view.querySelector(".effort-combined"), "combined Main + Side total is shown");
t.ok(view.querySelector(".today-track-sep"), "Today digest has a Side track divider (side fixture days are overdue)");
// The side fixture's overdue task must live under the side divider, and its slug
// must NOT appear among the main cards above it.
const sideCardTitles = [...view.querySelectorAll(".today-card-title")].map(n => n.textContent);
t.ok(sideCardTitles.includes("Side Test Fixture"), "the side roadmap renders its own Today card");

t.group("structured task body (lead / refs / model) renders");
// the side fixture's overdue d02.t1 uses the structured form
t.ok(view.querySelector(".t-label.rich .t-lead"), "a structured task renders a lead line");
t.ok(view.querySelectorAll(".t-label.rich .t-ref").length >= 2, "structured refs render as list items");
t.ok(view.querySelector(".t-label.rich .t-model"), "structured task renders a takeaway/model line");
// a plain-label task (rust/interp/fixture d01) still renders the flat .t-label
t.ok(view.querySelector(".t-label"), "plain-label tasks still render a .t-label");
const prevNav = view.querySelector(".effort-navbtn.prev");
t.ok(!!prevNav, "day-stepper present");
if (prevNav) { prevNav.onclick(); t.ok(view.querySelector(".effort"), "stepping to prev day re-renders without throwing"); }
const firstBar = view.querySelector(".ec-col");
if (firstBar) { firstBar.onclick(); t.ok(view.querySelector(".today-view"), "clicking a chart bar re-renders without throwing"); }
render.renderToday(view);                     // reset selection to today

t.group("recall cards unlock only when the task is done");
const sideRm = reg.getRoadmap("fixture-side");
render.renderRoadmap(sideRm, view);
t.ok(!view.querySelector(".t-recall"), "a task with cards shows NO recall block while undone");
store.setTask("fixture-side", "d02.t1", true);   // complete the structured task
render.renderRoadmap(sideRm, view);
t.ok(view.querySelector(".t-recall"), "completing the task unlocks its recall block");
t.eq(view.querySelectorAll(".t-recall .flashcard").length, 2, "both authored cards render as flashcards");
const fc = view.querySelector(".flashcard");
t.ok(fc && !fc.classList.contains("revealed"), "a flashcard starts hidden (question only)");
if (fc) { fc.onclick(); t.ok(fc.classList.contains("revealed"), "tapping a flashcard reveals the answer"); }
render.renderToday(view);
t.ok(view.querySelector(".recall-panel"), "Today surfaces a 'Recall from earlier' panel once a side card is unlocked");
t.ok(view.querySelector(".recall-panel .flashcard"), "the recall panel shows flashcards drawn from completed side work");
store.setTask("fixture-side", "d02.t1", false);  // restore fixture state for later suites
render.renderToday(view);

t.group("parent tasks: expand, tri-state checkbox, progress, recall");
await import(new URL("raylib.js", rmBase).href);       // its tasks are broken into sub-tasks
const rl = reg.getRoadmap("raylib");
render.renderRoadmap(rl, view);
// the planner splits tasks across cards, so plenty of parents now hold a single sub —
// this block exercises the tri-state mechanism, so pick one that really has several
const parentRow = [...view.querySelectorAll(".task.parent")]
  .find(r => (rl.tasksById.get(r.dataset.task)?.subs || []).length >= 2);
t.ok(parentRow, "a task with sub-tasks renders as a .parent row");
const pid = parentRow && parentRow.dataset.task;
t.ok(parentRow && parentRow.querySelector(".t-subprogress .t-subcount"), "parent shows a done/total progress count");
// expand the summary → sub-task rows appear
parentRow.querySelector(".t-parent-head").click();
const reParent = () => view.querySelector(`.task.parent[data-task="${pid}"]`);
const subs = reParent().querySelectorAll(".t-subs .subtask");
t.ok(subs.length >= 2, "expanding the summary reveals the sub-task rows");
const n = subs.length;
// tick ONE sub-task → the parent goes partial and the count updates
subs[0].querySelector(".checkbox").onclick();
t.ok(reParent().classList.contains("partial"), "ticking one sub-task marks the parent partial (not done)");
t.eq(reParent().querySelector(".t-subcount").textContent, `1/${n}`, "the progress count reads 1 of N");
// the parent's tri-state checkbox completes every remaining sub-task
reParent().querySelector(".checkbox").onclick();
t.ok(reParent().classList.contains("done"), "the parent checkbox completes all sub-tasks");
t.ok(reParent().querySelector(".t-recall"), "a fully-complete parent unlocks its recall deck");
// clicking the full parent checkbox again clears every sub-task
reParent().querySelector(".checkbox").onclick();
t.ok(!reParent().classList.contains("done") && !reParent().classList.contains("partial"),
  "clicking a complete parent checkbox clears all sub-tasks");

t.group("milestone 'what's needed' modal lists the gating tasks with live state");
render.renderRoadmap(rl, view);
const modalRoot = document.getElementById("modal-root");
const msInfo = view.querySelector(".ms .ms-info");
t.ok(msInfo, "every milestone card carries a 'what's needed' button");
msInfo.click();
t.ok(modalRoot.querySelector(".modal .ms-tasklist"), "clicking it opens a modal with a task checklist");
const firstMs = rl.milestones[0];                              // w5.m1 — a type:"tasks" rule
const rows = modalRoot.querySelectorAll(".ms-tasklist .ms-tk");
t.eq(rows.length, firstMs.rule.require.length, "the checklist lists exactly the milestone's required tasks");
t.ok([...rows].every(r => r.classList.contains("todo")), "with nothing done, every task row reads 'todo'");
modalRoot.querySelector(".modal-foot .btn").click();           // Close
modalRoot.innerHTML = "";                                      // drop the closing layer (its 200ms removal won't fire in-test)
// complete one required parent's sub-tasks → its row flips to done on reopen
const reqTask = rl.tasksById.get(firstMs.rule.require[0]);
reqTask.subs.forEach(s => store.setTask("raylib", s.id, true));
view.querySelector(".ms .ms-info").click();
t.eq(modalRoot.querySelectorAll(".ms-tasklist .ms-tk.done").length, 1,
  "completing a required parent's sub-tasks marks its row done in the modal");
modalRoot.querySelector(".modal-foot .btn").click();
modalRoot.innerHTML = "";
reqTask.subs.forEach(s => store.setTask("raylib", s.id, false));

t.group("milestone button survives a slideshow drag (stale drag-distance gate)");
// Regression: the slideshow's capture-phase click gate swallows clicks while its
// drag distance is > 6px, and that distance is only reset by a viewport pointerdown.
// A press on the info button must reset it too — else every click after a drag is
// eaten (the "click many times before it acts" bug).
render.renderRoadmap(rl, view);
const vp = view.querySelector(".ms-show-vp");
t.ok(vp, "slideshow viewport present (default mode)");
const dragCard = view.querySelector(".ms");
const dragInfo = dragCard.querySelector(".ms-info");
const pev = (type, x, tgt) => tgt.dispatchEvent(new dom.window.MouseEvent(type, { clientX: x, bubbles: true, cancelable: true }));
// 1) drag the slideshow a real distance, leaving the gate "armed"
pev("pointerdown", 100, vp); pev("pointermove", 170, vp); pev("pointerup", 170, vp);
// 2) now a genuine click on a card's button (press resets distance, then click)
pev("pointerdown", 170, dragInfo);
dragInfo.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true, cancelable: true }));
t.ok(document.getElementById("modal-root").querySelector(".ms-tasklist"),
  "the info button opens its modal on the first click even right after a drag");
document.getElementById("modal-root").innerHTML = "";

t.group("Today 'Watch / read next' finder");
render.renderToday(view);
t.ok(view.querySelector(".today-view.has-finder"), "Today gains the finder rail when work is due/overdue");
const fpanel = view.querySelector(".finder-panel");
t.ok(fpanel && fpanel.querySelector(".finder-go"), "the finder panel renders with a shuffle button");

// deriveQuery is pure keyword extraction — no network, no LLM, no AI.
const oneTask = [rl.tasksById.get("d01.t1")];
const dq = finder.deriveQuery(rl, oneTask, { rng: () => 0.0 });
t.ok(typeof dq.q === "string" && dq.q.length > 0, "deriveQuery builds a non-empty query from task text");
t.ok(dq.q.split(" ").length <= 6, "the query is capped to a handful of terms");
t.ok(/raylib/i.test(dq.q), "the query is anchored in the roadmap's own tech (raylib)");
t.eq(dq.type, "video", "rng < 0.7 picks a video");
t.eq(finder.deriveQuery(rl, oneTask, { rng: () => 0.9 }).type, "article", "rng >= 0.7 picks an article");

// resultCard renders a safe, clickable card (title via textContent, never HTML).
const card = finder.resultCard(
  { title: "Intro to raylib", url: "https://www.youtube.com/watch?v=abc",
    thumb: "https://i.ytimg.com/vi/abc/hqdefault.jpg", source: "YouTube" },
  { topic: "Raylib", type: "video" });
t.ok(card.matches("a.finder-result.video"), "a video result is an anchor card");
t.eq(card.getAttribute("target"), "_blank", "the card opens in a new tab");
t.eq(card.querySelector(".fr-img").getAttribute("src"), "https://i.ytimg.com/vi/abc/hqdefault.jpg",
  "the video thumbnail is shown");
t.ok(/Intro to raylib/.test(card.querySelector(".fr-title").textContent), "the video title renders");

// Clicking the shuffle button runs a real search through a mocked backend.
const realFetch = global.fetch;
global.fetch = async () => ({ ok: true, headers: { get: () => "application/json" },
  json: async () => ({ ok: true, type: "video", fetched: true, results: [
    { title: "Found video", url: "https://www.youtube.com/watch?v=zzz",
      thumb: "https://i.ytimg.com/vi/zzz/hqdefault.jpg", source: "YouTube" }] }) });
fpanel.querySelector(".finder-go").click();
await new Promise(r => setTimeout(r, 5));
t.ok(fpanel.querySelector(".finder-slot .finder-result"), "a manual shuffle surfaces a result card");
t.ok(/Found video/.test(fpanel.querySelector(".fr-title")?.textContent || ""),
  "the surfaced card shows the fetched title");

// Rebuilding the panel must re-show the last pick synchronously (survives Today
// re-renders) rather than blocking on / blindly firing a fetch. With the backend
// offline here, a throwing fetch proves no synchronous search is attempted.
global.fetch = () => { throw new Error("no blind search on panel rebuild"); };
render.renderToday(view);
const reFinder = view.querySelector(".finder-panel");
t.ok(/Found video/.test(reFinder.querySelector(".fr-title")?.textContent || ""),
  "the found card is re-shown immediately when the panel is rebuilt");
global.fetch = realFetch;
render.renderToday(view);

t.group("timeline interludes: curated resource cards between days, with a seen tick");
const ilds = await import(new URL("interludes.js", base).href);
render.renderRoadmap(rl, view);
const ilCards = view.querySelectorAll(".interlude");
t.eq(ilCards.length, ilds.getInterludes("raylib").length, "every curated raylib interlude renders as a card");
const firstIl = ilCards[0];
t.ok(firstIl.querySelector(".il-media") && firstIl.querySelector(".il-title") && firstIl.querySelector(".il-note"),
  "an interlude card has a media thumb, a title and a why-now note");
t.ok(firstIl.querySelector('.il-title[target="_blank"]'), "the title opens in a new tab");
// the card sits AFTER its afterDay in the DOM (a between-days card)
const afterId = ilds.getInterludes("raylib").find(i => i.id === firstIl.dataset.interlude).afterDay;
const dayNode = view.querySelector(`.day[data-day="${afterId}"]`);
t.ok(dayNode && (dayNode.compareDocumentPosition(firstIl) & 0x04),
  "the interlude renders after the day it builds on");
const ilId = firstIl.dataset.interlude;
const ilSeen = firstIl.querySelector(".il-seen");
t.ok(!store.isSeen("raylib", ilId), "a fresh interlude is not yet marked seen");
ilSeen.onclick();
t.ok(store.isSeen("raylib", ilId) && firstIl.classList.contains("seen"), "ticking it persists + reflects 'seen'");
// an ALREADY-seen interlude must render seen from the start (initial-render path)
render.renderRoadmap(rl, view);
const reIl = view.querySelector(`.interlude[data-interlude="${ilId}"]`);
t.ok(reIl.classList.contains("seen"), "a persisted-seen interlude renders with .seen on reload");
t.ok(reIl.querySelector(".il-seen.on"), "its tick renders in the 'on' state on reload");
reIl.querySelector(".il-seen").onclick();
t.ok(!store.isSeen("raylib", ilId), "ticking again clears 'seen'");
store.resetRoadmap("raylib");

t.group("bonus disclosure survives a tick rerender (persisted open state)");
render.renderRoadmap(reg.getRoadmap("rust-fastapi"), view);   // rust-fastapi has optional/bonus tasks
const bTrack = view.querySelector(".bonus-track");
t.ok(bTrack, "a day with optional work renders a bonus track");
const bBox = bTrack.querySelector(".bonus-head").nextElementSibling;
t.eq(bBox.style.display, "none", "the bonus list starts collapsed");
bTrack.querySelector(".bonus-head").onclick();
t.eq(bBox.style.display, "flex", "clicking the header expands the bonus list");
render.rerender();                                            // a tick rerender rebuilds the DOM
t.eq(view.querySelector(".bonus-track .bonus-head").nextElementSibling.style.display, "flex",
  "the bonus list is STILL expanded after a rerender (open state persisted, like day/task disclosures)");
view.querySelector(".bonus-track .bonus-head").onclick();     // collapse again
render.rerender();
t.eq(view.querySelector(".bonus-track .bonus-head").nextElementSibling.style.display, "none",
  "collapsing it and rerendering keeps it collapsed too");
render.renderToday(view);                                     // restore the Today view for the next group

t.group("bonus tasks & bonus-only cards update day, week and general stats");
{
  const igo = reg.getRoadmap("interp-go");
  // d07 in w3 ("Go — Templates: bonus exercises") is a bonus-only day card (0 required, 1 optional)
  const bonusDay = igo.daysById.get("d07");
  const bonusTask = bonusDay.tasks[0];
  render.renderRoadmap(igo, view);
  const w3Dual = () => [...view.querySelectorAll(".week-group")].find(g => g.querySelector(".day[data-day=\"d07\"]"))?.querySelector(".week-dual");
  const d07Card = () => view.querySelector(".day[data-day=\"d07\"]");
  t.ok(d07Card().querySelector(".day-ring.bonus"), "a bonus-only day card renders a bonus ring");
  t.eq(d07Card().querySelector(".day-ring.bonus i").textContent, "0%", "…starting at 0%");
  t.ok(/bonus \+0\/1/.test(w3Dual().textContent), "week header surfaces bonus count (0/1) before ticking");
  t.ok([...view.querySelectorAll(".stats-strip .kpi")].some(k => k.querySelector(".k").textContent === "Bonus" && /0\/6/.test(k.querySelector(".v").textContent)),
    "general stats strip includes a Bonus KPI");

  // tick the bonus task directly in the card
  const cb = d07Card().querySelector(".bonus-track .task.bonus .checkbox");
  cb.onclick();
  t.eq(d07Card().querySelector(".day-ring.bonus i").textContent, "100%", "ticking the bonus-only card updates its ring to 100%");
  t.ok(d07Card().classList.contains("complete"), "…and marks the card complete");
  t.ok(/bonus \+1\/1/.test(w3Dual().textContent) && w3Dual().querySelector(".wd-bonus.on"),
    "ticking it updates the week header bonus stats (1/1)");
  t.ok([...view.querySelectorAll(".stats-strip .kpi")].some(k => k.querySelector(".k").textContent === "Bonus" && /1\/6/.test(k.querySelector(".v").textContent)),
    "general stats strip Bonus KPI updates to 1/6");
  t.ok(view.querySelector(`.meter[data-obj="${bonusTask.obj}"] .mval .bonus-plus`)?.textContent === "+1",
    "its objective meter shows +1 bonus");
  t.ok(view.querySelector(".hero-progress .dual.actual .bonus-plus")?.textContent === "+1",
    "hero progress block surfaces +1 bonus inline");

  // mixed card (required + optional on the same card): ticking bonus leaves required % unchanged
  const mixedDay = igo.days.find(d => d.tasks.some(x => !x.optional) && d.tasks.some(x => x.optional));
  const mixedCard = () => view.querySelector(`.day[data-day="${mixedDay.id}"]`);
  const mixedWeek = () => [...view.querySelectorAll(".week-group")].find(g => g.querySelector(`.day[data-day="${mixedDay.id}"]`))?.querySelector(".week-dual");
  const reqPctBefore = mixedCard().querySelector(".day-ring.actual i").textContent;
  t.ok(/★ 0\/1/.test(mixedCard().querySelector(".day-bonus")?.textContent || ""), "mixed card shows ★ 0/1 bonus pill");
  mixedCard().querySelector(".bonus-track .task.bonus .checkbox").onclick();
  t.eq(mixedCard().querySelector(".day-ring.actual i").textContent, reqPctBefore,
    "mixed card required ring stays unchanged when only bonus is ticked");
  t.ok(mixedCard().querySelector(".day-bonus.on")?.textContent === "★ 1/1",
    "mixed card bonus pill updates to ★ 1/1 (.on)");
  t.ok(mixedWeek()?.querySelector(".wd-bonus.on b")?.textContent === "+1/1",
    "mixed day's week header updates bonus count to +1/1 (.on)");
  t.ok([...view.querySelectorAll(".stats-strip .kpi")].some(k => k.querySelector(".k").textContent === "Bonus" && /2\/6/.test(k.querySelector(".v").textContent)),
    "general stats strip Bonus KPI advances to 2/6");
  store.resetRoadmap("interp-go");
  render.renderToday(view);
}

t.group("secondary-only day card shows muted sec ring and completes without altering primary hero");
{
  const igo = reg.getRoadmap("interp-go");
  const secDay = igo.daysById.get("d110");
  t.ok(secDay && secDay.tasks.every(x => !x.optional && (igo.objById.get(x.obj) || {}).tier === "secondary"),
    "interp-go d110 is a secondary-only day");
  store.resetRoadmap("interp-go");
  render.renderRoadmap(igo, view);
  const heroBefore = view.querySelector(".hero-progress .dual.actual .lead").textContent;
  const secCard = () => view.querySelector('.day[data-day="d110"]');
  t.ok(secCard().classList.contains("sec-only"), "d110 carries .sec-only");
  t.ok(secCard().querySelector(".day-ring.sec"), "d110 renders a muted .day-ring.sec");
  t.eq(secCard().querySelector(".day-ring.sec i").textContent, "0%", "…starting at 0%");

  for (const task of secDay.tasks) for (const leaf of (task.subs || [task])) store.setTask("interp-go", leaf.id, true);
  render.renderRoadmap(igo, view);
  t.eq(secCard().querySelector(".day-ring.sec i").textContent, "100%", "completing secondary tasks fills sec ring to 100%");
  t.ok(secCard().classList.contains("complete"), "…and marks the secondary-only card complete");
  t.eq(view.querySelector(".hero-progress .dual.actual .lead").textContent, heroBefore,
    "primary hero actual remains completely untouched");
  store.resetRoadmap("interp-go");
  render.renderToday(view);
}

t.group("mixed day: ticking bonus after primary is already complete does not re-fire Day complete toast");
{
  const igo = reg.getRoadmap("interp-go");
  const mixedDay = igo.days.find(d => d.tasks.some(x => !x.optional) && d.tasks.some(x => x.optional));
  store.resetRoadmap("interp-go");
  // Pre-complete every required primary task on mixedDay
  for (const task of mixedDay.tasks) {
    if (task.optional) continue;
    for (const leaf of (task.subs || [task])) store.setTask("interp-go", leaf.id, true);
  }
  const toastRoot = document.getElementById("toast-root");
  if (toastRoot) toastRoot.innerHTML = "";
  render.renderRoadmap(igo, view);
  const bonusCb = view.querySelector(`.day[data-day="${mixedDay.id}"] .bonus-track .task.bonus .checkbox`);
  bonusCb.onclick();
  t.ok(!toastRoot || !/Day complete/.test(toastRoot.textContent),
    "ticking bonus on an already-complete day does not fire another 'Day complete' toast");
  store.resetRoadmap("interp-go");
  render.renderToday(view);
}

t.group("Today: Weekly review button opens modal and toggles This week / Last week");
{
  render.renderToday(view);
  const revBtn = view.querySelector(".today-review-btn");
  t.ok(revBtn && revBtn.textContent.includes("Weekly review"), "Today hero renders Weekly review button");
  revBtn.click();
  const modal = document.querySelector("#modal-root .modal");
  t.ok(modal && modal.textContent.includes("Weekly review"), "clicking opens Weekly review modal");
  const btns = [...modal.querySelectorAll(".wr-seg .seg-btn")];
  t.eq(btns.length, 2, "modal has This week / Last week toggle");
  const rangeBefore = modal.querySelector(".wr-range").textContent;
  btns[1].click();
  t.ok(modal.querySelector(".wr-range").textContent !== rangeBefore, "switching to Last week updates date range");
  modal.querySelector(".modal-foot .btn.primary")?.click();
  render.renderToday(view);
}

t.group("Today digest: a completed parent drops off the outstanding list");
// "now" is frozen at 2026-12-04, so raylib d01.t1 (2026-12-03) is OVERDUE. A
// parent holds no done-state of its own — completing every sub must make the
// digest treat it as done (guards the collectDue parent-completeness fix). Scope
// to the RAYLIB card: data-task ids are per-roadmap, so several roadmaps share id
// "d01.t1" in the cross-roadmap digest.
//
// raylib's next day (d02) is not the frozen "today", so d01.t1 is the ONLY raylib
// item outstanding — finishing it empties the whole card. Assert on the TASK being gone (optional-chaining the card), not on the
// card surviving: an absent card satisfies the invariant just as well as an empty one.
const railCard = () => view.querySelector('.today-card a[href="#/raylib/today"]')?.closest(".today-card");
render.renderToday(view);
t.ok(railCard() && railCard().querySelector('[data-task="d01.t1"]'),
  "an incomplete overdue parent shows up in Today");
const od = rl.tasksById.get("d01.t1");
od.subs.forEach(s => store.setTask("raylib", s.id, true));   // complete every sub
render.renderToday(view);
t.ok(!railCard()?.querySelector('[data-task="d01.t1"]'),
  "once all its subs are done, the overdue parent leaves the raylib outstanding list");
od.subs.forEach(s => store.setTask("raylib", s.id, false));

store.resetRoadmap("raylib");                          // leave no state behind
render.renderToday(view);                              // next group expects the Today view

t.group("tick a task straight from Today");
const cb = view.querySelector(".today-card .task .checkbox");
if (cb) {
  const before = view.querySelectorAll(".today-card .task").length;
  cb.onclick();
  t.ok(view.querySelector(".today-view"), "tick handler re-rendered the Today view");
  t.ok(view.querySelectorAll(".today-card .task").length <= before, "the ticked row left the outstanding list (or count held)");
} else {
  t.ok(true, "no outstanding Today rows to tick (still a clean render)");
}

t.group("a re-dated (moved) day card renders on its new date");
const daymenu = await import(new URL("daymenu.js", base).href);
const igo = reg.getRoadmap("interp-go");
const movable = igo.days.find(d => daymenu.freeDatesFor(d).length > 0);
t.ok(movable, "interp-go has a day with a free gap to move into");
const newDate = daymenu.freeDatesFor(movable)[0];
store.setDayDate(igo.slug, movable.id, newDate);
render.renderRoadmap(igo, view);
const movedCard = view.querySelector(`.day[data-day="${movable.id}"]`);
t.ok(movedCard, "the moved day card still renders");
t.ok(movedCard.classList.contains("moved"), "…and is flagged .moved");
t.ok(movedCard.querySelector(".day-title .t-moved"), "…with a 'moved · was …' chip in its title");
t.eq(movedCard.querySelector(".day-date .dnum").textContent, String(Number(newDate.slice(8, 10))),
  "…and its date number is the NEW date, not the authored one");
store.setDayDate(igo.slug, movable.id, null);          // reset so state stays clean
render.renderRoadmap(igo, view);
t.ok(!view.querySelector(`.day[data-day="${movable.id}"]`).classList.contains("moved"),
  "resetting the override drops the .moved flag");

t.group("carried-over tasks say where they came from (the daily-cap re-plan)");
{
  const ru = reg.getRoadmap("rust-fastapi");
  render.renderRoadmap(ru, view);
  const host = ru.days.find(d => d.tasks.some(x => x.carried && !x.optional));
  const carried = host.tasks.find(x => x.carried && !x.optional), own = host.tasks.find(x => !x.carried);
  const from = ru.daysById.get(carried.carried);
  const chip = view.querySelector(`.task[data-task="${carried.id}"] .t-carried`);
  t.ok(chip && chip.textContent.includes(from.title), `a carried task names its original day ("${from.title}")`);
  t.ok(!own || !view.querySelector(`.task[data-task="${own.id}"] .t-carried`), "the card's own tasks carry no such chip");
  t.ok(!view.querySelector(`.day[data-day="${from.id}"] .t-carried`) || from.tasks.some(x => x.carried),
    "the origin card doesn't show it (the task lives on the later card)");
  const bonus = ru.days.flatMap(d => d.tasks.filter(x => x.optional && x.carried))[0];
  if (bonus) t.ok(view.querySelector(`.task.bonus[data-task="${bonus.id}"] .t-carried`), "a carried bonus task shows the chip too");
  // moved BACK onto the day it was carried from: that card must not claim its own task came from itself
  store.setMove(ru.slug, carried.id, from.id);
  render.renderRoadmap(ru, view);
  const back = view.querySelector(`.day[data-day="${from.id}"] .task[data-task="${carried.id}"]`);
  t.ok(back && !back.querySelector(".t-carried"), "moved back to its origin day, the task drops the carried chip");
  store.setMove(ru.slug, carried.id, null);
  render.renderRoadmap(ru, view);
  t.ok(view.querySelector(`.task[data-task="${carried.id}"] .t-carried`), "…and shows it again once the move is undone");
}

t.group("a global view releases the roadmap that was drawn in the shared mount");
render.renderRoadmap(reg.getRoadmap("rust-fastapi"), view);
t.ok(view.style.getPropertyValue("--accent"), "a roadmap view paints its identity colour on the mount");
render.renderToday(view);
t.eq(view.style.getPropertyValue("--accent"), "", "Today drops that colour (it must not tint the global view)");
render.rerender();                                     // e.g. a toast's Undo firing after navigation
t.ok(view.querySelector(".today-view") && !view.querySelector(".timeline"),
  "a late rerender() does NOT paint the old roadmap over the Today view");
render.renderRoadmap(reg.getRoadmap("rust-fastapi"), view);
render.releaseView(view);
t.eq(view.style.getPropertyValue("--accent"), "", "releaseView clears the accent for Insights/Bookmarks too");

t.group("Today's desktop rail spans exactly the rows it needs (no 999 empty grid rows)");
{
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../public/assets/css/roadmap.css", import.meta.url), "utf8");
  t.ok(!/span\s+\d{3,}/.test(css), "no huge fixed `span N` in the stylesheet (each implicit row adds a row gap)");
  render.renderToday(view);
  const tv = view.querySelector(".today-view"), rail = tv && (tv.querySelector(".today-rail") || tv.querySelector(".finder-panel"));
  if (rail) {
    const leftRows = [...tv.children].filter(c => c !== rail && !c.classList.contains("today-hero")).length;
    t.eq(rail.style.gridRow, `2 / span ${leftRows}`, `the right rail spans the left column's ${leftRows} rows`);
  } else t.ok(true, "(no rail on this frozen day — the span check is covered when one renders)");
}

t.group("focus timer buttons stay leaf-only on roadmap cards and appear on Today rows");
{
  const ru = reg.getRoadmap("rust-fastapi");
  render.renderRoadmap(ru, view);
  const parentRow = [...view.querySelectorAll(".task.parent")][0];
  t.ok(!!parentRow, "roadmap has a parent task with sub-tasks");
  const parentMeta = [...parentRow.querySelectorAll(":scope > .t-body > .t-meta")][0];
  t.eq(parentMeta.querySelector(".t-timer-btn"), null,
    "parent task row does NOT render a timer trigger (leaf-only invariant)");
  t.ok(parentRow.querySelectorAll(".subtask .t-timer-btn").length > 0,
    "sub-task leaf rows DO render timer triggers");
  const plainLeaf = [...view.querySelectorAll(".task:not(.parent):not(.bonus)")][0];
  if (plainLeaf) t.ok(!!plainLeaf.querySelector(".t-timer-btn"), "plain leaf task renders a timer trigger");

  // Today view renders timer triggers on leaf tasks and sub-tasks (not parent headers)
  render.renderToday(view);
  const todayLeaves = [...view.querySelectorAll(".today-card .task:not(.parent)")];
  for (const row of todayLeaves) t.ok(!!row.querySelector(".t-timer-btn"), "Today leaf task renders timer trigger");
  const todaySubs = [...view.querySelectorAll(".today-card .subtask")];
  for (const srow of todaySubs) t.ok(!!srow.querySelector(".t-timer-btn"), "Today sub-task renders timer trigger");
  const todayParents = [...view.querySelectorAll(".today-card .task.parent")];
  for (const prow of todayParents) {
    t.eq(prow.querySelector(":scope > .t-body > .t-meta .t-timer-btn"), null,
      "Today parent task does NOT render timer trigger on parent row");
  }
}

t.done();
