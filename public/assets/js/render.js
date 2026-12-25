// render.js — turn a normalized roadmap + computed stats into the interactive
// view: hero, stats strip, objective meters, milestone rail, timeline
// (month → week → day cards), task rows, soft items, grouped tasks, extras.
//
// On a tick/move the whole view is rebuilt (cheap at this scale) while open day
// cards and scroll position are preserved, so it stays smooth and correct.

import * as store from "./store.js";
import { computeAll, currentDay, carriedFrom, dayDate, taskProgress, taskComplete } from "./stats.js";
import { getRoadmaps, getMainRoadmaps, getSideRoadmaps } from "./registry.js";
import { makeDraggable, installDayDrop, openMovePicker } from "./moves.js";
import { openDayMenu } from "./daymenu.js";
import { checkIcon, toast, getSettings, setSetting, inputModal, openModal } from "./ui.js";
import { finderPanel } from "./finder.js";
import { todaySideQuestsPanel, resetSideQuestRailState } from "./sidequests.js";
import { interludesAfter, interludeUrl } from "./interludes.js";
import { atlasBoard, refreshLens, closeLens } from "./atlas.js";
import {
  activityByDate, dayEffort, trailingAvg, weekDelta, series, tasksDoneOn,
  weeklyReview, weeklyReviewMarkdown,
} from "./activity.js";
import { dueRecallQueue, recallSummary, gradeCard, getCardState, saveCardState, fmtInterval } from "./recall.js";
import { timerButton } from "./timer.js";
import { openCatchupModal } from "./rebalance.js";
import { activePauses, baseDayDate, shiftByPauses, pauseBanner } from "./pause.js";
import {
  $$, el, escapeHtml, fmtMins, todayStr, fmtDateHuman, relDay, dowOf,
  monthLabel, daysBetween, addDays, parseDate,
} from "./util.js";

let hooks = {};                        // { exportRoadmap, importRoadmap }
export function setRenderHooks(h) { hooks = h; }

let cur = null;                        // { rm, mount }
let lastToggled = null;
let lastToggledHost = null;            // day the ticked row lives on (a moved task renders at BOTH ends → scope the pop to the clicked copy)
let celebrateDay = null;               // dayId whose actual just hit 100% (fire confetti)
let revealedDays = new Set();          // day ids already slid into view (this roadmap session)
let dayRevealIO = null;                // live scroll-reveal observer; disconnected each paint
let effortDate = null;                 // selected date in the Today effort panel (null → today)
let pendingEffortDate = null;          // one-shot date requested by another view (e.g. heatmap click)

/** Queue a YYYY-MM-DD date for the next renderToday() call (consumed once). */
export function setPendingEffortDate(dateStr) {
  pendingEffortDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr || "") ? dateStr : null;
}
let finderAutoOnce = false;            // true only right after a fresh Today open → one silent auto-search
let msResizeHandler = null;            // the milestone slideshow's live resize listener (one at a time)

// Which parent tasks are expanded to show their sub-tasks. Keyed by slug+id so the
// same task open in the timeline and the Today digest share one state; it survives
// tick rerenders (which rebuild the DOM) but resets on a full reload.
const expandedTasks = new Set();
const taskKey = (slug, id) => `${slug}\x00${id}`;
const msIndex = new Map();              // slug → active milestone-carousel index; survives tick rerenders
const openBonus = new Set();            // "slug\x00dayId" keys whose bonus disclosure is expanded; survives tick rerenders

/** Tick (or clear) every leaf of a parent task at once. */
function setAllSubs(slug, task, done) {
  for (const leaf of (task.subs || [task])) store.setTask(slug, leaf.id, done);
}

/* ------------------------------------------------------------------ *
 *  Resting-hover flourish on day cards
 *  When the pointer sits still on a day card for ~0.8s — or a finger is
 *  held on it — the card does a gentle "bubble" breathe (.settled, styled
 *  in roadmap.css). ANY movement re-arms the timer (stale = no movement);
 *  moving off, leaving the window, or releasing a press clears it. Bound
 *  once via delegation on document so it survives card re-renders, and
 *  gated on motionOK so it stays silent when motion is turned off.
 * ------------------------------------------------------------------ */
let restCard = null, restTimer = null;
function restClear() {
  if (restTimer) { clearTimeout(restTimer); restTimer = null; }
  if (restCard) { restCard.classList.remove("settled"); restCard = null; }
}
function restArm(card) {
  if (!motionOK()) return;
  if (card !== restCard) { if (restCard) restCard.classList.remove("settled"); restCard = card; }
  else card.classList.remove("settled");         // same card but the pointer moved → un-settle, re-time
  if (restTimer) clearTimeout(restTimer);
  restTimer = setTimeout(() => { if (restCard) restCard.classList.add("settled"); }, 800);
}
export function initDayRest() {
  const cardUnder = e => (e.target && e.target.closest) ? e.target.closest(".day") : null;
  document.addEventListener("pointermove", e => {
    const card = cardUnder(e);
    if (card) restArm(card); else if (restCard) restClear();
  }, { passive: true });
  // touch-hold (and mouse press-and-hold): a still finger fires no pointermove, so arm on down
  document.addEventListener("pointerdown", e => { const c = cardUnder(e); if (c) restArm(c); }, { passive: true });
  for (const ev of ["pointerup", "pointercancel"]) document.addEventListener(ev, restClear, { passive: true });
  document.documentElement.addEventListener("mouseleave", restClear);   // pointer left the window
}

/* Is animation allowed right now? (respects the in-app + OS motion prefs) */
function motionOK() {
  if (document.documentElement.getAttribute("data-motion") === "off") return false;
  return !window.matchMedia || !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
/* Scroll-reveal is a separate, independently-toggleable animation: it needs
 * motion on AND its own switch on AND IntersectionObserver support (progressive
 * enhancement — without it, cards just render in place). */
function dayRevealOK() {
  return motionOK() && getSettings().dayReveal !== "off" && typeof IntersectionObserver !== "undefined";
}

/* open-card state, persisted per roadmap */
const openKey = slug => `roadmaps_open_${slug}`;
function loadOpen(slug) {
  try { const a = JSON.parse(localStorage.getItem(openKey(slug)) || "null");
    if (Array.isArray(a)) return new Set(a); } catch {}
  return null;
}
function saveOpen(slug, set) { try { localStorage.setItem(openKey(slug), JSON.stringify([...set])); } catch {} }

export function renderRoadmap(rm, mount, { animate = true } = {}) {
  cur = { rm, mount };
  revealedDays = new Set();              // fresh entrance → cards may reveal again as you scroll
  let open = loadOpen(rm.slug);
  if (!open) { open = new Set(); const ts = todayStr();
    const t = rm.days.find(d => dayDate(rm, rm.slug, d) === ts);
    if (t) open.add(t.id); else { const up = rm.days.find(d => dayDate(rm, rm.slug, d) >= ts); if (up) open.add(up.id); } }
  paint(rm, mount, open, animate);       // full open → play the entrance cascade (unless a crossfade owns it)
}

/** A global view (Today / Insights / Bookmarks) is taking over the shared mount:
 *  forget the roadmap that was drawn there, and drop its identity colour from the
 *  mount. Otherwise a late rerender() (a toast's Undo, a move dialog finishing) would
 *  paint that roadmap over the global view, and its accent would tint the global view. */
export function releaseView(mount) {
  cur = null;
  closeLens(true);
  if (mount && mount.style) for (const p of ["--accent", "--accent-soft", "--accent-ink"]) mount.style.removeProperty(p);
  if (mount && mount.classList) mount.classList.remove("wide");
}

function rerender() {
  if (!cur || !cur.mount.isConnected) return;
  // The open-card set lives in the DOM only while cards are drawn; in the Atlas there
  // are no cards, so reading the DOM would forget every open card.
  const open = cur.mount.querySelector(".timeline") ? new Set($$open()) : (loadOpen(cur.rm.slug) || new Set());
  paint(cur.rm, cur.mount, open, false); // in-place update → no cascade (stable on ticks)
}

/* ================================================================== *
 *  Journey layout: the day cards, or the compact Atlas
 * ================================================================== */
const journeyView = () => (getSettings().timelineView === "atlas" ? "atlas" : "cards");

/** The day the user is on: today's, else the next one ahead, else the last. */
export function currentDayOf(rm) {
  const ts = todayStr();
  const eff = d => dayDate(rm, rm.slug, d);
  const byDate = [...rm.days].sort((a, b) => (eff(a) < eff(b) ? -1 : eff(a) > eff(b) ? 1 : 0));
  return byDate.find(d => eff(d) === ts) || byDate.find(d => eff(d) >= ts) || byDate[byDate.length - 1] || null;
}

/** Bring a day into view in whichever layout is drawn. Cards open the day's card;
 *  the Atlas scrolls to its column and flashes it. Returns false when not found. */
export function revealDay(dayId, { block = "center", behavior = "auto", open = true } = {}) {
  if (!cur || !dayId) return false;
  const card = cur.mount.querySelector(`.day[data-day="${cssEsc(dayId)}"]`);
  if (card) {
    if (open && !card.classList.contains("open")) {
      const head = card.querySelector(".day-head");
      if (head) head.click(); else card.classList.add("open");
    }
    card.scrollIntoView({ block, behavior });
    return true;
  }
  const col = cur.mount.querySelector(`[data-atlas-day="${cssEsc(dayId)}"]`);
  if (!col) return false;
  const plateEl = col.closest(".plate") || col;
  plateEl.scrollIntoView({ block: block === "center" ? "center" : "start", behavior });
  if (motionOK()) {
    col.classList.remove("flash");
    void col.offsetWidth;                            // restart the animation
    col.classList.add("flash");
    col.addEventListener("animationend", () => col.classList.remove("flash"), { once: true });
  }
  return true;
}

/* The sticky bar above the journey: what it holds, and the Cards ⇄ Atlas switch. */
function journeyBar(rm, mode) {
  const bar = el("div.jbar");
  const lead = el("div.jbar-lead");
  lead.append(el("span.jbar-title", { text: "Journey" }));
  const tasks = rm.days.reduce((n, d) => n + d.tasks.filter(t => !t.optional).length, 0);
  lead.append(el("span.jbar-sub", { text: `${rm.days.length} days · ${rm.weeks.length} weeks · ${tasks} tasks` }));
  bar.append(lead);

  const now = el("button.jbar-now", { type: "button", title: "Jump to the day you're on", html: `${nowIcon()}<span>Now</span>` });
  now.addEventListener("click", () => { const d = currentDayOf(rm); if (d) revealDay(d.id, { behavior: motionOK() ? "smooth" : "auto" }); });
  bar.append(now);

  const seg = el("div.jview" + (atlasEnter ? ".switched" : ""), { role: "group", "aria-label": "Journey layout", dataset: { mode } });
  seg.append(el("span.jview-thumb", { "aria-hidden": "true" }));
  const opt = (val, label, icon, hint) => {
    const b = el("button.jview-btn" + (mode === val ? ".on" : ""), { type: "button",
      "aria-pressed": mode === val ? "true" : "false", title: hint, dataset: { view: val }, html: `${icon}<span>${label}</span>` });
    b.addEventListener("click", () => setJourneyView(val));
    return b;
  };
  seg.append(opt("cards", "Cards", cardsIcon(), "Day cards — full detail, one day at a time"));
  seg.append(opt("atlas", "Atlas", atlasIcon(), "Atlas — every week, day and task on one board"));
  bar.append(seg);
  return bar;
}

/** Switch the journey layout in place. The days on screen travel to their spot in the
 *  other layout (a shared-element view transition), and the view stays on the same
 *  part of the journey; without transitions support the new layout assembles itself. */
export function setJourneyView(mode, { focusDay = null } = {}) {
  mode = mode === "atlas" ? "atlas" : "cards";
  if (!cur || !cur.mount.isConnected || journeyView() === mode) return;
  const { mount } = cur;
  const main = document.getElementById("main");
  closeLens(true);

  const before = visibleDays(mount);
  const body = mount.querySelector(".timeline, .atlas");
  // still up in the hero/stats? then stay there; otherwise keep the same days in view
  const nearTop = !body || !main || body.getBoundingClientRect().top > main.getBoundingClientRect().top + 90;
  const anchor = before.length ? before[0].id : null;

  const apply = animateIn => {
    setSetting("timelineView", mode);
    atlasEnter = animateIn;
    rerender();
    atlasEnter = false;
    if (focusDay) revealDay(focusDay, { block: "center" });
    else if (!nearTop && anchor) revealDay(anchor, { block: "start", open: false });
  };

  const canMorph = motionOK() && typeof document.startViewTransition === "function" && main;
  if (!canMorph) { apply(motionOK()); return; }

  // name the days on screen so each one travels to its new place, in reading order
  const names = new Set();
  let stagger = "";
  before.slice(0, 16).forEach(({ id, node }, i) => {
    node.style.viewTransitionName = `jv-${id}`; names.add(id);
    const sel = ["group", "old", "new"].map(p => `::view-transition-${p}(jv-${id})`).join(",");
    stagger += `${sel}{animation-delay:${i * 22}ms}`;
  });
  const staggerEl = el("style", { text: stagger });
  document.head.append(staggerEl);
  const root = document.documentElement;
  root.classList.add("jv-morph");
  let vt;
  try {
    vt = document.startViewTransition(() => {
      apply(false);
      if (!cur) return;
      for (const { id, node } of visibleDays(cur.mount)) if (names.has(id)) node.style.viewTransitionName = `jv-${id}`;
    });
  } catch { root.classList.remove("jv-morph"); staggerEl.remove(); apply(true); return; }
  const cleanup = () => {
    root.classList.remove("jv-morph");
    staggerEl.remove();
    if (cur) cur.mount.querySelectorAll(".day, .aday").forEach(n => { n.style.viewTransitionName = ""; });
  };
  vt.finished.then(cleanup, cleanup);
}
let atlasEnter = false;             // the next paint follows a layout switch without view transitions: animate it

/* Day elements (cards or Atlas columns) currently inside the #main viewport, top first. */
function visibleDays(mount) {
  const main = document.getElementById("main");
  if (!main) return [];
  const mr = main.getBoundingClientRect();
  const nodes = mount.querySelectorAll(".day[data-day], .aday[data-atlas-day]");
  const out = [];
  for (const n of nodes) {
    const r = n.getBoundingClientRect();
    if (r.height && r.bottom > mr.top + 60 && r.top < mr.bottom) out.push({ id: n.dataset.day || n.dataset.atlasDay, node: n, top: r.top, left: r.left });
  }
  return out.sort((a, b) => a.top - b.top || a.left - b.left);
}
function $$open() {
  return [...document.querySelectorAll(".day.open")].map(d => d.dataset.day);
}

/* ---- scroll-reveal for day cards --------------------------------------
 * Day cards slide in (alternating from the left / right) as they scroll into
 * the timeline. Correct-by-construction:
 *  - Cheap: one IntersectionObserver (root = the #main scroll area), no scroll
 *    handler, no per-frame work. Cards are unobserved the moment they reveal.
 *  - Repaint-safe: a `revealedDays` set survives tick rerenders, so already-seen
 *    cards snap straight to their final state — the visible list never re-animates
 *    when you tick a task. Only not-yet-seen cards below the fold are observed.
 *  - Motion-safe: the hidden start-state is applied in JS, never in blanket CSS,
 *    so with reveal (or motion) off, cards are simply never hidden.
 *  - Leak-free: the previous observer is disconnected on every paint; `will-change`
 *    is set only while a card is actually animating, then cleared. */
function setupDayReveal(mount) {
  if (dayRevealIO) { dayRevealIO.disconnect(); dayRevealIO = null; }
  if (!dayRevealOK()) return;                       // off → cards already render in place
  const root = document.getElementById("main");
  const pending = [];
  mount.querySelectorAll(".day").forEach((card, i) => {
    if (revealedDays.has(card.dataset.day)) return; // already shown this session → leave visible
    const fromRight = i % 2;                          // alternate the side each card enters from
    card.style.setProperty("--rv-x", (fromRight ? 72 : -72) + "px");
    card.style.setProperty("--rv-r", (fromRight ? 2.4 : -2.4) + "deg");   // slight lean-in
    card.classList.add("rv-init");
    pending.push(card);
  });
  if (!pending.length) return;
  dayRevealIO = new IntersectionObserver((entries, obs) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      obs.unobserve(e.target);
      revealedDays.add(e.target.dataset.day);
      revealCard(e.target);
    }
  }, { root, rootMargin: "0px 0px -8% 0px", threshold: 0.04 });
  for (const c of pending) dayRevealIO.observe(c);
}
function revealCard(card) {
  card.style.willChange = "opacity, transform";     // promote only while animating
  requestAnimationFrame(() => {
    card.classList.add("rv-show");
    const done = e => {
      if (e && e.propertyName !== "transform") return;   // wait for the longer track
      card.classList.remove("rv-init", "rv-show");
      card.style.removeProperty("--rv-x");
      card.style.removeProperty("--rv-r");
      card.style.willChange = "";                   // drop the layer → no lingering cost
      card.removeEventListener("transitionend", done);
    };
    card.addEventListener("transitionend", done);
  });
}

/* ================================================================== *
 *  Cross-roadmap "Today" — one digest of everything due today (and
 *  anything overdue) across every roadmap. Rendered at #/today. Ticking
 *  here writes through to the DB just like the timeline does.
 * ================================================================== */
export function renderToday(mount) {
  releaseView(mount);
  effortDate = pendingEffortDate || todayStr();  // default to today; consume one-shot jump if set
  pendingEffortDate = null;
  finderAutoOnce = true;                         // a fresh open earns one silent auto-search
  resetSideQuestRailState("today");              // Overdue / Permanents start collapsed on fresh open
  drawToday(mount);
}

function drawToday(mount) {
  const today = todayStr();
  if (!effortDate || effortDate > today) effortDate = today;   // never the future
  mount.innerHTML = "";
  const view = el("div.today-view");

  const heroEl = el("div.hero.today-hero");
  const top = el("div.hero-top");
  top.append(el("div.hero-ico", { text: "📅" }));
  const tb = el("div");
  tb.append(el("h1", { text: "Today" }));
  tb.append(el("p.sub", { text: `${fmtDateHuman(today)} ${today.slice(0, 4)} · across all roadmaps` }));
  top.append(tb);
  const actions = el("div.hero-actions");
  const revBtn = el("button.btn.sm.ghost.today-review-btn", { type: "button", text: "Weekly review" });
  revBtn.onclick = () => openWeeklyReview();
  actions.append(revBtn);
  top.append(actions);
  heroEl.append(top);
  view.append(heroEl);

  const pBanner = pauseBanner(today, { onChange: () => drawToday(mount) });
  if (pBanner) view.append(pBanner);

  // Subtle Sun/Mon weekly-review nudge (dismissible per calendar week via localStorage)
  const dow = parseDate(today).getDay();
  const promptKey = weekReviewKey(today);
  let dismissed = false;
  try { dismissed = localStorage.getItem(REVIEW_DISMISS_KEY) === promptKey; } catch {}
  if ((dow === 0 || dow === 1) && !dismissed) {
    const banner = el("div.review-banner");
    banner.append(el("span.rb-ico", { text: "🪞" }));
    banner.append(el("span.rb-text", { text: dow === 1 ? "Start of the week — ready for last week's review?" : "End of the week — take 2 minutes to review your progress." }));
    const openB = el("button.btn.sm.primary", { type: "button", text: "Open review" });
    openB.onclick = () => openWeeklyReview(dow === 1 ? "last" : "this");
    const disB = el("button.icon-btn.rb-dismiss", { type: "button", title: "Dismiss for this week", "aria-label": "Dismiss weekly review prompt", text: "×" });
    disB.onclick = () => {
      try { localStorage.setItem(REVIEW_DISMISS_KEY, promptKey); } catch {}
      banner.remove();
      const rail = view.querySelector(".today-rail") || view.querySelector(".finder-panel");
      if (rail) {
        const leftRows = [...view.children].filter(c => c !== rail && !c.classList.contains("today-hero")).length;
        rail.style.gridRow = `2 / span ${Math.max(1, leftRows)}`;
      }
    };
    banner.append(openB, disB);
    view.append(banner);
  }

  // effort panel — your development over time (date-selectable, cross-roadmap)
  view.append(effortPanel(mount));

  // Right rail: "Watch / read next" finder, with Today's Side Quests right below it.
  // On desktop CSS floats the rail into a sticky column; on mobile it stacks cleanly.
  const fgroups = finderGroups(today);
  const finderAuto = finderAutoOnce;   // consume the one-shot regardless of whether
  finderAutoOnce = false;              // a finder renders this pass (can't stay armed)
  const railEl = el("div.today-rail");
  view.classList.add("has-rail");
  let finderEl = null;
  if (fgroups.length) {
    view.classList.add("has-finder");
    // autoRun only on a fresh open (renderToday); a tick-triggered redraw reuses
    // the already-found card instead of firing another search.
    finderEl = finderPanel({ groups: fgroups, autoRun: finderAuto, today });
    railEl.append(finderEl);
  }
  railEl.append(todaySideQuestsPanel({ today, host: "today", onChange: () => drawToday(mount) }));
  view.append(railEl);

  // Main track digest, then the Side track digest under its own divider. The two
  // groups never share a summary line, so side progress stays visually separate —
  // the same principle their stats follow everywhere else.
  const main = collectDue(getMainRoadmaps(), today, mount);
  const side = collectDue(getSideRoadmaps(), today, mount);

  // Surface Catch-up planner button in Today hero only when overdue tasks exist
  if (main.overdueN + side.overdueN > 0) {
    const catchBtn = el("button.btn.sm.ghost.today-catchup-btn", {
      type: "button",
      text: `Catch-up (${main.overdueN + side.overdueN})`,
      title: "Propose a balanced catch-up plan for overdue tasks",
    });
    catchBtn.onclick = () => openCatchupModal({ onApplied: () => drawToday(mount) });
    actions.prepend(catchBtn);
  }

  view.append(todaySummary(main, false));

  if (!main.cards.length && !side.cards.length) {
    const empty = el("div.center-note", { style: "padding:var(--s8)" });
    empty.append(el("div.big", { text: "✅" }));
    empty.append(document.createTextNode("Nothing scheduled today. Enjoy the breather — or open a roadmap and pull something forward."));
    view.append(empty);
  } else {
    main.cards.forEach(c => view.append(c));
    if (side.cards.length) {
      view.append(sideDivider());
      view.append(todaySummary(side, true));
      side.cards.forEach(c => view.append(c));
    }
  }

  // Spaced repetition recall — unlocked cards from all roadmaps (SM-2 queue).
  const recall = recallReview(today, 4, () => drawToday(mount));
  if (recall) view.append(recall);

  // Desktop rail: span exactly the rows the left column uses. (A huge fixed span
  // like `span 999` creates hundreds of empty implicit rows, adding blank scroll.)
  if (railEl) {
    const leftRows = [...view.children].filter(c => c !== railEl && !c.classList.contains("today-hero")).length;
    railEl.style.gridRow = `2 / span ${Math.max(1, leftRows)}`;
  }

  mount.append(view);
}

const REVIEW_DISMISS_KEY = "roadmaps_review_dismissed";
function weekReviewKey(dateStr) {
  const d = parseDate(dateStr);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function openWeeklyReview(initialWhich = "this") {
  const today = todayStr();
  let which = initialWhich === "last" ? "last" : "this";
  let lastRev = null;
  const wrap = el("div.wr-modal");
  const seg = el("div.seg.wr-seg", { role: "group", "aria-label": "Review week" });
  const content = el("div.wr-content");

  const toPlain = html => {
    const tpl = document.createElement("template");
    tpl.innerHTML = String(html || "");
    return tpl.content.textContent.replace(/\s+/g, " ").trim();
  };

  let modalCtrl = null;
  const paint = () => {
    for (const b of seg.children) {
      const on = b.dataset.which === which;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
    }
    const rev = weeklyReview(today, which);
    lastRev = rev;
    content.innerHTML = "";
    content.append(el("div.wr-range", { text: `${fmtDateHuman(rev.start)}, ${rev.start.slice(0, 4)} – ${fmtDateHuman(rev.end)}, ${rev.end.slice(0, 4)}` }));

    const strip = el("div.wr-stats");
    const stat = (k, v, sub) => el("div.wr-stat", {},
      el("span.wr-k", { text: k }),
      el("b.wr-v", { text: v }),
      sub ? el("span.wr-s", { text: sub }) : null,
    );
    strip.append(
      stat("Completed", fmtMins(rev.minsTotal), `${rev.tasksDone} task${rev.tasksDone === 1 ? "" : "s"} · ${rev.activeDays}d active`),
      stat("Main / Side", `${fmtMins(rev.mainMins)}`, rev.sideMins ? `+ ${fmtMins(rev.sideMins)} side` : "no side mins"),
      stat("Bonus", `${rev.bonusTasks}`, rev.bonusMins ? fmtMins(rev.bonusMins) : "optional"),
      stat("Best day", rev.bestDay ? fmtMins(rev.bestDay.mins) : "—", rev.bestDay ? fmtDateHuman(rev.bestDay.date) : "no activity"),
    );
    content.append(strip);

    // Slipped tasks
    const slSec = el("div.wr-sec");
    slSec.append(el("h4", { text: `Slipped tasks (${rev.slipped.length})` }));
    if (!rev.slipped.length) {
      slSec.append(el("p.wr-empty", { text: "Nothing slipped in this week." }));
    } else {
      const list = el("ul.wr-list");
      for (const s of rev.slipped) {
        const a = el("a.wr-link", { href: `#/${s.slug}/${s.curDayId}` });
        a.append(el("span.wr-ico", { text: s.icon || "•" }));
        a.append(el("span.wr-lbl", { text: `${toPlain(s.dayTitle)} — ${toPlain(s.label)}` }));
        a.append(el("span.wr-meta", { text: `${fmtDateHuman(s.origDate)}${s.est ? ` · ${fmtMins(s.est)}` : ""}` }));
        a.addEventListener("click", () => modalCtrl && modalCtrl.close());
        list.append(el("li", {}, a));
      }
      slSec.append(list);
    }
    content.append(slSec);

    // Personal notes
    const nSec = el("div.wr-sec");
    nSec.append(el("h4", { text: `Personal notes (${rev.notes.length})` }));
    if (!rev.notes.length) {
      nSec.append(el("p.wr-empty", { text: "No notes written for days in this week." }));
    } else {
      for (const n of rev.notes) {
        const card = el("div.wr-note");
        const head = el("a.wr-note-head", { href: `#/${n.slug}/${n.dayId}`, text: `${n.icon ? n.icon + " " : ""}${toPlain(n.roadmap)} · ${toPlain(n.dayTitle)} (${fmtDateHuman(n.date)})` });
        head.addEventListener("click", () => modalCtrl && modalCtrl.close());
        card.append(head, el("blockquote", { text: n.text }));
        nSec.append(card);
      }
    }
    content.append(nSec);

    // Lightweight next-week planning checklist (ephemeral, no DB writes)
    const pSec = el("div.wr-sec");
    pSec.append(el("h4", { text: "Plan next week" }));
    const planItems = [
      rev.slipped.length ? `Reschedule or finish ${rev.slipped.length} slipped task${rev.slipped.length === 1 ? "" : "s"}` : "Confirm upcoming schedule is realistic",
      "Check heavy days in Horizon (#/horizon)",
      "Pick one focus goal for Monday",
    ];
    for (const label of planItems) {
      pSec.append(el("label.wr-check", {}, el("input", { type: "checkbox" }), el("span", { text: label })));
    }
    content.append(pSec);
  };

  for (const [val, label] of [["this", "This week"], ["last", "Last week"]]) {
    const b = el("button.seg-btn", { type: "button", text: label, dataset: { which: val } });
    b.onclick = () => { if (which !== val) { which = val; paint(); } };
    seg.append(b);
  }
  wrap.append(seg, content);
  paint();

  modalCtrl = openModal({
    title: "Weekly review",
    subtitle: "Live reflection derived from your completions, schedule, and notes.",
    icon: "🪞",
    wide: true,
    body: wrap,
    actions: [
      {
        label: "Open Insights",
        variant: "ghost",
        onClick: () => { window.location.hash = "#/insights"; },
      },
      {
        label: "Copy Markdown",
        variant: "ghost",
        onClick: () => {
          const md = weeklyReviewMarkdown(lastRev, toPlain);
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(md)
              .then(() => toast("Copied weekly review as Markdown", { type: "ok" }))
              .catch(() => toast("Could not access clipboard", { type: "warn" }));
          } else {
            toast("Clipboard API unavailable", { type: "warn" });
          }
          return false; // keep modal open
        },
      },
      { label: "Done", variant: "primary" },
    ],
  });
}

/* Collect unlocked recall cards across all roadmaps and render the SM-2 review
 * queue (overdue → due today → never graded). Returns null when nothing is unlocked. */
function recallReview(today, limit = 4, onGraded = null) {
  const roadmaps = getRoadmaps();
  const stats = recallSummary(roadmaps, today);
  if (!stats.total) return null;

  const pick = dueRecallQueue(roadmaps, today, limit);
  const panel = el("div.recall-panel");
  const head = el("div.recall-head");
  head.append(el("span.recall-ico", { text: "🎴" }));
  head.append(el("span.recall-title", { text: "Recall from earlier" }));
  const countText = stats.due > 0
    ? `${stats.due} due for recall`
    : `${stats.total} unlocked · caught up`;
  head.append(el("span.recall-count" + (stats.due > 0 ? ".due" : ""), { text: countText,
    title: `${stats.overdue} overdue · ${stats.dueToday} due today · ${stats.fresh} new · ${stats.total} total unlocked` }));
  panel.append(head);

  if (!pick.length) {
    const nextMsg = stats.nextDue
      ? `All caught up for today — next review ${fmtDateHuman(stats.nextDue)}.`
      : "All caught up for today.";
    panel.append(el("div.recall-done", { text: nextMsg }));
    return panel;
  }

  panel.append(el("div.recall-sub", { text: "Answer before you flip, then grade how well you recalled it." }));
  const deck = el("div.recall-deck");
  for (const item of pick) {
    const fc = flashCard(item.card, {
      slug: item.rm.slug,
      ownerId: item.ownerId,
      cardIndex: item.cardIndex,
      today,
      onGraded,
    });
    fc.append(el("span.fc-src", { text: item.day.title }));
    deck.append(fc);
  }
  panel.append(deck);
  return panel;
}

/* Gather, per roadmap, the tasks that are due today or overdue — the concept
 * pool the "Watch / read next" finder draws its query from. Optional/bonus work
 * is excluded (same as the digest). Returns [{ rm, tasks:[…] }] for non-empty
 * roadmaps only, across every track. */
function finderGroups(today) {
  const groups = [];
  for (const rm of getRoadmaps()) {
    const tasks = [];
    for (const d of rm.days) for (const t of d.tasks) {
      if (t.optional) continue;
      const cur = rm.daysById.get(currentDay(rm, rm.slug, t));
      if (!cur) continue;
      const curDate = dayDate(rm, rm.slug, cur);
      const isDone = t.subs ? taskComplete(rm.slug, t) : store.isDone(rm.slug, t.id);
      if (curDate === today || (curDate < today && !isDone)) tasks.push(t);
    }
    if (tasks.length) groups.push({ rm, tasks });
  }
  return groups;
}

/* Gather the due-today / overdue cards for a set of roadmaps (one track). */
function collectDue(roadmaps, today, mount) {
  let due = 0, doneToday = 0, overdueN = 0;
  const cards = [];
  for (const rm of roadmaps) {
    const todayList = [], overdueList = [];
    for (const d of rm.days) for (const t of d.tasks) {
      if (t.optional) continue;
      const cur = rm.daysById.get(currentDay(rm, rm.slug, t));
      if (!cur) continue;
      const curDate = dayDate(rm, rm.slug, cur);
      // a parent is "done" only when every sub-task is (it has no state of its own)
      const isDone = t.subs ? taskComplete(rm.slug, t) : store.isDone(rm.slug, t.id);
      if (curDate === today) { todayList.push({ t, cur }); due++; if (isDone) doneToday++; }
      else if (curDate < today && !isDone) { overdueList.push({ t, cur }); overdueN++; }
    }
    if (todayList.length || overdueList.length) cards.push(todayCard(rm, todayList, overdueList, mount));
  }
  return { cards, due, doneToday, overdueN };
}
function todaySummary(g, isSide) {
  const strip = el("div.today-summary" + (isSide ? ".side" : ""));
  strip.append(el("span", { html: `<b>${g.doneToday}/${g.due}</b> due today` }));
  if (g.overdueN) strip.append(el("span.od", { html: `<b>${g.overdueN}</b> overdue` }));
  return strip;
}
function sideDivider() {
  const d = el("div.today-track-sep");
  d.append(el("span.tts-ico", { text: "🧱" }));
  d.append(el("span.tts-label", { text: "Side track" }));
  return d;
}

function todayCard(rm, todayList, overdueList, mount) {
  const card = el("div.today-card");
  if ((getSettings().roadmapAccent !== "off") && rm.accent) {
    card.style.setProperty("--accent", rm.accent);
    card.style.setProperty("--accent-soft", `color-mix(in srgb, ${rm.accent} 15%, transparent)`);
  }
  const head = el("a.today-card-head", { href: `#/${rm.slug}/today` });
  head.append(el("span.today-card-ico", { text: rm.icon }));
  head.append(el("span.today-card-title", { text: rm.title }));
  card.append(head);
  if (overdueList.length) {
    card.append(el("div.today-sub.od", { text: `Overdue · ${overdueList.length}` }));
    for (const { t, cur } of overdueList) card.append(todayRow(rm, t, mount, cur, true));
  }
  if (todayList.length) {
    if (overdueList.length) card.append(el("div.today-sub", { text: "Today" }));
    for (const { t, cur } of todayList) card.append(todayRow(rm, t, mount, cur, false));
  }
  return card;
}

function todayRow(rm, task, mount, curDay, overdue) {
  return task.subs ? todayParentRow(rm, task, mount, curDay, overdue)
                   : todayLeafRow(rm, task, mount, curDay, overdue);
}

function todayLeafRow(rm, task, mount, curDay, overdue) {
  const done = store.isDone(rm.slug, task.id);
  const row = el("div.task" + (done ? ".done" : ""), { dataset: { task: task.id } });
  const cb = el("button.checkbox", { role: "checkbox", "aria-checked": done ? "true" : "false",
    "aria-label": "Toggle task", html: checkIcon() });
  cb.onclick = () => { store.setTask(rm.slug, task.id, !store.isDone(rm.slug, task.id)); drawToday(mount); };
  row.append(cb);
  const bodyEl = el("div.t-body");
  bodyEl.append(taskLabelBlock(task));
  const meta = el("div.t-meta");
  meta.append(catChip(task.cat, rm));
  if (task.est) meta.append(el("span.t-est", { html: `${clockIcon()} ${fmtMins(task.est)}` }));
  meta.append(timerButton({ slug: rm.slug, leafId: task.id, label: task.lead || task.label, estMins: task.est, onLogged: () => drawToday(mount) }));
  if (overdue) meta.append(el("span.t-moved", { text: `from ${relDay(dayDate(rm, rm.slug, curDay))}` }));
  bodyEl.append(meta);
  const recall = taskRecall(rm, task);
  if (recall) bodyEl.append(recall);
  row.append(bodyEl);
  return row;
}

function todayParentRow(rm, task, mount, curDay, overdue) {
  const slug = rm.slug;
  const prog = taskProgress(slug, task);
  const key = taskKey(slug, task.id);
  const openNow = expandedTasks.has(key);
  const row = el("div.task.parent" + (prog.complete ? ".done" : prog.partial ? ".partial" : "") +
    (openNow ? ".open" : ""), { dataset: { task: task.id } });

  const cb = el("button.checkbox", { role: "checkbox",
    "aria-checked": prog.complete ? "true" : prog.partial ? "mixed" : "false",
    "aria-label": prog.complete ? "Clear all sub-tasks" : "Complete all sub-tasks", html: checkIcon() });
  cb.onclick = e => { e && e.stopPropagation(); setAllSubs(slug, task, !prog.complete); drawToday(mount); };
  row.append(cb);

  const bodyEl = el("div.t-body");
  const head = el("div.t-parent-head", { role: "button", tabindex: "0",
    "aria-expanded": openNow ? "true" : "false" });
  head.append(leadBlock(task));
  const sp = el("div.t-subprogress");
  const bar = el("div.t-subbar"); bar.append(el("i", { style: `width:${prog.pct}%` }));
  sp.append(bar);
  sp.append(el("span.t-subcount", { text: `${prog.done}/${prog.total}` }));
  sp.append(el("span.t-subcaret", { html: caretIcon() }));
  head.append(sp);
  bodyEl.append(head);

  const meta = el("div.t-meta");
  meta.append(catChip(task.cat, rm));
  if (task.est) meta.append(el("span.t-est", { html: `${clockIcon()} ${fmtMins(task.est)}` }));
  if (overdue) meta.append(el("span.t-moved", { text: `from ${relDay(dayDate(rm, rm.slug, curDay))}` }));
  bodyEl.append(meta);

  const expand = el("div.t-expand");
  const subsBox = el("div.t-subs");
  for (const sub of task.subs) {
    const sdone = store.isDone(slug, sub.id);
    const srow = el("div.subtask" + (sdone ? ".done" : ""), { dataset: { task: sub.id } });
    const scb = el("button.checkbox", { role: "checkbox", "aria-checked": sdone ? "true" : "false",
      "aria-label": "Toggle sub-task", html: checkIcon() });
    scb.onclick = e => { e && e.stopPropagation(); store.setTask(slug, sub.id, !store.isDone(slug, sub.id)); drawToday(mount); };
    srow.append(scb);
    const sbody = el("div.t-body");
    const slabel = el("div.t-label", { html: sub.label || sub.lead || "" });
    const sdot = infoDot(sub, sub.label || sub.lead);
    if (sdot) slabel.append(sdot);
    sbody.append(slabel);
    if (sub.note) sbody.append(el("div.t-subnote", { html: sub.note }));
    const smeta = el("div.t-meta");
    if (sub.cat && sub.cat !== task.cat) smeta.append(catChip(sub.cat, rm));
    if (sub.est) smeta.append(el("span.t-est", { html: `${clockIcon()} ${fmtMins(sub.est)}` }));
    smeta.append(timerButton({ slug, leafId: sub.id, label: sub.label || sub.lead, estMins: sub.est, onLogged: () => drawToday(mount) }));
    sbody.append(smeta);
    const srecall = taskRecall(rm, sub);
    if (srecall) sbody.append(srecall);
    srow.append(sbody);
    subsBox.append(srow);
  }
  expand.append(subsBox);
  if (task.model) expand.append(el("div.t-model", { html: task.model }));
  bodyEl.append(expand);

  const recall = taskRecall(rm, task);
  if (recall) bodyEl.append(recall);
  row.append(bodyEl);

  const toggle = () => {
    const o = !row.classList.contains("open");
    row.classList.toggle("open", o);
    head.setAttribute("aria-expanded", o ? "true" : "false");
    if (o) expandedTasks.add(key); else expandedTasks.delete(key);
  };
  head.addEventListener("click", e => { if (e.target.closest && e.target.closest("a")) return; toggle(); });
  head.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
  return row;
}

/* ================================================================== *
 *  Today · effort panel — a simple, honest view of how much you got
 *  done on a given day, how that compares to your recent pace, and a
 *  14-day bar chart of daily effort. All derived from done_at stamps
 *  (activity.js), so it needs no new storage and spans every roadmap.
 *  You can step back to any past day (chart bars are clickable too).
 * ================================================================== */
function effortPanel(mount) {
  const today = todayStr();
  const date = effortDate;
  const hasSide = getSideRoadmaps().length > 0;

  // Main-track maps drive the headline numbers, comparisons and 14-day chart, so
  // the main figures are never inflated by the side track. (With no side roadmap
  // registered this is identical to the old cross-roadmap behaviour.)
  const map = activityByDate("main");
  const e = dayEffort(date, map);
  const prev = dayEffort(addDays(date, -1), map);
  const avg7 = trailingAvg(date, 7, map);
  const wk = weekDelta(date, map);
  // earliest dated day across roadmaps (not days[0]: days may be authored out of order)
  const journeyStart = getRoadmaps().reduce((m, rm) => rm.days.reduce((mm, d) =>
    d.date && (!mm || d.date < mm) ? d.date : mm, m), null);

  const panel = el("div.effort");

  // header: title + day stepper
  const head = el("div.effort-head");
  head.append(el("div.sec-title", { text: "Your effort" }));
  const nav = el("div.effort-nav");
  const prevBtn = el("button.effort-navbtn.prev", { "aria-label": "Previous day", html: caretIcon() });
  const label = el("span.effort-date", { text: `${relDay(date)} · ${fmtDateHuman(date)}` });
  const nextBtn = el("button.effort-navbtn", { "aria-label": "Next day", html: caretIcon() });
  prevBtn.onclick = () => { effortDate = addDays(effortDate, -1); drawToday(mount); };
  nextBtn.onclick = () => { if (effortDate < today) { effortDate = addDays(effortDate, 1); drawToday(mount); } };
  if (date >= today) nextBtn.disabled = true;
  if (journeyStart && date <= journeyStart) prevBtn.disabled = true;
  nav.append(prevBtn, label, nextBtn);
  head.append(nav);
  panel.append(head);

  // headline numbers for the selected day
  const stats = el("div.effort-stats");
  stats.append(effortStat(fmtMins(e.mins), "time on tasks"));
  stats.append(effortStat(String(e.tasks), e.tasks === 1 ? "task done" : "tasks done"));
  stats.append(effortStat(String(e.roadmaps.size), e.roadmaps.size === 1 ? "roadmap" : "roadmaps"));
  if (e.bonusTasks) stats.append(effortStat(`+${e.bonusTasks}`, `bonus · ${fmtMins(e.bonusMins)}`));
  panel.append(stats);

  // comparisons — how this day stacks up against your recent pace
  const cmp = el("div.effort-cmp");
  cmp.append(deltaChip("vs prev day", e.mins - prev.mins));
  cmp.append(deltaChip("vs 7-day avg", e.mins - avg7, `avg ${fmtMins(Math.round(avg7))}/day`));
  cmp.append(deltaChip("wk vs last wk", wk.delta, `${fmtMins(wk.thisMins)} vs ${fmtMins(wk.lastMins)}`));
  panel.append(cmp);

  // 14-day bar chart (minutes/day), selected day highlighted, bars clickable
  panel.append(effortChart(series(date, 14, map), date, mount));

  // what actually got done that day (main track)
  panel.append(effortBreakdown(date, today, "main"));

  // Side track gets its own persistent section (never summed into the numbers
  // above) plus the one explicitly-combined Main+Side total.
  if (hasSide) panel.append(sideEffort(date, today, e, mount));
  return panel;
}

/* The Side track's own effort for the selected day — its numbers, a small
 * comparison, a mini 14-day chart and its completions — kept compact so it reads
 * as an extra section, not a duplicate panel. Ends with the combined Main+Side
 * figure, the single place the two tracks are deliberately summed. */
function sideEffort(date, today, mainE, mount) {
  const map = activityByDate("side");
  const se = dayEffort(date, map);
  const prev = dayEffort(addDays(date, -1), map);
  const avg7 = trailingAvg(date, 7, map);

  const wrap = el("div.effort-side");
  const head = el("div.effort-side-head");
  head.append(el("span.esh-ico", { text: "🧱" }));
  head.append(el("span.esh-title", { text: "Side track" }));
  wrap.append(head);

  const stats = el("div.effort-stats");
  stats.append(effortStat(fmtMins(se.mins), "time on tasks"));
  stats.append(effortStat(String(se.tasks), se.tasks === 1 ? "task done" : "tasks done"));
  if (se.bonusTasks) stats.append(effortStat(`+${se.bonusTasks}`, `bonus · ${fmtMins(se.bonusMins)}`));
  wrap.append(stats);

  const cmp = el("div.effort-cmp");
  cmp.append(deltaChip("vs prev day", se.mins - prev.mins));
  cmp.append(deltaChip("vs 7-day avg", se.mins - avg7, `avg ${fmtMins(Math.round(avg7))}/day`));
  wrap.append(cmp);

  wrap.append(effortChart(series(date, 14, map), date, mount, true));
  wrap.append(effortBreakdown(date, today, "side"));

  const combined = el("div.effort-combined");
  combined.append(el("span.ecm-label", { text: "Main + Side" }));
  const tMins = mainE.mins + se.mins, tTasks = mainE.tasks + se.tasks;
  combined.append(el("span.ecm-val", { text: `${fmtMins(tMins)} · ${tTasks} task${tTasks === 1 ? "" : "s"}` }));
  wrap.append(combined);
  return wrap;
}

function effortStat(big, sub) {
  const s = el("div.effort-stat");
  s.append(el("div.es-v", { text: big }));
  s.append(el("div.es-k", { text: sub }));
  return s;
}

/* A labelled delta pill: green up / red down / neutral flat. `note` is an
 * optional context line (the baseline it's measured against). */
function deltaChip(label, delta, note) {
  const dir = delta > 0.5 ? "up" : delta < -0.5 ? "down" : "flat";
  const sign = dir === "up" ? "+" : dir === "down" ? "−" : "±";
  const chip = el("div.effort-delta." + dir, note ? { title: note } : {});
  chip.append(el("span.d-label", { text: label }));
  chip.append(el("span.d-val", { text: `${sign}${fmtMins(Math.abs(Math.round(delta)))}` }));
  return chip;
}

function effortChart(data, selected, mount, mini) {
  const wrap = el("div.effort-chart" + (mini ? ".mini" : ""), { role: "list", "aria-label": "Daily effort, last 14 days" });
  const max = Math.max(1, ...data.map(d => d.mins));
  for (const d of data) {
    const h = Math.round((d.mins / max) * 100);
    const col = el("button.ec-col" + (d.date === selected ? ".sel" : "") + (d.mins === 0 ? ".empty" : ""),
      { role: "listitem", title: `${fmtDateHuman(d.date)} · ${fmtMins(d.mins)} · ${d.tasks} task${d.tasks === 1 ? "" : "s"}`,
        "aria-label": `${d.date}: ${fmtMins(d.mins)}, ${d.tasks} tasks` });
    const bar = el("div.ec-bar");
    bar.append(el("i.ec-fill", { style: `height:${Math.max(h, d.mins ? 4 : 0)}%` }));
    col.append(bar);
    col.append(el("span.ec-x", { text: String(new Date(d.date.replace(/-/g, "/")).getDate()) }));
    col.onclick = () => { effortDate = d.date; drawToday(mount); };
    wrap.append(col);
  }
  return wrap;
}

/* The day's completed tasks for one track, grouped by roadmap. */
function effortBreakdown(date, today, kind) {
  const rows = tasksDoneOn(date, kind);
  const wrap = el("div.effort-log");
  if (!rows.length) {
    const emptyMain = date === today
      ? "Nothing completed yet today — tick something off below."
      : "No tasks completed on this day.";
    const emptySide = date === today
      ? "No side-track work logged yet today."
      : "No side-track work logged on this day.";
    wrap.append(el("div.effort-empty", { text: kind === "side" ? emptySide : emptyMain }));
    return wrap;
  }
  const byRm = new Map();
  for (const r of rows) {
    if (!byRm.has(r.rm.slug)) byRm.set(r.rm.slug, { rm: r.rm, items: [] });
    byRm.get(r.rm.slug).items.push(r);
  }
  for (const { rm, items } of byRm.values()) {
    wrap.append(el("div.effort-log-rm", { text: `${rm.icon} ${rm.title}` }));
    for (const { task } of items) {
      const row = el("div.effort-log-row" + (task.optional ? ".bonus" : ""));
      row.append(el("span.elr-time", { text: fmtMins(task.est || 0) }));
      row.append(el("span.elr-label", { text: task.label.replace(/<[^>]+>/g, "") }));
      wrap.append(row);
    }
  }
  return wrap;
}

/** Apply per-view accent. A roadmap's identity colour wins unless the owner
 *  turned "roadmap colours" off in settings, in which case the global accent
 *  (the hue slider / swatch) shows through everywhere. */
function applyAccent(rm, mount) {
  const useOwn = (getSettings().roadmapAccent !== "off") && rm.accent;
  if (useOwn) {
    mount.style.setProperty("--accent", rm.accent);
    mount.style.setProperty("--accent-soft", `color-mix(in srgb, ${rm.accent} 15%, transparent)`);
    mount.style.setProperty("--accent-ink", `color-mix(in srgb, ${rm.accent}, var(--accent-ink-target, #fff) var(--accent-ink-pct, 20%))`);
  } else {
    mount.style.removeProperty("--accent");
    mount.style.removeProperty("--accent-soft");
    mount.style.removeProperty("--accent-ink");
  }
}

function paint(rm, mount, open, animateIn = false) {
  const main = document.getElementById("main");
  const scrollTop = main ? main.scrollTop : 0;
  const S = computeAll(rm);

  applyAccent(rm, mount);
  const mode = journeyView();
  mount.classList.toggle("wide", mode === "atlas");     // the Atlas uses the full width

  mount.innerHTML = "";
  const blocks = [];
  blocks.push(hero(rm, S));
  const pBanner = pauseBanner(todayStr(), { onChange: rerender });
  if (pBanner) blocks.push(pBanner);
  blocks.push(statsStrip(rm, S));
  blocks.push(meters(rm, S));
  if (rm.milestones.length) blocks.push(milestoneRail(rm, S));
  blocks.push(journeyBar(rm, mode));
  blocks.push(mode === "atlas"
    ? atlasBoard(rm, S, { enter: atlasEnter, onChange: rerender, openMilestone: m => openMilestoneDetail(rm, m),
        openCard: dayId => setJourneyView("cards", { focusDay: dayId }) })
    : timeline(rm, S, open));
  if (rm.features && rm.features.length) blocks.push(extras(rm));
  for (const b of blocks) mount.append(b);

  // entrance cascade — only when opening a roadmap, and only if motion is on
  if (animateIn && motionOK()) {
    blocks.forEach((b, i) => { b.classList.add("reveal"); b.style.setProperty("--rd", i * 55 + "ms"); });
  }

  saveOpen(rm.slug, open);
  if (main) main.scrollTop = scrollTop;
  setupDayReveal(mount);                 // wire scroll-in reveals (after scroll is restored)
  refreshLens();                         // an open day lens follows the new state (or closes)

  // just-ticked checkbox: pop it (and a tiny sparkle when it became done)
  if (lastToggled) {
    const scope = (lastToggledHost && mount.querySelector(`.day[data-day="${cssEsc(lastToggledHost)}"]`)) || mount;
    const row = scope.querySelector(`[data-task="${cssEsc(lastToggled)}"]`);
    const cb = row && row.querySelector(".checkbox");
    if (cb) { cb.classList.add("pop"); cb.addEventListener("animationend", () => cb.classList.remove("pop"), { once: true });
      if (row.classList.contains("done") && motionOK()) sparkle(cb); }
    lastToggled = null; lastToggledHost = null;
  }

  // a day just reached 100% → pulse its ring + confetti + toast
  if (celebrateDay) {
    const card = mount.querySelector(`.day[data-day="${cssEsc(celebrateDay)}"]`);
    const ring = card && card.querySelector(".day-ring");
    if (ring && motionOK()) {
      ring.classList.add("pulse");
      ring.addEventListener("animationend", () => ring.classList.remove("pulse"), { once: true });
      const r = ring.getBoundingClientRect();
      celebrateBurst(r.left + r.width / 2, r.top + r.height / 2);
    }
    const day = rm.daysById.get(celebrateDay);
    toast(`Day complete${day ? " · " + day.title : ""} 🎉`, { type: "ok" });
    celebrateDay = null;
  }
}

/* All PRIMARY, non-optional tasks whose CURRENT day is `hostId` are done. Skips
 * secondary-tier tasks so this matches the day ring / stats (which roll up primary
 * only) — otherwise the celebration and the "100%" ring could disagree.
 * For a bonus-only card, all bonus tasks done counts; for a secondary-only card
 * (no primary required and no bonus tasks), all secondary tasks done counts. */
function isDayComplete(rm, hostId) {
  let any = false, bonusAny = false, bonusAll = true, secAny = false, secAll = true;
  for (const d of rm.days) for (const t of d.tasks) {
    if (currentDay(rm, rm.slug, t) !== hostId) continue;
    if (t.optional) {
      for (const leaf of (t.subs || [t])) {
        bonusAny = true;
        if (!store.isDone(rm.slug, leaf.id)) bonusAll = false;
      }
      continue;
    }
    const obj = rm.objById.get(t.obj);
    if (obj && obj.tier === "secondary") {
      for (const leaf of (t.subs || [t])) {
        secAny = true;
        if (!store.isDone(rm.slug, leaf.id)) secAll = false;
      }
      continue;
    }
    for (const leaf of (t.subs || [t])) {
      any = true;
      if (!store.isDone(rm.slug, leaf.id)) return false;
    }
  }
  if (any) return true;
  if (bonusAny) return bonusAll;
  return secAny && secAll;
}

/* A few confetti dots flung from (x,y); auto-removed. */
function celebrateBurst(x, y) {
  const N = 14;
  const cols = ["var(--accent)", "var(--ok)", "var(--cat-watch)", "var(--cat-project)", "var(--warn)"];
  const burst = el("div.burst", { style: `left:${x}px;top:${y}px` });
  for (let i = 0; i < N; i++) {
    const ang = (Math.PI * 2 * i) / N + (i % 2 ? .4 : 0);
    const dist = 46 + (i % 5) * 12;
    const p = el("span.confetti", { style:
      `--dx:${Math.cos(ang) * dist}px; --dy:${Math.sin(ang) * dist - 10}px;` +
      `--c:${cols[i % cols.length]}; --cr:${(i % 2 ? 1 : -1) * 300}deg; --cdur:${820 + (i % 4) * 90}ms` });
    burst.append(p);
  }
  document.body.append(burst);
  setTimeout(() => burst.remove(), 1300);
}

/* Small sparkle ring around a just-completed checkbox. */
function sparkle(cb) {
  const r = cb.getBoundingClientRect();
  celebrateBurstSmall(r.left + r.width / 2, r.top + r.height / 2);
}
function celebrateBurstSmall(x, y) {
  const N = 7;
  const burst = el("div.burst", { style: `left:${x}px;top:${y}px` });
  for (let i = 0; i < N; i++) {
    const ang = (Math.PI * 2 * i) / N;
    const dist = 16 + (i % 3) * 6;
    const p = el("span.confetti", { style:
      `--dx:${Math.cos(ang) * dist}px; --dy:${Math.sin(ang) * dist}px;` +
      `--c:var(--accent); --cdur:520ms; width:5px; height:5px` });
    burst.append(p);
  }
  document.body.append(burst);
  setTimeout(() => burst.remove(), 700);
}
const cssEsc = s => (window.CSS && CSS.escape) ? CSS.escape(s) : s.replace(/[^\w-]/g, "\\$&");

/* ================================================================== *
 *  Hero
 * ================================================================== */
function hero(rm, S) {
  const wrap = el("div.hero");
  const top = el("div.hero-top");
  top.append(el("div.hero-ico", { text: rm.icon }));
  const titleBox = el("div");
  titleBox.append(el("h1", { text: rm.title }));
  if (rm.subtitle) titleBox.append(el("p.sub", { text: rm.subtitle }));
  top.append(titleBox);
  const actions = el("div.hero-actions");
  actions.append(iconBtn("Export this roadmap", exportIcon(), () => hooks.exportRoadmap && hooks.exportRoadmap(rm.slug)));
  actions.append(iconBtn("Import into this roadmap", importIcon(), () => hooks.importRoadmap && hooks.importRoadmap(rm.slug)));
  top.append(actions);
  wrap.append(top);

  const prog = el("div.hero-progress");
  prog.append(dualBlock("Actual progress", S.overall.actual, S.overall.bonus, "actual"));
  prog.append(dualBlock("Original progress", S.overall.original, null, "orig"));
  prog.append(dualBlock("On-time progress", S.overall.ontime, null, "ontime"));
  wrap.append(prog);

  wrap.append(projectionLine(rm, S));
  return wrap;
}

function dualBlock(cap, figure, bonus, kind) {
  // kind: "actual" | "orig" | "ontime" — controls the bar colour + caption hint.
  kind = kind || "actual";
  figure = figure || { pct: 0, done: 0, total: 0 };   // never throw / print "undefined%"
  const hint = { actual: "Current progress after any moves.",
    orig: "Tasks done regardless of when.",
    ontime: "Tasks finished on or before their original date — how well you kept to the plan." }[kind] || "";
  const b = el("div.dual." + kind, hint ? { title: hint } : null);
  b.append(el("div.cap", { text: cap }));
  const lead = el("div.lead");
  lead.append(el("b", { text: figure.pct + "%" }));
  lead.append(el("span", { text: `${figure.done}/${figure.total} tasks` }));
  // bonus/optional work is tracked on its own meter — surface it inline as "+N"
  // (count) right next to the required tasks, e.g. 4/5 tasks [+1].
  if (bonus && bonus.done) lead.append(el("span.bonus-plus", { text: `+${bonus.done}`,
    title: `${bonus.done} bonus task${bonus.done === 1 ? "" : "s"} done` +
      (bonus.estDone ? ` · +${fmtMins(bonus.estDone)}` : "") }));
  b.append(lead);
  const bar = el("div.pbar" + (bonus && bonus.total ? ".bonus" : "") + (kind !== "actual" ? "." + kind : ""));
  bar.append(el("i", { style: `width:${Math.min(100, figure.pct)}%` }));
  b.append(bar);
  if (bonus && bonus.total) {
    const t = bonus.estDone ? ` · +${fmtMins(bonus.estDone)}` : "";
    b.append(el("div.day-mini-orig", { style: "margin-top:6px",
      text: `+ ${bonus.done}/${bonus.total} bonus done${t}` }));
  }
  return b;
}

// The plan's OWN end date leads; the pace estimate follows as the what-if it is.
// `projection.expectedFinish` assumes the full daily ceiling (180 min, split between
// whichever roadmaps run that day) is spent every day, while the plan deliberately
// averages well under it — so it lands months early and, read first, looks like it
// contradicts the calendar. The honest order is: here is when the plan ends; here is
// what a harder week would buy you.
function withYear(date) { return fmtDateHuman(date) + " " + date.slice(0, 4); }

function projectionLine(rm, S) {
  const p = S.projection;
  const line = el("div.projection");
  if (p.done) {
    line.append(el("span", { html: "🎉 <b class='chip'>Primary goals complete</b>" }));
  } else {
    if (S.planEnd) {
      line.append(el("span", { text: "Plan ends " }));
      line.append(el("span.chip", { text: withYear(S.planEnd) }));
    }
    const hrs = Math.round(p.perWeekMins / 60);
    const pace = el("span.proj-pace", {
      text: `${S.planEnd ? "· " : ""}at ~${hrs}h/week you'd finish around ${withYear(p.expectedFinish)}`,
      title: `A what-if, not the plan: ~${hrs}h/week is this roadmap's share of the 3h daily ceiling `
        + `spent in full every active day. Flat out, ${withYear(p.optimisticFinish)}.`,
    });
    line.append(pace);
    const delta = el("span.proj-delta." + p.track, { text: trackText(p.track) });
    line.append(delta);
  }
  if (S.secProjection) {
    line.append(el("span", { style: "flex-basis:100%;height:0" }));
    line.append(el("span", { style: "color:var(--text-3);font-size:var(--t-xs)",
      html: `Secondary tail (~${fmtMins(S.remainingSecondary)}) projected around <b>${fmtDateHuman(S.secProjection.finish)}</b>` }));
  }
  return line;
}
const trackText = t => ({ ahead: "Ahead", on: "On track", behind: "Behind" }[t] || "On track");

/* ================================================================== *
 *  Stats strip + meters
 * ================================================================== */
function statsStrip(rm, S) {
  const strip = el("div.stats-strip");
  const kpi = (k, v, sub) => { const c = el("div.kpi"); c.append(el("div.k", { text: k }));
    const val = el("div.v", { text: v }); if (sub) val.append(el("small", { text: " " + sub })); c.append(val); return c; };
  strip.append(kpi("Actual", S.overall.actual.pct + "%",
    S.overall.bonus.done ? `+${S.overall.bonus.done} bonus` : null));
  strip.append(kpi("Original", S.overall.original.pct + "%"));
  strip.append(kpi("On-time", ((S.overall.ontime || {}).pct || 0) + "%"));
  const wk = currentWeekStats(rm, S);
  strip.append(kpi("This week", wk.label, wk.sub));
  strip.append(kpi("Streak", S.streak, S.streak === 1 ? "day" : "days"));
  strip.append(kpi("Invested", fmtMins(S.invested), S.bonusInvested ? `+${fmtMins(S.bonusInvested)} bonus` : null));
  strip.append(kpi("Remaining", fmtMins(S.remaining)));
  if (S.overall.bonus.total) strip.append(kpi("Bonus", `${S.overall.bonus.done}/${S.overall.bonus.total}`,
    S.bonusInvested ? `+${fmtMins(S.bonusInvested)}` : null));
  if (S.softStats.total) strip.append(kpi("Tryouts", `${S.softStats.done}/${S.softStats.total}`));
  return strip;
}
function weekEffSpan(rm, week, pauses) {
  if (!week || !week.start) return null;
  const start = shiftByPauses(week.start, pauses);
  let end = addDays(start, 6);
  for (const d of rm.days) {
    if (d.week !== week.id) continue;
    const eff = dayDate(rm, rm.slug, d);
    if (eff && eff > end) end = eff;
  }
  return { start, end };
}
function currentWeekStats(rm, S) {
  const today = todayStr();
  const pauses = activePauses();
  const wk = rm.weeks.find(w => {
    const sp = weekEffSpan(rm, w, pauses);
    return sp && sp.start <= today && today <= sp.end;
  });
  if (!wk) return { label: "—", sub: null };
  const f = S.weeks[wk.id];
  if (!f) return { label: "—", sub: null };
  const b = f.bonus;
  if (f.actual.total === 0 && b && b.total > 0) {
    return { label: `${b.done}/${b.total}`, sub: "bonus" };
  }
  return { label: `${f.actual.pct}%`, sub: b && b.done ? `+${b.done} bonus` : null };
}

function meters(rm, S) {
  const wrap = el("div.meters");
  for (const o of S.objectives) {
    const m = el("div.meter" + (o.tier === "secondary" ? ".secondary" : ""), { dataset: { obj: o.id } });
    const name = el("div.mname", { text: o.title });
    if (o.tier === "secondary") name.append(el("span.tier", { text: "secondary" }));
    m.append(name);
    const bar = el("div.mbar"); bar.append(el("i", { style: `width:${Math.min(100, o.actual.pct)}%` }));
    m.append(bar);
    const mval = el("div.mval");
    mval.append(document.createTextNode(o.actual.pct + "%"));
    if (o.bonus && o.bonus.done) {
      mval.append(el("span.bonus-plus", {
        text: `+${o.bonus.done}`,
        title: `${o.bonus.done}/${o.bonus.total} bonus done` + (o.bonus.estDone ? ` · +${fmtMins(o.bonus.estDone)}` : ""),
      }));
    }
    m.append(mval);
    wrap.append(m);
  }
  return wrap;
}

/* ================================================================== *
 *  Milestone rail
 * ================================================================== */
function milestoneRail(rm, S) {
  const wrap = el("div.milestones");
  const mode = getSettings().milestoneView === "cards" ? "cards" : "slideshow";
  const head = el("div.ms-sec-head");
  head.append(el("div.sec-title", { text: "Milestones" }));
  head.append(msModeToggle(rm, mode));
  wrap.append(head);
  wrap.append(mode === "cards" ? msCardsRail(rm, S) : msSlideshow(rm, S));
  return wrap;
}

/* Inline view switch — mirrors the Settings option, right on the section. */
function msModeToggle(rm, mode) {
  const seg = el("div.ms-mode");
  const mk = (val, label, icon) => {
    const b = el("button.ms-mode-btn" + (mode === val ? ".on" : ""),
      { "aria-pressed": mode === val ? "true" : "false", title: label + " view", html: icon });
    b.onclick = () => {
      if (getSettings().milestoneView === val) return;
      setSetting("milestoneView", val);
      rerender();
    };
    return b;
  };
  seg.append(mk("slideshow", "Slideshow", slideIcon()));
  seg.append(mk("cards", "Cards", gridIcon()));
  return seg;
}

/* ---- Mode 2: the classic compact horizontal rail ---- */
function msCardsRail(rm, S) {
  const rail = el("div.ms-rail");
  for (const m of S.milestones) rail.append(msCard(rm, m, false));
  return rail;
}

/* ---- Mode 1 (default): a draggable, looping slideshow of larger cards ----
 * Starts on the first not-yet-met milestone, but you can drag/step back to
 * the very start and wrap around (circular). 2–3 cards are visible; the
 * active one is lifted while its neighbours sit dimmed on either side. */
function msSlideshow(rm, S) {
  const box = el("div.ms-show");
  const vp = el("div.ms-show-vp");
  const track = el("div.ms-show-track");
  const cards = S.milestones.map(m => msCard(rm, m, true));
  for (const c of cards) track.append(c);
  vp.append(track);
  box.append(vp);

  const n = cards.length;
  // Restore the position the user last navigated to (survives tick rerenders);
  // otherwise land on the first not-yet-met milestone.
  let idx = msIndex.has(rm.slug) ? msIndex.get(rm.slug) : S.milestones.findIndex(m => !m.met);
  if (idx < 0 || idx >= n) idx = Math.max(0, n - 1);   // all met / stale → rest on the last
  let animate = false;

  const geom = () => {
    const cw = cards[0] ? cards[0].offsetWidth : 0;       // layout width (scale-proof)
    const gap = parseFloat(getComputedStyle(track).gap) || 0;
    return { step: cw + gap, center: (vp.clientWidth - cw) / 2 };
  };
  const applyTx = (tx, withAnim) => {
    track.style.transition = (withAnim && motionOK()) ? "transform .38s cubic-bezier(.22,.61,.36,1)" : "none";
    track.style.transform = `translateX(${tx}px)`;
  };
  const update = () => {
    const { step, center } = geom();
    if (step > 0) applyTx(center - idx * step, animate);
    cards.forEach((c, i) => c.classList.toggle("is-active", i === idx));
    $$(".ms-dot", dots).forEach((d, i) => d.setAttribute("aria-current", i === idx ? "true" : "false"));
    animate = true;                                 // first paint snaps, later moves glide
  };
  const go = i => { idx = (i % n + n) % n; msIndex.set(rm.slug, idx); update(); };   // wrap-around = "infinite"

  // controls
  const nav = el("div.ms-show-nav");
  const prev = el("button.ms-nav-btn", { "aria-label": "Previous milestone", html: caretIcon() });
  const next = el("button.ms-nav-btn", { "aria-label": "Next milestone", html: caretIcon() });
  prev.classList.add("prev");
  prev.onclick = () => go(idx - 1);
  next.onclick = () => go(idx + 1);
  const dots = el("div.ms-dots");
  for (let i = 0; i < n; i++) {
    const d = el("button.ms-dot", { "aria-label": `Milestone ${i + 1}` });
    d.onclick = () => go(i);
    dots.append(d);
  }
  nav.append(prev, dots, next);
  box.append(nav);
  if (n <= 1) nav.style.display = "none";

  // pointer drag (mouse + touch), with a snap on release
  let down = false, startX = 0, baseTx = 0, moved = 0, step0 = 0;
  vp.addEventListener("pointerdown", e => {
    moved = 0;                                   // every fresh press starts un-dragged
    // a press on a card's "what's needed" button is a click, not a drag: don't start
    // a drag or capture the pointer, so the click reaches the button. (Resetting
    // `moved` above still runs, so the capture-phase click gate below won't swallow it.)
    if (e.target.closest && e.target.closest(".ms-info")) return;
    down = true; startX = e.clientX;
    const { step, center } = geom(); step0 = step;
    baseTx = center - idx * step;
    track.style.transition = "none";
    vp.classList.add("dragging");
    vp.setPointerCapture && vp.setPointerCapture(e.pointerId);
  });
  vp.addEventListener("pointermove", e => {
    if (!down) return;
    const dx = e.clientX - startX; moved = dx;
    track.style.transform = `translateX(${baseTx + dx}px)`;
  });
  const endDrag = () => {
    if (!down) return;
    down = false; vp.classList.remove("dragging");
    if (step0 > 0 && Math.abs(moved) > 4) go(idx - Math.round(moved / step0));
    else update();
  };
  vp.addEventListener("pointerup", endDrag);
  vp.addEventListener("pointercancel", endDrag);
  // don't let a real drag also fire link/hover intents
  vp.addEventListener("click", e => { if (Math.abs(moved) > 6) { e.preventDefault(); e.stopPropagation(); } }, true);

  // position once laid out, and keep centred on resize. A repaint builds a fresh
  // slideshow, so drop the previous paint's resize listener now (don't wait for a
  // resize to fire) — otherwise tick-heavy sessions leak one listener per repaint.
  requestAnimationFrame(update);
  if (msResizeHandler) window.removeEventListener("resize", msResizeHandler);
  const onResize = () => { if (!track.isConnected) { window.removeEventListener("resize", onResize);
    if (msResizeHandler === onResize) msResizeHandler = null; return; } update(); };
  msResizeHandler = onResize;
  window.addEventListener("resize", onResize);

  return box;
}

/* One milestone card. `large` = the padded slideshow variant with a progress bar. */
function msCard(rm, m, large) {
  const today = todayStr();
  const week = rm.weeksById.get(m.week);
  const sp = weekEffSpan(rm, week, activePauses());
  const isCurrent = sp && sp.start <= today && today <= sp.end;
  const card = el("div.ms." + m.status + (isCurrent ? ".current" : "") + (large ? ".lg" : ""));
  card.append(el("div.ms-week", { text: (week && week.title) || m.week || "" }));
  card.append(el("div.ms-title", { text: m.title }));
  card.append(el("div.ms-status", { text: statusText(m) }));
  if (large) {
    const bar = el("div.ms-prog" + (m.met ? ".met" : ""));
    bar.append(el("i", { style: `width:${Math.round((m.ratio || 0) * 100)}%` }));
    card.append(bar);
  }
  // "what's needed" affordance — opens a checklist of the tasks this milestone gates
  const info = el("button.ms-info", { "aria-label": "What's needed for this milestone",
    title: "What's needed", html: listIcon() });
  // NB: no pointerdown-stopPropagation here — the slideshow viewport must still see the
  // press so it resets its drag distance, otherwise its click gate swallows this click.
  info.addEventListener("click", e => { e.stopPropagation(); openMilestoneDetail(rm, m); });
  card.append(info);
  return card;
}
function statusText(m) {
  if (m.met) return "Met";
  if (m.status === "missed") return `Missed (${m.progress}/${m.target})`;
  return `${m.progress}/${m.target}`;
}

/* Resolve a milestone's rule into the concrete task list it gates, plus a plain
 * sentence telling the user what "done" means. Universal across roadmaps: reads
 * the SAME rule shapes the engine evaluates in evalMilestone(). */
function milestoneRule(rm, m) {
  const def = rm.milestones.find(x => x.id === m.id) || {};
  const rule = def.rule || {};
  const byId = ids => (ids || []).map(id => rm.tasksById.get(id)).filter(Boolean);
  let tasks = [], note = "", partialCounts = true;
  if (rule.type === "tasks") {
    tasks = byId(rule.require);
    note = "Complete every task below to reach this milestone.";
  } else if (rule.type === "count") {
    tasks = byId(rule.from);
    note = `Complete any ${rule.min || 1} of these ${tasks.length} tasks.`;
  } else if (rule.type === "category") {
    tasks = rm.days.filter(d => d.week === m.week).flatMap(d => d.tasks)
      .filter(t => t.cat === rule.cat && !t.optional);
    note = `Complete every “${rule.cat}” task in this week.`;
  } else if (rule.type === "phase") {
    tasks = rm.days.flatMap(d => d.tasks).filter(t => !t.optional && t.phase === rule.phase);
    note = `Complete every task in the “${rule.phase}” phase.`;
  } else if (rule.type === "weekPct") {
    // primary-tier only — the same set evalMilestone's week percentage counts
    tasks = rm.days.filter(d => d.week === m.week).flatMap(d => d.tasks)
      .filter(t => !t.optional && (rm.objById.get(t.obj) || {}).tier !== "secondary");
    note = `Reach ${rule.min || 80}% of this week's planned work — the tasks below drive that percentage.`;
    partialCounts = false;   // no discrete "required set"; it's a threshold
  } else {
    note = "This milestone is tracked automatically.";
  }
  return { rule, tasks, note, partialCounts };
}

/* The short display title of a task: rich tasks lead with their summary line,
 * plain tasks use their label. Both are trusted authored HTML. */
const milestoneTaskLabel = task => task.lead || task.label || task.id;

/* Open the "what's needed" modal for a milestone: a checklist of its gating
 * tasks, each showing live completion state, with a partially-done parent
 * expanded into its remaining sub-tasks so the exact next step is visible. */
function openMilestoneDetail(rm, m) {
  const { tasks, note } = milestoneRule(rm, m);
  const body = el("div.ms-detail");

  const sum = el("div.ms-detail-sum." + m.status);
  sum.append(el("span.ms-detail-count", { text: `${m.progress}/${m.target}` }));
  const wk = rm.weeksById.get(m.week);
  sum.append(el("span.ms-detail-week", { text: (wk && wk.title) || m.week || "" }));
  body.append(sum);
  body.append(el("p.ms-detail-note", { text: note }));

  if (!tasks.length) {
    body.append(el("p.ms-detail-empty", { text: "No specific tasks are attached to this checkpoint." }));
  } else {
    const list = el("ul.ms-tasklist");
    for (const task of tasks) {
      const prog = taskProgress(rm.slug, task);
      const state = prog.complete ? "done" : prog.partial ? "partial" : "todo";
      const li = el("li.ms-tk." + state);
      const mark = el("span.ms-tk-mark", prog.complete ? { html: checkIcon() }
        : prog.partial ? { text: `${prog.done}/${prog.total}` } : {});
      li.append(mark);
      const main = el("div.ms-tk-main");
      const day = rm.daysById.get(task.day);
      if (day) main.append(el("div.ms-tk-day", { text: `${fmtDateHuman(dayDate(rm, rm.slug, day))} · ${day.title}` }));
      main.append(el("div.ms-tk-title", { html: milestoneTaskLabel(task) }));
      // for an unfinished parent, spell out its sub-tasks (done ones struck through)
      if (task.subs && !prog.complete) {
        const subs = el("ul.ms-tk-subs");
        for (const s of task.subs) {
          const sdone = store.isDone(rm.slug, s.id);
          const sli = el("li." + (sdone ? "done" : "todo"));
          sli.append(el("span.ms-sub-mark", sdone ? { html: checkIcon() } : {}));
          sli.append(el("span.ms-sub-label", { html: s.label || s.lead || "" }));
          subs.append(sli);
        }
        main.append(subs);
      }
      li.append(main);
      list.append(li);
    }
    body.append(list);
  }

  openModal({
    title: m.title,
    subtitle: m.met ? "Milestone complete 🎉" : "What's left to reach this milestone",
    icon: m.met ? "🏆" : "🎯",
    body,
    actions: [{ label: "Close", variant: "primary" }],
  });
}
const listIcon = () => `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6h11M9 12h11M9 18h11"/><path d="M4.5 6h.01M4.5 12h.01M4.5 18h.01"/></svg>`;
const slideIcon = () => `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="6" width="10" height="12" rx="1.5"/><path d="M4 9v6M20 9v6"/></svg>`;
const gridIcon = () => `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="7" height="14" rx="1.5"/><rect x="14" y="5" width="7" height="14" rx="1.5"/></svg>`;

/* ================================================================== *
 *  Timeline
 * ================================================================== */
function timeline(rm, S, open) {
  const wrap = el("div.timeline");

  // group days by EFFECTIVE month → week so pause shifts never leave cards under
  // their old month or duplicate a month header across a shifted boundary.
  const byMonth = new Map();
  const firstEffByMonth = new Map();
  for (const d of rm.days) {
    const eff = dayDate(rm, rm.slug, d);
    const mk = eff ? eff.slice(0, 7) : d.month;
    if (!byMonth.has(mk)) { byMonth.set(mk, new Map()); firstEffByMonth.set(mk, eff || d.date); }
    const wm = byMonth.get(mk);
    if (!wm.has(d.week)) wm.set(d.week, []);
    wm.get(d.week).push(d);
  }
  const showMonths = byMonth.size > 1 || rm.months.length > 1;

  // A calendar week can straddle a month boundary (its active days fall in two
  // months), so it appears in two month buckets. Render its FULL header (figures +
  // milestone chip) only the first time; later buckets get a muted continuation
  // label — otherwise the same week's percentages/milestone render twice.
  const seenWeeks = new Set();
  for (const [monthKey, weeksMap] of byMonth) {
    const mg = el("div.month-group");
    const firstEff = firstEffByMonth.get(monthKey);
    if (showMonths && firstEff) mg.append(el("div.month-head", { text: monthLabel(firstEff) }));
    for (const [weekId, days] of weeksMap) {
      const cont = seenWeeks.has(weekId);
      seenWeeks.add(weekId);
      mg.append(weekGroup(rm, S, weekId, days, open, cont));
    }
    wrap.append(mg);
  }
  return wrap;
}

function weekGroup(rm, S, weekId, days, open, cont = false) {
  const wg = el("div.week-group" + (cont ? ".cont" : ""));
  const week = rm.weeksById.get(weekId);
  const f = S.weeks[weekId] || { actual: { pct: 0, done: 0, total: 0 }, original: { pct: 0, done: 0, total: 0 }, ontime: { pct: 0 } };
  const head = el("div.week-head");
  // Continuation slice (week split across months): just a muted label, no figures
  // or milestone chip — those already rendered under the earlier month.
  if (cont) {
    head.append(el("span.wk", { html: `${escapeHtml((week && week.title) || weekId)} <small>cont.</small>` }));
    wg.append(head);
    for (const d of days) {
      wg.append(dayCard(rm, S, d, open));
      for (const il of interludesAfter(rm.slug, d.id)) wg.append(interludeCard(rm, il));
    }
    return wg;
  }
  head.append(el("span.wk", { html: `${escapeHtml((week && week.title) || weekId)}` }));
  const dual = el("div.week-dual");
  dual.append(el("span.wd-actual", { html: `actual <b>${f.actual.pct}%</b>`, title: "Current progress after any moves" }));
  dual.append(el("span.wd-orig", { html: `original <b>${f.original.pct}%</b>`, title: "Tasks done regardless of when" }));
  dual.append(el("span.wd-ontime", { html: `on-time <b>${(f.ontime || {}).pct || 0}%</b>`, title: "Done on or before the original date" }));
  if (f.bonus && f.bonus.total > 0) {
    const time = f.bonus.estDone ? ` · +${fmtMins(f.bonus.estDone)}` : "";
    dual.append(el("span.wd-bonus" + (f.bonus.done ? ".on" : ""), {
      html: `bonus <b>+${f.bonus.done}/${f.bonus.total}</b>`,
      title: `${f.bonus.done} of ${f.bonus.total} bonus task${f.bonus.total === 1 ? "" : "s"} done${time} (counts past 100%)`,
    }));
  }
  head.append(dual);
  // week milestone chip
  const wm = S.milestones.filter(m => m.week === weekId);
  if (wm.length) {
    const worst = wm.some(m => m.status === "missed") ? "missed"
      : wm.every(m => m.met) ? "met" : "risk";
    const chip = el("span.wk-milestone", {
      text: worst === "met" ? "✓ milestone" : worst === "missed" ? "✗ missed" : "◔ in progress",
      style: `color:${worst === "met" ? "var(--ok)" : worst === "missed" ? "var(--bad)" : "var(--warn)"};` +
             `background:color-mix(in srgb, ${worst === "met" ? "var(--ok)" : worst === "missed" ? "var(--bad)" : "var(--warn)"} 14%, transparent)`,
    });
    head.append(chip);
  }
  wg.append(head);
  for (const d of days) {
    wg.append(dayCard(rm, S, d, open));
    // "Commercials between phases": a curated video/article card sits after the
    // day whose concept it builds on. State-independent — just a seen tick.
    for (const il of interludesAfter(rm.slug, d.id)) wg.append(interludeCard(rm, il));
  }
  return wg;
}

const ilPlayIcon = () => `<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>`;
const ilDocIcon = () => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h6"/></svg>`;

/* A between-days resource card: generated thumbnail (no network), curated title
 * + "why now" note, a live-results link, and a persisted "seen" tick. */
function interludeCard(rm, il) {
  const kind = il.kind === "article" ? "article" : "video";
  const url = interludeUrl(il);
  const seen = store.isSeen(rm.slug, il.id);
  const card = el("div.interlude" + (seen ? ".seen" : "") + (kind === "article" ? ".article" : ".video"),
    { dataset: { interlude: il.id } });

  const media = el("a.il-media", { href: url, target: "_blank", rel: "noopener noreferrer",
    "aria-label": il.title, tabindex: "-1" });
  media.append(el("span.il-glyph", { html: kind === "article" ? ilDocIcon() : ilPlayIcon() }));
  card.append(media);

  const body = el("div.il-body");
  body.append(el("span.il-kicker", { text: `${kind === "article" ? "Read" : "Watch"} · ${il.source || (kind === "article" ? "the web" : "YouTube")}` }));
  body.append(el("a.il-title", { href: url, target: "_blank", rel: "noopener noreferrer", text: il.title }));
  if (il.note) body.append(el("p.il-note", { text: il.note }));
  card.append(body);

  const cb = el("button.il-seen" + (seen ? ".on" : ""), { role: "checkbox",
    "aria-checked": seen ? "true" : "false", "aria-label": "Mark as seen", html: checkIcon() });
  cb.onclick = e => {
    if (e) e.stopPropagation();
    const now = !store.isSeen(rm.slug, il.id);
    store.setSeen(rm.slug, il.id, now);
    card.classList.toggle("seen", now);
    cb.classList.toggle("on", now);
    cb.setAttribute("aria-checked", now ? "true" : "false");
  };
  card.append(cb);
  return card;
}

/* A small circular progress ring for a day's figure. `kind` (actual/orig/ontime)
 * picks the colour; `big` is the headline Actual ring, the others ride along as
 * minis. A short caption + hover title spell out which meter it is, so the three
 * are never ambiguous. */
function progRing(figure, { kind, label, full = false, big = false }) {
  const f = figure || { pct: 0, done: 0, total: 0 };
  const pctv = f.pct || 0;
  const cap = { actual: "Actual", orig: "Original", ontime: "On-time", bonus: "Bonus", sec: "Secondary" }[kind] || label;
  const hint = { actual: "current progress (after any moves)",
    orig: "tasks done regardless of when",
    ontime: "done on or before the original date",
    bonus: "optional bonus work (counts past 100%)",
    sec: "secondary-track work (kept off primary totals)" }[kind] || "";
  const cell = el("div.ring-cell");
  const ring = el("div.day-ring." + kind + (big ? ".big" : ".mini") + (full ? ".full" : ""),
    { style: `--p:${pctv}`, title: `${cap} — ${f.done || 0}/${f.total || 0} (${pctv}%)${hint ? " · " + hint : ""}` });
  ring.append(el("i", { text: pctv + "%" }));
  cell.append(ring);
  cell.append(el("span.ring-cap", { text: label }));
  return cell;
}

function dayCard(rm, S, day, open) {
  const today = todayStr();
  // effective date: a re-dated (moved) card lives on its override date everywhere a
  // date is read — today/past highlight, the shown weekday & number, on-time.
  const base = baseDayDate(day);
  const eff = dayDate(rm, rm.slug, day);
  const isMoved = eff !== base;
  const isPaused = base !== day.date;
  const isToday = eff === today;
  const isPast = eff < today;
  const isOpen = open.has(day.id);
  const df = S.days[day.id] || { actual: { pct: 0, done: 0, total: 0 },
    original: { pct: 0, done: 0, total: 0 }, ontime: { pct: 0, done: 0, total: 0 },
    bonus: { pct: 0, done: 0, total: 0, estDone: 0, estTotal: 0 },
    secondary: { pct: 0, done: 0, total: 0, estDone: 0, estTotal: 0 } };
  const bon = df.bonus || { pct: 0, done: 0, total: 0, estDone: 0, estTotal: 0 };
  const sec = df.secondary || { pct: 0, done: 0, total: 0, estDone: 0, estTotal: 0 };
  const bonusOnly = df.actual.total === 0 && bon.total > 0;
  const secOnly = df.actual.total === 0 && bon.total === 0 && sec.total > 0;

  const isComplete = bonusOnly
    ? (bon.done > 0 && bon.done >= bon.total)
    : secOnly
      ? (sec.done > 0 && sec.done >= sec.total)
      : (df.actual.total > 0 && df.actual.pct >= 100);
  const card = el("div.day" + (isToday ? ".today" : "") + (isPast ? ".past" : "") + (isOpen ? ".open" : "") +
    (isComplete ? ".complete" : "") + (isMoved ? ".moved" : "") + (secOnly ? ".sec-only" : ""),
    { dataset: { day: day.id } });

  // header
  const head = el("div.day-head", { role: "button", tabindex: "0", "aria-expanded": isOpen ? "true" : "false" });
  head.append(el("span.day-caret", { html: caretIcon() }));
  const dateBox = el("div.day-date");
  dateBox.append(el("div.dow", { text: dowOf(eff) }));
  dateBox.append(el("div.dnum", { text: String(new Date(eff.replace(/-/g, "/")).getDate()) }));
  head.append(dateBox);
  const info = el("div.day-info");
  const titleRow = el("div.day-title");
  titleRow.append(document.createTextNode(day.title));
  if (isToday) titleRow.append(el("span.today-badge", { text: "Today" }));
  if (isMoved) titleRow.append(el("span.t-moved", { text: `moved · was ${relDay(base)}`,
    title: `Originally ${fmtDateHuman(base)}` }));
  else if (isPaused) titleRow.append(el("span.t-paused", { text: `paused · was ${relDay(day.date)}`,
    title: `Authored date ${fmtDateHuman(day.date)}` }));
  if (!bonusOnly && bon.total > 0) {
    titleRow.append(el("span.day-bonus" + (bon.done ? ".on" : ""), {
      text: `★ ${bon.done}/${bon.total}`,
      title: `${bon.done}/${bon.total} bonus done` + (bon.estDone ? ` · +${fmtMins(bon.estDone)}` : ""),
    }));
  }
  info.append(titleRow);
  if (day.theme) info.append(el("div.day-theme", { text: day.theme }));
  head.append(info);

  // Three circular meters: Actual (headline), Original, and On-time. Original +
  // On-time appear once a day is reached or has any progress, so untouched future
  // days stay clean. Bonus-only and secondary-only cards show their own ring directly.
  const figs = el("div.day-figs");
  if (bonusOnly) {
    figs.append(progRing(bon, { kind: "bonus", label: "bonus", big: true, full: isComplete }));
  } else if (secOnly) {
    figs.append(progRing(sec, { kind: "sec", label: "sec", big: true, full: isComplete }));
  } else {
    const on = df.ontime || { pct: 0, done: 0, total: 0 };
    figs.append(progRing(df.actual, { kind: "actual", label: "actual", big: true, full: isComplete }));
    const reached = isPast || isToday;
    if (df.original.total && (reached || df.actual.done > 0 || df.original.done > 0)) {
      figs.append(progRing(df.original, { kind: "orig", label: "orig",
        full: df.original.total > 0 && df.original.pct >= 100 }));
      figs.append(progRing(on, { kind: "ontime", label: "on-time",
        full: on.total > 0 && on.pct >= 100 }));
    }
  }
  head.append(figs);

  const toggle = () => {
    const nowOpen = !card.classList.contains("open");
    card.classList.toggle("open", nowOpen);
    head.setAttribute("aria-expanded", nowOpen ? "true" : "false");
    if (nowOpen) open.add(day.id); else open.delete(day.id);
    saveOpen(rm.slug, open);
  };
  head.addEventListener("click", toggle);
  head.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
  card.append(head);

  // body
  const body = el("div.day-body");
  const inner = el("div.inner");
  const pad = el("div.pad");

  // planner's note — authored context for the day (why it's light/heavy, a
  // continuation, an overlap warning, "reorder freely", etc). Plain text.
  if (day.note) {
    const n = el("div.day-note");
    n.append(el("span.ico", { text: "🗒️" }));
    n.append(el("span", { text: day.note }));
    pad.append(n);
  }

  // tasks (required first, grouped, then bonus track, then soft)
  const required = day.tasks.filter(t => !t.optional);
  const bonus = day.tasks.filter(t => t.optional);
  const movedIn = movedInTasks(rm, day.id);

  renderTaskList(pad, rm, S, required, false, day.id);
  if (movedIn.length) {
    pad.append(el("div.sec-title", { style: "margin-top:var(--s2)", text: "Moved in" }));
    renderTaskList(pad, rm, S, movedIn, true, day.id);
  }
  if (bonus.length) pad.append(bonusTrack(rm, bonus, day.id));
  for (const s of day.soft) pad.append(softItem(rm, s));

  if (!required.length && !bonus.length && !day.soft.length)
    pad.append(el("div.center-note", { style: "padding:var(--s4)", text: "Rest / off day" }));

  pad.append(userNote(rm, day));

  inner.append(pad); body.append(inner); card.append(body);

  installDayDrop(card, day.id, rm, rm.slug, rerender);
  // Right-click anywhere on the card → the day menu (info modals + move). Bound on
  // the header so a right-click on a task keeps its own affordances; the header is
  // the card's identity strip and never a drop/drag target for tasks.
  head.addEventListener("contextmenu", ev => openDayMenu(rm, day, ev, rerender));
  return card;
}

/* tasks that were moved INTO this day from another origin day */
function movedInTasks(rm, dayId) {
  const out = [];
  for (const d of rm.days) if (d.id !== dayId) for (const t of d.tasks) {
    if (t.optional) continue;
    if (currentDay(rm, rm.slug, t) === dayId) out.push(t);
  }
  return out;
}

function renderTaskList(container, rm, S, tasks, isMovedIn = false, hostId = null) {
  // handle grouping: consecutive tasks with same group get wrapped
  let i = 0;
  while (i < tasks.length) {
    const t = tasks[i];
    if (t.group) {
      const grp = [t]; let j = i + 1;
      while (j < tasks.length && tasks[j].group === t.group) { grp.push(tasks[j]); j++; }
      if (grp.length > 1) {
        const box = el("div.tgroup");
        for (const gt of grp) box.append(taskRow(rm, S, gt, isMovedIn, hostId));
        container.append(box); i = j; continue;
      }
    }
    container.append(taskRow(rm, S, t, isMovedIn, hostId));
    i++;
  }
}

/* A task row. Parents (tasks with sub-tasks) get a tri-state checkbox and an
 * expandable sub-list; plain single-work tasks render as before. */
function taskRow(rm, S, task, isMovedIn = false, hostId = null) {
  return task.subs ? parentTaskRow(rm, task, isMovedIn, hostId)
                   : leafTaskRow(rm, task, isMovedIn, hostId);
}

/* Shared: the "→ moved to / ↩ from" chip appended to a task's meta line. */
function movedChip(rm, slug, task, isMovedIn) {
  const movedTo = store.getMove(slug, task.id);
  if (movedTo && movedTo !== task.day && !isMovedIn) {
    // only chip a move that currentDay() actually honours (target day exists); a
    // dangling target falls back to origin there, so it must show no chip here.
    const dd = rm.daysById.get(movedTo);
    if (dd) return el("span.t-moved", { text: `→ moved to ${relDay(dayDate(rm, slug, dd))}` });
  }
  if (isMovedIn) {
    const od = rm.daysById.get(task.day);
    return el("span.t-moved", { text: `↩ from ${od ? relDay(dayDate(rm, slug, od)) : task.day}` });
  }
  return null;
}

/* "↩ carried over from …": the plan passed this task on from an earlier day so a date
 * stays within the daily cap (authored `carried`). Unlike a move it changes no date. */
function carriedChip(rm, task) {
  const from = carriedFrom(rm, task);
  if (!from) return null;
  return el("span.t-carried", { text: `↩ carried over from “${from.title}”`,
    title: `Planned with ${from.title} (${relDay(dayDate(rm, rm.slug, from))}) and passed on to keep that day within the daily cap` });
}

function leafTaskRow(rm, task, isMovedIn, hostId) {
  const slug = rm.slug;
  const done = store.isDone(slug, task.id);
  const row = el("div.task" + (done ? ".done" : ""), { dataset: { task: task.id } });

  const cb = el("button.checkbox", { role: "checkbox", "aria-checked": done ? "true" : "false",
    "aria-label": "Toggle task", html: checkIcon() });
  cb.onclick = () => {
    lastToggled = task.id; lastToggledHost = hostId;
    const willDo = !store.isDone(slug, task.id);
    const wasComplete = isDayComplete(rm, hostId);
    store.setTask(slug, task.id, willDo);
    if (willDo && !wasComplete && currentDay(rm, slug, task) === hostId && isDayComplete(rm, hostId)) celebrateDay = hostId;
    rerender();
  };
  row.append(cb);

  const bodyEl = el("div.t-body");
  bodyEl.append(taskLabelBlock(task));
  const meta = el("div.t-meta");
  meta.append(catChip(task.cat, rm));
  if (task.est) meta.append(el("span.t-est", { html: `${clockIcon()} ${fmtMins(task.est)}` }));
  meta.append(timerButton({ slug, leafId: task.id, label: task.lead || task.label, estMins: task.est, onLogged: rerender }));
  const chip = movedChip(rm, slug, task, isMovedIn);
  if (chip) meta.append(chip);
  const carried = carriedChip(rm, task);
  if (carried) meta.append(carried);
  bodyEl.append(meta);
  const recall = taskRecall(rm, task);
  if (recall) bodyEl.append(recall);
  row.append(bodyEl);

  row.append(moveHandle(rm, slug, task, row));
  return row;
}

/* A parent task: tri-state checkbox (ticks/clears all sub-tasks), a collapsed
 * summary with a progress bar, and an expandable list of its sub-tasks + takeaway. */
function parentTaskRow(rm, task, isMovedIn, hostId) {
  const slug = rm.slug;
  const prog = taskProgress(slug, task);
  const key = taskKey(slug, task.id);
  const openNow = expandedTasks.has(key);
  const row = el("div.task.parent" + (prog.complete ? ".done" : prog.partial ? ".partial" : "") +
    (openNow ? ".open" : ""), { dataset: { task: task.id } });

  const cb = el("button.checkbox", { role: "checkbox",
    "aria-checked": prog.complete ? "true" : prog.partial ? "mixed" : "false",
    "aria-label": prog.complete ? "Clear all sub-tasks" : "Complete all sub-tasks", html: checkIcon() });
  cb.onclick = e => {
    e && e.stopPropagation();
    lastToggled = task.id; lastToggledHost = hostId;
    const willDo = !prog.complete;                 // complete → clear all; else → do all
    const wasComplete = isDayComplete(rm, hostId);
    setAllSubs(slug, task, willDo);
    if (willDo && !wasComplete && currentDay(rm, slug, task) === hostId && isDayComplete(rm, hostId)) celebrateDay = hostId;
    rerender();
  };
  row.append(cb);

  const bodyEl = el("div.t-body");
  const head = el("div.t-parent-head", { role: "button", tabindex: "0",
    "aria-expanded": openNow ? "true" : "false" });
  head.append(leadBlock(task));
  const sp = el("div.t-subprogress");
  const bar = el("div.t-subbar"); bar.append(el("i", { style: `width:${prog.pct}%` }));
  sp.append(bar);
  sp.append(el("span.t-subcount", { text: `${prog.done}/${prog.total}` }));
  sp.append(el("span.t-subcaret", { html: caretIcon() }));
  head.append(sp);
  bodyEl.append(head);

  const meta = el("div.t-meta");
  meta.append(catChip(task.cat, rm));
  if (task.est) meta.append(el("span.t-est", { html: `${clockIcon()} ${fmtMins(task.est)}` }));
  const chip = movedChip(rm, slug, task, isMovedIn);
  if (chip) meta.append(chip);
  const carried = carriedChip(rm, task);
  if (carried) meta.append(carried);
  bodyEl.append(meta);

  const expand = el("div.t-expand");
  const subsBox = el("div.t-subs");
  for (const sub of task.subs) subsBox.append(subRow(rm, task, sub, hostId));
  expand.append(subsBox);
  if (task.model) expand.append(el("div.t-model", { html: task.model }));
  bodyEl.append(expand);

  const recall = taskRecall(rm, task);
  if (recall) bodyEl.append(recall);
  row.append(bodyEl);

  const toggle = () => {
    const o = !row.classList.contains("open");
    row.classList.toggle("open", o);
    head.setAttribute("aria-expanded", o ? "true" : "false");
    if (o) expandedTasks.add(key); else expandedTasks.delete(key);
  };
  head.addEventListener("click", e => { if (e.target.closest && e.target.closest("a")) return; toggle(); });
  head.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });

  row.append(moveHandle(rm, slug, task, row));
  return row;
}

/* One sub-task row (a leaf): its own checkbox, label, optional note, minutes, and
 * — once done — any recall cards distilled from that specific part. */
function subRow(rm, parent, sub, hostId) {
  const slug = rm.slug;
  const done = store.isDone(slug, sub.id);
  const row = el("div.subtask" + (done ? ".done" : ""), { dataset: { task: sub.id } });
  const cb = el("button.checkbox", { role: "checkbox", "aria-checked": done ? "true" : "false",
    "aria-label": "Toggle sub-task", html: checkIcon() });
  cb.onclick = e => {
    e && e.stopPropagation();
    lastToggled = sub.id; lastToggledHost = hostId;
    const willDo = !store.isDone(slug, sub.id);
    const wasComplete = isDayComplete(rm, hostId);
    store.setTask(slug, sub.id, willDo);
    if (willDo && !wasComplete && currentDay(rm, slug, parent) === hostId && isDayComplete(rm, hostId)) celebrateDay = hostId;
    rerender();
  };
  row.append(cb);
  const bodyEl = el("div.t-body");
  const labelEl = el("div.t-label", { html: sub.label || sub.lead || "" });
  const dot = infoDot(sub, sub.label || sub.lead);
  if (dot) labelEl.append(dot);
  bodyEl.append(labelEl);
  if (sub.note) bodyEl.append(el("div.t-subnote", { html: sub.note }));
  const meta = el("div.t-meta");
  if (sub.cat && sub.cat !== parent.cat) meta.append(catChip(sub.cat, rm));
  if (sub.est) meta.append(el("span.t-est", { html: `${clockIcon()} ${fmtMins(sub.est)}` }));
  meta.append(timerButton({ slug, leafId: sub.id, label: sub.label || sub.lead, estMins: sub.est, onLogged: rerender }));
  bodyEl.append(meta);
  const recall = taskRecall(rm, sub);
  if (recall) bodyEl.append(recall);
  row.append(bodyEl);
  return row;
}

/* The drag/move handle (parent-level move). */
function moveHandle(rm, slug, task, row) {
  const mv = el("button.t-move", { title: "Move task", "aria-label": "Move task", html: moveIcon() });
  mv.onclick = e => { e.stopPropagation(); openMovePicker(rm, slug, task, rerender); };
  makeDraggable(mv, row, task);
  return mv;
}

/* Just the lead line (rich) of a task — used as a parent's collapsed summary; its
 * refs live in the sub-tasks and its takeaway (model) shows when expanded. */
function leadBlock(task) {
  if (task.lead) {
    const leadEl = el("div.t-lead", { html: task.lead });
    const d = infoDot(task, task.lead); if (d) leadEl.append(d);
    return el("div.t-label.rich", {}, leadEl);
  }
  const plain = el("div.t-label", { html: task.label || "" });
  const d = infoDot(task, task.label); if (d) plain.append(d);
  return plain;
}

function bonusTrack(rm, bonus, dayId) {
  const wrap = el("div.bonus-track");
  // open/closed persists across tick rerenders (which rebuild the DOM)
  const key = taskKey(rm.slug, dayId);
  const isOpen = openBonus.has(key);
  const head = el("div.bonus-head", { html: `${starIcon()} Bonus · counts past 100%` });
  const box = el("div", { style: `display:${isOpen ? "flex" : "none"};flex-direction:column;gap:2px` });
  head.onclick = () => {
    const shown = box.style.display !== "none";
    box.style.display = shown ? "none" : "flex";
    if (shown) openBonus.delete(key); else openBonus.add(key);
  };
  for (const t of bonus) {
    const row = bonusRow(rm, t, dayId);
    box.append(row);
  }
  wrap.append(head, box);
  return wrap;
}
function bonusRow(rm, task, hostId) {
  const slug = rm.slug;
  const done = store.isDone(slug, task.id);
  const row = el("div.task.bonus" + (done ? ".done" : ""), { dataset: { task: task.id } });
  const cb = el("button.checkbox", { role: "checkbox", "aria-checked": done ? "true" : "false", html: checkIcon() });
  cb.onclick = () => {
    lastToggled = task.id; lastToggledHost = hostId;
    const willDo = !store.isDone(slug, task.id);
    const wasComplete = hostId ? isDayComplete(rm, hostId) : false;
    store.setTask(slug, task.id, willDo);
    if (willDo && !wasComplete && hostId && currentDay(rm, slug, task) === hostId && isDayComplete(rm, hostId)) celebrateDay = hostId;
    rerender();
  };
  row.append(cb);
  const bodyEl = el("div.t-body");
  bodyEl.append(taskLabelBlock(task));
  const meta = el("div.t-meta");
  meta.append(catChip(task.cat, rm));
  if (task.est) meta.append(el("span.t-est", { html: `${clockIcon()} ${fmtMins(task.est)}` }));
  meta.append(timerButton({ slug, leafId: task.id, label: task.lead || task.label, estMins: task.est, onLogged: rerender }));
  if (task.fallback) meta.append(el("span.t-est", { text: `· or short: ${task.fallback.label.replace(/<[^>]+>/g,"")}` }));
  const carried = carriedChip(rm, task);
  if (carried) meta.append(carried);
  bodyEl.append(meta);
  const recall = taskRecall(rm, task);
  if (recall) bodyEl.append(recall);
  row.append(bodyEl);
  return row;
}

/* ================================================================== *
 *  Soft items
 * ================================================================== */
function softItem(rm, s) {
  const slug = rm.slug;
  if (s.type === "hint") {
    return el("div.soft.hint", {}, el("span.ico", { text: "💡" }), el("div.t-label", { html: stripLead(s.label) }));
  }
  if (s.type === "callout") {
    const kind = /new|🆕/i.test(s.label) ? "nw" : /deprecat|⚠️/i.test(s.label) ? "dep" : "";
    return el("div.soft.callout" + (kind ? "." + kind : ""), {},
      el("span.ico", { text: kind === "nw" ? "🆕" : kind === "dep" ? "⚠️" : "🔗" }),
      el("div.t-label", { html: stripLead(s.label) }));
  }
  // tryout / suggestion — tickable, distinct, never in real progress
  const done = store.isSoftDone(slug, s.id);
  const row = el("div.soft.tryout" + (done ? ".done" : ""), { dataset: { soft: s.id } });
  const cb = el("button.checkbox", { role: "checkbox", "aria-checked": done ? "true" : "false", html: checkIcon() });
  cb.onclick = () => { store.setSoft(slug, s.id, !store.isSoftDone(slug, s.id)); rerender(); };
  row.append(cb);
  const bodyEl = el("div.t-body");
  bodyEl.append(el("div.t-label", { html: s.label }));
  bodyEl.append(el("div.t-meta", {}, el("span.extra-tag", { text: s.type === "suggestion" ? "suggestion" : "tryout · extra" })));
  row.append(bodyEl);
  return row;
}
const stripLead = s => s.replace(/^\s*(💡|🆕|⚠️|🔗)\s*/, "");

/* ================================================================== *
 *  Personal note (per day) — your own journal line, saved to the DB
 *  (key `note:<dayId>`). Distinct from the authored `day.note`.
 * ================================================================== */
function userNote(rm, day) {
  const wrap = el("div.usernote");
  const draw = () => {
    wrap.innerHTML = "";
    const text = store.getNote(rm.slug, day.id);
    if (text) {
      const head = el("div.usernote-head");
      head.append(el("span.usernote-cap", { html: `${penIcon()} Your note` }));
      const edit = el("button.usernote-edit", { text: "Edit" });
      edit.onclick = () => editNote(rm, day, draw);
      head.append(edit);
      wrap.append(head);
      wrap.append(el("div.usernote-body", { text }));   // white-space:pre-wrap keeps line breaks
    } else {
      const add = el("button.usernote-add", { html: `${penIcon()} Add a note` });
      add.onclick = () => editNote(rm, day, draw);
      wrap.append(add);
    }
  };
  draw();
  return wrap;
}
async function editNote(rm, day, refresh) {
  const current = store.getNote(rm.slug, day.id);
  const text = await inputModal({
    title: "Note for this day", subtitle: `${day.title} · ${fmtDateHuman(dayDate(rm, rm.slug, day))}`, icon: "🗒️",
    label: "Private to you — blockers, wins, where you stopped. Clear it to delete.",
    value: current, multiline: true, confirmLabel: "Save",
  });
  if (text === null) return;                            // cancelled
  store.setNote(rm.slug, day.id, text);                 // empty/whitespace → clears the row
  refresh();
  toast(text.trim() ? "Note saved" : "Note cleared", { type: "ok" });
}
const penIcon = () => `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z"/></svg>`;

/* ================================================================== *
 *  Extras / features panel
 * ================================================================== */
function extras(rm) {
  const wrap = el("div.extras");
  wrap.append(el("div.sec-title", { text: "References & extras" }));
  for (const f of rm.features) {
    const card = el("div.extra-card");
    if (f.title) card.append(el("h4", { text: f.title }));
    if (f.html) card.append(el("div", { html: f.html }));
    if (f.items) { const ul = el("ul"); for (const it of f.items) ul.append(el("li", { html: it })); card.append(ul); }
    wrap.append(card);
  }
  return wrap;
}

/* ================================================================== *
 *  Small pieces
 * ================================================================== */
/* A task's body. If the task uses the structured form (lead / refs / model) it is
 * laid out as distinct, scannable blocks — a bold lead line, a bulleted list of
 * reading/do items, and a highlighted takeaway. Otherwise it falls back to the
 * single-string `label` (how the older roadmaps are authored). */
function taskLabelBlock(task) {
  if (!(task.lead || (task.refs && task.refs.length) || task.model)) {
    const plain = el("div.t-label", { html: task.label });
    const d0 = infoDot(task, task.label); if (d0) plain.append(d0);
    return plain;
  }
  const wrap = el("div.t-label.rich");
  if (task.lead) {
    const leadEl = el("div.t-lead", { html: task.lead });
    const d1 = infoDot(task, task.lead); if (d1) leadEl.append(d1);
    wrap.append(leadEl);
  }
  if (task.refs && task.refs.length) {
    const ul = el("ul.t-refs");
    for (const r of task.refs) ul.append(el("li.t-ref", { html: r }));
    wrap.append(ul);
  }
  if (task.model) wrap.append(el("div.t-model", { html: task.model }));
  return wrap;
}
/* ---- Recall cards -----------------------------------------------------
 * A task can carry `cards` (short Q/A prompts distilled from its material).
 * They stay hidden until the task is DONE, then surface as a foldable deck so
 * revisiting a completed day is active recall, not re-reading. One card = a
 * button that flips question → answer on click (keyboard-accessible). */
function flashCard(card, sr = null) {
  if (!sr) {
    const fc = el("button.flashcard", { type: "button", "aria-expanded": "false",
      "aria-label": "Reveal answer" });
    fc.append(el("span.fc-q", { html: card.q }));
    fc.append(el("span.fc-a", { html: card.a }));
    fc.append(el("span.fc-hint", { text: "tap to reveal" }));
    fc.onclick = () => {
      const open = fc.classList.toggle("revealed");
      fc.setAttribute("aria-expanded", open ? "true" : "false");
      fc.setAttribute("aria-label", open ? "Hide answer" : "Reveal answer");
    };
    return fc;
  }

  // Gradable SM-2 card: non-nested <button class="fc-flip"> + sibling grading row
  const today = sr.today || todayStr();
  let curState = getCardState(sr.slug, sr.ownerId, sr.cardIndex);
  const fc = el("div.flashcard.gradable");
  const flip = el("button.fc-flip", { type: "button", "aria-expanded": "false", "aria-label": "Reveal answer" });
  flip.append(el("span.fc-q", { html: card.q }));
  flip.append(el("span.fc-a", { html: card.a }));
  flip.append(el("span.fc-hint", { text: "tap to reveal" }));
  const toggleReveal = () => {
    const open = fc.classList.toggle("revealed");
    flip.setAttribute("aria-expanded", open ? "true" : "false");
    flip.setAttribute("aria-label", open ? "Hide answer" : "Reveal answer");
  };
  flip.onclick = e => { if (e && e.stopPropagation) e.stopPropagation(); toggleReveal(); };
  fc.onclick = e => {
    if (e && e.target && e.target.closest && e.target.closest(".fc-grade")) return;
    toggleReveal();
  };
  fc.append(flip);

  const gradeRow = el("div.fc-grade", { role: "group", "aria-label": "Rate recall" });
  const statusEl = el("span.fc-sr-meta");
  const updateStatus = st => {
    statusEl.textContent = st ? `next ${fmtDateHuman(st.due)}` : "";
    statusEl.hidden = !st;
  };
  const renderGrades = () => {
    gradeRow.innerHTML = "";
    for (const [rating, label] of [["again", "Again"], ["hard", "Hard"], ["good", "Good"]]) {
      const next = gradeCard(curState, rating, today);
      const b = el(`button.fc-gbtn.${rating}`, { type: "button", dataset: { rating } });
      b.append(el("span.fg-lbl", { text: label }), el("span.fg-int", { text: fmtInterval(next.i) }));
      b.onclick = () => {
        saveCardState(sr.slug, sr.ownerId, sr.cardIndex, next);
        curState = next;
        updateStatus(curState);
        renderGrades();
        if (sr.onGraded) sr.onGraded(next, rating);
        else fc.classList.remove("revealed");
      };
      gradeRow.append(b);
    }
  };
  renderGrades();
  updateStatus(curState);
  fc.append(gradeRow, statusEl);
  return fc;
}
/* The per-task recall block: null unless the task is done and has cards. A parent
 * task unlocks when ALL its sub-tasks are done (it has no state of its own); a leaf
 * (sub-task or plain task) unlocks on its own tick. */
function taskRecall(rm, task) {
  if (!task.cards || !task.cards.length) return null;
  const unlocked = task.subs ? taskComplete(rm.slug, task) : store.isDone(rm.slug, task.id);
  if (!unlocked) return null;
  const wrap = el("div.t-recall");
  const head = el("button.t-recall-head", { type: "button", "aria-expanded": "false" });
  head.append(el("span.trh-ico", { text: "🎴" }));
  head.append(el("span.trh-label", { html: `Recall <b>${task.cards.length}</b>` }));
  head.append(el("span.trh-caret", { html: caretIcon() }));
  const deck = el("div.t-recall-deck");
  const today = todayStr();
  task.cards.forEach((c, idx) => deck.append(flashCard(c, {
    slug: rm.slug, ownerId: task.id, cardIndex: idx, today,
  })));
  head.onclick = () => {
    const open = wrap.classList.toggle("open");
    head.setAttribute("aria-expanded", open ? "true" : "false");
  };
  wrap.append(head, deck);
  return wrap;
}

function catChip(cat, rm) {
  cat = cat || "alt";                                   // never render a literal "undefined" chip
  const colorVar = `var(--cat-${cat}, var(--cat-alt))`;
  return el("span.chip", { text: cat, style: `--chip:${colorVar}` });
}

/* A small ⓘ affordance placed inline after a task/sub label. When the author
 * supplied `info` (richer HTML explaining the concept / what's expected), this
 * opens it in a modal. Returns null when there's nothing extra to show, so call
 * sites can append unconditionally. `titleText` seeds the modal heading. */
function infoDot(item, titleText) {
  if (!item || !item.info) return null;
  const b = el("button.info-dot", { type: "button", "aria-label": "More about this step",
    title: "More about this step", html: infoIcon() });
  b.onclick = e => {
    e && e.stopPropagation();
    openModal({
      icon: "💡", wide: false,
      title: "About this step",
      subtitle: stripTags(titleText || item.lead || item.label || "").slice(0, 140),
      body: `<div class="info-modal-body">${item.info}</div>`,
    });
  };
  return b;
}
const stripTags = s => (s || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
function iconBtn(title, svg, onClick) {
  const b = el("button.icon-btn", { title, "aria-label": title, html: svg }); b.onclick = onClick; return b;
}

/* icons */
const caretIcon = () => `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>`;
const clockIcon = () => `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>`;
const infoIcon = () => `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.5"/><path d="M12 11v5"/><circle cx="12" cy="7.6" r="0.1"/></svg>`;
const moveIcon = () => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 8l-4 4 4 4M17 8l4 4-4 4M3 12h18"/></svg>`;
const cardsIcon = () => `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="5" rx="1.5"/><rect x="3" y="11" width="18" height="4" rx="1.5"/><rect x="3" y="17" width="18" height="3" rx="1.5"/></svg>`;
const atlasIcon = () => `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="5" height="11" rx="1.2"/><rect x="10" y="3" width="5" height="7" rx="1.2"/><rect x="17" y="3" width="4" height="14" rx="1.2"/><rect x="10" y="12" width="5" height="9" rx="1.2"/><rect x="3" y="16" width="5" height="5" rx="1.2"/></svg>`;
const nowIcon = () => `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/></svg>`;
const starIcon = () => `<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2l3 6.5 7 .8-5.2 4.8 1.5 7L12 17.8 5.2 21l1.5-7L1.5 9.3l7-.8z"/></svg>`;
const exportIcon = () => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M8 7l4-4 4 4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"/></svg>`;
const importIcon = () => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3M8 11l4 4 4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"/></svg>`;

export { rerender };
