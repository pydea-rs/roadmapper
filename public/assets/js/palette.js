// palette.js — Global Command Palette (Ctrl+K / Cmd+K / `/`).
//
// Zero-dependency, keyboard-first search across quick commands, global views,
// roadmaps (Cards & Atlas), days, tasks & sub-tasks, personal notes, and
// catalogued library sources. The in-memory index builds lazily on first open
// and invalidates when notes change or roadmaps reload.

import { getRoadmaps, getSideRoadmaps } from "./registry.js";
import * as store from "./store.js";
import { dayDate, currentDay, taskComplete } from "./stats.js";
import { plainText } from "./atlas.js";
import { getSettings, setSetting } from "./ui.js";
import { listSideQuests, questTypeOf, openQuestModal } from "./sidequests.js";
import { el, fmtDateHuman, fmtMins } from "./util.js";

const GROUP_ORDER = ["Commands", "Views", "Roadmaps", "Sources", "Side Quests", "Days", "Notes", "Tasks"];
const GROUP_BOOST = {
  Commands: 120,
  Views: 110,
  Roadmaps: 100,
  Sources: 70,
  "Side Quests": 65,
  Days: 55,
  Notes: 45,
  Tasks: 25,
};

const INSIGHTS_SCOPE_KEY = "roadmaps_insights_scope";

let cachedIndex = null;
let overlay = null;
let prevFocus = null;
let shortcutInstalled = false;

/** Clear the lazily-built search index (call on note edits or roadmap reloads). */
export function invalidatePaletteIndex() { cachedIndex = null; }

/** True when `target` is an editable control where palette shortcuts must yield. */
export function shouldIgnoreShortcut(target) {
  if (!target || typeof target !== "object") return false;
  const tag = String(target.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  if (typeof target.closest === "function" && target.closest("input, textarea, select, [contenteditable]")) return true;
  return false;
}

function isGateLocked() {
  const lock = document.getElementById("lock");
  if (lock && !lock.hidden) return true;
  const app = document.getElementById("app");
  if (app && app.hidden) return true;
  return false;
}

function toggleTheme() {
  const s = getSettings();
  const cur = s.theme || "auto";
  const next = cur === "dark" ? "light" : cur === "light" ? "dark"
    : (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "light" : "dark");
  setSetting("theme", next);
}

/** Build the searchable palette index across views, commands, roadmaps, days,
 *  tasks/sub-tasks, personal notes, and catalogued library sources. */
export function buildIndex(hooks = {}) {
  const items = [];
  const go = hash => () => {
    window.location.hash = hash;
    if (hooks.onNavigate) hooks.onNavigate(hash);
  };
  const push = it => {
    const titleLow = String(it.title || "").toLowerCase();
    const subLow = String(it.sub || "").toLowerCase();
    const extraLow = String(it.extra || "").toLowerCase();
    items.push({
      ...it,
      titleLow,
      search: `${titleLow} ${subLow} ${extraLow}`.trim(),
    });
  };

  // ---- Quick commands ----
  push({
    kind: "command", group: "Commands", icon: "🗡️",
    title: "New side quest", sub: "Add a personal reading, video, or mini-project",
    extra: "side quest create add reading video project custom",
    action: () => {
      if (hooks.onNewSideQuest) hooks.onNewSideQuest();
      else openQuestModal({ onSaved: () => { if (hooks.onRepaint) hooks.onRepaint(); } });
    },
  });
  push({
    kind: "command", group: "Commands", icon: "🌓",
    title: "Toggle theme", sub: "Switch between light and dark mode",
    extra: "theme dark light appearance mode",
    action: () => toggleTheme(),
  });
  push({
    kind: "command", group: "Commands", icon: "🪞",
    title: "Open weekly review", sub: "Review completed tasks, slipped work, and notes",
    extra: "review digest week reflection",
    action: () => {
      if (hooks.onOpenWeeklyReview) hooks.onOpenWeeklyReview();
      else go("#/today")();
    },
  });
  if (hooks.onOpenWhatsNew) {
    push({
      kind: "command", group: "Commands", icon: "✨",
      title: "What's new — feature guide", sub: "Guided tour of recent features, shortcuts, and options",
      extra: "whats new guide tour help onboarding features shortcuts",
      action: () => hooks.onOpenWhatsNew(),
    });
  }
  push({
    kind: "command", group: "Commands", icon: "📊",
    title: "Insights: All roadmaps", sub: "View combined stats across main and side tracks",
    extra: "insights total all roadmaps scope",
    action: () => {
      try { localStorage.setItem(INSIGHTS_SCOPE_KEY, "__all__"); } catch {}
      const already = window.location.hash === "#/insights";
      go("#/insights")();
      if (already && hooks.onRepaint) hooks.onRepaint();
    },
  });
  if (getSideRoadmaps().length > 0) {
    push({
      kind: "command", group: "Commands", icon: "⚡",
      title: "Insights: Main only", sub: "View stats for core roadmaps only",
      extra: "insights main core roadmaps scope",
      action: () => {
        try { localStorage.setItem(INSIGHTS_SCOPE_KEY, "__main__"); } catch {}
        const already = window.location.hash === "#/insights";
        go("#/insights")();
        if (already && hooks.onRepaint) hooks.onRepaint();
      },
    });
  }

  // ---- Global views ----
  push({ kind: "view", group: "Views", icon: "📅", title: "Go to Today", sub: "Daily digest & effort log", extra: "today home digest", badge: "view", action: go("#/today") });
  push({ kind: "view", group: "Views", icon: "📊", title: "Go to Insights", sub: "Charts, forecast, heatmap & export", extra: "insights analytics stats charts heatmap export", badge: "view", action: go("#/insights") });
  push({ kind: "view", group: "Views", icon: "🔭", title: "Go to Horizon", sub: "Cross-roadmap timetable ahead", extra: "horizon schedule calendar", badge: "view", action: go("#/horizon") });
  push({ kind: "view", group: "Views", icon: "🔖", title: "Go to Bookmarks", sub: "Saved videos & articles", extra: "bookmarks saved links videos articles", badge: "view", action: go("#/bookmarks") });
  push({ kind: "view", group: "Views", icon: "📚", title: "Go to Library", sub: "Unified reading queue & sources", extra: "library reading books papers docs sources", badge: "view", action: go("#/library") });
  push({ kind: "view", group: "Views", icon: "🗡️", title: "Go to Side Quests", sub: "Custom reading, videos & mini-projects", extra: "side quests custom personal reading books videos", badge: "view", action: go("#/sidequests") });

  // ---- Side Quests ----
  for (const sq of listSideQuests()) {
    const t = questTypeOf(sq.type);
    const metaVals = sq.meta ? Object.values(sq.meta).filter(Boolean).join(" ") : "";
    push({
      kind: "sidequest", group: "Side Quests", icon: sq.done ? "✅" : t.icon,
      title: sq.title,
      sub: [t.short, sq.est ? fmtMins(sq.est) : "", sq.dueDate ? `Due ${fmtDateHuman(sq.dueDate)}` : "No deadline"].filter(Boolean).join(" · "),
      extra: `${t.label} ${sq.priority} ${sq.notes || ""} ${metaVals}`,
      badge: sq.done ? "done" : (sq.dueDate ? fmtDateHuman(sq.dueDate) : "quest"),
      action: go("#/sidequests"),
    });
  }

  // ---- Roadmaps (both Cards & Atlas views) + content ----
  for (const rm of getRoadmaps()) {
    const rmTitle = plainText(rm.title || rm.slug);
    const accent = rm.accent || null;

    push({
      kind: "roadmap", group: "Roadmaps", icon: rm.icon || "🗺️", accent,
      title: rmTitle, sub: "Open roadmap · Cards view", extra: `${rm.slug} cards timeline`, badge: "Cards",
      action: () => {
        setSetting("timelineView", "cards");
        const already = window.location.hash === `#/${rm.slug}`;
        go(`#/${rm.slug}`)();
        if (already && hooks.onRepaint) hooks.onRepaint();
      },
    });
    push({
      kind: "roadmap", group: "Roadmaps", icon: rm.icon || "🗺️", accent,
      title: `${rmTitle} — Atlas`, sub: "Open roadmap · Atlas board view", extra: `${rm.slug} atlas board`, badge: "Atlas",
      action: () => {
        setSetting("timelineView", "atlas");
        const already = window.location.hash === `#/${rm.slug}`;
        go(`#/${rm.slug}`)();
        if (already && hooks.onRepaint) hooks.onRepaint();
      },
    });

    // Catalogued library sources
    for (const src of (rm.library || [])) {
      const sTitle = plainText(src.title || src.id);
      push({
        kind: "source", group: "Sources", icon: "📚", accent,
        title: sTitle,
        sub: [src.by, rmTitle, src.edition].filter(Boolean).join(" · "),
        extra: `${src.kind || ""} ${src.free ? "free" : "paid"} ${src.id}`,
        badge: src.kind || "source",
        action: () => {
          if (src.url) window.open(src.url, "_blank", "noopener,noreferrer");
          else go(`#/${rm.slug}`)();
        },
      });
    }

    // Days, notes, tasks & sub-tasks
    for (const day of rm.days) {
      const eff = dayDate(rm, rm.slug, day);
      const dayTitle = plainText(day.title || day.id);
      const theme = plainText(day.theme || "");
      const dateBadge = eff ? fmtDateHuman(eff) : "";

      push({
        kind: "day", group: "Days", icon: "📆", accent,
        title: dayTitle,
        sub: theme ? `${rmTitle} · ${theme}` : rmTitle,
        extra: `${rm.slug} ${day.id} ${eff || ""}`,
        badge: dateBadge,
        action: go(`#/${rm.slug}/${day.id}`),
      });

      const noteTxt = (store.getNote(rm.slug, day.id) || "").trim();
      if (noteTxt) {
        const snippet = noteTxt.replace(/\s+/g, " ").slice(0, 120);
        push({
          kind: "note", group: "Notes", icon: "📝", accent,
          title: `Note: ${dayTitle}`,
          sub: `${rmTitle} · ${snippet}`,
          extra: noteTxt,
          badge: dateBadge,
          action: go(`#/${rm.slug}/${day.id}`),
        });
      }

      for (const task of day.tasks) {
        const tLabel = plainText(task.lead || task.label || task.id);
        const done = task.subs ? taskComplete(rm.slug, task) : store.isDone(rm.slug, task.id);
        const destDayId = currentDay(rm, rm.slug, task) || day.id;
        push({
          kind: "task", group: "Tasks", icon: done ? "✅" : (task.optional ? "★" : "▫️"), accent,
          title: tLabel,
          sub: `${rmTitle} · ${dayTitle}` + (task.est ? ` · ${fmtMins(task.est)}` : ""),
          extra: `${task.cat || ""} ${task.optional ? "bonus optional" : ""} ${task.id}`,
          badge: done ? "done" : dateBadge,
          action: go(`#/${rm.slug}/${destDayId}`),
        });

        if (task.subs) {
          for (const sub of task.subs) {
            const sLabel = plainText(sub.lead || sub.label || sub.id);
            const sDone = store.isDone(rm.slug, sub.id);
            push({
              kind: "subtask", group: "Tasks", icon: sDone ? "✅" : "·", accent,
              title: sLabel,
              sub: `${rmTitle} · ${dayTitle}` + (sub.est ? ` · ${fmtMins(sub.est)}` : ""),
              extra: `${sub.cat || ""} ${tLabel} ${sub.id}`,
              badge: sDone ? "done" : dateBadge,
              action: go(`#/${rm.slug}/${destDayId}`),
            });
          }
        }
      }
    }
  }

  return items;
}

/** Simple subsequence check (all chars of `needle` appear in order in `hay`). */
function isSubseq(needle, hay) {
  let j = 0;
  for (let i = 0; i < hay.length && j < needle.length; i++) {
    if (hay[i] === needle[j]) j++;
  }
  return j === needle.length;
}

/** Score an indexed item against a raw query string. Returns 0 when no match. */
export function scoreItem(item, rawQuery) {
  const q = String(rawQuery || "").trim().toLowerCase();
  if (!q) return GROUP_BOOST[item.group] || 1;

  const t = item.titleLow;
  const boost = GROUP_BOOST[item.group] || 0;
  let score = 0;

  if (t === q) score = 1200;
  else if (t.startsWith(q)) score = 900;
  else {
    const idx = t.indexOf(q);
    if (idx > 0) {
      const atBoundary = /[\s\-_—:()/.]/.test(t[idx - 1]);
      score = atBoundary ? 700 : 550;
    } else if (item.search.includes(q)) {
      score = 380;
    } else {
      const tokens = q.split(/\s+/).filter(Boolean);
      if (tokens.length > 1 && tokens.every(tok => item.search.includes(tok))) {
        score = 300;
        for (const tok of tokens) {
          if (t.includes(tok)) score += 45;
          if (t.startsWith(tok)) score += 25;
        }
      } else if (q.length >= 2 && isSubseq(q, t)) {
        score = 120;
      }
    }
  }
  if (!score) return 0;
  // Slightly prefer shorter, tighter titles on ties
  return score + boost - Math.min(40, Math.floor(t.length / 8));
}

/** Return top matching items sorted by descending score (default view shows
 *  Commands, Views, and Roadmaps cleanly when query is empty). */
export function searchIndex(index, query, limit = 40) {
  const q = String(query || "").trim();
  if (!q) {
    const defaults = index.filter(it =>
      it.group === "Commands" || it.group === "Views" || it.group === "Roadmaps");
    return defaults.slice(0, limit);
  }
  const scored = [];
  for (const item of index) {
    const s = scoreItem(item, q);
    if (s > 0) scored.push({ item, s });
  }
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, limit).map(x => x.item);
}

export function isPaletteOpen() { return !!overlay; }

export function closePalette() {
  if (!overlay) return;
  const toRestore = prevFocus;
  overlay.remove();
  overlay = null;
  prevFocus = null;
  if (toRestore && typeof toRestore.focus === "function") {
    try { toRestore.focus(); } catch {}
  }
}

/** Open the command palette overlay. */
export function openPalette(hooks = {}) {
  if (overlay) {
    const inp = overlay.querySelector(".pal-input");
    if (inp) inp.focus();
    return;
  }
  if (isGateLocked()) return;

  prevFocus = document.activeElement;
  if (!cachedIndex) cachedIndex = buildIndex(hooks);

  const root = el("div.pal-overlay", { role: "dialog", "aria-modal": "true", "aria-label": "Command palette" });
  const scrim = el("div.pal-scrim");
  scrim.addEventListener("click", closePalette);

  const panel = el("div.pal-panel");
  const head = el("div.pal-head");
  head.append(el("span.pal-ico", { text: "⌘", "aria-hidden": "true" }));
  const input = el("input.pal-input", {
    type: "search",
    placeholder: "Search tasks, days, notes, sources, or run a command…",
    "aria-label": "Command palette search",
    autocomplete: "off",
    spellcheck: "false",
  });
  const escHint = el("button.pal-esc", { type: "button", text: "Esc", "aria-label": "Close command palette" });
  escHint.addEventListener("click", closePalette);
  head.append(input, escHint);

  const list = el("div.pal-list", { role: "listbox", "aria-label": "Search results" });
  const foot = el("div.pal-foot", { text: "↑↓ navigate · ↵ open · esc close" });
  panel.append(head, list, foot);
  root.append(scrim, panel);
  document.body.append(root);
  overlay = root;

  let results = [];
  let active = 0;

  const setActive = idx => {
    const rows = [...list.querySelectorAll(".pal-item")];
    if (!rows.length) { active = 0; return; }
    active = ((idx % rows.length) + rows.length) % rows.length;
    rows.forEach((r, i) => {
      const on = i === active;
      r.classList.toggle("active", on);
      r.setAttribute("aria-selected", on ? "true" : "false");
    });
    const elActive = rows[active];
    if (elActive && typeof elActive.scrollIntoView === "function") {
      try { elActive.scrollIntoView({ block: "nearest" }); } catch {}
    }
  };

  const runItem = idx => {
    const item = results[idx];
    if (!item) return;
    closePalette();
    if (typeof item.action === "function") item.action();
  };

  const renderList = () => {
    results = searchIndex(cachedIndex, input.value, 40);
    active = 0;
    list.innerHTML = "";

    if (!results.length) {
      list.append(el("div.pal-empty", { text: "No matches found." }));
      return;
    }

    // Group results cleanly while preserving GROUP_ORDER for empty query and
    // encounter order (best match first) for typed queries.
    const byGroup = new Map();
    results.forEach((item, flatIdx) => {
      if (!byGroup.has(item.group)) byGroup.set(item.group, []);
      byGroup.get(item.group).push({ item, flatIdx });
    });

    const orderedGroups = input.value.trim()
      ? [...byGroup.keys()]
      : GROUP_ORDER.filter(g => byGroup.has(g));

    // Reassign flat index in rendered order so ArrowDown/Enter match visual order
    const orderedResults = [];
    for (const grp of orderedGroups) {
      list.append(el("div.pal-group", { text: grp }));
      for (const { item } of byGroup.get(grp)) {
        const idx = orderedResults.length;
        orderedResults.push(item);
        const row = el("button.pal-item", {
          type: "button",
          role: "option",
          dataset: { idx: String(idx) },
          "aria-selected": idx === 0 ? "true" : "false",
        });
        row.append(el("span.pal-item-ico", { text: item.icon || "•", "aria-hidden": "true" }));
        if (item.accent) {
          const dot = el("i.pal-dot", { "aria-hidden": "true" });
          dot.style.background = item.accent;
          row.append(dot);
        }
        const txt = el("span.pal-item-txt");
        txt.append(el("span.pal-item-t", { text: item.title }));
        if (item.sub) txt.append(el("span.pal-item-s", { text: item.sub }));
        row.append(txt);
        if (item.badge) row.append(el("span.pal-badge", { text: item.badge }));
        row.addEventListener("mouseenter", () => setActive(idx));
        row.addEventListener("click", () => runItem(idx));
        list.append(row);
      }
    }
    results = orderedResults;
    setActive(0);
  };

  input.addEventListener("input", renderList);
  input.addEventListener("keydown", e => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive(active + 1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive(active - 1); }
    else if (e.key === "Enter") { e.preventDefault(); runItem(active); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closePalette(); }
  });

  renderList();
  try { input.focus(); } catch {}
}

/** Register the global Ctrl+K / Cmd+K / `/` listener once. */
export function installPaletteShortcut(hooks = {}) {
  if (shortcutInstalled) return;
  shortcutInstalled = true;
  document.addEventListener("keydown", e => {
    if (isGateLocked()) return;
    const isModK = (e.ctrlKey || e.metaKey) && !e.altKey && String(e.key || "").toLowerCase() === "k";
    const isSlash = e.key === "/" && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!isModK && !isSlash) return;

    if (isPaletteOpen()) {
      if (isModK) { e.preventDefault(); closePalette(); }
      return;
    }
    if (shouldIgnoreShortcut(e.target)) return;
    e.preventDefault();
    openPalette(hooks);
  });
}
