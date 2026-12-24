// pause.js — non-destructive Grace-Window / Sick-Day Mode (Design B).
//
// Stores pause spans in SQLite under the synthetic valid slug "pauses" (mirroring
// bookmarks.js) so no authored roadmap JS files are ever touched and no schema
// migration is needed. Key: "pause:<id>", kind: "pause", value: JSON
// {"from":"YYYY-MM-DD","days":7,"reason":"sick"}.
//
// Effective dates shift forward monotonically through merged disjoint pause spans:
//   for each merged span p in ascending `from` order:
//     if (p.from <= cur) cur = addDays(cur, p.days)
// This keeps overlapping pauses from double-counting and guarantees no shifted card
// ever lands inside a pause window.
//
// NOTE: stats.js imports from this module — do NOT import stats.js here (no cycle).

import * as store from "./store.js";
import { getRoadmaps } from "./registry.js";
import { openModal, toast } from "./ui.js";
import { el, addDays, daysBetween, todayStr, fmtDateHuman, parseDate, fmtDate, clamp } from "./util.js";

export const PAUSE_SLUG = "pauses";
export const PAUSE_PREFIX = "pause:";
export const MAX_PAUSE_DAYS = 30;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const EMPTY = Object.freeze([]);

let _cache = null;
store.onChange(slug => {
  if (slug === null || slug === PAUSE_SLUG) _cache = null;
});

/** True when `s` is a valid real calendar date formatted YYYY-MM-DD. */
export function isValidPauseDate(s) {
  if (typeof s !== "string" || !DATE_RE.test(s)) return false;
  return fmtDate(parseDate(s)) === s;
}

function makeId() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

/** Validate and normalize one stored pause record. */
export function normalizePause(raw, key = "") {
  if (!raw || typeof raw !== "object") return null;
  const from = raw.from;
  if (!isValidPauseDate(from)) return null;
  const daysNum = Number(raw.days);
  if (!Number.isFinite(daysNum) || daysNum < 1) return null;
  const days = clamp(Math.round(daysNum), 1, MAX_PAUSE_DAYS);
  const reason = typeof raw.reason === "string" ? raw.reason.trim().slice(0, 120) : "";
  const fullKey = key && key.startsWith(PAUSE_PREFIX) ? key : (key ? PAUSE_PREFIX + key : "");
  const id = fullKey ? fullKey.slice(PAUSE_PREFIX.length) : (raw.id || "");
  return { id, key: fullKey, from, days, end: addDays(from, days), reason };
}

/** All valid raw pauses currently stored in state, sorted ascending by `from`.
 *  Cached until the "pauses" bucket changes (or state resets/hydrates). */
export function activePauses() {
  if (_cache !== null) return _cache;
  const bucket = store.rawState()[PAUSE_SLUG];
  if (!bucket) { _cache = EMPTY; return _cache; }
  const out = [];
  for (const [key, cell] of Object.entries(bucket)) {
    if (!key.startsWith(PAUSE_PREFIX) || !cell || typeof cell.value !== "string") continue;
    try {
      const p = normalizePause(JSON.parse(cell.value), key);
      if (p) out.push(p);
    } catch {}
  }
  out.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
  _cache = out.length ? out : EMPTY;
  return _cache;
}

/** Merge overlapping or adjacent pause spans into disjoint ascending spans.
 *  Each span covers [from, end) (end = addDays(from, days), exclusive). */
export function mergeOverlappingPauses(pauses) {
  if (!pauses || !pauses.length) return [];
  const valid = pauses
    .map(p => (p && isValidPauseDate(p.from) && Number.isFinite(Number(p.days)) && Number(p.days) >= 1)
      ? { from: p.from, days: Math.round(Number(p.days)), reason: typeof p.reason === "string" ? p.reason.trim() : "" }
      : null)
    .filter(Boolean)
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  if (!valid.length) return [];

  const merged = [];
  for (const p of valid) {
    const end = addDays(p.from, p.days);
    const prev = merged[merged.length - 1];
    if (prev && p.from <= prev.end) {
      if (end > prev.end) {
        prev.end = end;
        prev.days = daysBetween(prev.from, prev.end);
      }
      if (p.reason && !prev.reasons.includes(p.reason)) prev.reasons.push(p.reason);
    } else {
      merged.push({ from: p.from, days: p.days, end, reasons: p.reason ? [p.reason] : [] });
    }
  }
  return merged;
}

/** Total distinct calendar days covered across all pauses (after merging overlaps). */
export function totalPausedDays(pauses = activePauses()) {
  let sum = 0;
  for (const p of mergeOverlappingPauses(pauses)) sum += p.days;
  return sum;
}

/** Shift an authored YYYY-MM-DD date forward through merged disjoint pause spans.
 *  Strictly monotonic, idempotent on overlapping spans, and guarantees no shifted
 *  date lands inside any pause window [p.from, p.end). */
export function shiftByPauses(dateStr, pauses = activePauses()) {
  if (!dateStr || !pauses || !pauses.length) return dateStr;
  const merged = mergeOverlappingPauses(pauses);
  let cur = dateStr;
  for (const p of merged) {
    if (p.from <= cur) cur = addDays(cur, p.days);
  }
  return cur;
}

/** A card's base date after active pauses (before any per-card `daydate:` override). */
export function baseDayDate(day, pauses = activePauses()) {
  if (!day || !day.date) return day ? day.date : null;
  return shiftByPauses(day.date, pauses);
}

/** The merged pause span active on `today` (covering [from, end)), or null. */
export function currentPause(today = todayStr(), pauses = activePauses()) {
  for (const p of mergeOverlappingPauses(pauses)) {
    if (p.from <= today && today < p.end) return p;
  }
  return null;
}

/** Add a new pause span. Returns the stored normalized pause, or null on invalid input. */
export function addPause({ from, days, reason = "" }) {
  if (!isValidPauseDate(from)) return null;
  const d = Number(days);
  if (!Number.isFinite(d) || d < 1) return null;
  const clamped = clamp(Math.round(d), 1, MAX_PAUSE_DAYS);
  const cleanReason = typeof reason === "string" ? reason.trim().slice(0, 120) : "";
  const id = makeId();
  const key = PAUSE_PREFIX + id;
  const payload = { from, days: clamped };
  if (cleanReason) payload.reason = cleanReason;
  store.setCell(PAUSE_SLUG, key, "pause", JSON.stringify(payload));
  return { id, key, from, days: clamped, end: addDays(from, clamped), reason: cleanReason };
}

/** Delete a pause span by id or full "pause:<id>" key. Returns true if it existed. */
export function removePause(idOrKey) {
  const key = String(idOrKey || "").startsWith(PAUSE_PREFIX) ? String(idOrKey) : PAUSE_PREFIX + String(idOrKey || "");
  if (!store.getCell(PAUSE_SLUG, key)) return false;
  store.setCell(PAUSE_SLUG, key, "pause", null);
  return true;
}

/** Shorten (or remove) one pause span so that `today` resumes the schedule.
 *  - If `today <= from`: removes the pause completely.
 *  - If `from < today < end`: shortens `days` to `daysBetween(from, today)`.
 *  - If `today >= end`: pause is already finished → no-op, returns null. */
export function unpauseEarly(idOrKey, today = todayStr()) {
  const key = String(idOrKey || "").startsWith(PAUSE_PREFIX) ? String(idOrKey) : PAUSE_PREFIX + String(idOrKey || "");
  const cell = store.getCell(PAUSE_SLUG, key);
  if (!cell || typeof cell.value !== "string") return null;
  let parsed;
  try { parsed = normalizePause(JSON.parse(cell.value), key); } catch { return null; }
  if (!parsed) return null;
  if (today >= parsed.end) return null;
  if (today <= parsed.from) {
    store.setCell(PAUSE_SLUG, key, "pause", null);
    return { action: "removed", before: parsed, after: null };
  }
  const nextDays = daysBetween(parsed.from, today);
  const payload = { from: parsed.from, days: nextDays };
  if (parsed.reason) payload.reason = parsed.reason;
  store.setCell(PAUSE_SLUG, key, "pause", JSON.stringify(payload));
  return {
    action: "shortened",
    before: parsed,
    after: { ...parsed, days: nextDays, end: addDays(parsed.from, nextDays) },
  };
}

/** End every raw pause currently covering `today` so today's cards resume immediately.
 *  Returns the list of applied changes (usable for Undo). */
export function resumeNow(today = todayStr()) {
  const raw = activePauses().slice();
  const changes = [];
  for (const p of raw) {
    if (p.from <= today && today < p.end) {
      const res = unpauseEarly(p.key, today);
      if (res) changes.push(res);
    }
  }
  return changes;
}

/** Restore changes returned by resumeNow() (for Undo toast). */
export function restorePauseChanges(changes) {
  for (const ch of (changes || [])) {
    if (!ch || !ch.before) continue;
    const p = ch.before;
    const payload = { from: p.from, days: p.days };
    if (p.reason) payload.reason = p.reason;
    store.setCell(PAUSE_SLUG, p.key, "pause", JSON.stringify(payload));
  }
}

/* ------------------------------------------------------------------ *
 *  End-date preview helper (no stats.js import)
 * ------------------------------------------------------------------ */
function roadmapEndWithPauses(rm, pauses) {
  let end = null;
  for (const d of (rm.days || [])) {
    if (!d.date) continue;
    const base = shiftByPauses(d.date, pauses);
    const raw = store.getDayDate(rm.slug, d.id);
    const ceil = d.nextDate ? shiftByPauses(d.nextDate, pauses) : null;
    const eff = (raw && ceil && raw > base && raw < ceil) ? raw : base;
    if (eff && (!end || eff > end)) end = eff;
  }
  return end;
}

/** Preview how adding `extraPause` (optional) shifts each roadmap's end date. */
export function previewEndDates(extraPause = null, roadmaps = getRoadmaps()) {
  const current = activePauses();
  const next = extraPause && isValidPauseDate(extraPause.from) && Number(extraPause.days) >= 1
    ? [...current, { from: extraPause.from, days: clamp(Math.round(Number(extraPause.days)), 1, MAX_PAUSE_DAYS), reason: "" }]
    : current;
  return roadmaps.map(rm => {
    const beforeEnd = roadmapEndWithPauses(rm, current);
    const afterEnd = roadmapEndWithPauses(rm, next);
    const deltaDays = beforeEnd && afterEnd ? daysBetween(beforeEnd, afterEnd) : 0;
    return { slug: rm.slug, title: rm.title, icon: rm.icon || "🗺️", beforeEnd, afterEnd, deltaDays };
  });
}

/* ------------------------------------------------------------------ *
 *  UI: active pause banner + Pause / Manage pauses modal
 * ------------------------------------------------------------------ */
function fmtWithYear(dateStr) {
  return dateStr ? `${fmtDateHuman(dateStr)} ${dateStr.slice(0, 4)}` : "—";
}

/** Active-pause banner shown at top of #/today and roadmap heroes while paused today.
 *  Returns null when no pause covers `today`. */
export function pauseBanner(today = todayStr(), { onChange } = {}) {
  const cur = currentPause(today);
  if (!cur) return null;
  const daysLeft = daysBetween(today, cur.end);
  const reason = cur.reasons.length ? ` — ${cur.reasons.join(" · ")}` : "";

  const banner = el("div.pause-banner", { role: "status" });
  banner.append(el("span.pb-ico", { text: "⏸️" }));
  const text = el("div.pb-text");
  text.append(el("b", { text: `Journey paused${reason}` }));
  text.append(el("span.pb-sub", {
    text: `Resumes ${fmtWithYear(cur.end)} · ${daysLeft} day${daysLeft === 1 ? "" : "s"} remaining. Streaks and on-time stats are preserved.`,
  }));
  banner.append(text);

  const actions = el("div.pb-actions");
  const resumeBtn = el("button.btn.sm.primary", { type: "button", text: "Resume now" });
  resumeBtn.onclick = () => {
    const changes = resumeNow(today);
    if (changes.length) {
      toast("Journey resumed", {
        type: "ok",
        undo: {
          label: "Undo",
          action: () => { restorePauseChanges(changes); onChange && onChange(); },
        },
      });
    }
    onChange && onChange();
  };
  const manageBtn = el("button.btn.sm.ghost", { type: "button", text: "Manage pauses" });
  manageBtn.onclick = () => openPauseModal({ onChange, today });
  actions.append(resumeBtn, manageBtn);
  banner.append(actions);
  return banner;
}

/** Custom modal to pause the journey for N days (with live end-date preview) and
 *  manage existing pauses (resume early / delete). */
export function openPauseModal({ onChange, today = todayStr() } = {}) {
  const body = el("div.pause-modal");

  // Intro
  body.append(el("p.pause-intro", {
    text: "Freeze all roadmaps for a vacation, illness, or busy week without editing any roadmap file. Dates shift smoothly forward, preserving your streaks and on-time fairness.",
  }));

  // Form
  const form = el("div.pause-form");
  const row = el("div.pause-fields");

  const startWrap = el("label.pause-field");
  startWrap.append(el("span", { text: "Start date" }));
  const startInput = el("input.pause-input", { type: "date", value: today, "aria-label": "Pause start date" });
  startWrap.append(startInput);

  const daysWrap = el("label.pause-field");
  daysWrap.append(el("span", { text: `Duration (1–${MAX_PAUSE_DAYS} days)` }));
  const daysInput = el("input.pause-input", {
    type: "number", min: "1", max: String(MAX_PAUSE_DAYS), step: "1", value: "7", "aria-label": "Pause duration in days",
  });
  daysWrap.append(daysInput);

  row.append(startWrap, daysWrap);
  form.append(row);

  const presets = el("div.pause-presets", { role: "group", "aria-label": "Quick duration presets" });
  for (const n of [1, 3, 7, 14]) {
    const chip = el("button.pause-preset", { type: "button", text: `${n}d` });
    chip.onclick = () => { daysInput.value = String(n); drawPreview(); };
    presets.append(chip);
  }
  form.append(presets);

  const reasonWrap = el("label.pause-field");
  reasonWrap.append(el("span", { text: "Reason (optional)" }));
  const reasonInput = el("input.pause-input", {
    type: "text", maxlength: "120", placeholder: "e.g. Sick day, vacation, busy sprint",
    "aria-label": "Pause reason",
  });
  reasonWrap.append(reasonInput);
  form.append(reasonWrap);

  const previewBox = el("div.pause-preview");
  form.append(previewBox);

  const addBtn = el("button.btn.primary.pause-add-btn", { type: "button", text: "Add pause" });
  form.append(addBtn);

  body.append(form);

  // Existing pauses list
  const listWrap = el("div.pause-list-wrap");
  body.append(listWrap);

  const drawPreview = () => {
    const from = startInput.value;
    const rawDays = Number(daysInput.value);
    const valid = isValidPauseDate(from) && Number.isFinite(rawDays) && rawDays >= 1;
    const days = valid ? clamp(Math.round(rawDays), 1, MAX_PAUSE_DAYS) : 0;
    addBtn.disabled = !valid;

    previewBox.innerHTML = "";
    const head = el("div.pause-sec-head", { text: "Projected roadmap end dates" });
    previewBox.append(head);
    if (!valid) {
      previewBox.append(el("div.pause-empty-sm", { text: "Choose a valid start date and duration." }));
      return;
    }
    const items = previewEndDates({ from, days });
    const resumeDate = addDays(from, days);
    previewBox.append(el("div.pause-resume-note", {
      text: `Paused ${fmtWithYear(from)} – ${fmtWithYear(addDays(from, days - 1))} · resumes ${fmtWithYear(resumeDate)}`,
    }));
    const tbl = el("div.pause-prev-list");
    for (const it of items) {
      const r = el("div.pause-prev-row");
      r.append(el("span.pause-prev-rm", { text: `${it.icon} ${it.title}` }));
      const dates = el("span.pause-prev-dates");
      dates.append(el("span.pause-prev-old", { text: fmtWithYear(it.beforeEnd) }));
      dates.append(el("span.pause-prev-arrow", { text: " → " }));
      dates.append(el("span.pause-prev-new", { text: fmtWithYear(it.afterEnd) }));
      if (it.deltaDays > 0) dates.append(el("span.pause-prev-delta", { text: `+${it.deltaDays}d` }));
      r.append(dates);
      tbl.append(r);
    }
    previewBox.append(tbl);
  };

  const drawList = () => {
    listWrap.innerHTML = "";
    const all = activePauses();
    const head = el("div.pause-sec-head", {
      text: all.length ? `Saved pauses (${all.length} · ${totalPausedDays(all)} day${totalPausedDays(all) === 1 ? "" : "s"} total)` : "Saved pauses",
    });
    listWrap.append(head);
    if (!all.length) {
      listWrap.append(el("div.pause-empty-sm", { text: "No pauses recorded — your schedule is running on its original dates." }));
      return;
    }
    const list = el("div.pause-list");
    for (const p of [...all].reverse()) {
      const isNow = p.from <= today && today < p.end;
      const isPast = today >= p.end;
      const rowEl = el("div.pause-row" + (isNow ? ".active" : isPast ? ".past" : ".upcoming"));
      const info = el("div.pause-row-info");
      const title = el("div.pause-row-title");
      title.append(el("span", { text: `${fmtWithYear(p.from)} → resumes ${fmtWithYear(p.end)}` }));
      title.append(el("span.pause-badge", { text: `${p.days}d` }));
      if (isNow) title.append(el("span.pause-badge.now", { text: "active" }));
      else if (isPast) title.append(el("span.pause-badge.past", { text: "ended" }));
      else title.append(el("span.pause-badge.up", { text: "scheduled" }));
      info.append(title);
      if (p.reason) info.append(el("div.pause-row-reason", { text: p.reason }));
      rowEl.append(info);

      const btns = el("div.pause-row-btns");
      if (isNow) {
        const resB = el("button.btn.sm.primary", { type: "button", text: "Resume early" });
        resB.onclick = () => {
          const res = unpauseEarly(p.key, today);
          if (res) {
            toast("Pause ended early", {
              type: "ok",
              undo: { label: "Undo", action: () => { restorePauseChanges([res]); drawList(); drawPreview(); onChange && onChange(); } },
            });
            drawList(); drawPreview(); onChange && onChange();
          }
        };
        btns.append(resB);
      }
      const delB = el("button.btn.sm.danger", { type: "button", text: "Delete" });
      delB.onclick = () => {
        const snap = { ...p };
        removePause(p.key);
        toast("Pause removed", {
          type: "ok",
          undo: {
            label: "Undo",
            action: () => {
              const payload = { from: snap.from, days: snap.days };
              if (snap.reason) payload.reason = snap.reason;
              store.setCell(PAUSE_SLUG, snap.key, "pause", JSON.stringify(payload));
              drawList(); drawPreview(); onChange && onChange();
            },
          },
        });
        drawList(); drawPreview(); onChange && onChange();
      };
      btns.append(delB);
      rowEl.append(btns);
      list.append(rowEl);
    }
    listWrap.append(list);
  };

  startInput.addEventListener("input", drawPreview);
  daysInput.addEventListener("input", drawPreview);
  addBtn.onclick = () => {
    const added = addPause({ from: startInput.value, days: daysInput.value, reason: reasonInput.value });
    if (!added) return;
    reasonInput.value = "";
    toast(`Paused ${added.days} day${added.days === 1 ? "" : "s"} from ${fmtDateHuman(added.from)}`, {
      type: "ok",
      undo: { label: "Undo", action: () => { removePause(added.key); drawList(); drawPreview(); onChange && onChange(); } },
    });
    drawList(); drawPreview(); onChange && onChange();
  };

  drawPreview();
  drawList();

  return openModal({
    title: "Pause journey",
    subtitle: "Non-destructive grace window across all roadmaps",
    icon: "⏸️",
    body,
    wide: true,
    actions: [{ label: "Done", variant: "primary" }],
  });
}
