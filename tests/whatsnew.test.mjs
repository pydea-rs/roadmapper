// whatsnew.test.mjs — interactive "What's New" guide: versioned seen flag,
// auto-open when unseen, full chapter coverage, step/keyboard navigation,
// early-close vs finish/skip semantics, Try-it actions, Settings drawer button,
// and Command Palette integration.
// jsdom-gated like the other DOM suites; SKIPS cleanly when jsdom is absent.
import { suite } from "./_harness.mjs";

const t = suite("whatsnew");

let JSDOM;
try { ({ JSDOM } = await import("jsdom")); }
catch { t.skip("jsdom not installed (run: npm --prefix tests install)"); }

if (JSDOM) await run();
t.done();

async function run() {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div id="app"></div>
    <div id="lock" hidden></div>
    <div id="fab"></div>
    <div id="drawer-root">
      <div class="drawer-scrim"></div>
      <div class="drawer"><button id="drawer-close"></button><div id="drawer-body"></div></div>
    </div>
    <div id="modal-root"></div>
    <div id="toast-root"></div>
  </body></html>`, { url: "http://localhost/" });
  const w = dom.window;
  global.window = w;
  global.document = w.document;
  global.location = w.location;
  global.localStorage = w.localStorage;
  global.requestAnimationFrame = fn => setTimeout(fn, 0);
  global.Node = w.Node;
  w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

  const base = new URL("../public/assets/js/", import.meta.url);
  await import(new URL("../../roadmaps/_index.js", base).href);
  const wn = await import(new URL("whatsnew.js", base).href);
  const ui = await import(new URL("ui.js", base).href);
  const pal = await import(new URL("palette.js", base).href);

  const $ = s => w.document.querySelector(s);
  const $$ = s => [...w.document.querySelectorAll(s)];
  const wait = (ms = 240) => new Promise(r => setTimeout(r, ms));
  const click = n => n.dispatchEvent(new w.MouseEvent("click", { bubbles: true, cancelable: true }));
  const key = (k) => w.document.dispatchEvent(new w.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));

  t.group("content integrity — every chapter & recent feature is represented");
  t.ok(wn.WHATS_NEW_CHAPTERS.length === 5, "has 5 concise chapters");
  const allTitles = wn.WHATS_NEW_CHAPTERS.flatMap(ch => ch.items.map(i => i.title)).join(" | ");
  for (const needle of [
    "Command Palette", "Unified Library", "Focus / Pomodoro Timer",
    "SM-2 Recall Cards", "Weekly Review Digest", "Adaptive Catch-up Planner",
    "Pause / Grace-Window Mode", "Main only", "Slippage Forecast",
    "Year Activity Heatmap", "Track Balance Chart", "Exportable Study Log",
    "Secondary-Day Clarity", "Estimation Accuracy", "Reopen this guide",
  ]) {
    t.ok(allTitles.includes(needle), `covers "${needle}"`);
  }
  for (const ch of wn.WHATS_NEW_CHAPTERS) {
    t.ok(ch.title && ch.intro && ch.tab && ch.preview && ch.items.length >= 2,
      `chapter "${ch.id}" is complete`);
  }

  t.group("persistence — versioned seen/unseen flag");
  wn.resetWhatsNewSeen();
  t.eq(wn.hasSeenWhatsNew(), false, "unseen initially");
  w.localStorage.setItem(wn.WHATS_NEW_KEY, "2025.01");
  t.eq(wn.hasSeenWhatsNew(), false, "older version counts as unseen");
  wn.markWhatsNewSeen();
  t.eq(wn.hasSeenWhatsNew(), true, "current version counts as seen");
  t.eq(wn.maybeShowWhatsNew(), null, "maybeShowWhatsNew stays quiet once seen");
  wn.resetWhatsNewSeen();

  t.group("auto-open + stepping + Escape does NOT mark unseen tour finished");
  const ctrl1 = wn.maybeShowWhatsNew();
  t.ok(ctrl1 && $(".wn-modal"), "opens automatically when unseen");
  t.eq($$("#modal-root .modal-layer").length, 1, "one modal open");
  t.eq($(".wn-step-count").textContent, "1 / 5", "starts at step 1 / 5");
  t.eq(wn.openWhatsNew(), ctrl1, "re-calling openWhatsNew does not stack duplicates");

  // Step forward & backward via buttons and keyboard
  click($(".wn-next"));
  t.eq($(".wn-step-count").textContent, "2 / 5", "Next advances to step 2");
  key("ArrowRight");
  t.eq($(".wn-step-count").textContent, "3 / 5", "ArrowRight advances to step 3");
  key("ArrowLeft");
  t.eq($(".wn-step-count").textContent, "2 / 5", "ArrowLeft returns to step 2");
  t.ok($('.wn-tab[data-step="0"]').classList.contains("visited"), "visited tab gets checkmark state");
  click($('.wn-tab[data-step="3"]'));
  t.eq($(".wn-step-count").textContent, "4 / 5", "clicking step tab jumps directly");

  // Closing early with Escape leaves it unseen
  key("Escape");
  await wait(260);
  t.eq(wn.hasSeenWhatsNew(), false, "closing early with Escape keeps it unseen");
  t.eq($$("#modal-root .modal-layer").length, 0, "modal closed");

  t.group("Try it closes guide & runs action without prematurely marking seen");
  let palOpened = 0;
  wn.openWhatsNew({ openPalette: () => { palOpened++; } });
  const tryBtn = $(".wn-try");
  t.ok(tryBtn && /Open palette/.test(tryBtn.textContent), "first card has Open palette button");
  click(tryBtn);
  await wait(260);
  t.eq(palOpened, 1, "Try-it action ran");
  t.eq(wn.hasSeenWhatsNew(), false, "Try-it does not prematurely mark whole tour seen");

  t.group("Skip & don't show again marks seen immediately");
  let seenCb = 0;
  wn.openWhatsNew({ onSeen: () => { seenCb++; } });
  t.ok($(".wn-skip"), "Skip button is visible while unseen");
  click($(".wn-skip"));
  await wait(260);
  t.eq(wn.hasSeenWhatsNew(), true, "Skip marks current version seen");
  t.eq(seenCb, 1, "onSeen callback fired");

  t.group("finishing on final chapter marks seen; reopening manually shows Close");
  wn.resetWhatsNewSeen();
  wn.openWhatsNew();
  click($('.wn-tab[data-step="4"]'));
  t.eq($(".wn-step-count").textContent, "5 / 5", "jumped to final chapter");
  t.ok($(".wn-done") && /Got it/.test($(".wn-done").textContent), "final button reads Got it — finish");
  t.ok(!$(".wn-skip"), "no redundant Skip on final step");
  click($(".wn-done"));
  await wait(260);
  t.eq(wn.hasSeenWhatsNew(), true, "finishing marks seen");

  wn.openWhatsNew();
  click($('.wn-tab[data-step="4"]'));
  t.ok($(".wn-done") && $(".wn-done").textContent === "Close", "reopened guide shows Close");
  t.ok($(".wn-seen-note"), "reopened guide shows Reopened note");
  key("Escape");
  await wait(260);

  t.group("Settings drawer Guide button + unseen badge");
  wn.resetWhatsNewSeen();
  let drawerOpens = 0;
  ui.initDrawer({
    openWhatsNew: () => { drawerOpens++; },
    whatsNewUnseen: () => !wn.hasSeenWhatsNew(),
  });
  ui.openDrawer();
  const btn = $("#drawer-whatsnew-btn");
  t.ok(btn && /What's new/.test(btn.textContent), "Settings drawer has What's new button");
  t.ok($(".set-badge-new", btn), "shows New badge when unseen");
  click(btn);
  t.eq(drawerOpens, 1, "clicking opens guide");
  wn.markWhatsNewSeen();
  ui.refreshDrawer();
  t.ok(!$("#drawer-whatsnew-btn .set-badge-new"), "New badge clears once seen");
  ui.closeDrawer();

  t.group("Command Palette includes What's new command");
  let palGuideCalls = 0;
  const idx = pal.buildIndex({ onOpenWhatsNew: () => { palGuideCalls++; } });
  const cmd = idx.find(it => it.group === "Commands" && /What's new/i.test(it.title));
  t.ok(cmd, "palette indexes What's new command");
  cmd.action();
  t.eq(palGuideCalls, 1, "palette action invokes onOpenWhatsNew");
}
