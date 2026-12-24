// recall.js — SM-2 spaced-repetition scheduler for task recall cards (`t.cards`).
//
// State lives in journey_state under `sr:<taskOrLeafId>:<cardIndex>` (kind: "meta")
// with compact JSON {"e":2.5,"i":1,"r":0,"due":"2026-12-25"} — ease factor (>= 1.3),
// interval in days, consecutive successful reps, and next due YYYY-MM-DD.
// No SQLite schema migration is required.

import * as store from "./store.js";
import { taskComplete } from "./stats.js";
import { addDays } from "./util.js";

const MIN_EASE = 1.3;
const DEFAULT_EASE = 2.5;
const round2 = n => Math.round(n * 100) / 100;

/** Canonical SQLite item_id for a recall card's SM-2 state. */
export const srKey = (ownerId, cardIndex) => `sr:${ownerId}:${cardIndex}`;

/** Read and validate stored SM-2 state, or null when never graded / corrupt. */
export function getCardState(slug, ownerId, cardIndex) {
  const cell = store.getCell(slug, srKey(ownerId, cardIndex));
  if (!cell || !cell.value) return null;
  try {
    const raw = JSON.parse(cell.value);
    if (!raw || typeof raw !== "object") return null;
    if (typeof raw.due !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.due)) return null;
    const e = Number.isFinite(raw.e) ? Math.max(MIN_EASE, round2(raw.e)) : DEFAULT_EASE;
    const i = Number.isFinite(raw.i) && raw.i >= 0 ? Math.round(raw.i) : 0;
    const r = Number.isFinite(raw.r) && raw.r >= 0 ? Math.round(raw.r) : 0;
    return { e, i, r, due: raw.due };
  } catch {
    return null;
  }
}

/** Persist (or clear when `state` is null) a card's SM-2 state in the store. */
export function saveCardState(slug, ownerId, cardIndex, state) {
  const key = srKey(ownerId, cardIndex);
  if (!state) { store.setCell(slug, key, "meta", null); return; }
  store.setCell(slug, key, "meta", JSON.stringify({
    e: Math.max(MIN_EASE, round2(state.e)),
    i: Math.max(0, Math.round(state.i)),
    r: Math.max(0, Math.round(state.r)),
    due: state.due,
  }));
}

/** Human-friendly interval preview label ("1d", "4d", "2mo"). */
export function fmtInterval(days) {
  if (!Number.isFinite(days) || days <= 1) return "1d";
  if (days >= 30) {
    const mo = Math.round(days / 30);
    return mo >= 12 ? `${Math.round(days / 365 * 10) / 10}y` : `${mo}mo`;
  }
  return `${Math.round(days)}d`;
}

/** Pure SM-2 step for ratings "again" | "hard" | "good".
 *  Returns { e, i, r, due } with ease clamped >= 1.3. */
export function gradeCard(prev, rating, today) {
  const baseE = prev && Number.isFinite(prev.e) ? Math.max(MIN_EASE, prev.e) : DEFAULT_EASE;
  const baseI = prev && Number.isFinite(prev.i) && prev.i >= 0 ? Math.round(prev.i) : 0;
  const baseR = prev && Number.isFinite(prev.r) && prev.r >= 0 ? Math.round(prev.r) : 0;

  let e = baseE, i = 1, r = 0;

  if (rating === "again") {
    e = Math.max(MIN_EASE, round2(baseE - 0.2));
    i = 1;
    r = 0;
  } else if (rating === "hard") {
    e = Math.max(MIN_EASE, round2(baseE - 0.15));
    r = baseR + 1;
    if (baseR === 0) i = 2;
    else if (baseR === 1) i = 3;
    else i = Math.max(baseI + 1, Math.round(baseI * 1.2));
  } else {
    // "good" (default)
    e = Math.max(MIN_EASE, round2(baseE + 0.05));
    r = baseR + 1;
    if (baseR === 0) i = 4;
    else if (baseR === 1) i = 6;
    else i = Math.max(baseI + 1, Math.round(baseI * e));
  }

  return { e, i, r, due: addDays(today, i) };
}

/** Collect every unlocked recall card across `roadmaps` with its SM-2 state. */
export function unlockedRecallCards(roadmaps) {
  const pool = [];
  for (const rm of roadmaps) {
    for (const d of rm.days) {
      for (const t of d.tasks) {
        if (t.cards && t.cards.length && (t.subs ? taskComplete(rm.slug, t) : store.isDone(rm.slug, t.id))) {
          t.cards.forEach((card, cardIndex) => {
            pool.push({ rm, day: d, ownerId: t.id, cardIndex, card, state: getCardState(rm.slug, t.id, cardIndex) });
          });
        }
        if (t.subs) {
          for (const s of t.subs) {
            if (s.cards && s.cards.length && store.isDone(rm.slug, s.id)) {
              s.cards.forEach((card, cardIndex) => {
                pool.push({ rm, day: d, ownerId: s.id, cardIndex, card, state: getCardState(rm.slug, s.id, cardIndex) });
              });
            }
          }
        }
      }
    }
  }
  return pool;
}

/** Build the prioritized review queue:
 *  1) overdue (oldest due first)
 *  2) due today (lowest ease first)
 *  3) never-graded new cards (date-rotated so fresh cards stay varied daily)
 *  4) future cards (only when `includeFuture: true`, earliest due first) */
export function dueRecallQueue(roadmaps, today, limit = 4, { includeFuture = false } = {}) {
  const pool = unlockedRecallCards(roadmaps);
  const overdue = [], dueToday = [], fresh = [], future = [];

  for (const item of pool) {
    if (!item.state) fresh.push(item);
    else if (item.state.due < today) overdue.push(item);
    else if (item.state.due === today) dueToday.push(item);
    else future.push(item);
  }

  overdue.sort((a, b) => a.state.due < b.state.due ? -1 : a.state.due > b.state.due ? 1 : 0);
  dueToday.sort((a, b) => a.state.e - b.state.e);
  future.sort((a, b) => a.state.due < b.state.due ? -1 : a.state.due > b.state.due ? 1 : 0);

  // Rotate never-graded cards deterministically by date for daily variety
  if (fresh.length > 1) {
    let h = 0;
    for (let i = 0; i < today.length; i++) h = (h * 31 + today.charCodeAt(i)) >>> 0;
    const off = h % fresh.length;
    fresh.push(...fresh.splice(0, off));
  }

  const ordered = includeFuture
    ? [...overdue, ...dueToday, ...fresh, ...future]
    : [...overdue, ...dueToday, ...fresh];

  return limit > 0 ? ordered.slice(0, limit) : ordered;
}

/** Summary counts for the recall header ("N due for recall", next scheduled review). */
export function recallSummary(roadmaps, today) {
  const pool = unlockedRecallCards(roadmaps);
  let overdue = 0, dueToday = 0, fresh = 0;
  let nextDue = null;
  for (const item of pool) {
    if (!item.state) fresh++;
    else if (item.state.due < today) overdue++;
    else if (item.state.due === today) dueToday++;
    else if (!nextDue || item.state.due < nextDue) nextDue = item.state.due;
  }
  return { total: pool.length, overdue, dueToday, fresh, due: overdue + dueToday + fresh, nextDue };
}
