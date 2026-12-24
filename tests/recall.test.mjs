// recall.test.mjs — Phase 14: SM-2 spaced-repetition scheduler for recall cards.
// Tests intervals, ease clamping (>= 1.3), persistence via store.js, priority
// sorting (overdue → due today → new → future), reconcile aliasing/pruning,
// reserved-prefix validation, and gradable flashcard UI in Today.
import { suite } from "./_harness.mjs";

const t = suite("recall");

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
  constructor(...a) { if (a.length) super(...a); else super(2026, 11, 24, 12, 0, 0); }
  static now() { return new RealDate(2026, 11, 24, 12, 0, 0).getTime(); }
}
global.Date = FakeDate; globalThis.Date = FakeDate;
const TODAY = "2026-12-24";

const base = new URL("../public/assets/js/", import.meta.url);
const reg = await import(new URL("registry.js", base).href);
const store = await import(new URL("store.js", base).href);
const rec = await import(new URL("reconcile.js", base).href);
const recall = await import(new URL("recall.js", base).href);
const render = await import(new URL("render.js", base).href);

t.group("gradeCard: SM-2 intervals and ease clamping");
{
  // First review (prev = null)
  const again0 = recall.gradeCard(null, "again", TODAY);
  t.eq(again0.r, 0, "again resets reps to 0");
  t.eq(again0.i, 1, "again schedules 1 day later");
  t.eq(again0.due, "2026-12-25", "again due date = tomorrow");
  t.eq(again0.e, 2.3, "again lowers ease by 0.2");

  const hard0 = recall.gradeCard(null, "hard", TODAY);
  t.eq(hard0.r, 1, "hard increments reps");
  t.eq(hard0.i, 2, "first hard = 2 days");
  t.eq(hard0.e, 2.35, "hard lowers ease by 0.15");

  const good0 = recall.gradeCard(null, "good", TODAY);
  t.eq(good0.r, 1, "good increments reps");
  t.eq(good0.i, 4, "first good = 4 days");
  t.eq(good0.due, "2026-12-28", "good due = +4 days");
  t.eq(good0.e, 2.55, "good nudges ease up by 0.05");

  // Second review (rep 1 -> 2)
  const good1 = recall.gradeCard(good0, "good", TODAY);
  t.eq(good1.r, 2, "second good sets reps = 2");
  t.eq(good1.i, 6, "second good = 6 days");

  // Third review scales by ease
  const good2 = recall.gradeCard(good1, "good", TODAY);
  t.eq(good2.r, 3, "third good sets reps = 3");
  t.ok(good2.i >= 15, `third good scales interval by ease (got ${good2.i}d)`);

  // Ease floor clamped >= 1.3 even after repeated 'again'
  let st = null;
  for (let k = 0; k < 20; k++) st = recall.gradeCard(st, "again", TODAY);
  t.eq(st.e, 1.3, "ease factor never drops below 1.3");
  t.eq(st.i, 1, "repeated again stays at 1d");
  t.eq(st.r, 0, "repeated again keeps reps at 0");

  // Interval label formatter
  t.eq(recall.fmtInterval(1), "1d", "fmtInterval(1) = 1d");
  t.eq(recall.fmtInterval(6), "6d", "fmtInterval(6) = 6d");
  t.eq(recall.fmtInterval(60), "2mo", "fmtInterval(60) = 2mo");
}

t.group("store persistence, corrupt JSON guard, and reserved key");
{
  store.resetAll();
  const s1 = { e: 2.55, i: 4, r: 1, due: "2026-12-28" };
  recall.saveCardState("sr-test", "d01.t1", 0, s1);
  t.eq(JSON.stringify(recall.getCardState("sr-test", "d01.t1", 0)), JSON.stringify(s1), "round-trips SM-2 state via store");
  t.eq(store.getCell("sr-test", "sr:d01.t1:0")?.kind, "meta", "stored under kind='meta'");

  store.setCell("sr-test", "sr:d01.t1:1", "meta", "{not-json");
  t.eq(recall.getCardState("sr-test", "d01.t1", 1), null, "corrupt JSON safely returns null");

  recall.saveCardState("sr-test", "d01.t1", 0, null);
  t.eq(recall.getCardState("sr-test", "d01.t1", 0), null, "saving null clears the cell");

  t.eq(JSON.stringify(rec.referentOf("sr:d01.t1:0")), JSON.stringify({ kind: "task", id: "d01.t1" }), "referentOf maps sr:task:idx to task");
  t.eq(JSON.stringify(rec.referentOf("sr:d01.t1.s2:1")), JSON.stringify({ kind: "task", id: "d01.t1.s2" }), "referentOf maps sr:sub:idx to leaf");
}

t.group("reconcile: migrates sr: aliases and prunes orphaned sr: rows");
{
  store.resetAll();
  reg.registerRoadmap({
    slug: "sr-rec", title: "SR Rec", kind: "main",
    objectives: [{ id: "m", title: "M", tier: "primary" }],
    aliases: { "d01.old": "d01.new" },
    days: [{
      id: "d01", date: "2026-12-20", title: "D1", soft: [],
      tasks: [
        { id: "new", obj: "m", est: 20, label: "Renamed task", cards: [{ q: "Q?", a: "A!" }] },
      ],
    }],
  });
  recall.saveCardState("sr-rec", "d01.old", 0, { e: 2.5, i: 4, r: 1, due: "2026-12-28" });
  recall.saveCardState("sr-rec", "d01.gone", 0, { e: 2.5, i: 4, r: 1, due: "2026-12-28" });
  const res = rec.reconcile(reg.getRoadmap("sr-rec"));
  t.eq(res.aliased, 1, "aliases sr:d01.old:0 → sr:d01.new:0");
  t.eq(res.pruned, 1, "prunes orphaned sr:d01.gone:0");
  t.ok(!!recall.getCardState("sr-rec", "d01.new", 0), "migrated SR state survives under new id");
  t.eq(recall.getCardState("sr-rec", "d01.gone", 0), null, "orphaned SR state pruned from memory");
  store.resetAll();
}

t.group("dueRecallQueue sorting and Today UI grading");
{
  store.resetAll();
  reg.registerRoadmap({
    slug: "sr-ui", title: "SR UI", icon: "🧠", kind: "main",
    objectives: [{ id: "m", title: "M", tier: "primary" }],
    days: [{
      id: "d01", date: "2026-12-20", title: "Recall Day", soft: [],
      tasks: [{
        id: "t1", obj: "m", est: 20, label: "Card task",
        cards: [
          { q: "Card 0 (overdue)", a: "A0" },
          { q: "Card 1 (due today hard)", a: "A1" },
          { q: "Card 2 (due today easy)", a: "A2" },
          { q: "Card 3 (new)", a: "A3" },
          { q: "Card 4 (future)", a: "A4" },
        ],
      }],
    }],
  });
  store.setTask("sr-ui", "d01.t1", true);
  recall.saveCardState("sr-ui", "d01.t1", 0, { e: 2.5, i: 2, r: 1, due: "2026-12-22" }); // overdue
  recall.saveCardState("sr-ui", "d01.t1", 1, { e: 1.5, i: 2, r: 1, due: TODAY });        // due today, harder
  recall.saveCardState("sr-ui", "d01.t1", 2, { e: 2.8, i: 6, r: 2, due: TODAY });        // due today, easier
  recall.saveCardState("sr-ui", "d01.t1", 4, { e: 2.5, i: 10, r: 3, due: "2027-01-03" }); // future

  const rm = reg.getRoadmap("sr-ui");
  const q = recall.dueRecallQueue([rm], TODAY, 10);
  t.eq(JSON.stringify(q.map(x => x.cardIndex)), JSON.stringify([0, 1, 2, 3]),
    "queue orders overdue → due today (lowest ease first) → new, excluding future");
  const sum = recall.recallSummary([rm], TODAY);
  t.eq(sum.due, 4, "summary reports 4 due cards");
  t.eq(sum.nextDue, "2027-01-03", "nextDue tracks earliest future card");

  // Render Today and grade card 0 ('Good')
  const view = document.getElementById("view");
  render.renderToday(view);
  t.ok(view.querySelector(".recall-count.due")?.textContent.includes("4 due for recall"),
    "Today recall panel shows '4 due for recall'");
  const firstCard = view.querySelector(".flashcard.gradable");
  t.ok(!!firstCard && !firstCard.classList.contains("revealed"), "renders gradable unrevealed flashcard");
  firstCard.querySelector(".fc-flip").click();
  t.ok(firstCard.classList.contains("revealed"), "clicking card flips/reveals answer");
  const goodBtn = firstCard.querySelector('.fc-gbtn[data-rating="good"]');
  t.ok(!!goodBtn, "Good grading button appears with interval hint");
  goodBtn.click();

  const updated = recall.getCardState("sr-ui", "d01.t1", 0);
  t.ok(updated && updated.r === 2 && updated.due === "2026-12-30", "clicking Good persists updated SM-2 state");
  t.ok(view.querySelector(".recall-count.due")?.textContent.includes("3 due for recall"),
    "queue refreshes to '3 due for recall' after grading");
  store.resetAll();
}

t.group("reserved sr: prefix validated in registry.js");
{
  reg.registerRoadmap({
    slug: "sr-bad", title: "Bad", objectives: [{ id: "o" }],
    days: [{ id: "d01", date: "2026-12-20", tasks: [{ id: "sr:x:0", obj: "o", est: 10, label: "bad" }], soft: [] }],
  });
  t.ok(reg.validateAll().some(p => /sr:x:0/.test(p) || /reserved/i.test(p)),
    "registry forbids task ids starting with reserved 'sr:' prefix");
}

t.done();
