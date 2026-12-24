// exportlog.js — pure Markdown / CSV study log formatter.
// Builds a chronological export of completed tasks, minutes, on-time status,
// and optional personal day notes for any Insights scope (__all__, __main__, or
// a single roadmap slug). No state is stored; everything derives live from
// roadmap content + store ticks/stamps/notes.

import { getRoadmaps, getMainRoadmaps, getRoadmap } from "./registry.js";
import * as store from "./store.js";
import { localDate } from "./activity.js";
import { dayDate } from "./stats.js";
import { plainText } from "./atlas.js";
import { parseDate, fmtDate, fmtDateHuman, fmtMins, pct } from "./util.js";

const ALL = "__all__";
const MAIN = "__main__";

function resolveRoadmaps(scope) {
  if (!scope || scope === ALL) return getRoadmaps();
  if (scope === MAIN) return getMainRoadmaps();
  return [getRoadmap(scope)].filter(Boolean);
}

/** Monday (YYYY-MM-DD) of the calendar week containing `s`. */
function mondayOf(s) {
  const d = parseDate(s);
  const off = (d.getDay() + 6) % 7;
  d.setDate(d.getDate() - off);
  return fmtDate(d);
}

/** Collect completed leaves in `scope`, sorted chronologically (undated last). */
export function buildStudyLogRows(scope = ALL, { includeBonus = true, includeNotes = true } = {}) {
  const rows = [];
  for (const rm of resolveRoadmaps(scope)) {
    const effByDay = new Map();
    for (const d of rm.days) effByDay.set(d.id, dayDate(rm, rm.slug, d));

    for (const leaf of rm.leaves) {
      if (!store.isDone(rm.slug, leaf.id)) continue;
      if (leaf.optional && !includeBonus) continue;

      const day = rm.daysById.get(leaf.day);
      const task = leaf.parent ? rm.tasksById.get(leaf.parent) : leaf;
      const origDate = effByDay.get(leaf.day) || leaf.date || "";
      const date = localDate(store.doneAt(rm.slug, leaf.id)) || "";
      const onTime = !!(date && origDate && date <= origDate);
      const tier = (rm.objById.get(leaf.obj) || {}).tier || "primary";
      const parentTxt = leaf.parent && task ? plainText(task.lead || task.label || "") : "";
      const leafTxt = plainText(leaf.lead || leaf.label || leaf.id);
      const taskLabel = parentTxt && parentTxt !== leafTxt ? `${parentTxt} — ${leafTxt}` : leafTxt;
      const note = includeNotes ? (store.getNote(rm.slug, leaf.day) || "").trim() : "";

      rows.push({
        date,
        origDate,
        slug: rm.slug,
        roadmap: plainText(rm.title || rm.slug),
        dayId: leaf.day,
        dayTitle: plainText(day ? day.title : leaf.day),
        leafId: leaf.id,
        taskLabel,
        category: leaf.cat || "read",
        tier,
        optional: !!leaf.optional,
        estMins: leaf.est || 0,
        onTime,
        note,
      });
    }
  }

  rows.sort((a, b) => {
    if (a.date !== b.date) {
      if (!a.date) return 1;
      if (!b.date) return -1;
      return a.date < b.date ? -1 : 1;
    }
    if (a.slug !== b.slug) return a.slug < b.slug ? -1 : 1;
    if (a.dayId !== b.dayId) return a.dayId < b.dayId ? -1 : 1;
    return a.leafId < b.leafId ? -1 : a.leafId > b.leafId ? 1 : 0;
  });
  return rows;
}

/** Escape one CSV cell per RFC 4180, with spreadsheet formula-injection guard. */
export function csvCell(value) {
  let s = value == null ? "" : typeof value === "boolean" ? (value ? "true" : "false") : String(value);
  if (s && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export const CSV_HEADERS = [
  "date", "roadmap", "dayTitle", "taskLabel", "category", "tier",
  "optional", "estMins", "onTime", "note",
];

/** Format study log rows as RFC 4180 UTF-8 CSV. */
export function toCSV(rows = []) {
  const lines = [CSV_HEADERS.join(",")];
  for (const r of rows) {
    lines.push(CSV_HEADERS.map(k => csvCell(r[k])).join(","));
  }
  return lines.join("\n") + "\n";
}

/** Format study log rows as clean week-grouped Markdown with summary header. */
export function toMarkdown(rows = [], meta = {}) {
  const title = meta.title || "Study Log";
  const scopeLabel = meta.scopeLabel || "All roadmaps";
  const generated = meta.generated || "";

  let totalMins = 0, reqCount = 0, ontimeCount = 0, bonusCount = 0;
  for (const r of rows) {
    totalMins += r.estMins || 0;
    if (r.optional) bonusCount++;
    else {
      reqCount++;
      if (r.onTime) ontimeCount++;
    }
  }
  const ontimeRate = pct(ontimeCount, reqCount);

  const lines = [`# ${title}`, ""];
  const metaBits = [`Scope: ${scopeLabel}`];
  if (generated) metaBits.push(`Generated: ${generated}`);
  lines.push(metaBits.join(" · "));

  const summaryBits = [
    `**Completed:** ${rows.length} task${rows.length === 1 ? "" : "s"}`,
    `**Total time:** ${fmtMins(totalMins)}`,
    reqCount ? `**On-time rate:** ${ontimeRate}% (${ontimeCount}/${reqCount} required)` : null,
    bonusCount ? `**Bonus:** ${bonusCount}` : null,
  ].filter(Boolean);
  lines.push(summaryBits.join(" · "));

  if (!rows.length) {
    lines.push("", "_No completed tasks in this scope yet._", "");
    return lines.join("\n");
  }

  // Group rows by Monday-anchored week (undated completions last).
  const groups = new Map();
  for (const r of rows) {
    const key = r.date ? mondayOf(r.date) : "__undated__";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }

  const orderedKeys = [...groups.keys()].sort((a, b) => {
    if (a === "__undated__") return 1;
    if (b === "__undated__") return -1;
    return a < b ? -1 : 1;
  });

  for (const key of orderedKeys) {
    const heading = key === "__undated__"
      ? "## Undated completions"
      : `## Week of ${fmtDateHuman(key)}, ${key.slice(0, 4)}`;
    lines.push("", heading, "");

    const items = groups.get(key);
    const printedNotes = new Set();
    for (const r of items) {
      const tags = [fmtMins(r.estMins || 0), r.category];
      if (r.optional) tags.push("★ bonus");
      else if (r.tier === "secondary") tags.push("secondary");
      if (!r.optional) tags.push(r.onTime ? "on time" : (r.date ? "late" : "undated"));

      const dateTag = r.date ? `**${r.date}** · ` : "";
      lines.push(`- [x] ${dateTag}[${r.roadmap}] ${r.dayTitle} — ${r.taskLabel} *(${tags.join(" · ")})*`);

      // Emit each day's personal note once per week group, as a clean blockquote.
      const noteKey = `${r.slug}:${r.dayId}`;
      if (r.note && !printedNotes.has(noteKey)) {
        printedNotes.add(noteKey);
        lines.push(`  > Note (${r.roadmap} — ${r.dayTitle}):`);
        for (const nl of r.note.split(/\r?\n/)) {
          lines.push(nl.trim() ? `  > ${nl}` : "  >");
        }
      }
    }
  }

  lines.push("");
  return lines.join("\n");
}
