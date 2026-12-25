// insights.js — the "Insights" view: charts & statistics on how the journey is
// going over time. Like stats.js/activity.js, EVERYTHING here is derived at
// runtime from (roadmap structure + journey state + done_at stamps) — nothing is
// stored, so it is always truthful.
//
// Scope: a single roadmap by slug, or "Total" (every roadmap's required work
// unioned). The flagship is a burn-up line chart of the three progress params
// over calendar days — Planned (the schedule), Actual (done), On-time (done as
// planned) — plus a spread of behavioural stats, each with its own chart.

import { getRoadmaps, getMainRoadmaps, getSideRoadmaps, getRoadmap } from "./registry.js";
import * as store from "./store.js";
import { localDate } from "./activity.js";
import { computeAll, dayDate, currentDay, planEndDate, PACE_TOLERANCE_PTS } from "./stats.js";
import { lineChart, barChart, donut, hbars, heatmap } from "./charts.js";
import { openModal, toast } from "./ui.js";
import { buildStudyLogRows, toMarkdown, toCSV } from "./exportlog.js";
import { plainText } from "./atlas.js";
import { setPendingEffortDate } from "./render.js";
import { getActualMins } from "./timer.js";
import {
  el, todayStr, parseDate, addDays, daysBetween, fmtDate, fmtMins,
  fmtDateHuman, MONTHS, clamp, pct, downloadFile,
} from "./util.js";

const ALL = "__all__";
const MAIN = "__main__";
const SCOPE_KEY = "roadmaps_insights_scope";
const FORECAST_WINDOW_DAYS = 28;

/* ------------------------------------------------------------------ *
 *  Derivations
 * ------------------------------------------------------------------ */
function scopeRoadmaps(scope) {
  if (scope === ALL) return getRoadmaps();
  if (scope === MAIN) return getMainRoadmaps();
  return [getRoadmap(scope)].filter(Boolean);
}

/** Every leaf in scope, with journey state resolved. `optional` is carried so the
 *  progress views can use required-only while the effort views include bonus.
 *  Exported (with burnup/summarize) for the test suite. */
export function collectLeaves(scope) {
  const out = [];
  for (const rm of scopeRoadmaps(scope)) {
    // a re-dated (moved) card shifts the ORIGINAL/scheduled date of its own leaves,
    // so the burn-up + punctuality charts follow the move just like on-time does.
    const effByDay = new Map();
    for (const d of rm.days) effByDay.set(d.id, dayDate(rm, rm.slug, d));
    for (const leaf of rm.leaves) {
      const done = store.isDone(rm.slug, leaf.id);
      const taskId = leaf.parent || leaf.id;
      const task = rm.tasksById.get(taskId);
      // where the work sits NOW (a moved task counts as due on its destination day) —
      // the same rule the Today digest uses for "overdue"
      const curDay = task ? currentDay(rm, rm.slug, task) : leaf.day;
      out.push({
        slug: rm.slug, id: leaf.id, task: taskId,
        origDate: effByDay.get(leaf.day) || leaf.date, curDate: effByDay.get(curDay) || leaf.date,
        week: leaf.week,
        est: leaf.est || 0, cat: leaf.cat || "read", optional: !!leaf.optional,
        // secondary-tier work has its own meter and never counts toward headline progress
        secondary: (rm.objById.get(leaf.obj) || {}).tier === "secondary",
        done, doneDate: done ? localDate(store.doneAt(rm.slug, leaf.id)) : null,
      });
    }
  }
  return out;
}
// Headline progress = required PRIMARY work, exactly what stats.computeAll counts, so
// Insights and the hero/sidebar percentages can never disagree.
const required = leaves => leaves.filter(l => !l.optional && !l.secondary);

const CAT_COLOR = {
  read: "var(--cat-read)", watch: "var(--cat-watch)", code: "var(--cat-code)",
  drill: "var(--cat-drill)", exercise: "var(--cat-exercise)", challenge: "var(--cat-challenge)",
  project: "var(--cat-project)", review: "var(--cat-review)", api: "var(--cat-api)",
  book: "var(--cat-book)", prep: "var(--cat-prep)", alt: "var(--cat-alt)",
};
const catColor = c => CAT_COLOR[c] || "var(--cat-alt)";

/** Monday (YYYY-MM-DD) of the calendar week containing `s`. */
function mondayOf(s) { const d = parseDate(s); const off = (d.getDay() + 6) % 7; d.setDate(d.getDate() - off); return fmtDate(d); }

/** Cumulative burn-up: Planned / Actual / On-time as % of required leaves, per
 *  calendar day from the first scheduled day to max(last scheduled, today). */
export function burnup(leaves, today) {
  const rl = required(leaves);
  const total = rl.length;
  if (!total) return null;
  let first = null, last = null;
  const plannedBy = new Map(), doneBy = new Map(), ontimeBy = new Map(), origDoneBy = new Map();
  const inc = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  for (const l of rl) {
    if (!first || l.origDate < first) first = l.origDate;
    if (!last || l.origDate > last) last = l.origDate;
    inc(plannedBy, l.origDate);                                   // scheduled by its original date
    if (l.done) inc(origDoneBy, l.origDate);                      // DONE, attributed to its original date
    if (l.doneDate) {
      inc(doneBy, l.doneDate);                                    // Actual: the day you actually ticked it
      // On-time attributed to its ORIGINAL date (matches stats.js's canonical
      // origin-scoped on-time), so On-time ⊆ Original on the same axis — working
      // ahead can never push the gold line above the grey one.
      if (l.doneDate <= l.origDate) inc(ontimeBy, l.origDate);
    }
  }
  if (today > last) last = today;
  if (today < first) first = today;
  // completions can fall OUTSIDE the scheduled span at either end and must still be
  // reached by the cumulative Actual line: late ones after `last` (done today for a
  // past-due task) and early ones before `first` (worked ahead of the first
  // scheduled day, or ticked while the whole roadmap is still in the future).
  for (const d of doneBy.keys()) { if (d > last) last = d; if (d < first) first = d; }
  const N = Math.max(0, daysBetween(first, last));
  const todayIdx = clamp(daysBetween(first, today), 0, N);

  // Four series:
  //   Planned  — the schedule ramp (everything scheduled by its original date).
  //   Original — of work scheduled by day d, how much is done (progress vs plan).
  //   Actual   — completion by the day you actually ticked it (done_at).
  //   On-time  — done on/before its original date, plotted at that ORIGINAL date.
  // Original/Actual/On-time stop at today; Planned spans the whole schedule.
  const planned = [], original = [], actual = [], ontime = [];
  let cp = 0, cod = 0, ca = 0, co = 0;
  for (let i = 0; i <= N; i++) {
    const d = addDays(first, i);
    cp += plannedBy.get(d) || 0; cod += origDoneBy.get(d) || 0;
    ca += doneBy.get(d) || 0; co += ontimeBy.get(d) || 0;
    planned.push({ x: i, y: (cp / total) * 100 });
    if (i <= todayIdx) {
      original.push({ x: i, y: (cod / total) * 100 });
      actual.push({ x: i, y: (ca / total) * 100 });
      ontime.push({ x: i, y: (co / total) * 100 });
    }
  }
  // month ticks
  const xTicks = [];
  for (let i = 0; i <= N; i++) {
    const d = addDays(first, i);
    if (i === 0 || d.slice(8, 10) === "01") {
      const dt = parseDate(d);
      xTicks.push({ x: i, label: MONTHS[dt.getMonth()].slice(0, 3) + (dt.getMonth() === 0 || i === 0 ? " '" + d.slice(2, 4) : "") });
    }
  }
  return {
    total, first, last, N, todayIdx, planned, original, actual, ontime, xTicks,
    plannedNow: planned[todayIdx] ? planned[todayIdx].y : 0,
    originalNow: original.length ? original[original.length - 1].y : 0,
    actualNow: actual.length ? actual[actual.length - 1].y : 0,
    ontimeNow: ontime.length ? ontime[ontime.length - 1].y : 0,
  };
}

/** Headline counts for the KPI strip. */
export function summarize(leaves, today) {
  const rl = required(leaves);
  const total = rl.length;
  let done = 0, ontime = 0, lateDone = 0, overdue = 0, pending = 0, invested = 0;
  for (const l of rl) {
    if (l.done) {
      done++;
      if (l.doneDate && l.doneDate <= l.origDate) ontime++; else lateDone++;
    } else if ((l.curDate || l.origDate) < today) overdue++;    // due where it sits now
    else pending++;
  }
  // Invested required time includes BOTH primary and secondary required work
  // (matching stats.computeAll().invested and activity.js reqMins); bonus stays
  // on its own bonusInvested meter.
  for (const l of leaves) {
    if (!l.optional && l.done) invested += l.est;
  }
  // Overdue TASKS, counted the way the Today digest counts them: parent tasks (not
  // their sub-task leaves), non-optional incl. secondary work, by their current day.
  // Keyed by slug:taskId so matching ids across roadmaps (e.g. d01.t1) never collide.
  const overdueTaskIds = new Set();
  for (const l of leaves)
    if (!l.optional && !l.done && (l.curDate || l.origDate) < today) overdueTaskIds.add(`${l.slug || ""}:${l.task || l.id}`);
  let bonusDone = 0, bonusTotal = 0, bonusInvested = 0;
  for (const l of leaves) if (l.optional) {
    bonusTotal++;
    if (l.done) { bonusDone++; bonusInvested += l.est; }
  }
  return {
    total, done, ontime, lateDone, overdue, pending, invested, overdueTasks: overdueTaskIds.size,
    bonusDone, bonusTotal, bonusInvested,
    // Shared pct(): never rounds an incomplete scope up to 100% (199/200 → 99%),
    // keeping the KPI/donut/readout in step with the count-based rings elsewhere.
    pct: pct(done, total),
    puncRate: pct(ontime, done),
  };
}

/** Latest effective dayDate() across every roadmap in `scope`. */
function scopePlanEnd(scope) {
  let end = null;
  for (const rm of scopeRoadmaps(scope)) {
    const e = planEndDate(rm, rm.slug);
    if (e && (!end || e > end)) end = e;
  }
  return end;
}

/** Rolling-pace finish-date drift forecast over the last 28 calendar days ending
 *  `today` ([today-27, today]), counting required primary leaves/minutes only.
 *  Positive `driftDays` = later than `planEnd`; negative = earlier; 0 = on plan.
 *  Never returns Infinity or a bogus finish date when recent effort is zero. */
export function slippageForecast(leaves, today, planEnd = null) {
  const rl = required(leaves);
  if (!rl.length) return null;

  const windowStart = addDays(today, -(FORECAST_WINDOW_DAYS - 1));
  let remainingMins = 0, remainingLeaves = 0;
  let recentMins = 0, recentLeaves = 0;
  const activeDates = new Set();

  for (const l of rl) {
    if (!l.done) {
      remainingMins += l.est || 0;
      remainingLeaves++;
    } else if (l.doneDate && l.doneDate >= windowStart && l.doneDate <= today) {
      recentMins += l.est || 0;
      recentLeaves++;
      activeDates.add(l.doneDate);
    }
  }

  const avgMinsPerDay = recentMins / FORECAST_WINDOW_DAYS;
  const activeDays = activeDates.size;

  if (remainingLeaves === 0) {
    return {
      status: "done", planEnd: planEnd || null, finish: null, driftDays: 0, daysLeft: 0,
      remainingMins: 0, remainingLeaves: 0, recentMins, recentLeaves, activeDays,
      avgMinsPerDay, windowStart, windowEnd: today, windowDays: FORECAST_WINDOW_DAYS,
      pastPlanEnd: false,
    };
  }

  const pastPlanEnd = !!(planEnd && planEnd < today);
  let daysLeft = null;
  if (remainingMins > 0 && recentMins > 0) {
    daysLeft = Math.ceil((remainingMins * FORECAST_WINDOW_DAYS) / recentMins);
  } else if (remainingMins === 0 && recentLeaves > 0) {
    daysLeft = Math.ceil((remainingLeaves * FORECAST_WINDOW_DAYS) / recentLeaves);
  }

  if (daysLeft === null) {
    return {
      status: "insufficient", planEnd: planEnd || null, finish: null, driftDays: null, daysLeft: null,
      remainingMins, remainingLeaves, recentMins, recentLeaves, activeDays,
      avgMinsPerDay, windowStart, windowEnd: today, windowDays: FORECAST_WINDOW_DAYS,
      pastPlanEnd,
    };
  }

  const finish = addDays(today, daysLeft);
  const driftDays = planEnd ? daysBetween(planEnd, finish) : null;
  const status = driftDays === null ? "ok"
    : driftDays > 0 ? "late"
    : driftDays < 0 ? "early"
    : "on";

  return {
    status, planEnd: planEnd || null, finish, driftDays, daysLeft,
    remainingMins, remainingLeaves, recentMins, recentLeaves, activeDays,
    avgMinsPerDay, windowStart, windowEnd: today, windowDays: FORECAST_WINDOW_DAYS,
    pastPlanEnd,
  };
}

/** Weekly completed-minute split across ALL roadmaps (regardless of Insights
 *  scope), bucketed by Monday-anchored calendar week. Mutually exclusive rule:
 *  optional → bonus, else side roadmap → side, else → main. */
export function weeklyTrackSplit(today, maxWeeks = 16) {
  const byWeek = new Map();
  for (const rm of getRoadmaps()) {
    const isSide = rm.kind === "side";
    for (const leaf of rm.leaves) {
      if (!store.isDone(rm.slug, leaf.id)) continue;
      const doneDate = localDate(store.doneAt(rm.slug, leaf.id));
      if (!doneDate || (today && doneDate > today)) continue;
      const est = leaf.est || 0;
      const wk = mondayOf(doneDate);
      let e = byWeek.get(wk);
      if (!e) { e = { week: wk, main: 0, side: 0, bonus: 0, total: 0 }; byWeek.set(wk, e); }
      if (leaf.optional) e.bonus += est;
      else if (isSide) e.side += est;
      else e.main += est;
      e.total += est;
    }
  }
  let weeks = [...byWeek.values()].sort((a, b) => a.week < b.week ? -1 : a.week > b.week ? 1 : 0);
  if (maxWeeks > 0 && weeks.length > maxWeeks) weeks = weeks.slice(weeks.length - maxWeeks);
  return weeks;
}

/** Aggregate logged `actual_min:<leafId>` vs authored `est` by category.
 *  Strictly informational — never touches stats.js invested/remaining/ETA. */
export function estimationAccuracy(leaves) {
  const byCat = new Map();
  let count = 0;
  for (const l of leaves) {
    const actual = getActualMins(l.slug, l.id);
    if (actual <= 0) continue;
    count++;
    if (!l.est || l.est <= 0) continue;
    const cat = l.cat || "read";
    let e = byCat.get(cat);
    if (!e) { e = { cat, count: 0, est: 0, actual: 0 }; byCat.set(cat, e); }
    e.count++; e.est += l.est; e.actual += actual;
  }
  const rows = [...byCat.values()].map(e => ({
    ...e,
    ratio: e.est > 0 ? e.actual / e.est : 0,
    deltaPct: e.est > 0 ? Math.round(((e.actual - e.est) / e.est) * 100) : 0,
  })).sort((a, b) => b.count - a.count || (a.cat < b.cat ? -1 : a.cat > b.cat ? 1 : 0));
  return { count, rows };
}

/** date → {req, bonus, tasks} minutes completed that calendar day. */
function effortByDate(leaves) {
  const m = new Map();
  for (const l of leaves) {
    if (!l.doneDate) continue;
    let e = m.get(l.doneDate); if (!e) { e = { req: 0, bonus: 0, tasks: 0 }; m.set(l.doneDate, e); }
    e.tasks++; if (l.optional) e.bonus += l.est; else e.req += l.est;
  }
  return m;
}
function rangeMins(map, startStr, endStr) {
  let mins = 0;
  for (let d = startStr; d <= endStr; d = addDays(d, 1)) { const e = map.get(d); if (e) mins += e.req + e.bonus; }
  return mins;
}

/** Parent tasks that were rescheduled (moves are parent-level). */
function movesStat(scope) {
  let moved = 0, fwd = 0, back = 0;
  for (const rm of scopeRoadmaps(scope)) for (const d of rm.days) for (const t of d.tasks) {
    if (t.optional) continue;
    const dest = store.getMove(rm.slug, t.id); if (!dest || dest === d.id) continue;
    const dd = rm.daysById.get(dest); if (!dd) continue;
    moved++; if (dd.date > d.date) fwd++; else if (dd.date < d.date) back++;
  }
  return { moved, fwd, back };
}

function bestStreak(scope) {
  let best = 0;
  for (const rm of scopeRoadmaps(scope)) { try { const s = computeAll(rm); if (s.streak > best) best = s.streak; } catch {} }
  return best;
}

/* ------------------------------------------------------------------ *
 *  View
 * ------------------------------------------------------------------ */
export function renderInsights(mount) {
  mount.innerHTML = "";
  const view = el("div.insights-view");

  // hero
  const hero = el("div.hero.insights-hero");
  const top = el("div.hero-top");
  top.append(el("div.hero-ico", { text: "📊" }));
  const tb = el("div");
  tb.append(el("h1", { text: "Insights" }));
  tb.append(el("p.sub", { text: "How your journey is trending — progress over time, punctuality, effort and momentum." }));
  top.append(tb);
  hero.append(top);
  view.append(hero);

  // toolbar: roadmap selector (Total + Main + each) & aggregate mode toggle
  const roadmaps = getRoadmaps();
  const hasSide = getSideRoadmaps().length > 0;
  let scope = localStorage.getItem(SCOPE_KEY) || ALL;
  if (scope !== ALL && scope !== MAIN && !getRoadmap(scope)) scope = ALL;
  if (scope === MAIN && !hasSide) scope = ALL;

  const toolbar = el("div.ins-toolbar");
  toolbar.append(el("label.ins-tb-label", { for: "ins-scope", text: "Roadmap" }));
  const sel = el("select.ins-select#ins-scope", { "aria-label": "Choose roadmap" });
  sel.append(el("option", { value: ALL, text: "★ Total · all roadmaps" }));
  if (hasSide) sel.append(el("option", { value: MAIN, text: "⚡ Main · core roadmaps" }));
  for (const rm of roadmaps) sel.append(el("option", { value: rm.slug, text: `${rm.icon} ${rm.title}` }));
  sel.value = scope;
  toolbar.append(sel);

  let modeSeg = null;
  const syncModeSeg = sc => {
    if (!modeSeg) return;
    for (const b of modeSeg.children) b.classList.toggle("on", b.dataset.scope === sc);
    for (const b of modeSeg.children) b.setAttribute("aria-pressed", b.dataset.scope === sc ? "true" : "false");
  };
  if (hasSide) {
    modeSeg = el("div.seg.ins-mode", { role: "group", "aria-label": "Aggregate scope" });
    for (const [val, label, title] of [
      [ALL, "All roadmaps", "Every roadmap (main + side)"],
      [MAIN, "Main only", "Core roadmaps only (" + getMainRoadmaps().map(r => r.title).join(" + ") + ")"],
    ]) {
      const b = el("button.seg-btn" + (scope === val ? ".on" : ""), {
        type: "button", text: label, title, dataset: { scope: val },
        "aria-pressed": scope === val ? "true" : "false",
      });
      b.onclick = () => {
        if (scope === val) return;
        scope = val; sel.value = val; localStorage.setItem(SCOPE_KEY, scope);
        syncModeSeg(scope); paint(scope);
      };
      modeSeg.append(b);
    }
    toolbar.append(modeSeg);
  }
  const expBtn = el("button.btn.sm.ins-export-btn", { type: "button", text: "Export log", title: "Download completed study log as Markdown or CSV" });
  expBtn.addEventListener("click", () => openExportModal(scope));
  toolbar.append(expBtn);
  view.append(toolbar);

  const body = el("div.ins-body");
  view.append(body);
  mount.append(view);

  const isAgg = sc => sc === ALL || sc === MAIN;
  const paint = sc => {
    // A single roadmap lends its identity colour to the charts (the Actual line,
    // KPI accents, bars); aggregate scopes (Total / Main) use the global accent.
    const rm = isAgg(sc) ? null : getRoadmap(sc);
    if (rm && rm.accent) {
      body.style.setProperty("--accent", rm.accent);
      body.style.setProperty("--accent-soft", `color-mix(in srgb, ${rm.accent} 15%, transparent)`);
    } else { body.style.removeProperty("--accent"); body.style.removeProperty("--accent-soft"); }
    syncModeSeg(sc);
    body.innerHTML = ""; body.append(...buildBody(sc));
  };
  sel.addEventListener("change", () => {
    scope = sel.value; localStorage.setItem(SCOPE_KEY, scope);
    paint(scope);
  });
  paint(scope);
}

function openExportModal(initialScope) {
  const hasSide = getSideRoadmaps().length > 0;
  const roadmaps = getRoadmaps();
  const body = el("div.exp-form");

  const fmtSel = el("select.ins-select#exp-format", { "aria-label": "Export format" });
  fmtSel.append(
    el("option", { value: "md", text: "Markdown (.md)" }),
    el("option", { value: "csv", text: "CSV (.csv)" }),
  );
  body.append(el("label.exp-field", {}, el("span.exp-lbl", { text: "Format" }), fmtSel));

  const scSel = el("select.ins-select#exp-scope", { "aria-label": "Export scope" });
  scSel.append(el("option", { value: ALL, text: "All roadmaps" }));
  if (hasSide) scSel.append(el("option", { value: MAIN, text: "Main roadmaps only" }));
  for (const rm of roadmaps) scSel.append(el("option", { value: rm.slug, text: rm.title }));
  scSel.value = (initialScope === MAIN && !hasSide) ? ALL : (initialScope || ALL);
  body.append(el("label.exp-field", {}, el("span.exp-lbl", { text: "Scope" }), scSel));

  const bonusCb = el("input#exp-bonus", { type: "checkbox", checked: true });
  const notesCb = el("input#exp-notes", { type: "checkbox", checked: true });
  body.append(
    el("label.exp-check", {}, bonusCb, el("span", { text: "Include bonus tasks" })),
    el("label.exp-check", {}, notesCb, el("span", { text: "Include personal notes" })),
  );

  openModal({
    title: "Export study log",
    subtitle: "Download completed tasks, minutes, on-time status, and notes.",
    icon: "📥",
    body,
    actions: [
      { label: "Cancel", variant: "ghost" },
      {
        label: "Download",
        variant: "primary",
        onClick: () => {
          const fmt = fmtSel.value === "csv" ? "csv" : "md";
          const sc = scSel.value;
          const rows = buildStudyLogRows(sc, {
            includeBonus: bonusCb.checked,
            includeNotes: notesCb.checked,
          });
          const slugTag = sc === ALL ? "all" : sc === MAIN ? "main" : sc;
          const scopeLabel = sc === ALL ? "All roadmaps" : sc === MAIN ? "Main roadmaps only" : plainText(getRoadmap(sc)?.title || sc);
          const today = todayStr();
          const filename = `study-log-${slugTag}-${today}.${fmt}`;
          if (fmt === "csv") {
            downloadFile(filename, toCSV(rows), "text/csv;charset=utf-8");
          } else {
            downloadFile(filename, toMarkdown(rows, { title: "Study Log", scopeLabel, generated: today }), "text/markdown;charset=utf-8");
          }
          toast(`Exported ${rows.length} task${rows.length === 1 ? "" : "s"} to ${filename}`, { type: "ok" });
        },
      },
    ],
  });
}

/** Build every section for a scope. Returns an array of nodes. */
function buildBody(scope) {
  const today = todayStr();
  const leaves = collectLeaves(scope);
  const rl = required(leaves);
  const out = [];

  if (!rl.length) {
    const empty = el("div.center-note", { style: "padding:var(--s8)" });
    empty.append(el("div.big", { text: "📭" }));
    empty.append(document.createTextNode("No required tasks in this scope yet."));
    return [empty];
  }

  const sum = summarize(leaves, today);
  const effort = effortByDate(leaves);
  const bu = burnup(leaves, today);
  const moves = movesStat(scope);
  const streak = bestStreak(scope);

  // ---- pace readout (are you ahead of / behind the plan today?) ----
  // Compare the unrounded delta to PACE_TOLERANCE_PTS so this matches stats.js's
  // project().track exactly even right around the ±5 pt boundary.
  const rawDelta = bu.actualNow - bu.plannedNow;
  const paceDelta = Math.round(rawDelta);
  const paceCls = rawDelta > PACE_TOLERANCE_PTS ? "ahead" : rawDelta < -PACE_TOLERANCE_PTS ? "behind" : "on";
  const paceWord = paceCls === "ahead" ? "ahead of" : paceCls === "behind" ? "behind" : "on";
  const scopeTag = scope === MAIN ? `Main roadmaps · ` : scope === ALL ? `All roadmaps · ` : "";
  const readout = el("div.ins-readout." + paceCls);
  readout.append(el("span.ir-dot"));
  readout.append(el("span", { html:
    `${scopeTag}<b>${sum.pct}%</b> complete — you're <b>${paceWord} schedule</b>`
    + (paceCls !== "on" ? ` by ${Math.abs(paceDelta)} pt${Math.abs(paceDelta) === 1 ? "" : "s"}` : "")
    + `. <b>${sum.puncRate}%</b> of completed work was done on time`
    + (sum.overdueTasks ? `, and <b class="warn-ink">${sum.overdueTasks}</b> ${sum.overdueTasks === 1 ? "task is" : "tasks are"} overdue.` : ".") }));
  out.push(readout);

  // ---- KPI strip ----
  const strip = el("div.stats-strip.ins-kpis");
  const thisW = rangeMins(effort, addDays(today, -6), today);
  const lastW = rangeMins(effort, addDays(today, -13), addDays(today, -7));
  const delta = thisW - lastW;
  strip.append(
    kpi("Complete", `${sum.pct}%`, `${sum.done}/${sum.total} tasks` + (sum.bonusDone ? ` (+${sum.bonusDone} bonus)` : "")),
    kpi("On-time rate", sum.done > 0 ? `${sum.puncRate}%` : "—", `${sum.ontime} of ${sum.done} done`,
      sum.done === 0 ? null : (sum.puncRate >= 70 ? "good" : sum.puncRate >= 40 ? "warn" : "bad")),
    kpi("Streak", `${streak}`, streak === 1 ? "day" : "days", streak > 0 ? "good" : null),
    kpi("Overdue", `${sum.overdueTasks}`, "tasks", sum.overdueTasks ? "bad" : "good"),
    kpi("Invested", fmtMins(sum.invested), sum.bonusInvested ? `+${fmtMins(sum.bonusInvested)} bonus` : "of effort"),
    kpi("This week", fmtMins(thisW), momentumSub(delta), delta > 0 ? "good" : delta < 0 ? "warn" : null),
  );
  if (sum.bonusTotal) {
    strip.append(kpi("Bonus", `${sum.bonusDone}/${sum.bonusTotal}`,
      sum.bonusInvested ? `+${fmtMins(sum.bonusInvested)}` : "optional"));
  }
  out.push(strip);

  // ---- rolling-pace finish-date drift forecast ----
  const fc = slippageForecast(leaves, today, scopePlanEnd(scope));
  if (fc) out.push(forecastCard(fc, scope));

  // ---- highlights pills ----
  const hi = highlights(effort);
  if (hi.activeDays) {
    const row = el("div.ins-highlights");
    row.append(pill("📅", `${hi.activeDays}`, hi.activeDays === 1 ? "active day" : "active days"));
    if (hi.best.date) row.append(pill("⚡", fmtMins(hi.best.mins), `best day · ${fmtDateHuman(hi.best.date)}`));
    row.append(pill("📈", fmtMins(hi.avgActive), "avg / active day"));
    const topCat = topCategory(rl);
    if (topCat) row.append(pill("🏷️", capital(topCat.cat), `top category · ${topCat.n} done`));
    out.push(row);
  }

  // ---- burn-up (flagship) ----
  out.push(card("Progress over time",
    "Cumulative % of required tasks by day. Actual = when you finished · Original = progress vs. the original schedule · On-time = done as planned · Planned = the target pace.",
    burnupChart(bu, scope), "wide"));

  // ---- year activity heatmap ----
  out.push(heatmapCard(effort, today));

  // ---- grid of smaller charts ----
  const grid = el("div.ins-grid");

  // completion breakdown donut
  grid.append(card("Completion breakdown", "Where every required task stands right now.",
    donut({
      thickness: 24, size: 200,
      centerTop: `${sum.pct}%`, centerBottom: "done",
      slices: [
        { label: "On time", value: sum.ontime, color: "var(--ontime)" },
        { label: "Late", value: sum.lateDone, color: "var(--warn)" },
        { label: "Overdue", value: sum.overdue, color: "var(--bad)" },
        { label: "Upcoming", value: sum.pending, color: "var(--track-ink)" },
      ],
    })));

  // daily effort bars (last N days) — with a range toggle
  grid.append(effortCard(effort, today));

  // punctuality trend
  grid.append(card("Punctuality trend", "Of the tasks due each week, how many you finished on time.",
    punctualityChart(rl, today)));

  // productivity by weekday
  grid.append(card("Productivity by weekday", "When you actually get work done.",
    weekdayChart(leaves)));

  // category split
  grid.append(card("Effort by category", "How your completed work splits across activity types.",
    categoryChart(rl)));

  // objectives / per-roadmap progress
  const isAggScope = scope === ALL || scope === MAIN;
  grid.append(card(
    scope === MAIN ? "Progress by main roadmap" : scope === ALL ? "Progress by roadmap" : "Progress by objective",
    isAggScope ? "Actual completion of each roadmap (on-time = share of full plan)." : "Actual completion of each objective in this roadmap (on-time = share of full plan).",
    isAggScope ? roadmapBars(scope) : objectiveBars(scope)));

  // weekly track balance (always across all roadmaps when side tracks or bonus exist)
  const trackWeeks = weeklyTrackSplit(today);
  if (getSideRoadmaps().length > 0 || trackWeeks.some(w => w.bonus > 0)) {
    grid.append(card("Track balance",
      "All roadmaps · weekly minutes split across main, side, and bonus work.",
      trackBalanceChart(trackWeeks)));
  }

  // estimation accuracy (only shown once at least 3 tasks have logged actual_min)
  const acc = estimationAccuracy(leaves);
  if (acc.count >= 3 && acc.rows.length) {
    grid.append(card("Estimation accuracy",
      "Logged actual minutes vs. authored estimates (does not affect progress or ETA).",
      accuracyChart(acc.rows)));
  }

  out.push(grid);

  // moves footnote
  if (moves.moved) {
    const mv = el("div.ins-moves");
    mv.append(el("span.im-ico", { text: "🔀" }));
    mv.append(el("span", { html: `<b>${moves.moved}</b> ${moves.moved === 1 ? "task" : "tasks"} rescheduled — `
      + `<b>${moves.fwd}</b> pushed later, <b>${moves.back}</b> pulled earlier.` }));
    out.push(mv);
  }

  return out;
}

/* ---------- section + kpi helpers ---------- */
function card(titleText, hint, chartNode, extraCls = "") {
  const c = el("div.ins-card" + (extraCls ? "." + extraCls : ""));
  const head = el("div.ins-card-head");
  head.append(el("h3", { text: titleText }));
  if (hint) head.append(el("p.ins-hint", { text: hint }));
  c.append(head, chartNode);
  // label the SVG for assistive tech (the visible heading names it)
  const svg = chartNode.querySelector && chartNode.querySelector("svg");
  if (svg && !svg.getAttribute("aria-label")) svg.setAttribute("aria-label", titleText + (hint ? ". " + hint : ""));
  return c;
}
function kpi(k, v, sub, tone) {
  const box = el("div.kpi" + (tone ? ".t-" + tone : ""));
  box.append(el("div.k", { text: k }));
  const val = el("div.v", { text: v });
  if (sub) val.append(el("small", { text: " " + sub }));
  box.append(val);
  return box;
}
function momentumSub(delta) {
  if (!delta) return "same as last week";
  return `${delta > 0 ? "▲" : "▼"} ${fmtMins(Math.abs(delta))} vs last week`;
}
function fmtDrift(days) {
  const abs = Math.abs(days);
  if (abs === 0) return "On plan";
  const sign = days > 0 ? "+" : "−";
  const base = `${sign}${abs} day${abs === 1 ? "" : "s"} ${days > 0 ? "late" : "early"}`;
  if (abs >= 14) {
    const wks = Math.round(abs / 7);
    return `${base} (~${wks} wk${wks === 1 ? "" : "s"})`;
  }
  return base;
}
function forecastCard(fc, scope) {
  const scopeLabel = scope === MAIN ? "Main roadmaps" : scope === ALL ? "All roadmaps" : (getRoadmap(scope)?.title || scope);
  const cls = fc.status === "late" && fc.pastPlanEnd ? "overdue" : fc.status;
  const wrap = el("div.ins-forecast." + cls, {
    title: `${scopeLabel}: rolling pace over ${fc.windowStart} to ${fc.windowEnd} (${fc.windowDays} days, required primary work only).`,
  });

  const lead = el("div.if-main");
  lead.append(el("div.if-k", { text: "Forecasted finish · 28-day rolling pace" }));
  if (fc.status === "done") {
    lead.append(el("div.if-v", { text: "All complete" }));
  } else if (fc.status === "insufficient") {
    lead.append(el("div.if-v.muted", { text: "Need more recent data" }));
  } else {
    lead.append(el("div.if-v", { text: `${fmtDateHuman(fc.finish)}, ${fc.finish.slice(0, 4)}` }));
  }
  wrap.append(lead);

  const meta = el("div.if-meta");
  if (fc.planEnd) {
    meta.append(el("span.if-item", {
      html: `Plan end: <b>${fmtDateHuman(fc.planEnd)}, ${fc.planEnd.slice(0, 4)}</b>` + (fc.pastPlanEnd ? ` <span class="warn-ink">(passed)</span>` : ""),
    }));
  }
  if (fc.status === "done") {
    meta.append(el("span.if-badge.done", { text: "Complete" }));
  } else if (fc.status === "insufficient") {
    meta.append(el("span.if-item", {
      html: `Remaining: <b>${fc.remainingMins > 0 ? fmtMins(fc.remainingMins) : `${fc.remainingLeaves} task${fc.remainingLeaves === 1 ? "" : "s"}`}</b>`,
    }));
    meta.append(el("span.if-badge.insufficient", { text: "No recent effort" }));
  } else {
    if (fc.driftDays !== null) {
      meta.append(el("span.if-badge." + cls, { text: fmtDrift(fc.driftDays) }));
    }
    const paceLabel = fc.remainingMins > 0
      ? `${fmtMins(Math.round(fc.avgMinsPerDay))}/day`
      : `${(fc.recentLeaves / fc.windowDays).toFixed(2)} tasks/day`;
    meta.append(el("span.if-item", {
      html: `Pace: <b>${paceLabel}</b> (${fc.activeDays} active day${fc.activeDays === 1 ? "" : "s"})`,
    }));
  }
  wrap.append(meta);
  return wrap;
}
function pill(ico, strong, label) {
  const p = el("div.ins-pill");
  p.append(el("span.ip-ico", { text: ico }), el("b", { text: strong }), el("span.ip-lbl", { text: label }));
  return p;
}

/** Best-day / active-day highlights from the completion effort map. */
function highlights(effort) {
  let activeDays = 0, totalMins = 0, best = { date: null, mins: 0 };
  for (const [date, e] of effort) {
    if (e.tasks <= 0) continue;
    const m = e.req + e.bonus;
    activeDays++; totalMins += m;
    if (m > best.mins) best = { date, mins: m };
  }
  return { activeDays, avgActive: activeDays ? Math.round(totalMins / activeDays) : 0, best };
}
/** The category with the most completed required leaves. */
function topCategory(rl) {
  const by = new Map();
  for (const l of rl) if (l.done) by.set(l.cat, (by.get(l.cat) || 0) + 1);
  let top = null;
  for (const [cat, n] of by) if (!top || n > top.n) top = { cat, n };
  return top;
}

/* ---------- individual charts ---------- */
function burnupChart(bu, scope) {
  const xLabelFor = ix => {
    const d = addDays(bu.first, clamp(ix, 0, bu.N));
    return `${fmtDateHuman(d)}, ${d.slice(0, 4)}`;
  };
  return lineChart({
    xMax: bu.N, yMax: 100, todayX: bu.todayIdx, xTicks: bu.xTicks,
    xLabelFor, height: 330, axisFont: 12,
    series: [
      { name: "Actual", color: "var(--accent)", points: bu.actual, fill: true, w: 3.2 },
      { name: "Original", color: "var(--text-2)", points: bu.original, w: 2.4 },
      { name: "On-time", color: "var(--ontime)", points: bu.ontime, w: 2.4 },
      { name: "Planned", color: "var(--info)", points: bu.planned, dashed: true, faint: true, w: 2 },
    ],
  });
}

/** Daily-effort card with a 30/45/90-day range toggle that repaints just its chart. */
function effortCard(effort, today) {
  const c = el("div.ins-card");
  const head = el("div.ins-card-head.with-ctrl");
  const tw = el("div");
  tw.append(el("h3", { text: "Daily effort" }));
  tw.append(el("p.ins-hint", { text: "Minutes of work completed each day (required + bonus)." }));
  const seg = el("div.seg", { role: "group", "aria-label": "Range" });
  const holder = el("div.chart-hold");
  const draw = n => {
    holder.innerHTML = "";
    const ch = dailyEffortChart(effort, today, n);
    const svg = ch.querySelector("svg"); if (svg) svg.setAttribute("aria-label", `Daily effort, last ${n} days`);
    holder.append(ch);
  };
  [30, 45, 90].forEach((n, i) => {
    const b = el("button.seg-btn" + (i === 1 ? ".on" : ""), { type: "button", text: n + "d" });
    b.onclick = () => { [...seg.children].forEach(x => x.classList.toggle("on", x === b)); draw(n); };
    seg.append(b);
  });
  head.append(tw, seg);
  c.append(head, holder);
  draw(45);
  return c;
}

function dailyEffortChart(effort, today, days = 45) {
  const bars = [];
  let sum = 0;
  for (let i = days - 1; i >= 0; i--) {
    const d = addDays(today, -i);
    const e = effort.get(d) || { req: 0, bonus: 0 };
    const total = e.req + e.bonus; sum += total;
    const dt = parseDate(d);
    bars.push({
      label: dt.getDate() === 1 || i === days - 1 ? MONTHS[dt.getMonth()].slice(0, 3) : (dt.getDay() === 1 ? String(dt.getDate()) : ""),
      title: `${fmtDateHuman(d)}: ${fmtMins(total)}${e.bonus ? ` (${fmtMins(e.bonus)} bonus)` : ""}`,
      segments: [
        { value: e.req, color: "var(--accent)", title: `${fmtDateHuman(d)}: ${fmtMins(e.req)} required` },
        { value: e.bonus, color: "var(--ok)", title: `${fmtDateHuman(d)}: ${fmtMins(e.bonus)} bonus` },
      ],
    });
  }
  const avg = sum / days;
  const c = barChart({ bars, avg, height: 240, barLabelEvery: 1, yFmt: axisMins });
  c.append(miniLegend([{ name: "Required", color: "var(--accent)" }, { name: "Bonus", color: "var(--ok)" }]));
  return c;
}

/** Minute axis labels: exact and readable (90 → "1h 30m", 150 → "2h 30m"), never the
 *  lossy whole-hour rounding (150 → "3h") or fractional minutes ("11.3m"). */
const axisMins = v => fmtMins(Math.max(0, Math.round(v)));

function punctualityChart(rl, today, maxWeeks = 20) {
  const byWeek = new Map();      // monday → {due, ontime}
  for (const l of rl) {
    // not due yet — can't count for/against on-time, so it must not deflate the current
    // week's rate. Work due TODAY only counts once it is done: the day isn't over yet.
    if (l.origDate > today || (l.origDate === today && !l.done)) continue;
    const wk = mondayOf(l.origDate);
    let e = byWeek.get(wk); if (!e) { e = { due: 0, ontime: 0 }; byWeek.set(wk, e); }
    e.due++; if (l.done && l.doneDate && l.doneDate <= l.origDate) e.ontime++;
  }
  let weeks = [...byWeek.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1);
  if (weeks.length > maxWeeks) weeks = weeks.slice(weeks.length - maxWeeks);
  if (!weeks.length) return emptyChart("No due weeks yet.");
  const bars = weeks.map(([wk, e], i) => {
    const rate = pct(e.ontime, e.due);
    const dt = parseDate(wk);
    return {
      label: (i === 0 || dt.getDate() <= 7) ? `${MONTHS[dt.getMonth()].slice(0, 3)} ${dt.getDate()}` : "",
      value: rate, color: rate >= 80 ? "var(--ontime)" : rate >= 50 ? "var(--warn)" : "var(--bad)",
      title: `Week of ${fmtDateHuman(wk)}: ${e.ontime}/${e.due} on time (${rate}%)`,
    };
  });
  return barChart({ bars, yMax: 100, height: 240, barLabelEvery: 1, yFmt: v => v + "%", gridTicks: 4 });
}

function weekdayChart(leaves) {
  const mins = [0, 0, 0, 0, 0, 0, 0], cnt = [0, 0, 0, 0, 0, 0, 0];   // Mon..Sun
  for (const l of leaves) {
    if (!l.doneDate) continue;
    const wd = (parseDate(l.doneDate).getDay() + 6) % 7;             // Mon=0
    mins[wd] += l.est; cnt[wd]++;
  }
  const labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const bars = labels.map((lb, i) => ({
    label: lb, value: mins[i], color: "var(--accent)",
    title: `${lb}: ${fmtMins(mins[i])} across ${cnt[i]} task${cnt[i] === 1 ? "" : "s"}`,
  }));
  if (!mins.some(m => m > 0)) return emptyChart("No completed work yet.");
  return barChart({ bars, height: 240, barLabelEvery: 1, yFmt: axisMins });
}

function categoryChart(rl) {
  const by = new Map();
  for (const l of rl) if (l.done) by.set(l.cat, (by.get(l.cat) || 0) + 1);
  const slices = [...by.entries()].sort((a, b) => b[1] - a[1])
    .map(([cat, n]) => ({ label: capital(cat), value: n, color: catColor(cat) }));
  const total = slices.reduce((a, s) => a + s.value, 0);
  if (!total) return emptyChart("No completed tasks yet.");
  return donut({ slices, thickness: 24, size: 200, centerTop: String(total), centerBottom: "done" });
}

function objectiveBars(scope) {
  const rm = getRoadmap(scope); if (!rm) return emptyChart("—");
  const s = computeAll(rm);
  const rows = s.objectives
    .filter(o => o.actual.total > 0)
    .map(o => ({
      label: o.title, value: o.actual.pct,
      color: (rm.objById.get(o.id) && rm.objById.get(o.id).color) || (o.tier === "secondary" ? "var(--text-3)" : "var(--accent)"),
      sub: `${o.actual.done}/${o.actual.total}${o.bonus && o.bonus.done ? ` (+${o.bonus.done} bonus)` : ""} · ${o.ontime.pct}% of plan on time`,
    }));
  return rows.length ? hbars(rows) : emptyChart("No objectives with tasks.");
}

function roadmapBars(scope = ALL) {
  const rows = [];
  for (const rm of scopeRoadmaps(scope)) {
    let s; try { s = computeAll(rm); } catch { continue; }
    rows.push({
      label: `${rm.icon} ${rm.title}`, value: s.overall.actual.pct,
      color: rm.accent || "var(--accent)",
      sub: `${s.overall.actual.done}/${s.overall.actual.total}${s.overall.bonus.done ? ` (+${s.overall.bonus.done} bonus)` : ""} · ${s.overall.ontime.pct}% of plan on time`,
    });
  }
  return rows.length ? hbars(rows) : emptyChart("No roadmaps.");
}

function heatmapCard(effort, today) {
  const values = new Map();
  let activeDays = 0, totalMins = 0;
  const endDow = (parseDate(today).getDay() + 6) % 7;
  const winStart = addDays(today, -(52 * 7 + endDow));
  for (const [date, e] of effort) {
    const mins = (e.req || 0) + (e.bonus || 0);
    values.set(date, mins);
    if (date >= winStart && date <= today && e.tasks > 0) {
      activeDays++;
      totalMins += mins;
    }
  }
  const summaryText = activeDays
    ? `${activeDays} active day${activeDays === 1 ? "" : "s"} · ${fmtMins(totalMins)} in the last year`
    : "No activity recorded yet — tick tasks to light up the year.";

  const hm = heatmap({
    endDate: today,
    weeks: 53,
    values,
    summaryText,
    titleFor: (date, mins) => {
      const e = effort.get(date);
      if (!e || mins <= 0 && !e.tasks) return `${fmtDateHuman(date)}, ${date.slice(0, 4)}: No activity`;
      const base = `${fmtDateHuman(date)}, ${date.slice(0, 4)}: ${fmtMins(mins)} · ${e.tasks} task${e.tasks === 1 ? "" : "s"}`;
      return e.bonus ? `${base} (${fmtMins(e.bonus)} bonus)` : base;
    },
    onCellClick: date => {
      setPendingEffortDate(date);
      window.location.hash = "#/today";
    },
  });
  return card("Activity heatmap",
    "Trailing year of completed effort (required + bonus). Click any day to inspect it in Today.",
    hm, "wide");
}

function accuracyChart(rows) {
  const maxPct = Math.max(100, ...rows.map(r => Math.round(r.ratio * 100)));
  return hbars(rows.map(r => ({
    label: capital(r.cat),
    value: Math.round(r.ratio * 100),
    max: maxPct,
    color: r.deltaPct > 20 ? "var(--bad)" : r.deltaPct > 5 ? "var(--warn)" : "var(--ok)",
    valText: `${r.deltaPct > 0 ? "+" : ""}${r.deltaPct}%`,
    sub: `${fmtMins(r.actual)} actual vs ${fmtMins(r.est)} est · ${r.count} task${r.count === 1 ? "" : "s"}`,
  })));
}

function trackBalanceChart(weeks) {
  const nonEmpty = weeks.filter(w => w.total > 0);
  if (!nonEmpty.length) return emptyChart("No completed work yet.");
  const fmtPart = (mins, label, total) => `${fmtMins(mins)} ${label} (${pct(mins, total)}%)`;
  const bars = nonEmpty.map((w, i) => {
    const dt = parseDate(w.week);
    const parts = [
      w.main > 0 ? fmtPart(w.main, "main", w.total) : null,
      w.side > 0 ? fmtPart(w.side, "side", w.total) : null,
      w.bonus > 0 ? fmtPart(w.bonus, "bonus", w.total) : null,
    ].filter(Boolean).join(" · ");
    const tip = `Week of ${fmtDateHuman(w.week)}: ${parts}`;
    return {
      label: (i === 0 || nonEmpty.length <= 8 || dt.getDate() <= 7) ? `${MONTHS[dt.getMonth()].slice(0, 3)} ${dt.getDate()}` : "",
      title: tip,
      segments: [
        { value: w.main, color: "var(--cat-exercise)", title: tip },
        { value: w.side, color: "var(--info)", title: tip },
        { value: w.bonus, color: "var(--ok)", title: tip },
      ],
    };
  });
  const c = barChart({ bars, height: 240, barLabelEvery: 1, yFmt: axisMins });
  c.append(miniLegend([
    { name: "Main", color: "var(--cat-exercise)" },
    { name: "Side", color: "var(--info)" },
    { name: "Bonus", color: "var(--ok)" },
  ]));
  return c;
}

function miniLegend(items) {
  const box = el("div.chart-legend");
  for (const it of items) {
    const key = el("span.lg-key");
    const sw = el("i"); sw.style.background = it.color;
    key.append(sw, el("span", { text: it.name }));
    box.append(key);
  }
  return box;
}
function emptyChart(msg) { return el("div.chart-empty", { text: msg }); }
const capital = s => s ? s[0].toUpperCase() + s.slice(1) : s;
