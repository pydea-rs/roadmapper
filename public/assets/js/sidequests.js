// sidequests.js — Personal Side Quests (manual reading passages, books, videos,
// exercises/projects, articles/papers, and custom tasks).
//
// Stored in SQLite under the synthetic valid slug "sidequests" (mirroring
// bookmarks.js and pause.js) so no authored roadmap JS files are touched, no DB
// schema migration is needed, and Side Quest stats stay 100% isolated from
// core roadmap progress and totals.
//
// No circular dependencies: imports only ./store.js, ./ui.js, ./util.js.

import * as store from "./store.js";
import { openModal, openContextMenu, toast } from "./ui.js";
import {
  el, ulid, todayStr, addDays, daysBetween, parseDate, fmtDate,
  fmtDateHuman, fmtMins, localStamp, stampDate, pct, clamp, relDay,
} from "./util.js";

export const SIDEQUEST_SLUG = "sidequests";

export const QUEST_TYPES = [
  { id: "book",    icon: "📖", label: "Book / Reading",     short: "Book" },
  { id: "video",   icon: "🎬", label: "Video",              short: "Video" },
  { id: "project", icon: "🛠️", label: "Exercise / Project", short: "Project" },
  { id: "article", icon: "📰", label: "Article / Paper",    short: "Article" },
  { id: "other",   icon: "✨", label: "Custom / Other",     short: "Other" },
];
const TYPE_MAP = new Map(QUEST_TYPES.map(t => [t.id, t]));
export const questTypeOf = id => TYPE_MAP.get(id) || TYPE_MAP.get("other");

export const BOOK_SCOPES = [
  { id: "passage", label: "Passage" },
  { id: "chapter", label: "Chapter" },
  { id: "pages",   label: "Specific Pages" },
  { id: "whole",   label: "Whole Book" },
];
const BOOK_SCOPE_MAP = new Map(BOOK_SCOPES.map(s => [s.id, s]));

const PRIORITIES = ["low", "normal", "high"];
const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };
const PRIORITY_LABEL = { high: "High", normal: "Normal", low: "Low" };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_EST_MINS = 10080;

const isHttp = u => /^https?:\/\/[^\s/]+/i.test(String(u || "").trim());
const isValidDate = s => typeof s === "string" && DATE_RE.test(s) && fmtDate(parseDate(s)) === s;
const cleanStr = (v, max = 300) => typeof v === "string" ? v.trim().slice(0, max) : "";
const cleanUrl = v => {
  const s = cleanStr(v, 1000);
  return s && isHttp(s) ? s : null;
};
const cleanEst = v => {
  if (v === "" || v === null || v === undefined) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? clamp(Math.round(n), 0, MAX_EST_MINS) : 0;
};
const cleanDate = v => (typeof v === "string" && isValidDate(v.trim())) ? v.trim() : null;
const cleanMeta = (type, rawMeta) => {
  const m = rawMeta && typeof rawMeta === "object" ? rawMeta : {};
  switch (type) {
    case "book": {
      const scope = BOOK_SCOPE_MAP.has(m.scope) ? m.scope : "passage";
      return {
        scope,
        bookTitle: cleanStr(m.bookTitle, 200),
        author: cleanStr(m.author, 160),
        pages: cleanStr(m.pages, 160),
      };
    }
    case "video":
      return {
        creator: cleanStr(m.creator, 160),
        series: cleanStr(m.series, 160),
        duration: cleanStr(m.duration, 60),
      };
    case "project":
      return {
        stack: cleanStr(m.stack, 160),
        goal: cleanStr(m.goal, 240),
      };
    case "article":
      return {
        source: cleanStr(m.source, 160),
        author: cleanStr(m.author, 160),
        section: cleanStr(m.section, 160),
      };
    default:
      return {
        category: cleanStr(m.category, 120),
        ref: cleanStr(m.ref, 200),
      };
  }
};

/* ------------------------------------------------------------------ *
 *  CRUD & Normalization
 * ------------------------------------------------------------------ */

/** Validate and normalize one stored side quest object. Returns null if invalid. */
export function normalizeQuest(raw, key = "") {
  if (!raw || typeof raw !== "object") return null;
  const id = cleanStr(key || raw.id, 128);
  const title = cleanStr(raw.title, 240);
  if (!id || !title) return null;
  const type = TYPE_MAP.has(raw.type) ? raw.type : "other";
  const priority = PRIORITIES.includes(raw.priority) ? raw.priority : "normal";
  const dueDate = cleanDate(raw.dueDate);
  const appearDate = cleanDate(raw.appearDate);
  const done = !!raw.done;
  const doneAt = done && typeof raw.doneAt === "string" && raw.doneAt.trim() ? raw.doneAt.trim() : null;
  const createdAt = typeof raw.createdAt === "string" && raw.createdAt.trim() ? raw.createdAt.trim() : localStamp();
  return {
    id,
    title,
    type,
    est: cleanEst(raw.est),
    dueDate,
    appearDate,
    priority,
    url: cleanUrl(raw.url),
    notes: cleanStr(raw.notes, 2000),
    meta: cleanMeta(type, raw.meta),
    createdAt,
    done,
    doneAt,
  };
}

/** Return all valid side quests currently stored in memory/DB. */
export function listSideQuests() {
  const bucket = store.rawState()[SIDEQUEST_SLUG];
  if (!bucket) return [];
  const out = [];
  for (const [id, cell] of Object.entries(bucket)) {
    if (!cell || typeof cell.value !== "string") continue;
    try {
      const q = normalizeQuest(JSON.parse(cell.value), id);
      if (q) out.push(q);
    } catch {}
  }
  return out;
}

/** Fetch one side quest by id, or null. */
export function getSideQuest(id) {
  if (!id) return null;
  const cell = store.getCell(SIDEQUEST_SLUG, id);
  if (!cell || typeof cell.value !== "string") return null;
  try {
    return normalizeQuest(JSON.parse(cell.value), id);
  } catch {
    return null;
  }
}

function writeQuest(rec) {
  store.setCell(SIDEQUEST_SLUG, rec.id, "sidequest", JSON.stringify(rec));
}

function validateQuestDates(appearDate, dueDate) {
  if (appearDate && dueDate && appearDate > dueDate) {
    return "Appearing date can't be after the deadline.";
  }
  return null;
}

/** Create a new side quest and persist it. Throws on invalid title or date order. */
export function createSideQuest(data = {}) {
  const title = cleanStr(data.title, 240);
  if (!title) throw new Error("Title is required.");
  const type = TYPE_MAP.has(data.type) ? data.type : "other";
  const dueDate = cleanDate(data.dueDate);
  const appearDate = cleanDate(data.appearDate);
  const dateErr = validateQuestDates(appearDate, dueDate);
  if (dateErr) throw new Error(dateErr);
  const rec = normalizeQuest({
    id: "sq_" + ulid(),
    title,
    type,
    est: data.est,
    dueDate,
    appearDate,
    priority: data.priority,
    url: data.url,
    notes: data.notes,
    meta: data.meta,
    createdAt: localStamp(),
    done: false,
    doneAt: null,
  });
  writeQuest(rec);
  return rec;
}

/** Update an existing side quest, preserving id, createdAt, done, and doneAt. */
export function updateSideQuest(id, patch = {}) {
  const prev = getSideQuest(id);
  if (!prev) return null;
  const type = patch.type !== undefined && TYPE_MAP.has(patch.type) ? patch.type : prev.type;
  const title = patch.title !== undefined ? cleanStr(patch.title, 240) : prev.title;
  if (!title) throw new Error("Title is required.");
  const dueDate = patch.dueDate !== undefined ? cleanDate(patch.dueDate) : prev.dueDate;
  const appearDate = patch.appearDate !== undefined ? cleanDate(patch.appearDate) : prev.appearDate;
  const dateErr = validateQuestDates(appearDate, dueDate);
  if (dateErr) throw new Error(dateErr);
  const rawMeta = patch.meta !== undefined ? patch.meta : prev.meta;
  const rec = normalizeQuest({
    ...prev,
    title,
    type,
    est: patch.est !== undefined ? patch.est : prev.est,
    dueDate,
    appearDate,
    priority: patch.priority !== undefined ? patch.priority : prev.priority,
    url: patch.url !== undefined ? patch.url : prev.url,
    notes: patch.notes !== undefined ? patch.notes : prev.notes,
    meta: rawMeta,
    // Always preserve lifecycle stamps on edit
    id: prev.id,
    createdAt: prev.createdAt,
    done: prev.done,
    doneAt: prev.doneAt,
  }, prev.id);
  writeQuest(rec);
  return rec;
}

/** Toggle a side quest done/undone. Idempotent when re-marking done (keeps doneAt). */
export function setSideQuestDone(id, done, { nowStamp = null } = {}) {
  const prev = getSideQuest(id);
  if (!prev) return null;
  const nextDone = !!done;
  let nextDoneAt = prev.doneAt;
  if (nextDone) {
    if (!prev.done) nextDoneAt = nowStamp || localStamp();
  } else {
    nextDoneAt = null;
  }
  const quest = normalizeQuest({ ...prev, done: nextDone, doneAt: nextDoneAt }, prev.id);
  writeQuest(quest);
  return { quest, prev };
}

/** Restore a full normalized side quest record (used for Undo). */
export function restoreSideQuest(rec) {
  const clean = normalizeQuest(rec, rec && rec.id);
  if (!clean) return null;
  writeQuest(clean);
  return clean;
}

/** Delete a side quest by id. Returns the previous record for Undo, or null. */
export function deleteSideQuest(id) {
  const prev = getSideQuest(id);
  if (!prev) return null;
  store.setCell(SIDEQUEST_SLUG, id, "sidequest", null);
  return prev;
}

/* ------------------------------------------------------------------ *
 *  Pure Bucketing, On-Time & Statistics
 * ------------------------------------------------------------------ */

/** Completion outcome: null (not done) | "ontime" | "late".
 *  No-deadline quests ALWAYS count as "ontime" when finished. */
export function questOutcome(q) {
  if (!q || !q.done) return null;
  if (!q.dueDate) return "ontime";
  const doneDay = stampDate(q.doneAt);
  if (!doneDay) return "ontime";
  return doneDay <= q.dueDate ? "ontime" : "late";
}

/** Disjoint bucket for a quest on `today`:
 *  "done" | "overdue" | "today" | "soon" | "upcoming" | "permanent". */
export function questBucket(q, today = todayStr()) {
  if (!q) return "permanent";
  if (q.done) return "done";
  const tomorrow = addDays(today, 1);
  if (q.dueDate && q.dueDate < today) return "overdue";
  if (q.dueDate === today || (q.appearDate && q.appearDate <= today)) return "today";
  if (q.dueDate === tomorrow || q.appearDate === tomorrow) return "soon";
  if (q.dueDate || q.appearDate) return "upcoming";
  return "permanent";
}

const byPriority = (a, b) => (PRIORITY_RANK[a.priority] ?? 1) - (PRIORITY_RANK[b.priority] ?? 1);
const byCreatedAsc = (a, b) => a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
const byCreatedDesc = (a, b) => a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0;

/** Partition quests into sorted disjoint buckets. */
export function partitionQuests(quests = listSideQuests(), today = todayStr()) {
  const parts = { overdue: [], today: [], soon: [], upcoming: [], permanent: [], done: [] };
  for (const q of quests) parts[questBucket(q, today)].push(q);
  const tomorrow = addDays(today, 1);

  parts.overdue.sort((a, b) => {
    if (a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
    return byPriority(a, b) || byCreatedAsc(a, b);
  });
  parts.today.sort((a, b) => {
    const aDueToday = a.dueDate === today ? 0 : (a.dueDate ? 1 : 2);
    const bDueToday = b.dueDate === today ? 0 : (b.dueDate ? 1 : 2);
    if (aDueToday !== bDueToday) return aDueToday - bDueToday;
    if (a.dueDate && b.dueDate && a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
    if (!a.dueDate && !b.dueDate && a.appearDate !== b.appearDate) {
      return (a.appearDate || "") < (b.appearDate || "") ? -1 : 1;
    }
    return byPriority(a, b) || byCreatedAsc(a, b);
  });
  parts.soon.sort((a, b) => {
    const aDue = a.dueDate === tomorrow ? 0 : 1;
    const bDue = b.dueDate === tomorrow ? 0 : 1;
    if (aDue !== bDue) return aDue - bDue;
    return byPriority(a, b) || byCreatedAsc(a, b);
  });
  parts.upcoming.sort((a, b) => {
    const ad = a.appearDate || a.dueDate || "9999-99-99";
    const bd = b.appearDate || b.dueDate || "9999-99-99";
    if (ad !== bd) return ad < bd ? -1 : 1;
    return byPriority(a, b) || byCreatedAsc(a, b);
  });
  parts.permanent.sort((a, b) => byPriority(a, b) || byCreatedDesc(a, b));
  parts.done.sort((a, b) => {
    const ad = a.doneAt || "", bd = b.doneAt || "";
    if (ad !== bd) return ad > bd ? -1 : 1;
    return byCreatedDesc(a, b);
  });
  return parts;
}

function mondayOf(dateStr) {
  const d = parseDate(dateStr);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return fmtDate(d);
}

/** Standalone Side Quests statistics (completely independent of roadmap stats.js). */
export function sideQuestStats(quests = listSideQuests(), today = todayStr()) {
  const parts = partitionQuests(quests, today);
  const total = quests.length;
  const done = parts.done.length;
  const active = total - done;
  let ontime = 0, late = 0, noDeadlineDone = 0;
  let estTotal = 0, estDone = 0, estRemaining = 0, estToday = 0;
  let doneThisWeek = 0, doneThisWeekMin = 0;
  const weekStart = mondayOf(today);

  const byTypeMap = {};
  for (const t of QUEST_TYPES) {
    byTypeMap[t.id] = { id: t.id, icon: t.icon, label: t.label, short: t.short, total: 0, done: 0, active: 0, estTotal: 0, estDone: 0 };
  }

  for (const q of quests) {
    estTotal += q.est || 0;
    const bt = byTypeMap[q.type] || byTypeMap.other;
    bt.total++;
    bt.estTotal += q.est || 0;
    if (q.done) {
      estDone += q.est || 0;
      bt.done++;
      bt.estDone += q.est || 0;
      const out = questOutcome(q);
      if (out === "ontime") ontime++;
      else if (out === "late") late++;
      if (!q.dueDate) noDeadlineDone++;
      const dd = stampDate(q.doneAt);
      if (dd && dd >= weekStart && dd <= today) {
        doneThisWeek++;
        doneThisWeekMin += q.est || 0;
      }
    } else {
      estRemaining += q.est || 0;
      bt.active++;
    }
  }
  for (const q of parts.today) estToday += q.est || 0;

  return {
    total,
    active,
    done,
    completionPct: pct(done, total),
    ontime,
    late,
    ontimeRate: done > 0 ? pct(ontime, done) : null,
    noDeadlineDone,
    estTotal,
    estDone,
    estRemaining,
    estToday,
    doneThisWeek,
    doneThisWeekMin,
    counts: {
      overdue: parts.overdue.length,
      today: parts.today.length,
      soon: parts.soon.length,
      upcoming: parts.upcoming.length,
      permanent: parts.permanent.length,
      done: parts.done.length,
    },
    byType: QUEST_TYPES.map(t => byTypeMap[t.id]),
  };
}

/** Counts for the sidebar badge. */
export function sideQuestTodayBadge(today = todayStr()) {
  const parts = partitionQuests(listSideQuests(), today);
  return {
    activeToday: parts.today.length,
    overdue: parts.overdue.length,
    total: parts.today.length + parts.overdue.length,
  };
}

/* ------------------------------------------------------------------ *
 *  Formatting helpers
 * ------------------------------------------------------------------ */

function describeSchedule(q, today) {
  if (q.done) {
    const out = questOutcome(q);
    return { text: out === "late" ? "Late" : "On time", cls: out === "late" ? "is-late" : "is-ontime" };
  }
  const tomorrow = addDays(today, 1);
  if (q.dueDate && q.dueDate < today) {
    const diff = daysBetween(q.dueDate, today);
    return { text: `${diff}d overdue`, cls: "is-overdue" };
  }
  if (q.dueDate === today) return { text: "Due today", cls: "is-due-today" };
  if (q.dueDate === tomorrow) return { text: "Due tomorrow", cls: "is-soon" };
  if (q.appearDate === today && !q.dueDate) return { text: "Starts today", cls: "is-appear" };
  if (q.appearDate === today && q.dueDate) {
    const diff = daysBetween(today, q.dueDate);
    return { text: `Due ${fmtDateHuman(q.dueDate)} · in ${diff}d`, cls: "is-appear" };
  }
  if (q.appearDate && q.appearDate < today && q.dueDate) {
    const diff = daysBetween(today, q.dueDate);
    return { text: `Due ${fmtDateHuman(q.dueDate)} · in ${diff}d`, cls: "is-active" };
  }
  if (q.appearDate && q.appearDate < today && !q.dueDate) return { text: "Active", cls: "is-active" };
  if (q.appearDate === tomorrow) return { text: "Starts tomorrow", cls: "is-soon" };
  if (!q.dueDate && !q.appearDate) return { text: "Permanent", cls: "is-perm" };
  if (q.dueDate) return { text: `Due ${fmtDateHuman(q.dueDate)}`, cls: "is-upcoming" };
  return { text: `Starts ${fmtDateHuman(q.appearDate)}`, cls: "is-upcoming" };
}

function metaChips(q) {
  const m = q.meta || {};
  const chips = [];
  if (q.type === "book") {
    if (m.bookTitle) chips.push(m.bookTitle);
    if (m.author) chips.push(m.author);
    if (m.pages) chips.push(m.pages);
  } else if (q.type === "video") {
    if (m.creator) chips.push(m.creator);
    if (m.series) chips.push(m.series);
    if (m.duration) chips.push(m.duration);
  } else if (q.type === "project") {
    if (m.stack) chips.push(m.stack);
    if (m.goal) chips.push(m.goal);
  } else if (q.type === "article") {
    if (m.source) chips.push(m.source);
    if (m.author) chips.push(m.author);
    if (m.section) chips.push(m.section);
  } else {
    if (m.category) chips.push(m.category);
    if (m.ref) chips.push(m.ref);
  }
  return chips;
}

function typeBadgeText(q) {
  const t = questTypeOf(q.type);
  if (q.type === "book" && q.meta && q.meta.scope) {
    const sc = BOOK_SCOPE_MAP.get(q.meta.scope);
    if (sc) return `${t.icon} ${t.short} · ${sc.label}`;
  }
  return `${t.icon} ${t.short}`;
}

function openExternal(url) {
  if (!isHttp(url)) return;
  try { window.open(url, "_blank", "noopener,noreferrer"); } catch {}
}

function toggleWithUndo(q, onChange) {
  const res = setSideQuestDone(q.id, !q.done);
  if (!res) return;
  const { quest, prev } = res;
  if (quest.done) {
    const out = questOutcome(quest);
    toast(`Completed "${quest.title}" · ${out === "late" ? "Late" : "On time"}`, {
      type: out === "late" ? "" : "ok",
      undo: {
        label: "Undo",
        action: () => { restoreSideQuest(prev); onChange && onChange(); },
      },
    });
  } else {
    toast(`Reopened "${quest.title}"`, {
      undo: {
        label: "Undo",
        action: () => { restoreSideQuest(prev); onChange && onChange(); },
      },
    });
  }
  onChange && onChange();
}

function snoozeQuest(q, days, onChange) {
  const today = todayStr();
  let nextDue = null;
  let nextAppear = null;
  if (days !== null) {
    if (q.dueDate) {
      const base = q.dueDate >= today ? q.dueDate : today;
      nextDue = addDays(base, days);
      if (q.appearDate) {
        nextAppear = q.appearDate <= today ? addDays(today, days) : q.appearDate;
        if (nextAppear > nextDue) nextAppear = nextDue;
      }
    } else {
      // Untimed quests stay untimed (never invent a deadline on snooze).
      const base = q.appearDate && q.appearDate >= today ? q.appearDate : today;
      nextAppear = addDays(base, days);
    }
  }
  const prev = q;
  updateSideQuest(q.id, { dueDate: nextDue, appearDate: nextAppear });
  const target = nextDue || nextAppear;
  toast(days === null ? `"${q.title}" is now Permanent` : `Moved "${q.title}" to ${fmtDateHuman(target)}`, {
    type: "ok",
    undo: {
      label: "Undo",
      action: () => { restoreSideQuest(prev); onChange && onChange(); },
    },
  });
  onChange && onChange();
}

function deleteWithUndo(q, onChange) {
  const prev = deleteSideQuest(q.id);
  if (!prev) return;
  toast(`Deleted "${prev.title}"`, {
    undo: {
      label: "Undo",
      action: () => { restoreSideQuest(prev); onChange && onChange(); },
    },
  });
  onChange && onChange();
}

function questContextMenu(ev, q, onChange) {
  ev.preventDefault();
  const items = [
    { label: q.done ? "Mark active" : "Mark done", icon: q.done ? "↺" : "✓", onClick: () => toggleWithUndo(q, onChange) },
    { label: "Edit side quest", icon: "✏️", onClick: () => openQuestModal({ quest: q, onSaved: onChange }) },
  ];
  if (q.url) items.push({ label: "Open link", icon: "↗", onClick: () => openExternal(q.url) });
  if (!q.done) {
    items.push({ separator: true });
    items.push({ label: "Snooze +1 day", icon: "↪", onClick: () => snoozeQuest(q, 1, onChange) });
    items.push({ label: "Snooze +3 days", icon: "⏭", onClick: () => snoozeQuest(q, 3, onChange) });
    if (q.dueDate || q.appearDate) {
      items.push({ label: "Make permanent", icon: "♾️", onClick: () => snoozeQuest(q, null, onChange) });
    }
  }
  items.push({ separator: true });
  items.push({ label: "Delete", icon: "🗑", danger: true, onClick: () => deleteWithUndo(q, onChange) });
  openContextMenu(ev.clientX, ev.clientY, items);
}

/* ------------------------------------------------------------------ *
 *  Type-Tailored Create / Edit Modal
 * ------------------------------------------------------------------ */

export function openQuestModal({ quest = null, initial = null, onSaved = null } = {}) {
  const isEdit = !!quest;
  const seed = quest || initial || {};
  const today = todayStr();

  let curType = TYPE_MAP.has(seed.type) ? seed.type : "book";
  let curPriority = PRIORITIES.includes(seed.priority) ? seed.priority : "normal";
  let curUrl = seed.url || "";

  // Preserve per-type draft values while switching types in the modal
  const draftMeta = {
    book:    { scope: "passage", bookTitle: "", author: "", pages: "", ...(curType === "book" ? seed.meta : {}) },
    video:   { creator: "", series: "", duration: "", ...(curType === "video" ? seed.meta : {}) },
    project: { stack: "", goal: "", ...(curType === "project" ? seed.meta : {}) },
    article: { source: "", author: "", section: "", ...(curType === "article" ? seed.meta : {}) },
    other:   { category: "", ref: "", ...(curType === "other" ? seed.meta : {}) },
  };

  const form = el("form.sq-form", { novalidate: true });
  const errBox = el("div.sq-form-err", { role: "alert", hidden: true });
  const showErr = msg => {
    if (!msg) { errBox.hidden = true; errBox.textContent = ""; }
    else { errBox.hidden = false; errBox.textContent = msg; }
  };

  // Type selector pills
  const typeWrap = el("div.sq-field");
  typeWrap.append(el("label.sq-label", { text: "Type" }));
  const typeGrid = el("div.sq-type-grid", { role: "group", "aria-label": "Side quest type" });
  const typeBtns = new Map();
  for (const t of QUEST_TYPES) {
    const b = el("button.sq-type-btn", {
      type: "button",
      dataset: { type: t.id },
      "aria-pressed": t.id === curType ? "true" : "false",
    }, el("span.st-ico", { text: t.icon }), el("span.st-lbl", { text: t.short }));
    b.onclick = () => {
      if (curType === t.id) return;
      curType = t.id;
      syncTypeUI();
    };
    typeBtns.set(t.id, b);
    typeGrid.append(b);
  }
  typeWrap.append(typeGrid);

  // Title
  const titleWrap = el("div.sq-field");
  const titleInput = el("input", {
    type: "text",
    name: "title",
    maxlength: 240,
    placeholder: "e.g. Read chapter 4 of Crafting Interpreters",
    required: true,
    value: seed.title || "",
  });
  titleInput.value = seed.title || "";
  titleWrap.append(el("label.sq-label", { text: "Title *" }), titleInput);

  // Dynamic type-specific section
  const metaHost = el("div.sq-meta-box");

  const mkTextField = (lbl, val, ph, onInput, { type = "text", cls = "" } = {}) => {
    const f = el("div.sq-field" + (cls ? "." + cls : ""));
    const inp = el("input", { type, placeholder: ph });
    inp.value = val || "";
    inp.addEventListener("input", () => onInput(inp.value));
    f.append(el("label.sq-label", { text: lbl }), inp);
    return { wrap: f, input: inp };
  };

  function renderMetaFields() {
    metaHost.innerHTML = "";
    const m = draftMeta[curType];
    if (curType === "book") {
      const scopeWrap = el("div.sq-field");
      scopeWrap.append(el("label.sq-label", { text: "Reading scope" }));
      const scopeBar = el("div.sq-chip-row", { role: "group", "aria-label": "Reading scope" });
      const pagesPh = () => ({
        passage: "e.g. §3.2 — On abstraction",
        chapter: "e.g. Chapter 4 (or Ch. 4–5)",
        pages: "e.g. pp. 42–78",
        whole: "e.g. ~180 pages (whole book)",
      })[m.scope] || "Pages / section";
      let pagesInputRef = null;
      for (const sc of BOOK_SCOPES) {
        const cb = el("button.sq-chip" + (m.scope === sc.id ? ".on" : ""), {
          type: "button",
          text: sc.label,
          "aria-pressed": m.scope === sc.id ? "true" : "false",
        });
        cb.onclick = () => {
          m.scope = sc.id;
          for (const x of scopeBar.querySelectorAll(".sq-chip")) {
            const on = x === cb;
            x.classList.toggle("on", on);
            x.setAttribute("aria-pressed", on ? "true" : "false");
          }
          if (pagesInputRef) pagesInputRef.placeholder = pagesPh();
        };
        scopeBar.append(cb);
      }
      scopeWrap.append(scopeBar);
      const grid = el("div.sq-grid-2");
      grid.append(
        mkTextField("Book title", m.bookTitle, "e.g. Designing Data-Intensive Apps", v => { m.bookTitle = v; }).wrap,
        mkTextField("Author", m.author, "Optional", v => { m.author = v; }).wrap,
      );
      const pg = mkTextField("Passage / chapter / pages", m.pages, pagesPh(), v => { m.pages = v; });
      pagesInputRef = pg.input;
      const grid2 = el("div.sq-grid-2");
      grid2.append(pg.wrap, mkTextField("Link (URL)", curUrl, "https://…", v => { curUrl = v; }, { type: "url" }).wrap);
      metaHost.append(scopeWrap, grid, grid2);
    } else if (curType === "video") {
      const grid = el("div.sq-grid-2");
      grid.append(
        mkTextField("Creator / Channel", m.creator, "e.g. 3Blue1Brown, Computerphile", v => { m.creator = v; }).wrap,
        mkTextField("Series / Episode / Timestamp", m.series, "e.g. Ep. 3 or 12:00–45:00", v => { m.series = v; }).wrap,
      );
      const grid2 = el("div.sq-grid-2");
      grid2.append(
        mkTextField("Video URL", curUrl, "https://youtube.com/…", v => { curUrl = v; }, { type: "url" }).wrap,
        mkTextField("Video length (optional)", m.duration, "e.g. 42 min", v => { m.duration = v; }).wrap,
      );
      metaHost.append(grid, grid2);
    } else if (curType === "project") {
      const grid = el("div.sq-grid-2");
      grid.append(
        mkTextField("Stack / Topic", m.stack, "e.g. Rust, Go, Raylib, SQL", v => { m.stack = v; }).wrap,
        mkTextField("Repo / Spec URL", curUrl, "https://…", v => { curUrl = v; }, { type: "url" }).wrap,
      );
      metaHost.append(
        grid,
        mkTextField("Deliverable / Goal", m.goal, "e.g. Build CLI word counter with tests", v => { m.goal = v; }).wrap,
      );
    } else if (curType === "article") {
      const grid = el("div.sq-grid-2");
      grid.append(
        mkTextField("Source / Publication", m.source, "e.g. ACM, blog, docs", v => { m.source = v; }).wrap,
        mkTextField("Author", m.author, "Optional", v => { m.author = v; }).wrap,
      );
      const grid2 = el("div.sq-grid-2");
      grid2.append(
        mkTextField("Section / Focus", m.section, "e.g. Benchmarks & trade-offs", v => { m.section = v; }).wrap,
        mkTextField("Article URL", curUrl, "https://…", v => { curUrl = v; }, { type: "url" }).wrap,
      );
      metaHost.append(grid, grid2);
    } else {
      const grid = el("div.sq-grid-2");
      grid.append(
        mkTextField("Category / Tag", m.category, "e.g. Practice, Research, Review", v => { m.category = v; }).wrap,
        mkTextField("Reference / Detail", m.ref, "Optional context", v => { m.ref = v; }).wrap,
      );
      metaHost.append(
        grid,
        mkTextField("Link (URL)", curUrl, "https://…", v => { curUrl = v; }, { type: "url" }).wrap,
      );
    }
  }

  function syncTypeUI() {
    for (const [id, b] of typeBtns) {
      const on = id === curType;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    }
    const phByType = {
      book: "e.g. Read chapter 4 of Crafting Interpreters",
      video: "e.g. Watch Jon Gjengset on async Pin",
      project: "e.g. Mini LRU cache exercise",
      article: "e.g. Read SQLite WAL docs",
      other: "e.g. Review notes from last week",
    };
    titleInput.placeholder = phByType[curType] || phByType.other;
    renderMetaFields();
  }

  // Time + Priority row
  const tpRow = el("div.sq-grid-2");
  const estWrap = el("div.sq-field");
  const estInput = el("input", { type: "number", min: "0", max: String(MAX_EST_MINS), step: "5", placeholder: "Minutes" });
  estInput.value = (seed.est !== undefined && seed.est !== null && seed.est !== "" && Number.isFinite(Number(seed.est)))
    ? String(cleanEst(seed.est)) : "30";
  const estChips = el("div.sq-chip-row");
  for (const mins of [15, 30, 45, 60, 120]) {
    const c = el("button.sq-chip.xs", { type: "button", text: fmtMins(mins) });
    c.onclick = () => { estInput.value = String(mins); };
    estChips.append(c);
  }
  estWrap.append(el("label.sq-label", { text: "Estimated time (min)" }), estInput, estChips);

  const prioWrap = el("div.sq-field");
  const prioRow = el("div.sq-chip-row", { role: "group", "aria-label": "Priority" });
  const prioBtns = new Map();
  for (const p of PRIORITIES) {
    const b = el("button.sq-chip" + (p === curPriority ? ".on" : "") + `.prio-${p}`, {
      type: "button",
      text: PRIORITY_LABEL[p],
      "aria-pressed": p === curPriority ? "true" : "false",
    });
    b.onclick = () => {
      curPriority = p;
      for (const [id, x] of prioBtns) {
        const on = id === curPriority;
        x.classList.toggle("on", on);
        x.setAttribute("aria-pressed", on ? "true" : "false");
      }
    };
    prioBtns.set(p, b);
    prioRow.append(b);
  }
  prioWrap.append(el("label.sq-label", { text: "Priority" }), prioRow);
  tpRow.append(estWrap, prioWrap);

  // Dates row
  const datesRow = el("div.sq-grid-2");
  const dueWrap = el("div.sq-field");
  const dueInput = el("input", { type: "date", name: "dueDate" });
  dueInput.value = seed.dueDate || "";
  const dueChips = el("div.sq-chip-row");
  const mkDateChip = (label, fn) => {
    const c = el("button.sq-chip.xs", { type: "button", text: label });
    c.onclick = () => { fn(); updateRuleHint(); };
    return c;
  };
  dueChips.append(
    mkDateChip("Today", () => { dueInput.value = today; }),
    mkDateChip("Tomorrow", () => { dueInput.value = addDays(today, 1); }),
    mkDateChip("+3d", () => { dueInput.value = addDays(today, 3); }),
    mkDateChip("+1w", () => { dueInput.value = addDays(today, 7); }),
    mkDateChip("Clear", () => { dueInput.value = ""; }),
  );
  dueWrap.append(el("label.sq-label", { text: "Deadline (optional)" }), dueInput, dueChips);

  const appearWrap = el("div.sq-field");
  const appearInput = el("input", { type: "date", name: "appearDate" });
  appearInput.value = seed.appearDate || "";
  const appearChips = el("div.sq-chip-row");
  const twoDaysBeforeBtn = mkDateChip("2d before", () => {
    if (isValidDate(dueInput.value)) appearInput.value = addDays(dueInput.value, -2);
  });
  appearChips.append(
    mkDateChip("Today", () => { appearInput.value = today; }),
    mkDateChip("Tomorrow", () => { appearInput.value = addDays(today, 1); }),
    twoDaysBeforeBtn,
    mkDateChip("Clear", () => { appearInput.value = ""; }),
  );
  appearWrap.append(el("label.sq-label", { text: "Appearing date (optional)" }), appearInput, appearChips);
  datesRow.append(dueWrap, appearWrap);

  // Live scheduling rule preview
  const ruleHint = el("div.sq-rule-hint");
  function updateRuleHint() {
    const due = cleanDate(dueInput.value);
    const app = cleanDate(appearInput.value);
    twoDaysBeforeBtn.disabled = !due;
    twoDaysBeforeBtn.title = due ? "Set appearing date to 2 days before the deadline" : "Set a deadline first";
    const dateErr = validateQuestDates(app, due);
    ruleHint.classList.toggle("err", !!dateErr);
    if (dateErr) {
      ruleHint.textContent = `⚠ ${dateErr}`;
      return;
    }
    if (!due && !app) {
      ruleHint.textContent = "♾️ Permanent — lives in the collapsed Permanents section until finished (always On time when done).";
    } else if (!due && app) {
      ruleHint.textContent = app <= today
        ? `🔔 Appears today (${fmtDateHuman(app)}, no deadline — always counts as On time when done).`
        : `🔔 Appears on ${fmtDateHuman(app)} (no deadline — always counts as On time when done).`;
    } else if (due && !app) {
      ruleHint.textContent = due < today
        ? `⚠ Deadline ${fmtDateHuman(due)} is in the past — starts in Overdue right away.`
        : `📅 Due ${fmtDateHuman(due)} — shown on Today on that date (moves to Overdue afterwards).`;
    } else {
      ruleHint.textContent = `🔔 Appears ${fmtDateHuman(app)} and stays on Today until its ${fmtDateHuman(due)} deadline.`;
    }
  }
  dueInput.addEventListener("input", updateRuleHint);
  dueInput.addEventListener("change", updateRuleHint);
  appearInput.addEventListener("input", updateRuleHint);
  appearInput.addEventListener("change", updateRuleHint);

  // Notes
  const notesWrap = el("div.sq-field");
  const notesInput = el("textarea", { rows: 2, maxlength: 2000, placeholder: "Why this matters, key questions, or links…" });
  notesInput.value = seed.notes || "";
  notesWrap.append(el("label.sq-label", { text: "Notes (optional)" }), notesInput);

  form.append(typeWrap, titleWrap, metaHost, tpRow, datesRow, ruleHint, notesWrap, errBox,
    el("button", { type: "submit", hidden: true, tabindex: "-1", "aria-hidden": "true" }));
  syncTypeUI();
  updateRuleHint();

  const submitQuest = () => {
    showErr("");
    const title = cleanStr(titleInput.value, 240);
    if (!title) {
      showErr("Please enter a title for this side quest.");
      titleInput.focus();
      return false;
    }
    const rawUrl = cleanStr(curUrl, 1000);
    if (rawUrl && !isHttp(rawUrl)) {
      showErr("Link URL must start with http:// or https://.");
      return false;
    }
    const dueDate = dueInput.value.trim() ? cleanDate(dueInput.value) : null;
    const appearDate = appearInput.value.trim() ? cleanDate(appearInput.value) : null;
    if (dueInput.value.trim() && !dueDate) {
      showErr("Please enter a valid deadline date.");
      return false;
    }
    if (appearInput.value.trim() && !appearDate) {
      showErr("Please enter a valid appearing date.");
      return false;
    }
    const dateErr = validateQuestDates(appearDate, dueDate);
    if (dateErr) {
      showErr(dateErr);
      return false;
    }
    const payload = {
      title,
      type: curType,
      est: cleanEst(estInput.value),
      dueDate,
      appearDate,
      priority: curPriority,
      url: rawUrl || null,
      notes: notesInput.value,
      meta: { ...draftMeta[curType] },
    };
    let saved;
    try {
      saved = isEdit ? updateSideQuest(quest.id, payload) : createSideQuest(payload);
    } catch (e) {
      showErr(e && e.message ? e.message : "Could not save side quest.");
      return false;
    }
    toast(isEdit ? "Side quest updated" : "Side quest added", { type: "ok" });
    onSaved && onSaved(saved);
    return true;
  };

  let ctrl = null;
  form.addEventListener("submit", ev => {
    ev.preventDefault();
    if (submitQuest() && ctrl) ctrl.close();
  });

  ctrl = openModal({
    title: isEdit ? "Edit Side Quest" : "New Side Quest",
    subtitle: isEdit ? "Update details without affecting core roadmap stats" : "Add a personal reading, video, or mini-project",
    icon: "🗡️",
    wide: true,
    body: form,
    actions: [
      { label: "Cancel", variant: "ghost", onClick: () => true },
      { label: isEdit ? "Save changes" : "Add Side Quest", variant: "primary", onClick: () => submitQuest() },
    ],
  });
  return ctrl;
}

/* ------------------------------------------------------------------ *
 *  Shared Collapsible Rail Widget (Today + Side Quests Sidebar)
 * ------------------------------------------------------------------ */

const railState = new Map();
function getHostState(host) {
  let st = railState.get(host);
  if (!st) {
    st = { overdueOpen: false, permOpen: false };
    railState.set(host, st);
  }
  return st;
}

/** Reset collapsed state of Overdue / Permanents accordions for a fresh open. */
export function resetSideQuestRailState(host = "today") {
  railState.set(host, { overdueOpen: false, permOpen: false });
}

function railQuestRow(q, today, onChange) {
  const sched = describeSchedule(q, today);
  const t = questTypeOf(q.type);
  const row = el("div.sq-row" + (q.done ? ".is-done" : "") + (q.priority === "high" ? ".is-high" : ""),
    { dataset: { sqId: q.id } });

  const check = el("button.sq-check", {
    type: "button",
    "aria-label": q.done ? `Mark "${q.title}" incomplete` : `Complete "${q.title}"`,
    "aria-pressed": q.done ? "true" : "false",
    text: q.done ? "✓" : "",
  });
  check.onclick = () => toggleWithUndo(q, onChange);

  const body = el("div.sq-row-body");
  const titleBtn = el("button.sq-row-title", {
    type: "button",
    title: "Click to edit",
  },
    el("span.sq-row-ico", { text: t.icon }),
    el("span.sq-row-txt", { text: q.title }),
  );
  titleBtn.onclick = () => openQuestModal({ quest: q, onSaved: onChange });

  const meta = el("div.sq-row-meta");
  if (q.priority === "high") meta.append(el("span.sq-prio-dot", { title: "High priority", "aria-label": "High priority" }));
  if (q.est > 0) meta.append(el("span.sq-pill.est", { text: fmtMins(q.est) }));
  meta.append(el("span.sq-pill.sched." + sched.cls, { text: sched.text }));
  body.append(titleBtn, meta);

  row.append(check, body);
  if (q.url) {
    const ext = el("a.sq-ext", {
      href: q.url,
      target: "_blank",
      rel: "noopener noreferrer",
      title: "Open link",
      "aria-label": `Open link for ${q.title}`,
      text: "↗",
    });
    row.append(ext);
  }
  row.addEventListener("contextmenu", ev => questContextMenu(ev, q, onChange));
  return row;
}

function buildAccordion({ key, hostState, cls, label, count, quests, today, onChange }) {
  const isOpen = !!hostState[key];
  const wrap = el("div.sq-acc." + cls + (isOpen ? ".open" : ""));
  const btn = el("button.sq-acc-btn." + cls, {
    type: "button",
    "aria-expanded": isOpen ? "true" : "false",
  },
    el("span.sq-acc-chev", { text: "▸", "aria-hidden": "true" }),
    el("span.sq-acc-label", { text: label }),
    el("span.sq-acc-count", { text: String(count) }),
  );
  const body = el("div.sq-acc-body");
  body.hidden = !isOpen;
  for (const q of quests) body.append(railQuestRow(q, today, onChange));

  btn.onclick = () => {
    const next = !hostState[key];
    hostState[key] = next;
    btn.setAttribute("aria-expanded", next ? "true" : "false");
    wrap.classList.toggle("open", next);
    body.hidden = !next;
  };
  wrap.append(btn, body);
  return wrap;
}

/** Right-rail Side Quests panel (used in Today below Finder & in #/sidequests sidebar). */
export function todaySideQuestsPanel({ today = todayStr(), onChange = null, host = "today", compact = true } = {}) {
  const quests = listSideQuests();
  const parts = partitionQuests(quests, today);
  const hostState = getHostState(host);
  const emit = () => { onChange && onChange(); };

  const panel = el("section.sq-panel.sq-today-panel" + (compact ? ".is-compact" : ""), {
    "aria-label": "Today's Side Quests",
  });

  const head = el("div.sq-panel-head");
  head.append(el("span.sq-panel-ico", { text: "🗡️" }));
  head.append(el("span.sq-panel-title", { text: host === "page" ? "Quick Queue" : "Side Quests" }));

  const todayMins = parts.today.reduce((s, q) => s + (q.est || 0), 0);
  if (parts.today.length > 0) {
    const badge = todayMins > 0 ? `${parts.today.length} · ${fmtMins(todayMins)}` : String(parts.today.length);
    head.append(el("span.sq-head-count", { text: badge }));
  }

  const actions = el("div.sq-head-actions");
  const addBtn = el("button.sq-icon-act", {
    type: "button",
    title: "Add side quest",
    "aria-label": "Add side quest",
    text: "+",
  });
  addBtn.onclick = () => openQuestModal({ onSaved: emit });
  actions.append(addBtn);

  if (host !== "page") {
    const allLink = el("a.sq-all-link", { href: "#/sidequests", text: "All →" });
    actions.append(allLink);
  }
  head.append(actions);
  panel.append(head);

  if (parts.today.length > 0) {
    const list = el("div.sq-rail-list");
    for (const q of parts.today) list.append(railQuestRow(q, today, emit));
    panel.append(list);
  } else if (parts.overdue.length === 0 && parts.permanent.length === 0) {
    const empty = el("div.sq-rail-empty");
    empty.append(el("span", { text: "No side quests yet" }));
    const cta = el("button.sq-link-btn", { type: "button", text: "Add one" });
    cta.onclick = () => openQuestModal({ onSaved: emit });
    empty.append(cta);
    panel.append(empty);
  } else {
    panel.append(el("p.sq-rail-quiet", { text: "Nothing due or appearing today." }));
  }

  if (parts.overdue.length > 0) {
    panel.append(buildAccordion({
      key: "overdueOpen",
      hostState,
      cls: "is-overdue",
      label: "Overdue",
      count: parts.overdue.length,
      quests: parts.overdue,
      today,
      onChange: emit,
    }));
  }

  if (parts.permanent.length > 0) {
    panel.append(buildAccordion({
      key: "permOpen",
      hostState,
      cls: "is-perm",
      label: "♾️ Permanents",
      count: parts.permanent.length,
      quests: parts.permanent,
      today,
      onChange: emit,
    }));
  }

  return panel;
}

/* ------------------------------------------------------------------ *
 *  Dedicated #/sidequests View
 * ------------------------------------------------------------------ */

export function renderSideQuests(mount) {
  mount.innerHTML = "";
  resetSideQuestRailState("page");

  const filter = { status: "active", type: "all", sort: "smart", query: "" };
  let pickedId = null;
  let pickTimer = null;

  const view = el("div.sq-view");

  // Hero (full width)
  const hero = el("div.hero.sq-hero");
  const top = el("div.hero-top");
  top.append(el("div.hero-ico", { text: "🗡️" }));
  const tb = el("div");
  tb.append(el("h1", { text: "Side Quests" }));
  tb.append(el("p.sub", { text: "Personal reading, videos & mini-projects — tracked separately from your roadmaps." }));
  top.append(tb);

  const heroActions = el("div.hero-actions");
  const pickBtn = el("button.btn.sm.ghost.sq-pick-btn", {
    type: "button",
    text: "🎲 Pick one",
    title: "Randomly highlight an incomplete side quest",
  });
  const addBtn = el("button.btn.sm.primary.sq-add-btn", {
    type: "button",
    text: "+ New Side Quest",
  });
  heroActions.append(pickBtn, addBtn);
  top.append(heroActions);
  hero.append(top);
  view.append(hero);

  // Left main column
  const mainCol = el("div.sq-main");
  const kpiHost = el("div.stats-strip.sq-kpis");

  // Controls (mounted once so search input never loses focus)
  const controls = el("div.sq-controls");
  const topCtrl = el("div.sq-ctrl-top");
  const searchInp = el("input.sq-search", {
    type: "search",
    placeholder: "Search side quests, books, creators, notes…",
    "aria-label": "Search side quests",
  });
  const sortSel = el("select.sq-sort", { "aria-label": "Sort side quests" },
    el("option", { value: "smart", text: "Sort: Smart" }),
    el("option", { value: "due", text: "Sort: Deadline" }),
    el("option", { value: "est", text: "Sort: Shortest first" }),
    el("option", { value: "priority", text: "Sort: Priority" }),
    el("option", { value: "recent", text: "Sort: Newest" }),
  );
  topCtrl.append(searchInp, sortSel);

  const chipRow = el("div.sq-ctrl-chips");
  const statusGrp = el("div.sq-chip-grp", { role: "group", "aria-label": "Status filter" });
  const statusBtns = new Map();
  for (const [id, lbl] of [["active", "Active"], ["done", "Completed"], ["all", "All"]]) {
    const b = el("button.sq-chip" + (filter.status === id ? ".on" : ""), {
      type: "button",
      text: lbl,
      dataset: { status: id },
      "aria-pressed": filter.status === id ? "true" : "false",
    });
    b.onclick = () => {
      filter.status = id;
      for (const [k, x] of statusBtns) {
        x.classList.toggle("on", k === id);
        x.setAttribute("aria-pressed", k === id ? "true" : "false");
      }
      paintList();
    };
    statusBtns.set(id, b);
    statusGrp.append(b);
  }

  const typeGrp = el("div.sq-chip-grp", { role: "group", "aria-label": "Type filter" });
  const typeBtns = new Map();
  for (const [id, lbl] of [["all", "All types"], ...QUEST_TYPES.map(t => [t.id, `${t.icon} ${t.short}`])]) {
    const b = el("button.sq-chip" + (filter.type === id ? ".on" : ""), {
      type: "button",
      text: lbl,
      dataset: { type: id },
      "aria-pressed": filter.type === id ? "true" : "false",
    });
    b.onclick = () => {
      filter.type = id;
      for (const [k, x] of typeBtns) {
        x.classList.toggle("on", k === id);
        x.setAttribute("aria-pressed", k === id ? "true" : "false");
      }
      paintList();
    };
    typeBtns.set(id, b);
    typeGrp.append(b);
  }
  chipRow.append(statusGrp, typeGrp);
  controls.append(topCtrl, chipRow);

  const listHost = el("div.sq-list-host");
  mainCol.append(kpiHost, controls, listHost);

  // Right sidebar
  const sideRail = el("aside.sq-side-rail", { "aria-label": "Side Quests summary and queue" });

  view.append(mainCol, sideRail);
  mount.append(view);

  const getFiltered = (quests, today) => {
    const qLow = filter.query.trim().toLowerCase();
    let list = quests.filter(q => {
      if (filter.status === "active" && q.done) return false;
      if (filter.status === "done" && !q.done) return false;
      if (filter.type !== "all" && q.type !== filter.type) return false;
      if (qLow) {
        const hay = [q.title, q.notes, questTypeOf(q.type).label, ...metaChips(q)].join(" ").toLowerCase();
        if (!hay.includes(qLow)) return false;
      }
      return true;
    });

    const bucketRank = { overdue: 0, today: 1, soon: 2, upcoming: 3, permanent: 4, done: 5 };
    list = list.slice();
    list.sort((a, b) => {
      if (filter.sort === "due") {
        const ad = a.dueDate || "9999-99-99";
        const bd = b.dueDate || "9999-99-99";
        if (ad !== bd) return ad < bd ? -1 : 1;
        return byPriority(a, b) || byCreatedAsc(a, b);
      }
      if (filter.sort === "est") {
        const ae = a.est || 999999;
        const be = b.est || 999999;
        if (ae !== be) return ae - be;
        return byPriority(a, b) || byCreatedAsc(a, b);
      }
      if (filter.sort === "priority") {
        return byPriority(a, b) || byCreatedDesc(a, b);
      }
      if (filter.sort === "recent") {
        return byCreatedDesc(a, b);
      }
      // smart
      const ba = bucketRank[questBucket(a, today)] ?? 4;
      const bb = bucketRank[questBucket(b, today)] ?? 4;
      if (ba !== bb) return ba - bb;
      if (a.done && b.done) return (b.doneAt || "").localeCompare(a.doneAt || "");
      const ad = a.dueDate || a.appearDate || "9999-99-99";
      const bd = b.dueDate || b.appearDate || "9999-99-99";
      if (ad !== bd) return ad < bd ? -1 : 1;
      return byPriority(a, b) || byCreatedDesc(a, b);
    });
    return list;
  };

  function mkCard(q, today) {
    const bucket = questBucket(q, today);
    const sched = describeSchedule(q, today);
    const chips = metaChips(q);
    const card = el("article.sq-card" + (q.done ? ".is-done" : "") + (bucket === "overdue" ? ".is-overdue" : "")
      + (pickedId === q.id ? ".sq-pick-pulse" : ""), { dataset: { sqId: q.id } });

    const topRow = el("div.sq-card-top");
    const check = el("button.sq-check", {
      type: "button",
      "aria-label": q.done ? `Mark "${q.title}" incomplete` : `Complete "${q.title}"`,
      "aria-pressed": q.done ? "true" : "false",
      text: q.done ? "✓" : "",
    });
    check.onclick = () => toggleWithUndo(q, paintAll);

    const headBody = el("div.sq-card-head");
    const badges = el("div.sq-card-badges");
    badges.append(el("span.sq-type-tag", { text: typeBadgeText(q) }));
    if (q.priority === "high") badges.append(el("span.sq-prio-tag.high", { text: "High" }));
    else if (q.priority === "low") badges.append(el("span.sq-prio-tag.low", { text: "Low" }));
    badges.append(el("span.sq-pill.sched." + sched.cls, { text: sched.text }));

    const titleLine = el("div.sq-card-title-line");
    titleLine.append(el("span.sq-card-title", { text: q.title }));
    if (q.url) {
      titleLine.append(el("a.sq-ext.lg", {
        href: q.url,
        target: "_blank",
        rel: "noopener noreferrer",
        title: "Open link",
        "aria-label": `Open link for ${q.title}`,
        text: "↗",
      }));
    }
    headBody.append(badges, titleLine);

    const acts = el("div.sq-card-acts");
    const editBtn = el("button.sq-icon-act", {
      type: "button",
      title: "Edit",
      "aria-label": `Edit ${q.title}`,
      text: "✏️",
    });
    editBtn.onclick = () => openQuestModal({ quest: q, onSaved: paintAll });
    const moreBtn = el("button.sq-icon-act", {
      type: "button",
      title: "More actions",
      "aria-label": `More actions for ${q.title}`,
      text: "⋯",
    });
    moreBtn.onclick = ev => {
      const r = moreBtn.getBoundingClientRect();
      questContextMenu({ preventDefault() {}, clientX: r.left, clientY: r.bottom + 4 }, q, paintAll);
    };
    acts.append(editBtn, moreBtn);
    topRow.append(check, headBody, acts);
    card.append(topRow);

    if (chips.length) {
      const metaRow = el("div.sq-card-meta");
      for (const ch of chips) metaRow.append(el("span.sq-meta-chip", { text: ch }));
      card.append(metaRow);
    }

    if (q.notes) {
      card.append(el("p.sq-card-notes", { text: q.notes }));
    }

    const foot = el("div.sq-card-foot");
    if (q.est > 0) foot.append(el("span.sq-foot-item", { text: `⏱ ${fmtMins(q.est)}` }));
    if (q.dueDate) foot.append(el("span.sq-foot-item", { text: `Deadline: ${fmtDateHuman(q.dueDate)}` }));
    else foot.append(el("span.sq-foot-item.muted", { text: "No deadline (always On time)" }));
    if (q.appearDate) foot.append(el("span.sq-foot-item", { text: `Appears: ${fmtDateHuman(q.appearDate)}` }));
    if (q.done && q.doneAt) {
      const dd = stampDate(q.doneAt);
      if (dd) foot.append(el("span.sq-foot-item", { text: `Done: ${fmtDateHuman(dd)} (${relDay(dd)})` }));
    }
    card.append(foot);

    card.addEventListener("contextmenu", ev => questContextMenu(ev, q, paintAll));
    return card;
  }

  function paintKpis(st) {
    kpiHost.innerHTML = "";
    const mkKpi = (k, v, sub, tone = "") => el("div.kpi" + (tone ? "." + tone : ""), {},
      el("div.k", { text: k }),
      el("div.v", { text: v }, sub ? el("small", { text: " " + sub }) : null));
    kpiHost.append(
      mkKpi("Active", String(st.active), st.counts.overdue > 0 ? `(${st.counts.overdue} overdue)` : "", st.counts.overdue > 0 ? "t-warn" : ""),
      mkKpi("Completed", String(st.done), st.total > 0 ? `${st.completionPct}%` : "", st.done > 0 && st.done === st.total ? "t-ok" : ""),
      mkKpi("On-time rate", st.ontimeRate === null ? "—" : `${st.ontimeRate}%`,
        st.noDeadlineDone > 0 ? `incl. ${st.noDeadlineDone} untimed` : "",
        st.ontimeRate === null ? "" : (st.ontimeRate >= 80 ? "t-ok" : "t-warn")),
      mkKpi("Time", fmtMins(st.estDone), `${fmtMins(st.estRemaining)} left`),
    );
  }

  function paintList() {
    const today = todayStr();
    const quests = listSideQuests();
    const filtered = getFiltered(quests, today);
    listHost.innerHTML = "";

    if (!filtered.length) {
      const empty = el("div.sq-empty");
      if (!quests.length) {
        empty.append(
          el("div.sq-empty-ico", { text: "🗡️" }),
          el("p.sq-empty-title", { text: "No side quests yet" }),
          el("p.sq-empty-sub", { text: "Add a book passage, video, article, or side exercise you want to finish without changing your core roadmaps." }),
        );
        const cta = el("button.btn.sm.primary", { type: "button", text: "+ Add your first side quest" });
        cta.onclick = () => openQuestModal({ onSaved: paintAll });
        empty.append(cta);
      } else {
        empty.append(
          el("p.sq-empty-title", { text: "No matching side quests" }),
          el("p.sq-empty-sub", { text: "Try adjusting your search or filter chips." }),
        );
      }
      listHost.append(empty);
      return;
    }

    const list = el("div.sq-list");
    for (const q of filtered) list.append(mkCard(q, today));
    listHost.append(list);
  }

  function paintSideRail(quests, parts, st, today) {
    sideRail.innerHTML = "";

    // 1. Detailed Stats Card
    const statsCard = el("section.sq-panel.sq-stats-card", { "aria-label": "Side Quests statistics" });
    const sHead = el("div.sq-panel-head");
    sHead.append(el("span.sq-panel-ico", { text: "📊" }), el("span.sq-panel-title", { text: "Stats Breakdown" }));
    statsCard.append(sHead);

    const mkBar = (label, valText, widthPct, cls = "") => {
      const wrap = el("div.sq-stat-bar");
      const topLine = el("div.sq-sb-top");
      topLine.append(el("span.sq-sb-lbl", { text: label }), el("span.sq-sb-val", { text: valText }));
      const track = el("div.sq-bar");
      const fill = el("i" + (cls ? "." + cls : ""));
      fill.style.width = `${clamp(widthPct, 0, 100)}%`;
      track.append(fill);
      wrap.append(topLine, track);
      return wrap;
    };

    statsCard.append(
      mkBar("Completion", `${st.done} / ${st.total} (${st.completionPct}%)`, st.completionPct, "ok"),
      mkBar("On-time", st.done > 0 ? `${st.ontime} / ${st.done} (${st.ontimeRate}%)` : "No completed quests yet", st.ontimeRate || 0, "ontime"),
    );
    if (st.noDeadlineDone > 0) {
      statsCard.append(el("p.sq-stats-note", {
        text: `${st.noDeadlineDone} untimed completed ${st.noDeadlineDone === 1 ? "quest counts" : "quests count"} as on-time.`,
      }));
    }

    const timeGrid = el("div.sq-mini-grid");
    const mkMini = (lbl, val) => el("div.sq-mini", {}, el("span.sq-mini-v", { text: val }), el("span.sq-mini-k", { text: lbl }));
    timeGrid.append(
      mkMini("Done time", fmtMins(st.estDone)),
      mkMini("Remaining", fmtMins(st.estRemaining)),
      mkMini("This week", `${st.doneThisWeek} · ${fmtMins(st.doneThisWeekMin)}`),
      mkMini("Today est.", fmtMins(st.estToday)),
    );
    statsCard.append(timeGrid);

    const activeTypes = st.byType.filter(t => t.total > 0);
    if (activeTypes.length) {
      const typeList = el("div.sq-type-stats");
      typeList.append(el("div.sq-sec-lbl", { text: "By type" }));
      for (const bt of activeTypes) {
        const p = pct(bt.done, bt.total);
        const r = el("div.sq-ts-row");
        r.append(
          el("span.sq-ts-name", { text: `${bt.icon} ${bt.short}` }),
          el("div.sq-bar.sm", {}, (() => { const i = el("i"); i.style.width = `${p}%`; return i; })()),
          el("span.sq-ts-val", { text: `${bt.done}/${bt.total} · ${fmtMins(bt.estTotal)}` }),
        );
        typeList.append(r);
      }
      statsCard.append(typeList);
    }
    sideRail.append(statsCard);

    // 2. Coming Soon (Tomorrow)
    const tomorrow = addDays(today, 1);
    const soonCard = el("section.sq-panel.sq-soon-card", { "aria-label": "Coming Soon" });
    const soHead = el("div.sq-panel-head");
    soHead.append(el("span.sq-panel-ico", { text: "⏳" }), el("span.sq-panel-title", { text: "Coming Soon" }));
    if (parts.soon.length > 0) soHead.append(el("span.sq-head-count", { text: String(parts.soon.length) }));
    soHead.append(el("span.sq-head-sub", { text: fmtDateHuman(tomorrow) }));
    soonCard.append(soHead);

    if (parts.soon.length > 0) {
      const list = el("div.sq-rail-list");
      for (const q of parts.soon) list.append(railQuestRow(q, today, paintAll));
      soonCard.append(list);
    } else {
      soonCard.append(el("p.sq-rail-quiet", { text: "Nothing due or appearing tomorrow." }));
    }
    if (parts.upcoming.length > 0) {
      soonCard.append(el("p.sq-stats-note", {
        text: `${parts.upcoming.length} more scheduled later.`,
      }));
    }
    sideRail.append(soonCard);

    // 3. Today's Queue + Collapsed Overdue & Permanents
    sideRail.append(todaySideQuestsPanel({ today, host: "page", compact: true, onChange: paintAll }));
  }

  function paintAll() {
    const today = todayStr();
    const quests = listSideQuests();
    const parts = partitionQuests(quests, today);
    const st = sideQuestStats(quests, today);
    pickBtn.disabled = st.active === 0;
    paintKpis(st);
    paintList();
    paintSideRail(quests, parts, st, today);
  }

  addBtn.onclick = () => openQuestModal({ onSaved: paintAll });
  pickBtn.onclick = () => {
    const active = listSideQuests().filter(q => !q.done);
    if (!active.length) return;
    const pick = active[Math.floor(Math.random() * active.length)];
    pickedId = pick.id;
    clearTimeout(pickTimer);
    if (filter.status === "done") {
      filter.status = "active";
      for (const [k, x] of statusBtns) {
        x.classList.toggle("on", k === "active");
        x.setAttribute("aria-pressed", k === "active" ? "true" : "false");
      }
    }
    if (filter.type !== "all" && filter.type !== pick.type) {
      filter.type = "all";
      for (const [k, x] of typeBtns) {
        x.classList.toggle("on", k === "all");
        x.setAttribute("aria-pressed", k === "all" ? "true" : "false");
      }
    }
    if (filter.query.trim()) {
      const qLow = filter.query.trim().toLowerCase();
      const hay = [pick.title, pick.notes, questTypeOf(pick.type).label, ...metaChips(pick)].join(" ").toLowerCase();
      if (!hay.includes(qLow)) {
        filter.query = "";
        searchInp.value = "";
      }
    }
    paintList();
    const card = [...listHost.querySelectorAll(".sq-card")].find(c => c.dataset.sqId === pick.id);
    if (card && typeof card.scrollIntoView === "function") {
      card.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    toast(`Picked: "${pick.title}"`, { type: "ok" });
    pickTimer = setTimeout(() => {
      pickedId = null;
      const c = listHost.querySelector(".sq-pick-pulse");
      if (c) c.classList.remove("sq-pick-pulse");
    }, 2200);
  };

  searchInp.addEventListener("input", () => {
    filter.query = searchInp.value;
    paintList();
  });
  sortSel.addEventListener("change", () => {
    filter.sort = sortSel.value;
    paintList();
  });

  paintAll();
}
