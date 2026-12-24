// activity.js — cross-roadmap "what did I actually get done, and when".
//
// Everything here is derived at runtime from the `done_at:<taskId>` timestamps
// the store writes when a task is ticked (store.setTask). It is therefore an
// ACTIVITY log keyed by the calendar day you did the work on — independent of the
// day a task was scheduled for. Nothing is stored; it's always recomputed, so it
// stays truthful (same principle as stats.js). Soft/tryout ticks are not
// timestamped, so only real tasks (required + bonus) appear here.

import * as store from "./store.js";
import { getRoadmaps } from "./registry.js";
import { dayDate, currentDay, taskProgress } from "./stats.js";
import { fmtDate, parseDate, addDays, fmtDateHuman, fmtMins, stampDate } from "./util.js";

/** Calendar date (YYYY-MM-DD) of a completion stamp, or null if unparseable — the day
 *  it was ticked on, as seen by the ticking device (see util.stampDate). */
export const localDate = stampDate;

function blankDay() {
  return { tasks: 0, mins: 0, reqTasks: 0, reqMins: 0, bonusTasks: 0, bonusMins: 0, roadmaps: new Set() };
}

/** Map: date(YYYY-MM-DD) -> aggregated effort from every completed, timestamped task.
 *  `kind` optionally restricts the log to one track ("main" | "side"); omitted =
 *  every roadmap (the combined Main+Side view). Because the derived helpers below
 *  all take the map as an argument, one call to this decides the whole track. */
export function activityByDate(kind) {
  const map = new Map();
  for (const rm of getRoadmaps(kind)) {
    // Effort is logged per LEAF (a task's sub-tasks, or the task itself when it has
    // none): each completed, timestamped leaf is one unit of work placed on the day
    // it was actually ticked. optional is inherited from the parent onto its leaves.
    for (const leaf of rm.leaves) {
      if (!store.isDone(rm.slug, leaf.id)) continue;
      const date = localDate(store.doneAt(rm.slug, leaf.id));
      if (!date) continue;                      // done but not timestamped → can't place it
      let e = map.get(date); if (!e) { e = blankDay(); map.set(date, e); }
      const est = leaf.est || 0;
      e.tasks++; e.mins += est; e.roadmaps.add(rm.slug);
      if (leaf.optional) { e.bonusTasks++; e.bonusMins += est; }
      else { e.reqTasks++; e.reqMins += est; }
    }
  }
  return map;
}

/** One day's effort (a blank record if there was none). */
export function dayEffort(dateStr, map = activityByDate()) {
  return map.get(dateStr) || blankDay();
}

/** Trailing daily-average minutes over the `days` calendar days ENDING THE DAY
 *  BEFORE `dateStr` (exclusive) — i.e. the recent norm to judge a day against.
 *  Rest days count as zero, so this is average effort per calendar day. */
export function trailingAvg(dateStr, days, map = activityByDate()) {
  if (days <= 0) return 0;
  let sum = 0;
  for (let i = 1; i <= days; i++) sum += (map.get(addDays(dateStr, -i))?.mins || 0);
  return sum / days;
}

/** Totals over an inclusive [startStr, endStr] calendar range. */
export function rangeTotals(startStr, endStr, map = activityByDate()) {
  let mins = 0, tasks = 0;
  for (let d = startStr; d <= endStr; d = addDays(d, 1)) {
    const e = map.get(d); if (e) { mins += e.mins; tasks += e.tasks; }
  }
  return { mins, tasks };
}

/** This-week vs last-week minutes, each a 7-day window ending on/at `dateStr`. */
export function weekDelta(dateStr, map = activityByDate()) {
  const thisW = rangeTotals(addDays(dateStr, -6), dateStr, map);
  const lastW = rangeTotals(addDays(dateStr, -13), addDays(dateStr, -7), map);
  return { thisMins: thisW.mins, lastMins: lastW.mins, delta: thisW.mins - lastW.mins };
}

/** Ordered series of the last `n` days (inclusive of `endStr`) for the bar chart. */
export function series(endStr, n, map = activityByDate()) {
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const date = addDays(endStr, -i);
    const e = map.get(date) || blankDay();
    out.push({ date, mins: e.mins, tasks: e.tasks, reqMins: e.reqMins, bonusMins: e.bonusMins });
  }
  return out;
}

/** The actual tasks completed on `dateStr`, ordered by completion time, with
 *  their roadmap — for the day's "what got done" breakdown. `kind` optionally
 *  restricts to one track ("main" | "side"); omitted = every roadmap. */
export function tasksDoneOn(dateStr, kind) {
  const out = [];
  for (const rm of getRoadmaps(kind)) {
    for (const leaf of rm.leaves) {
      if (!store.isDone(rm.slug, leaf.id)) continue;
      const at = store.doneAt(rm.slug, leaf.id);
      if (localDate(at) !== dateStr) continue;
      out.push({ rm, task: leaf, at });
    }
  }
  out.sort((a, b) => { const x = a.at || "", y = b.at || ""; return x < y ? -1 : x > y ? 1 : 0; });
  return out;
}

/** Monday (YYYY-MM-DD) of the calendar week containing `s`. */
function mondayOf(s) {
  const d = parseDate(s);
  const off = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - off);
  return fmtDate(d);
}

/** Derive a weekly review digest purely from live store state + stamps (no writes).
 *  `which`: "this" (Monday-anchored week containing `refDate`) or "last" (prior week). */
export function weeklyReview(refDate, which = "this") {
  const thisMon = mondayOf(refDate);
  const start = which === "last" ? addDays(thisMon, -7) : thisMon;
  const end = addDays(start, 6);

  const byDay = new Map();       // date → { mins, tasks }
  let tasksDone = 0, minsTotal = 0;
  let mainMins = 0, sideMins = 0, bonusMins = 0, bonusTasks = 0;
  const slipped = [];
  const notes = [];

  for (const rm of getRoadmaps()) {
    const isSide = rm.kind === "side";

    // Completed leaves stamped inside [start, end]
    for (const leaf of rm.leaves) {
      if (!store.isDone(rm.slug, leaf.id)) continue;
      const doneDate = localDate(store.doneAt(rm.slug, leaf.id));
      if (!doneDate || doneDate < start || doneDate > end) continue;
      const est = leaf.est || 0;
      tasksDone++;
      minsTotal += est;
      if (leaf.optional) { bonusMins += est; bonusTasks++; }
      else if (isSide) sideMins += est;
      else mainMins += est;

      let d = byDay.get(doneDate);
      if (!d) { d = { date: doneDate, mins: 0, tasks: 0 }; byDay.set(doneDate, d); }
      d.mins += est; d.tasks++;
    }

    // Slipped parent tasks (origin effective date in [start, end] and before refDate, still undone)
    // + personal day notes whose card's effective date falls inside [start, end].
    for (const day of rm.days) {
      const eff = dayDate(rm, rm.slug, day);
      if (eff < start || eff > end) continue;

      const noteTxt = (store.getNote(rm.slug, day.id) || "").trim();
      if (noteTxt) {
        notes.push({
          slug: rm.slug, icon: rm.icon || "", roadmap: rm.title || rm.slug,
          dayId: day.id, dayTitle: day.title || day.id, date: eff, text: noteTxt,
        });
      }

      if (eff < refDate) {
        for (const t of day.tasks) {
          if (t.optional) continue;
          const done = t.subs ? taskProgress(rm.slug, t).complete : store.isDone(rm.slug, t.id);
          if (done) continue;
          slipped.push({
            slug: rm.slug, icon: rm.icon || "", roadmap: rm.title || rm.slug,
            dayId: day.id, dayTitle: day.title || day.id,
            curDayId: currentDay(rm, rm.slug, t) || day.id,
            taskId: t.id, label: t.lead || t.label || t.id,
            origDate: eff, est: t.est || 0,
          });
        }
      }
    }
  }

  let bestDay = null;
  for (const d of byDay.values()) {
    if (!bestDay || d.mins > bestDay.mins || (d.mins === bestDay.mins && d.date < bestDay.date)) {
      bestDay = d;
    }
  }

  slipped.sort((a, b) => a.origDate !== b.origDate ? (a.origDate < b.origDate ? -1 : 1)
    : a.slug !== b.slug ? (a.slug < b.slug ? -1 : 1)
    : (a.dayId < b.dayId ? -1 : a.dayId > b.dayId ? 1 : 0));
  notes.sort((a, b) => a.date !== b.date ? (a.date < b.date ? -1 : 1)
    : a.slug !== b.slug ? (a.slug < b.slug ? -1 : 1)
    : (a.dayId < b.dayId ? -1 : a.dayId > b.dayId ? 1 : 0));

  return {
    which: which === "last" ? "last" : "this",
    start, end,
    tasksDone, minsTotal, mainMins, sideMins, bonusMins, bonusTasks,
    activeDays: byDay.size, bestDay, slipped, notes,
  };
}

/** Pure Markdown summary of a weeklyReview() object (DOM-free). */
export function weeklyReviewMarkdown(rev, toPlain = s => String(s || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()) {
  const lines = [
    `# Weekly Review (${fmtDateHuman(rev.start)} – ${fmtDateHuman(rev.end)})`,
    "",
    `- **Completed:** ${rev.tasksDone} task${rev.tasksDone === 1 ? "" : "s"} · ${fmtMins(rev.minsTotal)} (${rev.activeDays} active day${rev.activeDays === 1 ? "" : "s"})`,
    `- **Split:** ${fmtMins(rev.mainMins)} main · ${fmtMins(rev.sideMins)} side` + (rev.bonusTasks ? ` · ${fmtMins(rev.bonusMins)} bonus (${rev.bonusTasks})` : ""),
  ];
  if (rev.bestDay) lines.push(`- **Best day:** ${fmtDateHuman(rev.bestDay.date)} (${fmtMins(rev.bestDay.mins)} · ${rev.bestDay.tasks} task${rev.bestDay.tasks === 1 ? "" : "s"})`);
  if (rev.slipped.length) {
    lines.push("", `## Slipped (${rev.slipped.length})`, "");
    for (const s of rev.slipped) {
      lines.push(`- [ ] [${toPlain(s.roadmap)}] ${toPlain(s.dayTitle)} — ${toPlain(s.label)} *(was ${s.origDate}${s.est ? ` · ${fmtMins(s.est)}` : ""})*`);
    }
  }
  if (rev.notes.length) {
    lines.push("", `## Notes (${rev.notes.length})`, "");
    for (const n of rev.notes) {
      lines.push(`- **${toPlain(n.roadmap)} — ${toPlain(n.dayTitle)}** (${n.date}):`);
      for (const nl of n.text.split(/\r?\n/)) lines.push(nl.trim() ? `  > ${nl}` : "  >");
    }
  }
  lines.push("");
  return lines.join("\n");
}
