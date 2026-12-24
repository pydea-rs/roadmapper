// rebalance.js — Adaptive "Catch-up Planner" (what-if overdue re-balancer).
//
// Proposes moving overdue, non-optional, uncompleted parent tasks into the next
// 14 days strictly within each task's own roadmap and strictly under the global
// daily ceiling (stats.dailyBudget(), default 180m) across ALL roadmaps.
//
// Only writes `move:` rows (never edits authored dates / origDate), so on-time
// history stays 100% honest. Applying returns a snapshot for one-click Undo.

import { getRoadmaps } from "./registry.js";
import * as store from "./store.js";
import { dailyBudget, dayDate, currentDay, taskComplete } from "./stats.js";
import { plainText } from "./atlas.js";
import { openModal, toast } from "./ui.js";
import { el, addDays, fmtDateHuman, fmtMins, todayStr } from "./util.js";

const moveKey = m => `${m.slug}:${m.taskId}`;

/** Pure greedy overdue re-balancer.
 *  - Gathers overdue, non-optional, incomplete parent tasks in authored order.
 *  - Computes cross-roadmap required load across ALL roadmaps on [today, today+windowDays-1].
 *  - Places each overdue task on the earliest same-roadmap day card keeping total
 *    cross-roadmap load <= `cap` AND preserving per-roadmap prerequisite order. */
export function planRebalance({
  roadmaps = getRoadmaps(),
  allRoadmaps = getRoadmaps(),
  today = todayStr(),
  windowDays = 14,
  cap = dailyBudget(),
} = {}) {
  const dates = [];
  for (let i = 0; i < windowDays; i++) dates.push(addDays(today, i));
  const lastDate = dates[dates.length - 1] || today;
  const dateSet = new Set(dates);

  // 1. Baseline cross-roadmap required minutes on every candidate date (ALL roadmaps)
  const beforeLoad = new Map(dates.map(d => [d, 0]));
  for (const rm of allRoadmaps) {
    for (const day of rm.days) {
      for (const task of day.tasks) {
        if (task.optional) continue;
        const curId = currentDay(rm, rm.slug, task);
        const curDay = rm.daysById.get(curId) || day;
        const curDate = dayDate(rm, rm.slug, curDay);
        if (!dateSet.has(curDate)) continue;
        beforeLoad.set(curDate, (beforeLoad.get(curDate) || 0) + (task.est || 0));
      }
    }
  }

  const afterLoad = new Map(beforeLoad);
  const overdue = [];
  const placed = [];
  const overflow = [];

  // 2. Per roadmap, collect overdue tasks in authored order and place monotonically
  for (const rm of roadmaps) {
    const rmTitle = plainText(rm.title || rm.slug);
    const rmOverdue = [];
    for (const day of rm.days) {
      for (const task of day.tasks) {
        if (task.optional) continue;
        if (taskComplete(rm.slug, task)) continue;
        const curId = currentDay(rm, rm.slug, task);
        const curDay = rm.daysById.get(curId) || day;
        const curDate = dayDate(rm, rm.slug, curDay);
        if (curDate >= today) continue;
        rmOverdue.push({
          slug: rm.slug,
          rmTitle,
          rmIcon: rm.icon || "🗺️",
          rmAccent: rm.accent || null,
          taskId: task.id,
          label: plainText(task.lead || task.label || task.id),
          est: task.est || 0,
          fromDayId: curId,
          fromDate: curDate,
          originDayId: task.day,
          prevMove: store.getMove(rm.slug, task.id) || null,
        });
      }
    }
    if (!rmOverdue.length) continue;
    overdue.push(...rmOverdue);

    // Candidate destination cards in this same roadmap, sorted by effective date
    const candidates = rm.days
      .filter(d => !d.off)
      .map(d => ({ day: d, date: dayDate(rm, rm.slug, d) }))
      .filter(x => x.date >= today && x.date <= lastDate)
      .sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

    let minDate = today;
    for (const item of rmOverdue) {
      const eligible = candidates.filter(c => c.date >= minDate);
      const hit = eligible.find(c => (afterLoad.get(c.date) || 0) + item.est <= cap);
      if (hit) {
        afterLoad.set(hit.date, (afterLoad.get(hit.date) || 0) + item.est);
        minDate = hit.date; // preserve authored prerequisite order inside this roadmap
        placed.push({ ...item, toDayId: hit.day.id, toDate: hit.date });
      } else {
        overflow.push({
          ...item,
          reason: !eligible.length
            ? `No day card in next ${windowDays}d`
            : `Exceeds ${fmtMins(cap)} daily ceiling`,
        });
      }
    }
  }

  return { today, windowDays, cap, dates, beforeLoad, afterLoad, overdue, placed, overflow };
}

/** Recompute per-date load map given a subset of accepted move keys (`slug:taskId`). */
export function computePreviewLoads(plan, acceptedKeys) {
  const after = new Map(plan.beforeLoad);
  for (const m of plan.placed) {
    if (!acceptedKeys.has(moveKey(m))) continue;
    after.set(m.toDate, (after.get(m.toDate) || 0) + (m.est || 0));
  }
  return after;
}

/** Apply accepted moves as a batch via store.setMove(); returns Undo snapshot. */
export function applyRebalanceMoves(moves) {
  const snapshot = [];
  for (const m of moves) {
    snapshot.push({ slug: m.slug, taskId: m.taskId, prevMove: m.prevMove ?? null });
    const nextVal = m.toDayId === m.originDayId ? null : m.toDayId;
    store.setMove(m.slug, m.taskId, nextVal);
  }
  return snapshot;
}

/** Restore a snapshot returned by applyRebalanceMoves(). */
export function restoreRebalanceMoves(snapshot) {
  for (const u of (snapshot || [])) {
    store.setMove(u.slug, u.taskId, u.prevMove || null);
  }
}

/** Open the Catch-up Planner preview modal. */
export function openCatchupModal({ roadmaps = getRoadmaps(), onApplied = null } = {}) {
  const plan = planRebalance({ roadmaps });
  const accepted = new Set(plan.placed.map(moveKey));
  const body = el("div.reb-modal");

  if (!plan.overdue.length) {
    body.append(el("div.reb-empty", { text: "No overdue tasks — you're all caught up!" }));
    openModal({
      title: "Catch-up planner",
      subtitle: `Next ${plan.windowDays} days · ${fmtMins(plan.cap)}/day ceiling`,
      icon: "🧭",
      body,
      actions: [{ label: "Close", variant: "primary" }],
    });
    return;
  }

  const summary = el("div.reb-summary");
  const barsWrap = el("div.reb-bars");
  const listWrap = el("div.reb-list");
  const applyBtnRef = { el: null };

  const syncHeader = () => {
    const nAcc = accepted.size;
    const unplaced = plan.overdue.length - nAcc;
    summary.innerHTML = "";
    summary.append(
      el("span.reb-pill", { text: `${plan.overdue.length} overdue` }),
      el("span.reb-pill.ok", { text: `${nAcc} placed` }),
      el("span.reb-pill" + (unplaced > 0 ? ".warn" : ""), { text: `${unplaced} unplaceable` }),
    );
    if (applyBtnRef.el) {
      applyBtnRef.el.textContent = nAcc ? `Apply ${nAcc} move${nAcc === 1 ? "" : "s"}` : "Apply moves";
      applyBtnRef.el.disabled = nAcc === 0;
    }
  };

  const paintBars = () => {
    const after = computePreviewLoads(plan, accepted);
    barsWrap.innerHTML = "";
    barsWrap.append(el("div.reb-sec-h", { text: `Daily load preview (${fmtMins(plan.cap)} ceiling)` }));
    for (const date of plan.dates) {
      const bef = plan.beforeLoad.get(date) || 0;
      const aft = after.get(date) || 0;
      const add = Math.max(0, aft - bef);
      if (bef === 0 && aft === 0) continue;
      const maxScale = Math.max(plan.cap, aft);
      const capPct = Math.round((plan.cap / maxScale) * 100);
      const befPct = Math.min(100, Math.round((bef / maxScale) * 100));
      const addPct = Math.min(100 - befPct, Math.round((add / maxScale) * 100));

      const row = el("div.reb-bar-row");
      row.append(el("span.reb-date", { text: fmtDateHuman(date) }));
      const track = el("div.reb-track", {
        title: `${fmtDateHuman(date)}: ${fmtMins(bef)} before → ${fmtMins(aft)} after (cap ${fmtMins(plan.cap)})`,
      });
      if (befPct > 0) track.append(el("i.reb-bef" + (addPct === 0 ? ".solo" : ""), { style: `width:${befPct}%` }));
      if (addPct > 0) track.append(el("i.reb-add" + (befPct === 0 ? ".solo" : ""), { style: `left:${befPct}%;width:${addPct}%` }));
      track.append(el("span.reb-cap", { style: `left:${capPct}%`, "aria-hidden": "true" }));
      row.append(track);
      row.append(el("span.reb-val" + (aft > plan.cap ? ".over" : ""), {
        text: add > 0 ? `${fmtMins(bef)} → ${fmtMins(aft)}` : fmtMins(bef),
      }));
      barsWrap.append(row);
    }
    if (!barsWrap.querySelector(".reb-bar-row")) {
      barsWrap.append(el("div.reb-empty-sm", { text: "No scheduled load in the next 14 days." }));
    }
  };

  // Suggested moves with per-task checkboxes
  if (plan.placed.length) {
    listWrap.append(el("div.reb-sec-h", { text: "Suggested moves" }));
    for (const m of plan.placed) {
      const k = moveKey(m);
      const cb = el("input", { type: "checkbox", checked: true });
      cb.addEventListener("change", () => {
        if (cb.checked) accepted.add(k); else accepted.delete(k);
        syncHeader();
        paintBars();
      });
      const row = el("label.reb-task");
      row.append(cb);
      const txt = el("span.reb-t-txt");
      txt.append(el("span.reb-t-lbl", { text: `${m.rmIcon} ${m.label}` }));
      txt.append(el("span.reb-t-meta", {
        text: `${m.rmTitle} · ${fmtDateHuman(m.fromDate)} → ${fmtDateHuman(m.toDate)}`,
      }));
      row.append(txt);
      row.append(el("span.reb-t-est", { text: fmtMins(m.est) }));
      listWrap.append(row);
    }
  }

  // Overflow tasks (cannot fit inside window / ceiling)
  if (plan.overflow.length) {
    const ov = el("div.reb-overflow");
    ov.append(el("div.reb-sec-h.warn", { text: `Unplaceable (${plan.overflow.length})` }));
    for (const m of plan.overflow) {
      const row = el("div.reb-ov-row");
      row.append(
        el("span.reb-t-lbl", { text: `${m.rmIcon} ${m.label}` }),
        el("span.reb-t-meta", { text: `${fmtMins(m.est)} · ${m.reason}` }),
      );
      ov.append(row);
    }
    listWrap.append(ov);
  }

  body.append(summary, barsWrap, listWrap);
  syncHeader();
  paintBars();

  const ctrl = openModal({
    title: "Catch-up planner",
    subtitle: "Moves only write move rows — original due dates stay untouched.",
    icon: "🧭",
    wide: true,
    body,
    actions: [
      { label: "Cancel", variant: "ghost" },
      {
        label: `Apply ${accepted.size} move${accepted.size === 1 ? "" : "s"}`,
        id: "reb-apply-btn",
        variant: "primary",
        onClick: () => {
          const toApply = plan.placed.filter(m => accepted.has(moveKey(m)));
          if (!toApply.length) return false;
          const snapshot = applyRebalanceMoves(toApply);
          toast(`Rescheduled ${toApply.length} overdue task${toApply.length === 1 ? "" : "s"}`, {
            type: "ok",
            duration: 5200,
            undo: {
              label: "Undo",
              action: () => {
                restoreRebalanceMoves(snapshot);
                if (onApplied) onApplied();
              },
            },
          });
          if (onApplied) onApplied();
        },
      },
    ],
  });
  applyBtnRef.el = ctrl.modal.querySelector("#reb-apply-btn");
  syncHeader();
}
