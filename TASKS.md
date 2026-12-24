# Roadmaps — Build Plan (TASKS.md)

Step-by-step plan to build the app described in [DESIGN.md](DESIGN.md). Ordered so each phase is
independently testable. Checkboxes are the working list; sub-bullets say *exactly* what to do, check,
research, or design.

> **Status: ✅ BUILT & VERIFIED (all 65 tasks).** The app is fully implemented and driven end-to-end
> in a headless browser (unlock → tick → move across a week boundary → milestone → export/import →
> reset → lock, on both roadmaps). See the **Build status & verification** section at the bottom for
> what was tested and the two small additions made during a post-build review.

Legend: 🔬 research · 🧠 design/decide/be-creative · 🛠️ implement · ✅ verify · ⚠️ watch-out.

Guiding constraints (from DESIGN.md): PHP + SQLite + vanilla JS, no build step; **absence of a row =
default** (no seeding); custom modals only; secret gate `whatevertheFx`; dual **actual/original**
progress; moveable tasks; primary/secondary **objectives**; soft items; live projection; beautiful,
smooth, responsive UI.

---

## Phase 0 — Scaffolding & environment
- [x] 🛠️ Create the file skeleton from DESIGN §16 (`router.php`, `index.php`, `sync.php`, `assets/`,
  `roadmaps/`, `.env.example`, `.gitignore`).
- [x] 🛠️ `.gitignore`: `.env`, `*.sqlite*`, `.sessions/`, `journey.sqlite*`, OS cruft.
- [x] 🛠️ Generate `.env` with `JOURNEY_PASSWORD_HASH` = `php -r 'echo password_hash("whatevertheFx", PASSWORD_DEFAULT);'`
  and `SESSION_EXPIRY_DAYS=7`. Write `.env.example` (empty hash + the generate command). ⚠️ Confirm
  `.env` is gitignored before any commit.
- [x] ✅ `php -S localhost:8000 router.php` serves `index.php`; `curl .../.env` and `.../journey.sqlite`
  return 404.

---

## Phase 1 — Research & content mapping (feeds the two roadmaps)
Do this before authoring content; it sets accurate pages, clusters, milestones, and supplements. Store
findings in `roadmaps/_research.md` (scratch, not shipped) so authoring is fast.

### 1A — Extract real structure from the PDFs (don't trust memory)
- [x] 🔬 For each PDF, pull the **table of contents + chapter→page ranges** (use `pdftotext -f N -l M`
  on the TOC pages, or `pdfinfo`/`mutool`). Files & resume points:
  - Rust `~/Desktop/rust.pdf` (554pp) — from **Ch.15 / p.343** → 20 + appendices.
  - FastAPI `~/Desktop/Mastering_FastAPI_with_Python.pdf` (139pp) — from **Ch.4 / p.52**.
  - Crafting Interpreters `~/Desktop/Crafting Interpreters Robert Nystrom.pdf` (611pp) — from **Ch.9 /
    p.137**; map both jlox (ch4–13) and clox (ch14–30) page ranges + **locate each chapter's Challenges**.
  - Web Dev with Go `~/Desktop/web-development-with-go-2022-update_1.pdf` (601pp) — ⚠️ early page numbers
    unreliable → map **by section title** to match video titles.
  - Let's Go `~/Desktop/Let_s_Go_...pdf` (426pp) — TOC + its build-an-app project arc (for project soft
    items + the periodic mandatory reads).
  - Writing an Interpreter in Go `~/Desktop/writing an INTERPRETER in go.pdf` (206pp) — TOC (for the
    secondary tail + see-also mentions).
- [x] 🔬 Build a **video→book section map** for Go web dev: align the 285 video titles
  (`./Web Development with Go v2 (Current Version).txt`) to Calhoun book sections/pages, so each watch
  task can cite the matching `review Calhoun §§` range. Confirm the topic clusters in DESIGN §15.2.

### 1B — Calibrate pace (rough, for the design-time estimate + initial projection)
- [x] 🔬 Sanity-check typical completion effort for these books given the **deep, all-challenges** style
  (Crafting Interpreters challenges especially are heavy). Cross-check a couple of external data points
  (reading-time / "how long did it take" reports) but weight the owner's style over averages.
- [x] 🧠 Decide per-objective **effort-per-page / per-video** constants used to fill task `est` values
  and seed the projection. Keep them explicit so they're easy to tune.

### 1C — Supplement research (the roadmap's added value)
- [x] 🔬 **FastAPI gaps** (brief book → supplement heavily): confirm the official-doc pages to slot in
  (Bigger Applications/`APIRouter`, `response_model`, `Depends`, `TestClient`, background tasks,
  OAuth2+JWT, async SQLAlchemy 2.0) and the **v1→v2 / lifespan / SQLAlchemy 2.0** "new/deprecated"
  callouts. Gather stable links.
- [x] 🔬 **Rust** see-alsos: async (Async Book + tokio, since the book uses threads), `anyhow`/`thiserror`,
  interior-mutability pitfalls, and an "after the book" list (Rustlings, Rust by Example, the Nomicon,
  Command-Line Rust). Gather links + pick tryout-project ideas per chapter.
- [x] 🔬 **Crafting Interpreters** see-alsos: Pratt parsing, AST/visitor, stack-vs-register VMs, GC
  notes; and the **bridge** to *Writing an Interpreter in Go* (which chapters map across).
- [x] 🔬 **Go web dev** extras from *Let's Go*: which of its chapters/projects to cite as hints/project
  ideas, and which ~biweekly **mandatory read** ranges to schedule.
- [x] 🧠 Collect 💡 **hints** (interesting notes/gotchas) to sprinkle per chapter/topic across both
  roadmaps — this is a creativity surface; make them genuinely useful, not filler.

---

## Phase 2 — Backend (PHP + SQLite)
- [x] 🛠️ `router.php` — port the reference front-controller: 404 dot-files / `*.sqlite*` / `.sessions/`;
  return false otherwise. (See reference `/home/paya/p4ya.gcc/odoo/assessment/router.php`.)
- [x] 🛠️ `sync.php` — adapt the reference `sync.php`:
  - `.env` loader; bcrypt `password_verify`; PHP session (`httponly`, `SameSite=Lax`, lifetime = expiry
    days); `session_regenerate_id` on login; `status`/`login`/`logout`.
  - Schema from DESIGN §6.3 via `CREATE TABLE IF NOT EXISTS` (WAL, busy_timeout).
  - `load` (all or `?roadmap=`), `save` (upsert changed + delete dropped rows), **empty-overwrite guard**
    + `journey_stash`. Only roadmap-namespaced keys accepted; payload cap.
  - Lazy `roadmap_registry` row on first save for a slug.
- [x] 🛠️ **Escalating throttle** in `sync.php` (`login_throttle`): hashed-IP key; `fails++`; at 5 →
  `locked_until = now + (strikes+1)·60`, `strikes++`, reset fails; block while locked; clear on success;
  small constant `usleep`. Return remaining-attempts / seconds-left to the client.
- [x] ✅ Verify: wrong password 5× → locked ~60s; 5 more → ~120s; correct password clears it; sessions
  persist across reloads; `load`/`save` 401 without a session; empty snapshot never wipes data.

---

## Phase 3 — Frontend shell (bootstrap, gate, sidebar, routing, theme)
- [x] 🛠️ `index.php` shell: minimal CSS reset, theme variables (light/dark/auto), font, layout grid
  (sidebar + main + FAB). Inline-critical CSS, rest in `assets/css/`.
- [x] 🛠️ `app.js` bootstrap: on load call `?action=status`; if unauthed render the **lock modal**
  (custom, focus-trapped) and block the app; on success reveal with a smooth transition. Handle
  local-only fallback when the endpoint isn't JSON (static host).
- [x] 🛠️ **Lock modal**: secret input, show/hide, submit → `login`; render errors, remaining attempts,
  and a **live lockout countdown** driven by the server response. "Lock now" (from settings) returns here.
- [x] 🛠️ **Sidebar**: list registered roadmaps (icon, title, mini progress bar, on-track dot);
  expandable entries (phase/week/Today jumps); collapsible rail; mobile slide-over; persist collapse
  state. Keyboard nav.
- [x] 🛠️ **Routing**: hash-based (`#/<slug>` and optionally `#/<slug>/w2` / `/today`), back/forward
  support, deep links, default to last-active roadmap.
- [x] 🛠️ **Theme engine**: auto via `prefers-color-scheme` + manual override persisted; accent; density;
  reduce-motion toggle.
- [x] ✅ Gate blocks until unlocked; sidebar navigates; theme toggles; reload keeps you in.

---

## Phase 4 — Rendering engine (`registry.js`, `render.js`)
- [x] 🛠️ `registerRoadmap()` + registry; auto-import `roadmaps/_index.js`.
- [x] 🛠️ **Boot validator** (DESIGN §7.5): unique ids/slugs; milestone/move targets exist; valid dates;
  weeks/months derive; optional+fallback well-formed; every task has a known objective; objective tiers
  set. On failure show a clear **dev error banner** (don't persist).
- [x] 🛠️ Render **hero** (title, subtitle, dual overall progress bars, projection, export/import
  buttons), **stats strip**, **objective meters** (primary headline vs muted secondary), **milestone
  rail**.
- [x] 🛠️ Render **timeline**: month → week group headers (with dual week progress + milestone) → **day
  cards** (expand/collapse animation; today highlighted + auto-open; past dimmed; future closed).
- [x] 🛠️ Render **task rows**: checkbox, category chip, rich HTML label, estimate, **move handle**;
  optional/bonus **track** (collapsible, fallback logic, past-100%).
- [x] 🛠️ Render **soft items** (DESIGN §11) with distinct visuals: **hint** callout (💡, non-tickable),
  **tryout/suggestion** (dashed, differently-shaped tick, "extra" tag — visibly *not* real progress),
  **callout** ("new/deprecated/see also"). ⚠️ Soft ticks must never enter real-progress math.
- [x] 🛠️ Render **grouped/linked tasks** with a connector/arrow (⇄) while counting separately.
- [x] ✅ A hand-written fixture roadmap renders all element kinds correctly in light/dark, desktop/mobile.

---

## Phase 5 — Engines: stats, moves, milestones, projection (`stats.js`, `moves.js`)
- [x] 🛠️ **Dual progress** (DESIGN §10): compute **actual** (by `current` day) and **original** (by
  `origin` day) for day/week/month/objective/roadmap. ✅ Reproduce the DESIGN §10.2 worked-example table
  exactly with a unit check.
- [x] 🛠️ **Move engine**: drag-and-drop between day cards + a custom **move picker** fallback
  (same-roadmap days + "back to origin"); write/delete `move:` rows; animate; show moved-from/to tags;
  recompute both figures + week/month if the move crosses a boundary. ⚠️ Restrict targets to the same
  roadmap; guard removed-day targets.
- [x] 🛠️ **Objectives/weighting** (DESIGN §12): primary → headline & milestones; secondary → separate
  muted meter, excluded from primary rollups, stacks past 100%.
- [x] 🛠️ **Milestones**: rule types `tasks`/`weekPct`(by **original**)/`count`/`category`/`phase`;
  met/at-risk/missed; highlight current week.
- [x] 🛠️ **Projection** (DESIGN §13.3): remaining primary effort ÷ weekly capacity (active days × ~3h −
  overlap tax), refined by rolling actual pace; output a **range** + ahead/on/behind delta + sidebar
  dot; separate secondary sub-projection.
- [x] 🛠️ **Extra stats**: streak (by original), time invested/remaining, category/objective
  distribution, soft-item counts (shown apart).
- [x] ✅ Move a task across a week boundary and confirm both weeks' actual/original + the weekly
  milestone update correctly; return-to-origin re-agrees the figures.

---

## Phase 6 — Settings, import/export, modals/toasts (`ui.js`)
- [x] 🛠️ Reusable **modal** system (focus trap, ESC/overlay, animated) and **toast** system. Replace any
  temptation to use `window.*`.
- [x] 🛠️ **Settings FAB → right drawer**: theme/accent/density/reduce-motion; sync status + "sync now";
  **Lock now**; version. (Draggable FAB optional; static fallback fine.)
- [x] 🛠️ **Per-roadmap export/import** (hero) and **whole-journey export/import** (settings). JSON
  wrapper format compatible in spirit with the reference; import runs a **custom overwrite-confirm
  modal**, stashes first, validates, then replaces + reloads. Per-roadmap import scopes to that slug.
- [x] 🛠️ **Reset**: per-roadmap and reset-all, each behind an explicit confirm modal (stash first).
- [x] ✅ Export → clear → import round-trips exactly (ticks, moves, soft ticks, notes); per-roadmap
  export contains only that slug.

---

## Phase 7 — Roadmap 1 content: **Rust + FastAPI** (`roadmaps/rust-fastapi.js`)
Uses Phase-1 research. Priority HIGH → **5–6 active days/week**.
- [x] 🧠 Define objectives (`rust`, `fastapi` — both primary), weeks, and the **per-week off-day pattern**
  (vary which days are off; keep near the ~3h baseline; leave room for Roadmap-2 overlap days to be
  lighter there).
- [x] 🛠️ Author **Rust** days from Ch.15 → 20 + appendices: read/implement tasks with real page ranges;
  **tryout projects** where examples are thin; **combine-topics** mini-exercises; harden-easy variants;
  a multi-day **Ch.20 web-server** arc. Add 💡 hints + see-also callouts (async, error handling) + an
  "after the book" panel.
- [x] 🛠️ Author **FastAPI** days from Ch.4 →: book tasks **plus** the supplement doc-page tasks and
  **v2/lifespan/SQLAlchemy-2.0** callouts; a **build-a-real-API** capstone tryout. Group each
  book-section task with its matching doc task where it helps.
- [x] 🛠️ Weekly **milestones** (by original %) per week; assign stable ids throughout.
- [x] ✅ Validator passes; dual progress, moves, milestones, projection all behave on real content;
  overlap days are visibly lighter.

---

## Phase 8 — Roadmap 2 content: **Interpreters & Go** (`roadmaps/interp-go.js`)
Priority MEDIUM → **3–4 active days/week**. Phases A/B/C from DESIGN §15.2.
- [x] 🧠 Define objectives (`crafting-interpreters` primary ×1.2, `go-webdev` primary, `go-interpreter`
  secondary), weeks, phases, and the varying off-day pattern. Ensure **CI finishes a little sooner** by
  weighting its weekly days.
- [x] 🛠️ Author **Crafting Interpreters** days: finish jlox (Ch.9–13) then clox (Ch.14–30); **each
  chapter → read/implement task + a `challenge` task (all challenges)**; heavy chapters get their own
  day; project/tryout soft items; 💡 hints; see-also bridges to *Writing an Interpreter in Go*, incl. a
  **late starter pre-read**.
- [x] 🛠️ Author **Go web dev** days: **watch task (videos X–Y by index+title)** ⇄ **grouped review
  Calhoun §§** task; sprinkle **occasional prior-day pre-reads**; cite videos precisely from the txt
  list. Weave **Let's Go** as hints/project ideas/extra tasks + a **~biweekly mandatory read** the extras
  build toward.
- [x] 🛠️ **Secondary `go-interpreter`**: light see-also/pre-read tasks during; then **Phase B**
  activation after CI; then **Phase C** appended sub-section at the bottom that solely finishes the book.
  Ensure it stays on the **secondary meter** and out of primary rollups.
- [x] 🛠️ Weekly milestones; stable ids; overlap-lighter days coordinated with Roadmap 1.
- [x] ✅ Validator passes; secondary progress is separated everywhere (total/weekly/monthly); phase
  ordering reads correctly; grouped watch↔review render with connectors.

---

## Phase 9 — Polish (visual, motion, responsive, a11y)
- [x] 🧠🛠️ Elevate the visual system: spacing/type scale, category color system (follow **dataviz** skill
  for any charts/meters), light/dark parity, per-roadmap accent tint.
- [x] 🛠️ Motion pass: card expand, bar fills, drawer slide, toast rise, checkbox pop, **move animation**
  — all gated by `prefers-reduced-motion` + the settings toggle.
- [x] 🛠️ Responsive pass: mobile sidebar slide-over; hero/tiles reflow; move gesture → picker on touch;
  **no horizontal page scroll** anywhere; wide tables/code scroll inside their own container.
- [x] 🛠️ A11y: focus states, ARIA on modals/drawer/checkboxes, keyboard for nav + move picker, contrast.
- [x] ✅ Manual sweep at 360px / 768px / 1280px in both themes.

---

## Phase 10 — Verification & handoff
- [x] ✅ Drive the real app (per the **verify**/**run** skills): unlock → tick → move across days & a
  week boundary → check both figures → milestone flips → export → reset → import → confirm restore →
  lock. Do it for **both** roadmaps.
- [x] ✅ Reconciler test: remove/rename a task id in content, reload, confirm orphaned rows are pruned /
  aliased and totals stay truthful.
- [x] ✅ Confirm `.env`/`journey.sqlite` unreachable over HTTP; throttle escalation works end-to-end.
- [x] 🛠️ Write a short `README.md` (run command, add-a-roadmap steps, backup/export notes).
- [x] 🧠 Update DESIGN.md if any design detail changed during build; note follow-ups.

---

## Cross-cutting reminders
- ⚠️ **No `window.alert/confirm/prompt`** — every dialog/input is a custom modal.
- ⚠️ **Never seed the DB** — absence = default; the first tick/move creates the row.
- ⚠️ **Soft items and secondary objectives must not pollute primary progress** — keep the math paths
  separate and tested.
- ⚠️ **Stable ids forever** — reordering/relabeling is free; renaming an id needs an `aliases` entry.
- 🧠 **Be creative per roadmap** (hints, tryouts, see-alsos, "new/deprecated", project ideas) — but each
  addition must be correct, useful, and isolated so it can't affect other sections.
- 🔬 When authoring, cite **real page ranges / video indices+titles** (from Phase 1), not guesses.

---

## Suggested build order (dependency-aware)
`Phase 0 → 2 (backend) → 3 (shell/gate) → 4 (render) → 5 (engines) → 6 (settings/io)` gives a working
container with a fixture roadmap. Run **Phase 1 research in parallel** from the start; then `7` and `8`
author real content; finish with `9` polish and `10` verify.

---

## Build status & verification

**Shipped files:** `router.php`, `sync.php`, `index.php`, `assets/css/{theme,shell,roadmap}.css`,
`assets/js/{app,registry,reconcile,render,stats,moves,sync,store,ui,util}.js`,
`roadmaps/{_index,rust-fastapi,interp-go}.js` (+ `_fixture.js` kept for regression, not registered),
`.env`/`.env.example`/`.gitignore`, `README.md`, `roadmaps/_research.md` (gitignored).

**Automated checks that passed (all green):**
- **Backend (curl):** server serves `index.php` at `/`; `/.env`, `/journey.sqlite`, `/*.md` → 404;
  `status` unauthed; `load`/`save` 401 without a session; login wrong→right; **escalating throttle**
  (5 wrong → 60s lock, correct secret refused while locked); **empty-overwrite guard** keeps data;
  incremental save + `value:null` row-delete; per-roadmap `load`.
- **Content validation (node):** `validateAll()` → **0 problems** for both roadmaps
  (rust-fastapi: 24 days / 8 milestones / 43 primary tasks; interp-go: 44 days / 12 milestones /
  94 primary + 9 secondary, secondary excluded from primary rollups).
- **Dual progress (node):** the **DESIGN §10.2 worked-example table reproduced exactly** (all rows,
  incl. Wed *original* rising to 4/5 when W4 is finished on Thursday).
- **Reconciler (node):** orphaned task/`done_at`/`move`/`soft` rows pruned; notes & valid rows kept;
  `aliases` renames migrated.
- **Browser E2E (headless Chrome, 29 assertions):** unlock; two roadmaps in sidebar; dual bars;
  day cards; tick; secondary muted meter; category chips; hint/tryout/callout soft items;
  **move across a week boundary**; **return-to-origin re-agrees** both figures; reset; **export→import
  round-trips exactly** (ticks + soft); **tick persisted to SQLite** via `sync.php`; settings drawer
  (theme/accent/**per-roadmap reset**/reset-all/lock-now).
- **Responsive/theme (headless Chrome):** no horizontal page scroll at 360 / 768 / 1280; light/dark
  parity; mobile slide-over sidebar + topbar; screenshots captured.

**Two additions made during the post-build review (to fully satisfy the plan):**
1. **Load-time reconciler** (`assets/js/reconcile.js`, DESIGN §7.4) — applies id `aliases` and prunes
   orphaned rows on boot so counts stay truthful and the DB doesn't drift. (Was specified in §7.4 /
   Phase 10 but not yet wired.)
2. **Per-roadmap reset** — the store supported it; added the settings-drawer control + confirm modal +
   server stash (DESIGN §5.6 / Phase 6).

**Manual run:** `php -S localhost:8000 router.php`, open `http://localhost:8000`, unlock with the
project secret `whatevertheFx`.

---

# Planned Enhancements & Innovations (from [IDEAS.md](IDEAS.md))

The phases below plan each of the 12 ideas from [IDEAS.md](IDEAS.md) in the exact same order.
Each phase is independent unless noted, requires **no SQLite schema migration** (`journey_state`
already accepts arbitrary `item_id` ≤ 256 B and `kind` ≤ 64 B), and keeps all existing core
math invariants intact.

> **Status: ✅ ALL 12 PHASES IMPLEMENTED (Phases 11–22).** Post-implementation audit complete; all suites green.

---

## Phase 11 — Cross-roadmap On-Time Trend & Slippage Forecast (Complexity: Low · Breaking changes: None · Est: ~2–3h)
Add a **"Finish-date drift"** readout/KPI in Insights comparing each scope's *original plan end*
against a *rolling actual pace finish* (derived from your real last-4-week completion rate instead
of the theoretical 180m/day ceiling).

- [x] 🧠 Define the rolling-pace formula cleanly in `insights.js`:
  - Window = last 28 calendar days ending today (`[today-27, today]`), counting completed required
    primary leaves/minutes in the active scope (`__all__`, `__main__`, or single roadmap).
  - Derive `avgMinsPerDay` (and fallback/guard when active days or completed mins = 0 → show
    `"Need more recent data"` rather than `Infinity` or today's date).
  - Compare `rollingFinish = addDays(today, Math.ceil(remainingPrimaryMins / avgMinsPerDay))`
    against `planEnd` (latest effective `dayDate()` across scope roadmaps).
  - Compute signed drift in days/weeks (`+N days late` / `−N days early` / `On plan`).
- [x] 🛠️ Add a small pure helper `slippageForecast(leaves, today, planEnd)` in `public/assets/js/insights.js`
  (exported for unit tests). Keep `stats.js`'s ceiling-based `projection` untouched so existing
  tests and hero semantics never shift.
- [x] 🛠️ Render a **"Forecasted finish"** KPI or compact drift sub-card inside `buildBody()` in
  `public/assets/js/insights.js` (honoring `All roadmaps`, `Main only`, and single-roadmap scopes,
  with theme tokens from `public/assets/css/insights.css`).
- [x] 🛠️ Handle edge cases: all tasks complete (`remainingMins === 0`), zero recent effort,
  plan end in the past with remaining work, and `doneDate`-less completions.
- [x] ✅ Add unit + JSDOM tests in `tests/insights.test.mjs` covering early/on-plan/late drift,
  empty-window fallback, and `__all__` vs `__main__` separation.

---

## Phase 12 — Adaptive "Catch-up Planner" (What-if Re-balancer) (Complexity: Medium-High · Breaking changes: None · Est: ~5–7h)
When overdue tasks exist, offer a custom modal that proposes re-distributing them across the next
14 days strictly under the `180m` daily ceiling — previewing before/after daily load bars before
applying moves in one click (with Undo).

- [x] 🧠 Design the greedy allocation algorithm in a new pure module `public/assets/js/rebalance.js`:
  - Gather overdue, non-optional, uncompleted parent tasks across the selected roadmap(s) (preserving
    per-roadmap **authored order** so prerequisite order is never broken).
  - Compute remaining daily capacity on each candidate date in `[today, today+13]` across *all*
    roadmaps (`DAILY_CAP_MINS - currentRequiredMins`), matching `horizon.js`'s ceiling math.
  - For each overdue task, find the earliest destination day card in the **same roadmap** within
    that window whose date keeps total cross-roadmap load `<= 180m`. Track unplaceable overflow
    explicitly (never silently exceed the cap or cross roadmaps).
  - Respect bonus tasks (excluded) and moved tasks (use `currentDay()`).
- [x] 🛠️ Build the preview modal UI (reusing `openModal` from `ui.js`):
  - Summary header (`X overdue · Y placed · Z unplaceable`).
  - Per-date before/after stacked load bars (`180m` ceiling line clearly marked).
  - Per-task checkboxes so the user can accept/skip individual suggested moves.
- [x] 🛠️ Apply accepted moves in a single batch via `store.setMove()`, capturing previous move
  values to power one-click **Undo** via toast (mirroring `moves.js` `doMove()`).
- [x] 🛠️ Wire entry-point buttons in `#/today` (only shown when `overdueN > 0`) and `#/horizon`.
- [x] ⚠️ Watch-out: never modify `origDate` / authored roadmap files — moves only write `move:`
  rows, so on-time history stays 100% honest.
- [x] ✅ Add `tests/rebalance.test.mjs` verifying cap enforcement across shared dates, authored-order
  preservation, overflow reporting, partial selection, and undo restoration.

---

## Phase 13 — Interactive Session Timer (Built-in Focus / Pomodoro) (Complexity: Medium · Breaking changes: None · Est: ~5–6h)
Add a lightweight, pause/resume focus timer on tasks (classic stopwatch or Pomodoro intervals) with
optional logging of **actual minutes vs estimated minutes** into a `meta` key, feeding an
*Estimation Accuracy* chart in Insights.

- [x] 🧠 Define state storage format (no DB schema changes needed):
  - Key: `actual_min:<leafId>` (`kind: "meta"`, value: integer minutes string, e.g. `"42"`).
  - Add `"actual_min:"` to `reconcile.js` (`referentOf`) and `registry.js` (`RESERVED`) so
    renamed/pruned tasks are handled cleanly and IDs cannot collide.
  - Keep active/paused running timer state in `localStorage` (survives rerenders/tab switches) and
    only persist completed logged minutes to SQLite.
- [x] 🛠️ Create `public/assets/js/timer.js`:
  - Singleton floating mini-pill (docked bottom-left, unobtrusive, keyboard-accessible) supporting
    Focus/Stopwatch mode and optional `25/5` Pomodoro preset.
  - Controls: Start / Pause / Reset / "Log & stop" (optional auto-prompt to tick task done on finish).
  - Audio/title indicator toggle (no nagging browser notification permissions required).
- [x] 🛠️ Add a subtle timer trigger button beside the estimate (`t-est`) on task/sub-task rows in
  `render.js` and `openDayLens()` in `atlas.js` (keeping card layout clean on mobile).
- [x] 🛠️ Add an **Estimation accuracy** chart in `insights.js`:
  - Compare logged `actual_min` vs authored `est` by category (`read`, `watch`, `code`, `project`,
    etc.), only appearing once at least 3 tasks have logged actual minutes (hbars or diverging bars).
- [x] ⚠️ Watch-out: never mix `actual_min` into `stats.js` `invested` / `remaining` / ETA formulas
  until explicitly opted in — keep estimated and actual clearly labelled.
- [x] ✅ Add `tests/timer.test.mjs` covering timer state transitions, `actual_min:` persistence +
  `reconcile.js` aliasing/pruning, and accuracy aggregation in Insights.

---

## Phase 14 — Spaced-Repetition Grading on Recall Cards (Complexity: Medium · Breaking changes: None · Est: ~4–6h)
Upgrade the existing `t.cards` recall flashcards from a static date-rotated sample into a true
SM-2 spaced-repetition queue with `Again / Hard / Good` grading persisted in SQLite.

- [x] 🧠 Design compact state keys (no schema migration):
  - Key: `sr:<taskOrLeafId>:<cardIndex>` (`kind: "meta"`, value: compact JSON
    `{"e":2.5,"i":1,"r":0,"due":"2026-12-25"}` — ease, interval days, reps, next due YYYY-MM-DD).
  - Register `"sr:"` in `registry.js` (`RESERVED`) and map it in `reconcile.js` (`referentOf`)
    to the owning task/leaf id so renames/prunes never orphan silently.
  - ⚠️ Content-authoring note: card index is stable as long as new cards are appended; note this
    in `DESIGN.md` if adopted.
- [x] 🛠️ Create pure SM-2 scheduler `public/assets/js/recall.js`:
  - Pure `gradeCard(prev, rating, today)` for `"again" | "hard" | "good"` (clamping ease `>= 1.3`).
  - Queue builder `dueRecallQueue(roadmaps, today, limit)`: prioritizes overdue cards first, then
    due-today, then never-graded unlocked cards, falling back to oldest-seen.
  - Option to include *all* roadmaps with `cards` (currently `render.js` `recallReview()` scans
    `getSideRoadmaps()`; extend smoothly if main roadmaps add cards later).
- [x] 🛠️ Update `flashCard()` and `recallReview()` in `public/assets/js/render.js`:
  - After revealing an answer, show `Again · Hard · Good` buttons with next-interval preview hints
    (e.g. `1d`, `3d`, `6d`).
  - Show a compact `N due for recall` counter and allow grading through the session queue cleanly.
- [x] 🛠️ Style buttons and due/completed feedback in `public/assets/css/roadmap.css` (light/dark,
  touch-friendly hit targets).
- [x] ✅ Add `tests/recall.test.mjs` testing SM-2 intervals, ease clamping, due-queue sorting,
  persistence via `store.js`, and `reconcile.js` handling.

---

## Phase 15 — Global Reading Queue / Unified Library View (Complexity: Medium · Breaking changes: None · Est: ~4–6h)
Promote `bedrock`'s `library` + `daySources()` source-matching engine into a first-class global
`#/library` view covering every catalogued book, paper, docs site, and course across all roadmaps.

- [x] 🔬 Check which roadmaps currently define `library: [...]` (currently `bedrock.js`) and decide
  whether to also backfill `library` arrays for `rust-fastapi.js`, `interp-go.js`, and `raylib.js`
  (optional follow-up sub-task — view works cleanly even if only some roadmaps have entries).
- [x] 🛠️ Move/export reusable source-matching helpers (`daySources` / `familySources` / `buildLibraryIndex`)
  from `public/assets/js/daymenu.js` into a clean shared module `public/assets/js/library.js`
  (so `daymenu.js` and `#/library` share one source of truth).
- [x] 🛠️ Reserve route `"library"` in `registry.js` (`validateAll`) and wire it in `app.js`
  (`GLOBAL_VIEWS`) + sidebar link in `ui.js` (note: check existing `registry.test.mjs` /
  `horizon.test.mjs` reserved-route checks).
- [x] 🛠️ Render `#/library`:
  - Filter chips by track (`All / Main / Side`), kind (`book`, `docs`, `paper`, `video`, `course`),
    and free/paid.
  - Per-source card showing title, author, edition, free/paid tag, linked roadmap badges, progress
    bar (% of matched leaves done + minutes left), and a **"Next scheduled"** jump link to
    `#/<slug>/<dayId>`.
  - Expandable chapter/entry checklist mirroring `sourcesModal()`.
- [x] 🛠️ Add `public/assets/css/library.css` (or cohesive rules matching `insights.css` / `horizon.css`).
- [x] ✅ Add `tests/library.test.mjs` verifying leaf-to-source aggregation, `(k/n)` continuation
  inheritance, free/track filters, and route reservation.

---

## Phase 16 — Weekly Review Digest (Complexity: Low-Medium · Breaking changes: None · Est: ~3–4h)
Add a focused weekly reflection card/modal in `#/today` summarizing *what got done*, *what slipped*,
*best day*, *personal notes written that week*, and a lightweight *"Plan next week"* checklist.

- [x] 🧠 Define the review window cleanly (shared helper in `activity.js`):
  - Default = current rolling week or last completed ISO/plan week (let user toggle **This week / Last week**).
  - Pull completed leaves & minutes (`activityByDate`), slipped/overdue tasks (`origDate` in window
    and still undone), best active day, Main vs Side split, and bonus tasks completed.
  - Pull all `note:<dayId>` entries whose day's effective date falls within the week.
- [x] 🛠️ Build `openWeeklyReview()` modal (and optional subtle Sunday/Monday prompt banner in
  `#/today`, dismissible per week via `localStorage` so it never nags).
- [x] 🛠️ Include quick-action links inside the digest: jump to any slipped task's day, open Insights
  for the active mode, and a tiny copy-to-clipboard Markdown summary button (prepares nicely for
  Phase 21).
- [x] ⚠️ Watch-out: never invent synthetic notes or write review state into `journey_state` unless
  explicitly desired — derive everything live from existing state + stamps.
- [x] ✅ Extend `tests/activity.test.mjs` (or add a small test group) verifying week window
  boundaries, slipped-task detection, note collection, and Main/Side breakdown.

---

## Phase 17 — GitHub-style Year Activity Heatmap (Complexity: Low-Medium · Breaking changes: None · Est: ~3–4h)
Add a crisp 52-week SVG activity heatmap in Insights (respecting `All roadmaps`, `Main only`, and
single-roadmap scopes), where each cell is clickable to inspect that day's effort in `#/today`.

- [x] 🛠️ Add a reusable `heatmap(opts)` SVG primitive in `public/assets/js/charts.js`:
  - 52–53 columns × 7 rows (Mon–Sun), month headers, weekday labels (`Mon`, `Wed`, `Fri`), and
    4–5 intensity levels driven by CSS custom properties (theme-aware light/dark parity).
  - Accessible `<title>` tooltip per cell (`Thu Dec 24: 1h 45m · 3 tasks`).
  - Optional `onCellClick(dateStr)` callback.
- [x] 🛠️ Wire `heatmapCard(effort, today)` into `buildBody()` in `public/assets/js/insights.js`:
  - Bucket minutes from `effortByDate(leaves)` (respects the active Insights scope & bonus toggle).
  - Scale thresholds automatically from daily cap (`0`, `<=30m`, `<=60m`, `<=120m`, `>120m`) rather
    than noisy per-dataset maxes so a single 3h day doesn't wash out 1h days.
  - Clicking a day jumps to `#/today` pre-selected to that date (small optional `effortDate` param
    helper in `render.js` / `app.js`).
- [x] 🛠️ Make horizontally scrollable inside its own card container on mobile (`360px` width —
  never cause horizontal page scroll).
- [x] ✅ Add unit assertions for `heatmap()` in `tests/charts.test.mjs` and a render smoke test in
  `tests/insights.test.mjs` (including empty history & leap-year/year-boundary alignment).

---

## Phase 18 — Global Command Palette (`Ctrl+K` / `/`) (Complexity: Medium · Breaking changes: None · Est: ~4–5h)
Add an instant, keyboard-first command palette (`Ctrl+K` / `Cmd+K` / `/` when not typing in an
input) for fuzzy search across tasks, days, notes, sources, and views.

- [x] 🛠️ Create `public/assets/js/palette.js`:
  - Build a lightweight in-memory search index lazily on first open (invalidated on roadmap reload
    or note edit) covering:
    - Global views (`Today`, `Insights`, `Horizon`, `Library`, `Bookmarks`).
    - Roadmaps (both Cards & Atlas views).
    - Day titles/themes (`#/<slug>/<dayId>`).
    - Task & sub-task labels (stripped HTML via `plainText()` from `atlas.js`).
    - User personal notes (`store.getNote`).
    - Catalogued sources from `library`.
  - Simple scored substring + token fuzzy matcher (no external dependency, fast on ~1,500 items).
- [x] 🛠️ Custom modal overlay with:
  - Input autofocus, `ArrowUp`/`ArrowDown` selection, `Enter` execute, `Esc` close, focus return.
  - Result grouping with icons, roadmap accent dot, and completion/date badge.
  - Quick commands (e.g. `"Toggle theme"`, `"Go to Today"`, `"Insights: Main only"`).
- [x] 🛠️ Wire global keydown listener in `app.js` (ignoring shortcuts when focus is inside
  `input`, `textarea`, `select`, or `[contenteditable]`, and skipping while locked behind the gate).
- [x] 🛠️ Add minimal styling in `public/assets/css/shell.css` (light/dark, mobile-safe sheet).
- [x] ✅ Add `tests/palette.test.mjs` covering ranking accuracy, HTML stripping, note search,
  shortcut guard when typing, and keyboard navigation.

---

## Phase 19 — Side-by-Side Track Balance Chart (Complexity: Low · Breaking changes: None · Est: ~2h)
Add a weekly **Main vs Side vs Bonus** balance bar chart in Insights so you can see at a glance how
study minutes are actually split across core roadmaps, side roadmaps, and bonus work each week.

- [x] 🛠️ Add pure aggregator `weeklyTrackSplit(today, maxWeeks = 16)` in `public/assets/js/insights.js`:
  - Always reads across *all* roadmaps (so the comparison works in both `All` and `Main` modes —
    clearly labelled `"All roadmaps · weekly minutes split"`).
  - For each Monday-anchored week, sum completed minutes into `{ main, side, bonus }` (using
    `rm.kind === "side"` for side, `l.optional` first for bonus, else main).
- [x] 🛠️ Reuse the existing stacked `barChart()` in `public/assets/js/charts.js` with three
  distinct CSS-token series + `miniLegend()` (`Main`, `Side`, `Bonus`) and a `%` share tooltip
  (e.g. `Week of Dec 14: 6h 20m main (62%) · 2h 40m side (26%) · 1h 10m bonus (12%)`).
- [x] 🛠️ Place inside `.ins-grid` in `public/assets/js/insights.js` (only rendered when side
  roadmaps exist or bonus minutes > 0).
- [x] ✅ Add unit assertions in `tests/insights.test.mjs` confirming exact weekly bucketing and
  mutual exclusivity (`main + side + bonus === total completed mins`).

---

## Phase 20 — Bonus-Day & Secondary-Day Visual Clarity (Complexity: Low · Breaking changes: Minor UI · Est: ~2–3h)
Give **secondary-only days** (such as `interp-go` `d110+`) a dedicated muted `sec` completion ring
and ticket state instead of showing `0/0 actual`, while keeping all primary headline percentages
and required totals untouched.

- [x] 🧠 Note on behavior change: previously secondary-only days rendered `0% actual` even when
  fully completed (deliberately excluded from primary progress). The new `sec` ring is purely a
  *day-level display* change — `stats.js` `overall.actual` / `overall.original` / `overall.ontime`
  remain 100% primary-only.
- [x] 🛠️ In `public/assets/js/stats.js`, compute a lightweight per-day `secondary` bucket
  (`dayS` map, mirroring `dayB` for bonus) and expose `days[id].secondary = withPct(s)` (plus
  optional `weeks[id].secondary` for tooltip context).
- [x] 🛠️ Update day renderers consistently:
  - `render.js` (`dayCard()`): detect `secOnly = df.actual.total === 0 && bon.total === 0 && sec.total > 0`
    and draw a muted `sec` `progRing` (plus `isComplete` highlight when all secondary leaves are done).
  - `atlas.js` (`dayColumn()` + `drawDayLens()`): mirror `secOnly` ring/bar styling.
  - `horizon.js` (`ticket()`): show `d/t sec` count and subtle muted badge on secondary-only tickets.
  - `render.js` (`isDayComplete()`): celebrate when a secondary-only card finishes all its leaves.
- [x] 🛠️ Add a muted `.day-ring.sec` token rule in `public/assets/css/roadmap.css` and matching
  styles in `atlas.css` / `horizon.css`.
- [x] ✅ Add checks in `tests/stats.test.mjs`, `tests/render.test.mjs`, `tests/atlas.test.mjs`,
  and `tests/horizon.test.mjs` verifying secondary-only days flip visually complete while primary
  headline totals stay untouched.

---

## Phase 21 — Exportable Study Log (Markdown / CSV) (Complexity: Low · Breaking changes: None · Est: ~2–3h)
Add a one-click export in Insights (and optionally the Weekly Review digest) that downloads a clean
**Markdown** or **CSV** study log of completed tasks, timestamps, minutes, and personal notes,
filtered to the active Insights scope.

- [x] 🛠️ Create pure formatter module `public/assets/js/exportlog.js`:
  - `buildStudyLogRows(scope, { includeBonus, includeNotes })` returning sorted records
    `{ date, roadmap, dayTitle, taskLabel, category, tier, optional, estMins, onTime, note }`.
  - `toMarkdown(rows, meta)`: grouped by week with summary header (total hours, tasks done,
    on-time rate, bonus count), clean checklists, and blockquoted personal notes.
  - `toCSV(rows)`: RFC 4180 escaped CSV (`"` doubled, newlines quoted, UTF-8 safe).
  - Reuse `plainText()` (strip authored HTML tags safely) and existing `downloadJSON`-style blob
    downloader (add a generic `downloadFile(filename, content, mime)` helper in `util.js`).
- [x] 🛠️ Add an `"Export log"` button to the Insights toolbar in `public/assets/js/insights.js`
  opening a tiny custom modal with Format (`Markdown` / `CSV`), Scope (`All` / `Main` / current
  roadmap), and checkboxes (`Include bonus`, `Include personal notes`).
- [x] ⚠️ Watch-out: sanitize CSV cells starting with `=`, `+`, `-`, `@` (spreadsheet formula
  injection guard) if opened in Excel/Sheets.
- [x] ✅ Add `tests/exportlog.test.mjs` verifying Markdown structure, CSV escaping/formula safety,
  HTML stripping, scope filtering, and on-time flag accuracy.

---

## Phase 22 — Grace-Window / Sick-Day Mode (Non-destructive) (Complexity: Medium-High · Breaking changes: Minor behavioral · Est: ~6–8h)
Add a `"Pause journey for N days"` action that cleanly freezes your schedule for a vacation,
illness, or busy work week **without editing authored roadmap JS files**, preserving streaks and
on-time fairness across all roadmaps.

- [x] 🧠 Compare the two storage designs before coding (recommend **Design B**):
  - *Design A (bulk `daydate:` overrides)* — ❌ breaks on cards with no free gap before the next
    card (`dayDate()` forbids leapfrogging `nextDate`!).
  - *Design B (pause spans in SQLite)* — ✅ clean, reversible, works across *all* cards and even
    back-to-back dates:
    - Key: `pause:<ulid>` under a global/reserved roadmap key (or per-roadmap slug), `kind: "pause"`,
      value: JSON `{"from":"2027-01-10","days":7,"reason":"sick"}`.
    - Compute effective shifted date as `shiftByPauses(authoredDate, pauses)` inside `stats.dayDate()`
      (adding the cumulative pause days of all pauses starting `<= authoredDate`, *before* any
      per-card `daydate` override inside its adjusted gap).
    - Register `"pause:"` in `registry.js` (`RESERVED`) and return `null` (never auto-prune) in
      `reconcile.js` (`referentOf`).
- [x] ⚠️ Watch-out (why marked minor behavioral): shifting effective dates dynamically affects
  `today` highlights, overdue status, streaks, `planEnd`, `Horizon` ordering, `Insights` burn-up,
  and milestone deadlines — every view already reads `dayDate()`, so keeping the logic purely inside
  `stats.js` guarantees consistency, **but** any place checking raw `day.date` instead of `dayDate()`
  must be audited (`horizon.js`, `moves.js`, `daymenu.js`, `render.js`, `insights.js`).
- [x] 🛠️ Create `public/assets/js/pause.js` with pure helpers: `activePauses()`, `shiftByPauses()`,
  `mergeOverlappingPauses()`, `totalPausedDays()`, and `unpauseEarly()` (shortening an active pause
  if you return ahead of schedule).
- [x] 🛠️ Add a `"Pause journey…"` control in the Settings drawer (`ui.js`):
  - Custom modal: start date (default today), duration (`1–30` days), optional note/reason, live
    preview showing new end dates for each roadmap.
  - Active-pause banner at the top of `#/today` and roadmap heroes with **"Resume now"** and
    **"Manage pauses"** buttons.
- [x] ✅ Add `tests/pause.test.mjs` covering single/multiple/overlapping pauses, streak preservation,
  on-time fairness during a pause, interaction with per-card `daydate:` overrides, and
  early-resume adjustment — plus run `./tests/run.sh` to verify zero regression when no pause exists.

---

## Suggested Implementation Order (Value vs Effort)
1. **Quick wins (Low complexity, high value):** Phase 11 (Slippage Forecast) → Phase 19 (Track Balance) → Phase 20 (Secondary-Day Clarity) → Phase 21 (Exportable Log).
2. **Consistency & reflection:** Phase 17 (Year Heatmap) → Phase 16 (Weekly Review) → Phase 18 (Command Palette).
3. **Deep study tooling:** Phase 14 (SM-2 Recall) → Phase 13 (Focus Timer) → Phase 15 (Unified Library).
4. **Schedule resilience (most involved):** Phase 12 (Catch-up Planner) → Phase 22 (Grace-Window / Pause Mode).
