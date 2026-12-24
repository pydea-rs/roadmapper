# Roadmaps — Ideas & Innovations Backlog (IDEAS.md)

Creative feature ideas and quality-of-life innovations proposed for future development, kept in the
exact order they were pitched. **None of these are implemented yet** — see
[TASKS.md](TASKS.md) (**Phases 11–22**) for the step-by-step implementation plan, complexity,
breaking-change impact, and time estimate for each idea.

All ideas respect the app's core principles:
- PHP + SQLite KV store (`journey_state`) + vanilla JS, no build step, offline-first PWA.
- **Absence of a row = default** (no seeding, no DB schema migration required).
- Custom modals/toasts only (no `window.alert/confirm/prompt`).
- Required primary progress math stays strictly separate from bonus, secondary, and soft items.

---

## 1. Cross-roadmap On-Time Trend & Slippage Forecast
In Insights, add a small **"Finish-date drift"** line or KPI comparing *original plan end* vs *rolling actual pace finish* (based on your real last-4-week completion rate instead of the theoretical 180m/day ceiling).

- **Why it helps:** Shows whether your *actual* recent pace lands on time, early, or weeks late — without confusing the theoretical 3h/day ceiling with real-world velocity.
- **Where it fits:** Insights (`public/assets/js/insights.js`, `public/assets/js/stats.js`).

## 2. Adaptive "Catch-up Planner" (What-if Re-balancer)
When overdue tasks pile up, a modal that suggests placing them into the next `14` days strictly under the `180m` daily ceiling — previewing the load bars *before* applying moves in one click (with Undo).

- **Why it helps:** Turns a scary wall of overdue tasks into a calm, realistic, cap-safe recovery schedule without touching authored roadmap files.
- **Where it fits:** Today digest & Horizon (`public/assets/js/moves.js`, `public/assets/js/horizon.js`, new helper `public/assets/js/rebalance.js`).

## 3. Interactive Session Timer (Built-in Focus / Pomodoro)
Click a task's clock icon to start a quiet timer; pause/resume, optionally log **actual minutes vs estimated minutes** into a `meta` key, so Insights can later show an *Estimation Accuracy* chart (e.g. "you consistently underestimate `project` tasks by 35%").

- **Why it helps:** Gives you real focus support while you study and gradually replaces guesswork estimates with truthful calibration data.
- **Where it fits:** Day cards / Today rows / Day lens, plus Insights (`public/assets/js/timer.js`, `public/assets/js/store.js`, `public/assets/js/insights.js`).

## 4. Spaced-Repetition Grading on Recall Cards
You already unlock recall flashcards (`t.cards`) when tasks complete. Adding simple `Again / Hard / Good` buttons (stored as tiny SM-2 metadata) turns the Today recall deck from a date-rotated sample into a real spaced-repetition queue targeting concepts you forget.

- **Why it helps:** Makes long-term retention dramatically stronger by resurfacing weak concepts right before you forget them.
- **Where it fits:** Today recall panel & per-task recall decks (`public/assets/js/render.js`, `public/assets/js/recall.js`, `public/assets/js/store.js`).

## 5. Global Reading Queue / Unified Library View
Promote `bedrock`'s `daySources` / `library` pattern into a dedicated `#/library` tab across all 4 roadmaps — showing every book/paper/course, % completed by linked leaves, next unread card, and one-click jump to where it's next scheduled.

- **Why it helps:** Answers "how far through *this* book am I?" and "what do I pick up next?" across every roadmap in one place.
- **Where it fits:** New `#/library` view (`public/assets/js/library.js`, `public/assets/js/app.js`, `public/assets/js/ui.js`, `public/assets/js/daymenu.js`).

## 6. Weekly Review Digest
A lightweight Sunday/week-end modal or card in `#/today` summarizing *what you completed*, *what slipped*, *best day*, *personal notes written that week*, and a single *"Plan next week"* check.

- **Why it helps:** Builds a weekly reflection habit so you catch bottlenecks early instead of discovering drift a month later.
- **Where it fits:** Today view & Insights (`public/assets/js/render.js`, `public/assets/js/activity.js`).

## 7. GitHub-style Year Activity Heatmap
In Insights, a 52-week calendar heatmap (clickable to jump to that day in Today's effort panel) makes multi-month consistency visible at a glance across Main / Side / All modes.

- **Why it helps:** One glance reveals momentum, streaks, rest patterns, and quiet weeks across an entire year of study.
- **Where it fits:** Insights & SVG primitives (`public/assets/js/charts.js`, `public/assets/js/insights.js`, `public/assets/css/insights.css`).

## 8. Global Command Palette (`Ctrl+K` / `/`)
Instant client-side fuzzy search across all tasks, day titles, personal notes, and catalogued sources across all 4 roadmaps — jump straight to a day, toggle a filter, or open Insights/Horizon/Atlas from the keyboard.

- **Why it helps:** Cuts navigation friction across 500+ day cards and 1,100+ leaves down to a couple of keystrokes.
- **Where it fits:** Global shell (`public/assets/js/palette.js`, `public/assets/js/app.js`, `public/assets/css/shell.css`).

## 9. Side-by-Side Track Balance Chart
Alongside Main vs All in Insights, a simple stacked area/bar of **Main % vs Side % vs Bonus %** per week helps ensure side roadmaps stay healthy without crowding out core roadmaps.

- **Why it helps:** Visualizes real effort allocation across tracks each week, catching burnout or neglect before it becomes a habit.
- **Where it fits:** Insights (`public/assets/js/insights.js`, `public/assets/js/charts.js`).

## 10. Bonus-Day & Secondary-Day Visual Clarity
On secondary-only days (like `interp-go` `d110+`), render a muted `sec` ring instead of `0/0 actual` so completing those days feels visibly rewarded while keeping primary headline percentages untouched.

- **Why it helps:** Eliminates confusing `0%` rings on days where every task is secondary, giving honest visual feedback when you finish the card.
- **Where it fits:** Timeline day cards, Atlas columns, Horizon tickets, and celebration helper (`public/assets/js/stats.js`, `public/assets/js/render.js`, `public/assets/js/atlas.js`, `public/assets/js/horizon.js`).

## 11. Exportable Study Log (Markdown / CSV)
One-click export from Insights of completed work + personal notes grouped by week — great for monthly retrospectives, blog posts, or portfolio write-ups.

- **Why it helps:** Turns months of private ticks and notes into clean, shareable artifacts outside the app with zero server dependency.
- **Where it fits:** Insights toolbar (`public/assets/js/exportlog.js`, `public/assets/js/insights.js`, `public/assets/js/util.js`).

## 12. Grace-Window / Sick-Day Mode (Non-destructive)
A `"Pause journey for N days"` button that shifts future uncompleted `daydate` overrides or tracks a pause span in DB, so taking a real vacation or busy work week doesn't require editing roadmap JS files and committing a date shift.

- **Why it helps:** Lets real life happen gracefully without breaking your streaks, ruining on-time stats, or requiring code edits for every short pause.
- **Where it fits:** Settings drawer, stats/dayDate resolution, and reconciler (`public/assets/js/pause.js`, `public/assets/js/stats.js`, `public/assets/js/ui.js`, `public/assets/js/reconcile.js`).
