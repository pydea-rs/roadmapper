// sidequests.test.mjs — Personal Side Quests feature: CRUD, URL/date validation,
// roadmap-stats isolation, bucketing invariants, on-time rules, standalone stats,
// Today right-rail integration, dedicated #/sidequests view, modal form,
// sidebar badge, reserved route, and Command Palette indexing.
import { createRequire } from "node:module";
import { suite } from "./_harness.mjs";

const require = createRequire(import.meta.url);
let JSDOM;
try { ({ JSDOM } = require("jsdom")); }
catch { console.log("skipped: jsdom not installed"); console.log("##RESULT file=sidequests pass=0 fail=0 skip=1"); process.exit(0); }

const t = suite("sidequests");

const dom = new JSDOM(`<!doctype html><html><body>
  <div id="app"><aside id="sidebar"><nav id="sb-list"></nav></aside><main id="main"><div id="view"></div></main></div>
  <div id="modal-root"></div>
  <div id="toast-root"></div>
</body></html>`, { url: "https://example.test/" });

global.window = dom.window;
global.document = dom.window.document;
global.localStorage = dom.window.localStorage;
global.location = dom.window.location;
global.requestAnimationFrame = fn => fn();
global.getComputedStyle = dom.window.getComputedStyle;
global.fetch = async () => ({ ok: true, headers: { get: () => "application/json" }, json: async () => ({ ok: true, results: [] }) });

const base = new URL("../public/assets/js/", import.meta.url);
const store = await import(new URL("store.js", base).href);
const reg = await import(new URL("registry.js", base).href);
const stats = await import(new URL("stats.js", base).href);
const ui = await import(new URL("ui.js", base).href);
const render = await import(new URL("render.js", base).href);
const palette = await import(new URL("palette.js", base).href);
const sq = await import(new URL("sidequests.js", base).href);
const { todayStr, addDays } = await import(new URL("util.js", base).href);

const TODAY = todayStr();
const YESTERDAY = addDays(TODAY, -1);
const TWO_DAYS_AGO = addDays(TODAY, -2);
const TOMORROW = addDays(TODAY, 1);
const NEXT_WEEK = addDays(TODAY, 7);

// Minimal roadmap fixture to prove stats isolation & Today rail layout
reg.registerRoadmap({
  slug: "demo-rm",
  title: "Demo Roadmap",
  icon: "🦀",
  kind: "main",
  objectives: [{ id: "o1", title: "Core", tier: "primary", weight: 1 }],
  days: [
    {
      id: "d01",
      date: TODAY,
      title: "Day 1",
      tasks: [{ id: "t1", obj: "o1", cat: "read", est: 45, label: "Read chapter 1" }],
    },
  ],
});
const demoRm = reg.getRoadmap("demo-rm");

/* ---------------- CRUD & validation ---------------- */
t.group("CRUD, validation & malformed cells");
store.resetAll();

const q1 = sq.createSideQuest({
  title: "Read DDIA passage",
  type: "book",
  est: 30,
  dueDate: TODAY,
  priority: "high",
  url: "https://dataintensive.net",
  notes: "Focus on replication",
  meta: { scope: "passage", bookTitle: "DDIA", author: "Kleppmann", pages: "pp. 151–160" },
});
t.ok(q1.id.startsWith("sq_"), "creates quest with sq_ id");
t.eq(q1.done, false, "new quest starts incomplete");
t.eq(q1.doneAt, null, "new quest has null doneAt");
t.eq(q1.url, "https://dataintensive.net", "keeps https URL");
t.eq(q1.meta.scope, "passage", "keeps book scope");

const qBadUrl = sq.createSideQuest({
  title: "Unsafe URL test",
  type: "article",
  url: "javascript:alert(1)",
});
t.eq(qBadUrl.url, null, "strips non-http(s) URL");
sq.deleteSideQuest(qBadUrl.id);

const qBareUrl = sq.createSideQuest({
  title: "Bare protocol URL test",
  type: "article",
  url: "https://",
});
t.eq(qBareUrl.url, null, "strips bare https:// URL with no host");
sq.deleteSideQuest(qBareUrl.id);

let threwEmpty = false;
try { sq.createSideQuest({ title: "   " }); } catch { threwEmpty = true; }
t.ok(threwEmpty, "rejects blank title");

let threwDate = false;
try { sq.createSideQuest({ title: "Bad dates", appearDate: TOMORROW, dueDate: TODAY }); } catch { threwDate = true; }
t.ok(threwDate, "rejects appearDate after dueDate");

// Malformed cell resilience
store.setCell(sq.SIDEQUEST_SLUG, "sq_broken", "sidequest", "{not json");
t.eq(sq.listSideQuests().length, 1, "skips malformed stored cells");
store.setCell(sq.SIDEQUEST_SLUG, "sq_broken", "sidequest", null);

// Completion & edit preserves doneAt
const doneStamp = `${TODAY}T10:00:00.000+03:30`;
const tRes = sq.setSideQuestDone(q1.id, true, { nowStamp: doneStamp });
t.eq(tRes.quest.done, true, "marks quest done");
t.eq(tRes.quest.doneAt, doneStamp, "records doneAt stamp");
const reRes = sq.setSideQuestDone(q1.id, true, { nowStamp: `${TOMORROW}T10:00:00.000+03:30` });
t.eq(reRes.quest.doneAt, doneStamp, "idempotent re-done preserves original doneAt");

const edited = sq.updateSideQuest(q1.id, { title: "Read DDIA §5", est: 40 });
t.eq(edited.title, "Read DDIA §5", "updates title");
t.eq(edited.est, 40, "updates est");
t.eq(edited.done, true, "preserves done across edit");
t.eq(edited.doneAt, doneStamp, "preserves doneAt across edit");

sq.setSideQuestDone(q1.id, false);
t.eq(sq.getSideQuest(q1.id).doneAt, null, "unchecking clears doneAt");

const removed = sq.deleteSideQuest(q1.id);
t.eq(sq.getSideQuest(q1.id), null, "delete removes quest");
sq.restoreSideQuest(removed);
t.ok(!!sq.getSideQuest(q1.id), "restoreSideQuest restores deleted quest");

/* ---------------- Core roadmap stats isolation ---------------- */
t.group("roadmap stats isolation");
const beforeStats = stats.computeAll(demoRm);
const sqIso = sq.createSideQuest({ title: "Extra video", type: "video", est: 120, dueDate: TODAY });
sq.setSideQuestDone(sqIso.id, true);
const afterStats = stats.computeAll(demoRm);
t.eq(afterStats.overall.doneLeaves, beforeStats.overall.doneLeaves, "roadmap doneLeaves unchanged");
t.eq(afterStats.overall.estTotal, beforeStats.overall.estTotal, "roadmap estTotal unchanged");
t.eq(afterStats.overall.pct, beforeStats.overall.pct, "roadmap pct unchanged");

/* ---------------- Bucketing & On-time rules ---------------- */
t.group("bucketing invariants & on-time outcomes");
store.resetAll();

const bOverdue = sq.createSideQuest({ title: "Overdue one", type: "book", est: 20, dueDate: YESTERDAY });
const bDueToday = sq.createSideQuest({ title: "Due today", type: "video", est: 30, dueDate: TODAY });
const bAppearToday = sq.createSideQuest({ title: "Appear today no due", type: "article", est: 15, appearDate: TODAY });
const bAppearPast = sq.createSideQuest({ title: "Appear past no due", type: "other", est: 10, appearDate: TWO_DAYS_AGO });
const bAppearDueLater = sq.createSideQuest({ title: "Appear today due later", type: "project", est: 60, appearDate: TODAY, dueDate: NEXT_WEEK });
const bSoonDue = sq.createSideQuest({ title: "Due tomorrow", type: "video", est: 25, dueDate: TOMORROW });
const bSoonAppear = sq.createSideQuest({ title: "Appear tomorrow", type: "article", est: 20, appearDate: TOMORROW });
const bUpcoming = sq.createSideQuest({ title: "Next week", type: "project", est: 90, dueDate: NEXT_WEEK });
const bPerm = sq.createSideQuest({ title: "Permanent quest", type: "book", est: 45, meta: { scope: "whole" } });
const bDoneNoDue = sq.createSideQuest({ title: "Untimed finished", type: "other", est: 20 });
sq.setSideQuestDone(bDoneNoDue.id, true, { nowStamp: `${TODAY}T09:00:00.000+03:30` });
const bDoneLate = sq.createSideQuest({ title: "Late finished", type: "book", est: 30, dueDate: TWO_DAYS_AGO });
sq.setSideQuestDone(bDoneLate.id, true, { nowStamp: `${TODAY}T09:00:00.000+03:30` });
const bDoneOnTime = sq.createSideQuest({ title: "On-time finished", type: "video", est: 25, dueDate: TODAY });
sq.setSideQuestDone(bDoneOnTime.id, true, { nowStamp: `${TODAY}T08:00:00.000+03:30` });

t.eq(sq.questBucket(bOverdue, TODAY), "overdue", "past dueDate → overdue");
t.eq(sq.questBucket(bDueToday, TODAY), "today", "dueDate === today → today");
t.eq(sq.questBucket(bAppearToday, TODAY), "today", "appearDate === today (no deadline) → today");
t.eq(sq.questBucket(bAppearPast, TODAY), "today", "appearDate < today (no deadline) → today");
t.eq(sq.questBucket(bAppearDueLater, TODAY), "today", "appearDate <= today with future deadline → today");
t.eq(sq.questBucket(bSoonDue, TODAY), "soon", "dueDate === tomorrow → soon");
t.eq(sq.questBucket(bSoonAppear, TODAY), "soon", "appearDate === tomorrow → soon");
t.eq(sq.questBucket(bUpcoming, TODAY), "upcoming", "future date beyond tomorrow → upcoming");
t.eq(sq.questBucket(bPerm, TODAY), "permanent", "no deadline & no appearDate → permanent");
t.eq(sq.questBucket(sq.getSideQuest(bDoneNoDue.id), TODAY), "done", "completed → done");

const parts = sq.partitionQuests(sq.listSideQuests(), TODAY);
const totalPart = parts.overdue.length + parts.today.length + parts.soon.length
  + parts.upcoming.length + parts.permanent.length + parts.done.length;
t.eq(totalPart, sq.listSideQuests().length, "partition is disjoint and complete");
t.eq(parts.overdue.length, 1, "1 overdue");
t.eq(parts.today.length, 4, "4 active today");
t.eq(parts.soon.length, 2, "2 coming soon (tomorrow)");
t.eq(parts.upcoming.length, 1, "1 upcoming");
t.eq(parts.permanent.length, 1, "1 permanent");
t.eq(parts.done.length, 3, "3 done");

t.eq(sq.questOutcome(sq.getSideQuest(bDoneNoDue.id)), "ontime", "no-deadline completed counts as on-time");
t.eq(sq.questOutcome(sq.getSideQuest(bDoneOnTime.id)), "ontime", "completed on due date counts as on-time");
t.eq(sq.questOutcome(sq.getSideQuest(bDoneLate.id)), "late", "completed after due date counts as late");

const st = sq.sideQuestStats(sq.listSideQuests(), TODAY);
t.eq(st.total, 12, "total 12 quests");
t.eq(st.done, 3, "3 completed");
t.eq(st.active, 9, "9 active");
t.eq(st.ontime, 2, "2 on-time (1 timed + 1 untimed)");
t.eq(st.late, 1, "1 late");
t.eq(st.noDeadlineDone, 1, "tracks untimed completed count");
t.eq(st.ontimeRate, 67, "on-time rate rounds 2/3 to 67%");
t.eq(st.estDone, 75, "estDone sums completed quests (20+30+25)");
t.eq(st.estToday, 115, "estToday sums today bucket (30+15+10+60)");

const badge = sq.sideQuestTodayBadge(TODAY);
t.eq(badge.activeToday, 4, "badge counts today");
t.eq(badge.overdue, 1, "badge counts overdue");
t.eq(badge.total, 5, "badge total is today + overdue");

/* ---------------- DOM: #/sidequests view ---------------- */
t.group("#/sidequests view, accordions & focus preservation");
const view = document.getElementById("view");
sq.renderSideQuests(view);
t.ok(!!view.querySelector(".sq-view"), "renders .sq-view");
t.ok(!!view.querySelector(".sq-kpis"), "renders KPI strip");
t.ok(!!view.querySelector(".sq-stats-card"), "renders detailed stats sidebar card");
t.ok(!!view.querySelector(".sq-soon-card"), "renders Coming Soon sidebar card");
t.ok(view.querySelector(".sq-soon-card").textContent.includes("Due tomorrow"), "Coming Soon lists due-tomorrow quest");
t.ok(view.querySelector(".sq-soon-card").textContent.includes("Appear tomorrow"), "Coming Soon lists appear-tomorrow quest");

const overdueAcc = view.querySelector(".sq-acc.is-overdue");
const permAcc = view.querySelector(".sq-acc.is-perm");
t.ok(overdueAcc && overdueAcc.querySelector(".sq-acc-btn").getAttribute("aria-expanded") === "false", "Overdue starts collapsed");
t.ok(overdueAcc.querySelector(".sq-acc-body").hidden === true, "Overdue body starts hidden");
t.ok(permAcc && permAcc.querySelector(".sq-acc-btn").getAttribute("aria-expanded") === "false", "Permanents starts collapsed");
t.ok(permAcc.querySelector(".sq-acc-body").hidden === true, "Permanents body starts hidden");

// Expanding Permanents and completing the permanent quest removes it immediately
permAcc.querySelector(".sq-acc-btn").click();
t.eq(permAcc.querySelector(".sq-acc-btn").getAttribute("aria-expanded"), "true", "Permanents expands on click");
t.eq(permAcc.querySelector(".sq-acc-body").hidden, false, "Permanents body visible when open");
permAcc.querySelector(".sq-check").click();
t.eq(view.querySelector(".sq-acc.is-perm"), null, "completing last permanent removes Permanents accordion");
sq.setSideQuestDone(bPerm.id, false); // restore for remaining tests

// Search preserves <input> element identity (no focus loss)
sq.renderSideQuests(view);
const searchEl = view.querySelector(".sq-search");
searchEl.value = "Permanent";
searchEl.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
t.eq(view.querySelector(".sq-search"), searchEl, "search input element stays mounted while filtering");
t.eq(view.querySelectorAll(".sq-card").length, 1, "search filters cards to matching quest");

// Pick one clears a non-matching search query so the picked card is visible
searchEl.value = "___no_match_xyz___";
searchEl.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
t.eq(view.querySelectorAll(".sq-card").length, 0, "non-matching query hides all cards");
view.querySelector(".sq-pick-btn").click();
t.ok(searchEl.value === "" && view.querySelectorAll(".sq-card").length > 0, "Pick one clears non-matching query to reveal picked quest");

// Snoozing an untimed (appear-only) quest shifts appearDate without inventing a deadline
const untimedQ = sq.createSideQuest({ title: "Untimed snooze test", type: "article", appearDate: TODAY });
sq.renderSideQuests(view);
const untimedCard = [...view.querySelectorAll(".sq-card")].find(c => c.dataset.sqId === untimedQ.id);
untimedCard.querySelector('.sq-icon-act[title="More actions"]').click();
const menu1 = [...document.querySelectorAll(".ctx-menu")].at(-1);
[...menu1.querySelectorAll(".ctx-item")].find(b => b.textContent.includes("Snooze +1 day")).click();
const afterSnooze = sq.getSideQuest(untimedQ.id);
t.eq(afterSnooze.dueDate, null, "snoozing untimed quest does not invent a deadline");
t.eq(afterSnooze.appearDate, TOMORROW, "snoozing untimed quest moves appearDate to tomorrow");
sq.deleteSideQuest(untimedQ.id);

// Snoozing a timed quest whose appearDate is today shifts both appearDate and dueDate out of Today
const timedQ = sq.createSideQuest({ title: "Timed appear snooze test", type: "video", appearDate: TODAY, dueDate: TODAY });
sq.renderSideQuests(view);
const timedCard = [...view.querySelectorAll(".sq-card")].find(c => c.dataset.sqId === timedQ.id);
timedCard.querySelector('.sq-icon-act[title="More actions"]').click();
const menu2 = [...document.querySelectorAll(".ctx-menu")].at(-1);
[...menu2.querySelectorAll(".ctx-item")].find(b => b.textContent.includes("Snooze +1 day")).click();
const afterTimedSnooze = sq.getSideQuest(timedQ.id);
t.eq(afterTimedSnooze.dueDate, TOMORROW, "snoozing timed quest moves dueDate to tomorrow");
t.eq(afterTimedSnooze.appearDate, TOMORROW, "snoozing timed quest also shifts active appearDate out of today");
t.eq(sq.questBucket(afterTimedSnooze, TODAY), "soon", "snoozed timed quest moves cleanly to Coming Soon");
sq.deleteSideQuest(timedQ.id);

/* ---------------- DOM: Today right rail ---------------- */
t.group("Today right rail places Side Quests below Finder");
render.renderToday(view);
const tv = view.querySelector(".today-view");
t.ok(tv.classList.contains("has-finder"), "Today keeps .has-finder class");
t.ok(tv.classList.contains("has-rail"), "Today adds .has-rail class");
const rail = tv.querySelector(".today-rail");
t.ok(!!rail, "Today renders .today-rail wrapper");
const children = [...rail.children];
t.ok(children.length >= 2, "rail holds both Finder and Side Quests");
t.ok(children[0].classList.contains("finder-panel"), "Finder is first in Today rail");
t.ok(children[1].classList.contains("sq-today-panel"), "Side Quests is right below Finder");
const leftRows = [...tv.children].filter(c => c !== rail && !c.classList.contains("today-hero")).length;
t.eq(rail.style.gridRow, `2 / span ${leftRows}`, "rail spans exact left column rows");

/* ---------------- DOM: Type-tailored modal ---------------- */
t.group("openQuestModal type switching & validation");
document.getElementById("modal-root").innerHTML = "";
const ctrl = sq.openQuestModal();
const form = document.querySelector(".sq-form");
t.ok(!!form, "modal opens with .sq-form");
t.ok(form.textContent.includes("Reading scope"), "book type shows Reading scope fields");
form.querySelector('.sq-type-btn[data-type="video"]').click();
t.ok(form.textContent.includes("Creator / Channel"), "video type shows Creator / Channel fields");
form.querySelector('.sq-type-btn[data-type="project"]').click();
t.ok(form.textContent.includes("Deliverable / Goal"), "project type shows Deliverable / Goal fields");
form.querySelector('.sq-type-btn[data-type="article"]').click();
t.ok(form.textContent.includes("Source / Publication"), "article type shows Source / Publication fields");
form.querySelector('.sq-type-btn[data-type="other"]').click();
t.ok(form.textContent.includes("Category / Tag"), "other type shows Category / Tag fields");

// '2d before' chip starts disabled without a deadline and enables once a deadline is set
const twoDayBtn = [...form.querySelectorAll(".sq-chip")].find(b => b.textContent === "2d before");
t.eq(twoDayBtn.disabled, true, "'2d before' chip is disabled when deadline is empty");
form.querySelector('input[name="dueDate"]').value = TOMORROW;
form.querySelector('input[name="dueDate"]').dispatchEvent(new dom.window.Event("input", { bubbles: true }));
t.eq(twoDayBtn.disabled, false, "'2d before' chip enables once deadline is set");

// Reject empty title
const saveBtn = document.querySelector(".modal-foot .btn.primary");
saveBtn.click();
t.eq(form.querySelector(".sq-form-err").hidden, false, "shows validation error for blank title");

// Reject appearDate > dueDate
form.querySelector('input[name="title"]').value = "Modal quest";
form.querySelector('input[name="appearDate"]').value = TOMORROW;
form.querySelector('input[name="dueDate"]').value = TODAY;
saveBtn.click();
t.ok(form.querySelector(".sq-form-err").textContent.includes("Appearing date"), "rejects appearDate after dueDate");

// Valid submit creates quest
form.querySelector('input[name="appearDate"]').value = TODAY;
form.querySelector('input[name="dueDate"]').value = TOMORROW;
saveBtn.click();
t.ok(sq.listSideQuests().some(q => q.title === "Modal quest"), "valid submit persists new side quest");
ctrl.close();

/* ---------------- Ecosystem: sidebar, palette & registry ---------------- */
t.group("sidebar link, badge, reserved route & Command Palette");
location.hash = "#/sidequests";
ui.renderSidebar({
  roadmaps: [demoRm], active: null, expandedSlug: null,
  statsFor: () => ({ pct: 0, track: "on" }), onNavigate: () => {},
  sideQuestBadge: sq.sideQuestTodayBadge(TODAY),
});
const sbLink = document.querySelector(".sb-sidequests");
t.ok(sbLink && sbLink.getAttribute("href") === "#/sidequests", "sidebar links to #/sidequests");
t.ok(sbLink.classList.contains("active"), "sidebar marks Side Quests active on #/sidequests");
t.ok(sbLink.querySelector(".sb-badge.warn"), "sidebar badge warns when overdue > 0");
location.hash = "";

const idx = palette.buildIndex({});
t.ok(idx.some(i => i.group === "Commands" && i.title === "New side quest"), "palette includes New side quest command");
t.ok(idx.some(i => i.group === "Views" && i.title === "Go to Side Quests"), "palette includes Go to Side Quests view");
t.ok(idx.some(i => i.group === "Side Quests" && i.title === "Modal quest"), "palette indexes individual side quests");

reg.registerRoadmap({ slug: "sidequests", title: "Bad", objectives: [{ id: "o" }], days: [] });
t.ok(reg.validateAll().some(p => /\[sidequests\].*reserved route/.test(p)), "registry forbids roadmap claiming 'sidequests'");

t.done();
