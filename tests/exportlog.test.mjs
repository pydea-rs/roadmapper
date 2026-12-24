// exportlog.test.mjs — Phase 21: study log export (Markdown + CSV), scope
// filtering, HTML stripping, on-time flags, note deduplication, RFC 4180 CSV
// escaping, spreadsheet formula-injection safety, and Insights modal trigger.
import { suite } from "./_harness.mjs";

const t = suite("exportlog");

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

const base = new URL("../public/assets/js/", import.meta.url);
const reg = await import(new URL("registry.js", base).href);
const store = await import(new URL("store.js", base).href);
const exportlog = await import(new URL("exportlog.js", base).href);
const insights = await import(new URL("insights.js", base).href);

function doneOn(slug, id, dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  store.setTask(slug, id, true);
  store.setCell(slug, `done_at:${id}`, "meta", new RealDate(y, m - 1, d, 12, 0, 0).toISOString());
}

reg.registerRoadmap({
  slug: "exp-main", title: "<b>Main</b> Track", icon: "⚡", kind: "main",
  objectives: [{ id: "m", title: "Core", tier: "primary" }, { id: "s", title: "Aux", tier: "secondary" }],
  days: [
    {
      id: "d01", date: "2026-12-14", title: "Day 1: <code>Mutex&lt;T&gt;</code>", soft: [],
      tasks: [
        { id: "t1", obj: "m", cat: "read", est: 30, label: "Read <i>ch.1</i>" },
        { id: "t2", obj: "m", cat: "code", est: 45, label: "Build =foo, \"bar\"", sub: [
          { id: "a", est: 20, label: "Part A" },
          { id: "b", est: 25, label: "Part B" },
        ] },
        { id: "b1", obj: "m", cat: "drill", est: 15, label: "Bonus drill", optional: true },
      ],
    },
    {
      id: "d02", date: "2026-12-15", title: "Day 2: Secondary", soft: [],
      tasks: [
        { id: "t1", obj: "s", cat: "review", est: 25, label: "Review notes" },
      ],
    },
  ],
});

reg.registerRoadmap({
  slug: "exp-side", title: "Side Track", icon: "🧱", kind: "side",
  objectives: [{ id: "p", title: "Side", tier: "primary" }],
  days: [{
    id: "d01", date: "2026-12-20", title: "Side Day 1", soft: [],
    tasks: [{ id: "t1", obj: "p", cat: "watch", est: 40, label: "@dangerous\nline" }],
  }],
});

t.group("buildStudyLogRows: scope, bonus/notes toggles, HTML stripping, onTime, sorting");
{
  store.resetAll();
  doneOn("exp-main", "d01.t1", "2026-12-14");          // on time
  doneOn("exp-main", "d01.t2.a", "2026-12-16");        // late (due 12-14)
  doneOn("exp-main", "d01.t2.b", "2026-12-14");        // on time
  doneOn("exp-main", "d01.b1", "2026-12-14");          // bonus
  store.setTask("exp-main", "d02.t1", true);
  store.setCell("exp-main", "done_at:d02.t1", "meta", null); // stampless secondary
  doneOn("exp-side", "d01.t1", "2026-12-19");          // on time (early)
  store.setNote("exp-main", "d01", "Great session!\nKeep digging.");

  const allRows = exportlog.buildStudyLogRows("__all__");
  t.eq(allRows.length, 6, "__all__ collects all 6 completed leaves");
  t.eq(allRows[allRows.length - 1].date, "", "stampless row sorts last");
  t.eq(allRows[allRows.length - 1].onTime, false, "stampless completion is never marked onTime");

  const mainOnly = exportlog.buildStudyLogRows("__main__");
  t.eq(mainOnly.length, 5, "__main__ excludes side-track rows");

  const singleNoBonus = exportlog.buildStudyLogRows("exp-main", { includeBonus: false, includeNotes: false });
  t.eq(singleNoBonus.length, 4, "includeBonus: false drops bonus rows");
  t.ok(singleNoBonus.every(r => !r.optional && r.note === ""), "includeNotes: false clears notes");

  const r1 = allRows.find(r => r.slug === "exp-main" && r.leafId === "d01.t1");
  t.eq(r1.roadmap, "Main Track", "strips HTML from roadmap title");
  t.eq(r1.dayTitle, "Day 1: Mutex<T>", "decodes HTML entities via plainText()");
  t.eq(r1.taskLabel, "Read ch.1", "strips HTML from task label");
  t.eq(r1.onTime, true, "completed on origDate → onTime true");
  t.eq(r1.note, "Great session!\nKeep digging.", "attaches day note");

  const rLate = allRows.find(r => r.leafId === "d01.t2.a");
  t.eq(rLate.onTime, false, "completed after origDate → onTime false");
  t.ok(rLate.taskLabel.includes("Build =foo, \"bar\"") && rLate.taskLabel.includes("Part A"),
    "sub-task label includes parent + part name");
}

t.group("toMarkdown: summary header, week groups, checklists, deduplicated notes");
{
  const rows = exportlog.buildStudyLogRows("__all__");
  const md = exportlog.toMarkdown(rows, { title: "My Log", scopeLabel: "All roadmaps", generated: "2026-12-24" });
  t.ok(md.startsWith("# My Log\n"), "starts with H1 title");
  t.ok(md.includes("**Completed:** 6 tasks"), "summary reports total completed tasks");
  t.ok(md.includes("**Total time:** 2h 35m"), "summary reports exact total time (30+20+25+15+25+40 = 155m = 2h 35m)");
  t.ok(md.includes("**On-time rate:** 60% (3/5 required)"), "on-time rate excludes bonus (3 on-time / 5 required)");
  t.ok(md.includes("**Bonus:** 1"), "summary reports bonus count");
  t.ok(md.includes("## Week of Mon Dec 14, 2026"), "groups dated rows by Monday-anchored week");
  t.ok(md.includes("## Undated completions"), "places stampless rows in Undated section");
  t.ok(md.includes("- [x] **2026-12-14**") && md.includes("★ bonus") && md.includes("late") && md.includes("secondary"),
    "checklist lines tag bonus, late, and secondary work");
  const noteMatches = md.match(/> Great session!/g) || [];
  t.eq(noteMatches.length, 1, "day note printed only once per week group (not repeated per task)");
  t.ok(md.includes("  > Keep digging."), "multiline notes preserve blockquote lines");

  const emptyMd = exportlog.toMarkdown([], { title: "Empty Log", scopeLabel: "Main" });
  t.ok(emptyMd.includes("No completed tasks in this scope yet."), "empty state renders cleanly");
}

t.group("toCSV: RFC 4180 escaping and formula-injection guard");
{
  t.eq(exportlog.csvCell("plain"), "plain", "plain text left unquoted");
  t.eq(exportlog.csvCell('a, "b"'), '"a, ""b"""', "commas and quotes follow RFC 4180");
  t.eq(exportlog.csvCell("line1\nline2"), '"line1\nline2"', "newlines are quoted");
  t.eq(exportlog.csvCell("=SUM(A1)"), "'=SUM(A1)", "neutralizes leading '='");
  t.eq(exportlog.csvCell("+123"), "'+123", "neutralizes leading '+'");
  t.eq(exportlog.csvCell("-cmd"), "'-cmd", "neutralizes leading '-'");
  t.eq(exportlog.csvCell("@foo"), "'@foo", "neutralizes leading '@'");
  t.eq(exportlog.csvCell("\ttab"), "'\ttab", "neutralizes leading tab");
  t.eq(exportlog.csvCell(true), "true", "boolean formatted as true");
  t.eq(exportlog.csvCell(false), "false", "boolean formatted as false");

  const rows = exportlog.buildStudyLogRows("__all__");
  const csv = exportlog.toCSV(rows);
  const firstLine = csv.split("\n")[0];
  t.eq(firstLine, exportlog.CSV_HEADERS.join(","), "CSV emits expected header row");
  t.ok(csv.includes(",'@dangerous line,"), "CSV neutralizes leading '@' formula char on taskLabel");
  t.ok(csv.includes('"Great session!\nKeep digging."'), "CSV quotes multiline notes per RFC 4180");
  t.ok(csv.includes('""bar""'), "CSV doubles embedded quotes");
}

t.group("Insights UI: Export log button opens modal");
{
  const view = document.getElementById("view");
  localStorage.setItem("roadmaps_insights_scope", "__all__");
  insights.renderInsights(view);
  const btn = view.querySelector(".ins-export-btn");
  t.ok(btn && btn.textContent.includes("Export log"), "Insights toolbar renders Export log button");
  btn.click();
  const modal = document.querySelector("#modal-root .modal");
  t.ok(modal && modal.textContent.includes("Export study log"), "clicking opens export modal");
  t.ok(modal.querySelector("#exp-format") && modal.querySelector("#exp-scope"), "modal shows format and scope selectors");
  t.ok(modal.querySelector("#exp-bonus")?.checked && modal.querySelector("#exp-notes")?.checked,
    "bonus and notes checkboxes default to checked");
  document.querySelector("#modal-root .modal-foot .btn.ghost")?.click();
  store.resetAll();
}

t.done();
