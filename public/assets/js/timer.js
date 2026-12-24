// timer.js — Built-in Focus / Pomodoro session timer (singleton floating pill).
//
// Running / paused timer state lives in localStorage so it survives rerenders
// and tab switches without hitting SQLite every second. Only completed logged
// minutes persist to journey_state under `actual_min:<leafId>` (kind: "meta")
// as an integer minute string — never mixed into stats.js invested/remaining/ETA.

import * as store from "./store.js";
import { confirmModal, toast } from "./ui.js";
import { el, fmtMins } from "./util.js";

export const TIMER_STORAGE_KEY = "roadmaps_timer_state";
const POMO_FOCUS_MS = 25 * 60 * 1000;
const POMO_BREAK_MS = 5 * 60 * 1000;

let state = null;          // active timer state (mirrored to localStorage)
let tickId = null;         // setInterval handle
let pillEl = null;         // singleton DOM node docked bottom-left
let baseTitle = null;      // original document.title while running
let onLoggedHook = null;   // optional repaint callback after logging / marking done

/* ---------- SQLite actual_min persistence ---------- */
export const actualMinKey = leafId => `actual_min:${leafId}`;

export function getActualMins(slug, leafId) {
  const cell = store.getCell(slug, actualMinKey(leafId));
  if (!cell || !cell.value) return 0;
  const n = parseInt(cell.value, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function addActualMins(slug, leafId, mins) {
  const add = Math.round(Number(mins) || 0);
  if (add <= 0) return getActualMins(slug, leafId);
  const next = getActualMins(slug, leafId) + add;
  store.setCell(slug, actualMinKey(leafId), "meta", String(next));
  return next;
}

export function clearActualMins(slug, leafId) {
  store.setCell(slug, actualMinKey(leafId), "meta", null);
}

/* ---------- pure timer state helpers ---------- */
function saveState() {
  try {
    if (state) localStorage.setItem(TIMER_STORAGE_KEY, JSON.stringify(state));
    else localStorage.removeItem(TIMER_STORAGE_KEY);
  } catch {}
}

function loadState() {
  try {
    const raw = JSON.parse(localStorage.getItem(TIMER_STORAGE_KEY) || "null");
    if (!raw || typeof raw !== "object" || !raw.slug || !raw.leafId) return null;
    return {
      slug: String(raw.slug),
      leafId: String(raw.leafId),
      label: String(raw.label || raw.leafId),
      estMins: Number(raw.estMins) || 0,
      mode: raw.mode === "pomodoro" ? "pomodoro" : "stopwatch",
      phase: raw.phase === "break" ? "break" : "focus",
      running: !!raw.running,
      startedAt: raw.running && Number.isFinite(raw.startedAt) ? raw.startedAt : null,
      elapsedMs: Number.isFinite(raw.elapsedMs) && raw.elapsedMs >= 0 ? raw.elapsedMs : 0,
      focusLoggedMs: Number.isFinite(raw.focusLoggedMs) && raw.focusLoggedMs >= 0 ? raw.focusLoggedMs : 0,
      sound: raw.sound !== false,
    };
  } catch { return null; }
}

export function getTimerState() { return state ? { ...state } : null; }

export function elapsedMsNow(st = state, nowMs = Date.now()) {
  if (!st) return 0;
  return st.elapsedMs + (st.running && st.startedAt != null ? Math.max(0, nowMs - st.startedAt) : 0);
}

export function focusMsNow(st = state, nowMs = Date.now()) {
  if (!st) return 0;
  const curFocus = st.phase === "break" ? 0 : elapsedMsNow(st, nowMs);
  return (st.focusLoggedMs || 0) + curFocus;
}

export function formatClock(ms) {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = n => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function displayClock(st = state, nowMs = Date.now()) {
  if (!st) return "00:00";
  const elMs = elapsedMsNow(st, nowMs);
  if (st.mode === "pomodoro") {
    const target = st.phase === "break" ? POMO_BREAK_MS : POMO_FOCUS_MS;
    return formatClock(Math.max(0, target - elMs));
  }
  return formatClock(elMs);
}

/* ---------- lifecycle actions ---------- */
export function startTimer({ slug, leafId, label = "", estMins = 0, mode = "stopwatch", onLogged = null } = {}, nowMs = Date.now()) {
  if (!slug || !leafId) return null;
  if (onLogged) onLoggedHook = onLogged;
  state = {
    slug, leafId,
    label: String(label || leafId).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, 80),
    estMins: Number(estMins) || 0,
    mode: mode === "pomodoro" ? "pomodoro" : "stopwatch",
    phase: "focus",
    running: true,
    startedAt: nowMs,
    elapsedMs: 0,
    focusLoggedMs: 0,
    sound: state ? state.sound : true,
  };
  saveState();
  syncLoop();
  renderPill();
  return getTimerState();
}

export function pauseTimer(nowMs = Date.now()) {
  if (!state || !state.running) return getTimerState();
  state.elapsedMs = elapsedMsNow(state, nowMs);
  state.running = false;
  state.startedAt = null;
  saveState();
  syncLoop();
  renderPill();
  return getTimerState();
}

export function resumeTimer(nowMs = Date.now()) {
  if (!state || state.running) return getTimerState();
  state.running = true;
  state.startedAt = nowMs;
  saveState();
  syncLoop();
  renderPill();
  return getTimerState();
}

export function resetTimer() {
  if (!state) return null;
  state.running = false;
  state.startedAt = null;
  state.elapsedMs = 0;
  state.focusLoggedMs = 0;
  state.phase = "focus";
  saveState();
  syncLoop();
  renderPill();
  return getTimerState();
}

export function setTimerMode(mode, nowMs = Date.now()) {
  if (!state) return null;
  const next = mode === "pomodoro" ? "pomodoro" : "stopwatch";
  if (state.mode === next) return getTimerState();
  if (state.phase === "focus") state.focusLoggedMs = (state.focusLoggedMs || 0) + elapsedMsNow(state, nowMs);
  state.mode = next;
  state.phase = "focus";
  state.elapsedMs = 0;
  state.startedAt = state.running ? nowMs : null;
  saveState();
  updateTitle();
  renderPill();
  return getTimerState();
}

export function toggleTimerSound() {
  if (!state) return null;
  state.sound = !state.sound;
  saveState();
  if (!state.sound) restoreTitle();
  renderPill();
  return getTimerState();
}

export function dismissTimer() {
  state = null;
  saveState();
  syncLoop();
  restoreTitle();
  if (pillEl) { pillEl.remove(); pillEl = null; }
}

/** Pause and remove the floating pill (e.g. when the session expires behind the
 *  lock screen) while keeping accumulated elapsed time in localStorage. */
export function hideTimerForLock() {
  if (state && state.running) pauseTimer();
  syncLoop();
  restoreTitle();
  if (pillEl) { pillEl.remove(); pillEl = null; }
}

/** Log accumulated focus minutes (>= 30s rounds to >= 1m) to actual_min:<leafId>
 *  and tear down the active timer pill. */
export function logAndStopTimer({ markDone = false, nowMs = Date.now() } = {}) {
  if (!state) return { logged: false, mins: 0, slug: null, leafId: null };
  const snap = state;
  const ms = focusMsNow(snap, nowMs);
  const mins = ms >= 30000 ? Math.max(1, Math.round(ms / 60000)) : 0;
  if (mins > 0) addActualMins(snap.slug, snap.leafId, mins);
  if (markDone) store.setTask(snap.slug, snap.leafId, true);
  dismissTimer();
  return { logged: mins > 0, mins, slug: snap.slug, leafId: snap.leafId, label: snap.label };
}

/** Restore an active/paused timer from localStorage on boot. */
export function restoreTimer(onLogged = null) {
  if (onLogged) onLoggedHook = onLogged;
  const loaded = loadState();
  if (!loaded) return null;
  state = loaded;
  syncLoop();
  renderPill();
  return getTimerState();
}

/* ---------- Pomodoro chime + title indicator ---------- */
function playChime() {
  if (!state || !state.sound) return;
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = state.phase === "break" ? 523.25 : 659.25;
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.55);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.6);
    setTimeout(() => { try { ctx.close(); } catch {} }, 800);
  } catch {}
}

function updateTitle() {
  if (!state || !state.running || !state.sound) { restoreTitle(); return; }
  if (baseTitle === null) baseTitle = document.title;
  const tag = state.mode === "pomodoro" ? (state.phase === "break" ? "Break" : "Focus") : "Timer";
  document.title = `⏱ ${displayClock(state)} · ${tag} — ${baseTitle}`;
}

function restoreTitle() {
  if (baseTitle !== null) {
    document.title = baseTitle;
    baseTitle = null;
  }
}

export function checkPomodoroRollover(nowMs = Date.now()) {
  if (!state || !state.running || state.mode !== "pomodoro") return false;
  const target = state.phase === "break" ? POMO_BREAK_MS : POMO_FOCUS_MS;
  if (elapsedMsNow(state, nowMs) < target) return false;

  if (state.phase === "focus") {
    state.focusLoggedMs = (state.focusLoggedMs || 0) + POMO_FOCUS_MS;
    state.phase = "break";
    toast("Focus block done — take a 5m break.", { type: "ok" });
  } else {
    state.phase = "focus";
    toast("Break over — ready to focus again.", { type: "" });
  }
  state.elapsedMs = 0;
  state.startedAt = nowMs;
  saveState();
  playChime();
  return true;
}

function syncLoop() {
  if (tickId) { clearInterval(tickId); tickId = null; }
  if (state && state.running) {
    updateTitle();
    tickId = setInterval(() => {
      if (checkPomodoroRollover()) renderPill();
      else updateClockText();
      updateTitle();
    }, 1000);
  } else {
    restoreTitle();
  }
}

function updateClockText() {
  if (!pillEl || !state) return;
  const clk = pillEl.querySelector(".ft-clock");
  if (clk) clk.textContent = displayClock(state);
}

/* ---------- floating mini-pill UI ---------- */
function renderPill() {
  if (typeof document === "undefined" || !document.body) return;
  if (!state) { if (pillEl) { pillEl.remove(); pillEl = null; } return; }
  if (!pillEl) {
    pillEl = el("div#focus-timer.focus-timer", { role: "region", "aria-label": "Focus timer" });
    document.body.append(pillEl);
  }
  pillEl.innerHTML = "";
  pillEl.classList.toggle("running", state.running);
  pillEl.classList.toggle("break", state.mode === "pomodoro" && state.phase === "break");

  const top = el("div.ft-top");
  top.append(el("span.ft-clock", { text: displayClock(state) }));
  top.append(el("span.ft-label", { text: state.phase === "break" ? "Break · 5m" : state.label, title: state.label }));
  const closeB = el("button.ft-icon", { type: "button", title: "Close without logging", "aria-label": "Close timer", text: "×" });
  closeB.onclick = () => dismissTimer();
  top.append(closeB);

  const controls = el("div.ft-ctrls");
  const modeB = el("button.ft-btn", {
    type: "button",
    text: state.mode === "pomodoro" ? "25/5" : "Focus",
    title: "Switch between Stopwatch and 25/5 Pomodoro",
  });
  modeB.onclick = () => setTimerMode(state.mode === "pomodoro" ? "stopwatch" : "pomodoro");

  const playB = el("button.ft-btn.primary", {
    type: "button",
    text: state.running ? "Pause" : "Start",
    "aria-label": state.running ? "Pause timer" : "Start timer",
  });
  playB.onclick = () => (state.running ? pauseTimer() : resumeTimer());

  const resetB = el("button.ft-btn", { type: "button", text: "Reset", "aria-label": "Reset timer" });
  resetB.onclick = () => resetTimer();

  const soundB = el("button.ft-icon", {
    type: "button",
    text: state.sound ? "🔔" : "🔕",
    title: state.sound ? "Mute chime & tab title" : "Enable chime & tab title",
    "aria-label": "Toggle timer sound and title indicator",
  });
  soundB.onclick = () => toggleTimerSound();

  const logB = el("button.ft-btn.ok", { type: "button", text: "Log & stop" });
  logB.onclick = async () => {
    const { slug, leafId, label } = state;
    const alreadyDone = store.isDone(slug, leafId);
    const res = logAndStopTimer({ markDone: false });
    if (!res.logged) {
      toast("Session under 30s — nothing logged.", { type: "" });
      return;
    }
    toast(`Logged ${fmtMins(res.mins)} on "${label}"`, { type: "ok" });
    if (!alreadyDone) {
      const ok = await confirmModal({
        title: "Mark task done?",
        body: `You logged ${fmtMins(res.mins)} on "${label}". Mark it complete?`,
        confirmLabel: "Mark done",
        cancelLabel: "Keep open",
      });
      if (ok) store.setTask(slug, leafId, true);
    }
    if (onLoggedHook) onLoggedHook();
  };

  controls.append(modeB, playB, resetB, soundB, logB);
  pillEl.append(top, controls);
}

/* ---------- trigger button beside task estimate ---------- */
const timerSvg = () => `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9 2h6M19 5l1.5 1.5"/></svg>`;

export function timerButton({ slug, leafId, label = "", estMins = 0, onLogged = null }) {
  const actual = getActualMins(slug, leafId);
  const wrap = el("span.t-timer-wrap");
  const btn = el("button.t-timer-btn", {
    type: "button",
    title: actual > 0 ? `Start timer (${fmtMins(actual)} logged)` : "Start focus timer",
    "aria-label": `Start focus timer for ${String(label || leafId).replace(/<[^>]+>/g, "").trim()}`,
    html: timerSvg(),
  });
  btn.onclick = e => {
    if (e && e.stopPropagation) e.stopPropagation();
    startTimer({ slug, leafId, label, estMins, onLogged });
  };
  wrap.append(btn);
  if (actual > 0) wrap.append(el("span.t-actual", { text: `${fmtMins(actual)} actual`, title: "Logged actual focus time" }));
  return wrap;
}
