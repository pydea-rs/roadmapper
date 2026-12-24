// whatsnew.js — Interactive "What's New" feature walkthrough.
//
// Shows automatically once per WHATS_NEW_VERSION until the user finishes the
// tour (or clicks "Skip & don't show again"). Closing early with × / Escape /
// scrim leaves it unseen so they won't miss the rest. Reopenable anytime from
// Settings → Guide → What's new or the Command Palette (Ctrl+K / `/`).
//
// Stored in localStorage (pure UI preference — never pollutes SQLite journey
// exports or triggers a DB migration). Zero dependencies beyond ui.js & util.js.

import { openModal } from "./ui.js";
import { el } from "./util.js";

export const WHATS_NEW_KEY = "roadmaps_whatsnew_seen";
export const WHATS_NEW_VERSION = "2026.12";

export const WHATS_NEW_CHAPTERS = [
  {
    id: "navigate",
    tab: "Navigate",
    icon: "⚡",
    title: "Find anything in two keystrokes",
    intro: "Skip the scrolling across 500+ day cards — jump straight to tasks, notes, views, or your reading queue.",
    preview: "palette",
    items: [
      {
        icon: "⌘",
        title: "Global Command Palette",
        where: "Ctrl+K or /",
        desc: "Fuzzy-search tasks, days, personal notes, catalogued sources, and quick commands — including switching themes or opening Views in either Cards or Atlas mode.",
        actionLabel: "Open palette",
        actionKey: "openPalette",
      },
      {
        icon: "📚",
        title: "Unified Library",
        where: "#/library",
        desc: "See every catalogued book, paper, and course in one reading queue with % progress and a one-click jump to where it's scheduled next.",
        actionLabel: "Go to Library",
        href: "#/library",
      },
    ],
  },
  {
    id: "focus",
    tab: "Focus",
    icon: "🎯",
    title: "Focus deeper and retain what you learn",
    intro: "Track real study time, review unlocked concepts with spaced repetition, and close each week with a crisp digest.",
    preview: "focus",
    items: [
      {
        icon: "⏱️",
        title: "Focus / Pomodoro Timer",
        where: "Clock icon on tasks",
        desc: "Click the clock icon on any leaf task or sub-task to start a quiet timer. Pause, resume, and log actual minutes against the estimate to calibrate future planning.",
      },
      {
        icon: "🎴",
        title: "SM-2 Recall Cards",
        where: "#/today · Recall panel",
        desc: "Completed tasks unlock flashcards. Answer mentally before flipping, then grade Again / Hard / Good so concepts you forget resurface right on time.",
        actionLabel: "Go to Today",
        href: "#/today",
      },
      {
        icon: "🪞",
        title: "Weekly Review Digest",
        where: "#/today · Weekly review",
        desc: "Summarize completed tasks, slipped work, best day, and personal notes for the week — copyable as Markdown. A gentle Sun/Mon nudge appears at the top of Today.",
        actionLabel: "Open review",
        actionKey: "openWeeklyReview",
      },
    ],
  },
  {
    id: "plan",
    tab: "Plan",
    icon: "🛡️",
    title: "Plan gracefully around real life",
    intro: "When overdue cards pile up or life interrupts your schedule, recover calmly without editing roadmap files.",
    preview: "plan",
    items: [
      {
        icon: "🧭",
        title: "Adaptive Catch-up Planner",
        where: "Today & #/horizon",
        desc: "Previews how to place overdue tasks into the next 14 days strictly under the 180m/day ceiling — inspect the load bars first, then apply in one click (with Undo).",
        actionLabel: "Go to Horizon",
        href: "#/horizon",
      },
      {
        icon: "⏸️",
        title: "Pause / Grace-Window Mode",
        where: "Settings → Whole journey",
        desc: "Taking sick days or a busy week off? Record a pause span to shift future effective dates forward non-destructively — protecting your streaks and on-time stats.",
        actionLabel: "Open Pause mode",
        actionKey: "openPause",
      },
    ],
  },
  {
    id: "insights",
    tab: "Insights",
    icon: "📊",
    title: "See your real pace and balance",
    intro: "Insights now separates core roadmaps from side tracks, projects real-world finish dates, and exports your log.",
    preview: "insights",
    items: [
      {
        icon: "⚡",
        title: "Main only vs All mode",
        where: "#/insights · scope",
        desc: "Toggle headline progress, on-time rate, and forecast between all roadmaps combined and your core main track only.",
      },
      {
        icon: "📈",
        title: "Slippage Forecast",
        where: "#/insights · drift",
        desc: "Compares your original plan end date against a rolling 4-week actual-pace projection so you spot drift early.",
      },
      {
        icon: "🟩",
        title: "Year Activity Heatmap",
        where: "#/insights · heatmap",
        desc: "A 52-week consistency calendar across all effort. Click any day square to inspect what you worked on.",
      },
      {
        icon: "📊",
        title: "Track Balance Chart",
        where: "#/insights · balance",
        desc: "Stacked weekly breakdown of Main, Side, and Bonus effort so side roadmaps stay healthy without crowding core tracks.",
      },
      {
        icon: "📤",
        title: "Exportable Study Log",
        where: "#/insights · Export log",
        desc: "Download completed tasks and personal notes grouped by week as Markdown or CSV — great for monthly retrospectives or write-ups.",
        actionLabel: "Go to Insights",
        href: "#/insights",
      },
    ],
  },
  {
    id: "polish",
    tab: "Polish",
    icon: "✨",
    title: "Clearer visuals & always easy to revisit",
    intro: "A few quiet upgrades keep every number honest — and this guide stays one click away whenever you need a refresher.",
    preview: "polish",
    items: [
      {
        icon: "◯",
        title: "Secondary-Day Clarity",
        where: "Timeline · Atlas · Horizon",
        desc: "Days containing only secondary-track tasks now show a muted Secondary ring instead of 0/0 actual, giving honest feedback while primary totals stay separate.",
      },
      {
        icon: "🎯",
        title: "Estimation Accuracy",
        where: "#/insights (auto-unlocks)",
        desc: "Once you log Focus Timer minutes on 3+ tasks, Insights automatically adds a chart comparing actual minutes against your estimates.",
      },
      {
        icon: "❓",
        title: "Reopen this guide anytime",
        where: "Settings → Guide · Ctrl+K",
        desc: "After you finish, this tour won't pop up again automatically. Reopen it anytime from Settings → What's new, or search \"What's new\" in the Command Palette.",
      },
    ],
  },
];

let activeCtrl = null;
let keyHandler = null;

/** True if the user has already completed or skipped the current version. */
export function hasSeenWhatsNew() {
  try { return localStorage.getItem(WHATS_NEW_KEY) === WHATS_NEW_VERSION; } catch { return false; }
}

/** Persist the current version as seen. */
export function markWhatsNewSeen() {
  try { localStorage.setItem(WHATS_NEW_KEY, WHATS_NEW_VERSION); } catch {}
}

/** Clear the seen flag (useful for testing or re-showing on next boot). */
export function resetWhatsNewSeen() {
  try { localStorage.removeItem(WHATS_NEW_KEY); } catch {}
}

/** Auto-open once per version when unseen. Returns the modal controller or null. */
export function maybeShowWhatsNew(hooks = {}) {
  if (hasSeenWhatsNew()) return null;
  return openWhatsNew(hooks);
}

/** Open the interactive What's New guide (safe to call repeatedly; won't stack). */
export function openWhatsNew(hooks = {}) {
  if (activeCtrl) return activeCtrl;

  const total = WHATS_NEW_CHAPTERS.length;
  const alreadySeen = hasSeenWhatsNew();
  let step = 0;
  const visited = new Set([0]);

  const root = el("div.wn-modal");
  const rail = el("div.wn-rail", { role: "tablist", "aria-label": "What's new chapters" });
  const progWrap = el("div.wn-prog", { "aria-hidden": "true" });
  const progBar = el("i");
  progWrap.append(progBar);

  const stage = el("div.wn-stage", { role: "tabpanel" });
  const foot = el("div.wn-foot");

  root.append(rail, progWrap, stage, foot);

  const ctrl = openModal({
    icon: "✨",
    title: "What's new in Roadmaps",
    subtitle: `${countFeatures()} upgrades across navigation, focus, planning, and analytics`,
    body: root,
    wide: true,
    dismissable: true,
    onClose: () => {
      if (keyHandler) {
        document.removeEventListener("keydown", keyHandler);
        keyHandler = null;
      }
      activeCtrl = null;
      if (hooks.onClose) hooks.onClose();
    },
  });
  activeCtrl = ctrl;
  if (ctrl.modal) ctrl.modal.classList.add("wn-dialog");

  const finishAndClose = () => {
    markWhatsNewSeen();
    if (hooks.onSeen) hooks.onSeen();
    ctrl.close();
  };

  const runAction = item => {
    ctrl.close();
    if (item.actionKey && typeof hooks[item.actionKey] === "function") {
      // Wait for openModal's 200ms exit transition so its prevFocus restore
      // never steals focus from the newly opened palette / review / pause modal.
      setTimeout(() => hooks[item.actionKey](), 220);
      return;
    }
    if (item.href) {
      window.location.hash = item.href;
      if (hooks.onNavigate) hooks.onNavigate(item.href);
    }
  };

  const setStep = next => {
    step = Math.max(0, Math.min(total - 1, next));
    visited.add(step);
    renderStep();
    if (stage && typeof stage.scrollTop === "number") stage.scrollTop = 0;
  };

  const renderRail = () => {
    rail.innerHTML = "";
    WHATS_NEW_CHAPTERS.forEach((ch, idx) => {
      const isCur = idx === step;
      const isDone = visited.has(idx) && !isCur;
      const b = el("button.wn-tab" + (isCur ? ".active" : "") + (isDone ? ".visited" : ""), {
        type: "button",
        role: "tab",
        title: ch.tab,
        "aria-label": `${idx + 1}. ${ch.tab}`,
        "aria-selected": isCur ? "true" : "false",
        dataset: { step: String(idx) },
      });
      b.append(el("span.wn-tab-num", { text: isDone ? "✓" : String(idx + 1) }));
      b.append(el("span.wn-tab-lbl", { text: ch.tab }));
      b.onclick = () => setStep(idx);
      rail.append(b);
    });
    progBar.style.width = `${Math.round(((step + 1) / total) * 100)}%`;
  };

  const renderStage = () => {
    const ch = WHATS_NEW_CHAPTERS[step];
    stage.innerHTML = "";

    const head = el("div.wn-ch-head");
    head.append(el("div.wn-ch-ico", { text: ch.icon, "aria-hidden": "true" }));
    const headTxt = el("div.wn-ch-txt");
    const titleRow = el("div.wn-ch-trow");
    titleRow.append(el("h3", { text: ch.title }));
    titleRow.append(el("span.wn-step-count", { text: `${step + 1} / ${total}` }));
    headTxt.append(titleRow, el("p", { text: ch.intro }));
    head.append(headTxt);
    stage.append(head);

    const preview = buildPreview(ch.preview);
    if (preview) stage.append(preview);

    const grid = el("div.wn-list");
    for (const item of ch.items) {
      const card = el("div.wn-card");
      card.append(el("div.wn-card-ico", { text: item.icon, "aria-hidden": "true" }));
      const body = el("div.wn-card-body");
      const top = el("div.wn-card-top");
      top.append(el("span.wn-card-title", { text: item.title }));
      if (item.where) top.append(el("span.wn-where", { text: item.where }));
      body.append(top);
      body.append(el("p.wn-card-desc", { text: item.desc }));
      card.append(body);
      if (item.actionLabel && (item.href || (item.actionKey && typeof hooks[item.actionKey] === "function"))) {
        const btn = el("button.btn.sm.wn-try", { type: "button", text: `${item.actionLabel} →` });
        btn.onclick = () => runAction(item);
        card.append(btn);
      }
      grid.append(card);
    }
    stage.append(grid);
  };

  const renderFoot = () => {
    foot.innerHTML = "";
    const left = el("div.wn-foot-left");
    const right = el("div.wn-foot-right");

    const isLast = step === total - 1;
    if (!alreadySeen && !isLast) {
      const skip = el("button.btn.sm.ghost.wn-skip", { type: "button", text: "Skip & don't show again" });
      skip.onclick = finishAndClose;
      left.append(skip);
    } else if (alreadySeen) {
      left.append(el("span.wn-seen-note", { text: "Reopened from guide" }));
    }

    if (step > 0) {
      const back = el("button.btn.sm.ghost.wn-back", { type: "button", text: "← Back" });
      back.onclick = () => setStep(step - 1);
      right.append(back);
    }

    if (isLast) {
      const done = el("button.btn.sm.primary.wn-done", {
        type: "button",
        text: alreadySeen ? "Close" : "Got it — finish",
      });
      done.onclick = finishAndClose;
      right.append(done);
    } else {
      const next = el("button.btn.sm.primary.wn-next", { type: "button", text: "Next →" });
      next.onclick = () => setStep(step + 1);
      right.append(next);
    }

    foot.append(left, right);
  };

  const renderStep = () => {
    const focusInFoot = !!(document.activeElement && foot.contains(document.activeElement));
    renderRail();
    renderStage();
    renderFoot();
    if (focusInFoot) {
      const target = foot.querySelector(".wn-next, .wn-done");
      if (target && target.focus) target.focus();
    }
  };

  // Keyboard navigation inside the tour (yields when focus is on a button activating Enter)
  keyHandler = e => {
    if (!activeCtrl) return;
    const tag = String((e.target && e.target.tagName) || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === "ArrowRight" && step < total - 1) {
      e.preventDefault(); setStep(step + 1);
    } else if (e.key === "ArrowLeft" && step > 0) {
      e.preventDefault(); setStep(step - 1);
    }
  };
  document.addEventListener("keydown", keyHandler);

  renderStep();
  return ctrl;
}

function countFeatures() {
  return WHATS_NEW_CHAPTERS.reduce((sum, ch) => sum + ch.items.length, 0);
}

/* Lightweight CSS-only visual mini-previews demonstrating each chapter's UI. */
function buildPreview(kind) {
  const wrap = el("div.wn-preview", { "aria-hidden": "true" });

  if (kind === "palette") {
    const bar = el("div.wn-pv-pal");
    bar.append(el("span.wn-pv-ico", { text: "⌘" }));
    bar.append(el("span.wn-pv-q", { text: "Jump to library, note, or task…" }));
    const keys = el("span.wn-pv-keys");
    keys.append(el("kbd", { text: "Ctrl" }), el("span", { text: "+" }), el("kbd", { text: "K" }));
    keys.append(el("span.wn-pv-or", { text: "or" }), el("kbd", { text: "/" }));
    bar.append(keys);
    wrap.append(bar);
    return wrap;
  }

  if (kind === "focus") {
    const row = el("div.wn-pv-row");
    const timer = el("span.wn-pv-chip.accent", { text: "⏱ 24:18 · focus" });
    const grades = el("div.wn-pv-grades");
    grades.append(
      el("span.wn-pv-g.again", { text: "Again" }),
      el("span.wn-pv-g.hard", { text: "Hard" }),
      el("span.wn-pv-g.good", { text: "Good" }),
    );
    const md = el("span.wn-pv-chip", { text: "🪞 Weekly review · Markdown" });
    row.append(timer, grades, md);
    wrap.append(row);
    return wrap;
  }

  if (kind === "plan") {
    const row = el("div.wn-pv-plan");
    const barBox = el("div.wn-pv-load");
    barBox.append(el("span.wn-pv-lbl", { text: "Daily cap 180m" }));
    const track = el("div.wn-pv-track");
    const fill = el("i.wn-pv-fill", { style: "width:78%" });
    track.append(fill);
    barBox.append(track, el("span.wn-pv-lbl", { text: "140m" }));
    const pause = el("span.wn-pv-chip.warn", { text: "⏸ Paused · streaks safe" });
    row.append(barBox, pause);
    wrap.append(row);
    return wrap;
  }

  if (kind === "insights") {
    const row = el("div.wn-pv-ins");
    const scope = el("div.wn-pv-seg");
    scope.append(el("span.on", { text: "All" }), el("span", { text: "Main only" }));

    const hm = el("div.wn-pv-hm");
    const levels = [0, 1, 2, 3, 2, 4, 1, 0, 2, 3, 4, 2, 3, 1, 2, 3, 0, 2, 4, 3, 2];
    for (const lv of levels) hm.append(el(`i.lv${lv}`));

    const stack = el("div.wn-pv-stack");
    stack.append(
      el("i.main", { style: "width:58%" }),
      el("i.side", { style: "width:28%" }),
      el("i.bonus", { style: "width:14%" }),
    );
    row.append(scope, hm, stack);
    wrap.append(row);
    return wrap;
  }

  if (kind === "polish") {
    const row = el("div.wn-pv-row");
    const ring = el("span.wn-pv-secring");
    ring.append(el("i"), el("span", { text: "Secondary" }));
    const acc = el("span.wn-pv-chip.ok", { text: "Actual vs Est · unlocks at 3 tasks" });
    const guide = el("span.wn-pv-chip", { text: "Settings → What's new" });
    row.append(ring, acc, guide);
    wrap.append(row);
    return wrap;
  }

  return null;
}
