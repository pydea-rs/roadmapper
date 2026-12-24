// library.js — shared source-matching engine (moved from daymenu.js so the
// day-menu Reading List modal and #/library share one source of truth) plus the
// global #/library view covering every catalogued book, paper, docs site, video,
// and course across all roadmaps.

import { getRoadmaps } from "./registry.js";
import * as store from "./store.js";
import { dayDate, currentDay } from "./stats.js";
import { plainText } from "./atlas.js";
import { el, fmtDateHuman, fmtMins, pct } from "./util.js";

const KIND_ICO = {
  book: "📕", paper: "📄", docs: "📘", spec: "📐",
  article: "📰", video: "🎬", course: "🎓", site: "🌐",
};
const KIND_LABEL = {
  book: "Book", paper: "Paper", docs: "Docs", spec: "Spec",
  article: "Article", video: "Video", course: "Course", site: "Site",
};

/* ------------------------------------------------------------------ *
 *  Source-matching engine (single source of truth)
 * ------------------------------------------------------------------ */
const PART_MARK = /\s*\(\s*\d+\s*\/\s*\d+\s*(?:,\s*cont\.)?\s*\)\s*$/;
function familyKey(t) {
  const text = String(t.lead || t.label || "");
  return PART_MARK.test(text) ? text.replace(PART_MARK, "").trim() : null;
}

const familyCache = new WeakMap();
/** Map base split-task text → all library sources referenced by any part. */
export function familySources(rm, lib, textOf) {
  let map = familyCache.get(rm);
  if (map) return map;
  map = new Map();
  for (const d of rm.days) for (const t of d.tasks) {
    const key = familyKey(t);
    if (!key) continue;
    const text = [textOf(t), ...(t.subs || []).map(textOf)].join(" ");
    const hits = lib.filter(src => src.match.some(m => text.includes(m)));
    if (!hits.length) continue;
    const cur = map.get(key) || [];
    for (const h of hits) if (!cur.includes(h)) cur.push(h);
    map.set(key, cur);
  }
  familyCache.set(rm, map);
  return map;
}

/** Group a day's work by catalogued `library` source (with intra-task continuation
 *  carry and `(k/n)` split-task family inheritance). */
export function daySources(rm, day) {
  const lib = rm.library || [];
  if (!lib.length) return [];
  const byId = new Map();
  const order = [];
  const textOf = it => [it.label, it.lead, it.note, it.info, ...(it.refs || [])]
    .filter(x => typeof x === "string").join(" ");
  const add = (src, it) => {
    if (!byId.has(src.id)) { byId.set(src.id, { src, items: [] }); order.push(src.id); }
    byId.get(src.id).items.push({
      id: it.id,
      label: it.label || it.lead || "",
      est: it.est || 0,
      done: store.isDone(rm.slug, it.id),
    });
  };
  const hitsIn = text => text ? lib.filter(src => src.match.some(m => text.includes(m))) : [];
  const visit = (it, carry) => {
    if (!it) return carry;
    const hits = hitsIn(textOf(it));
    const use = hits.length ? hits : carry;
    for (const src of use) add(src, it);
    return hits.length ? hits : carry;
  };
  const fam = familySources(rm, lib, textOf);
  for (const t of day.tasks) {
    const leaves = t.subs && t.subs.length ? t.subs : [t];
    let carry = [];
    if (t.subs && t.subs.length) {
      const ptext = [t.lead, ...(t.refs || [])].filter(x => typeof x === "string").join(" ");
      carry = hitsIn(ptext);
    }
    if (!carry.length && !leaves.some(l => hitsIn(textOf(l)).length)) {
      const key = familyKey(t);
      carry = (key && fam.get(key)) || [];
    }
    for (const leaf of leaves) carry = visit(leaf, carry);
  }
  return order.map(id => byId.get(id));
}

/** Build a unified cross-roadmap library index aggregated by source URL or ID. */
export function buildLibraryIndex(roadmaps = getRoadmaps()) {
  const byKey = new Map();

  for (const rm of roadmaps) {
    const lib = rm.library || [];
    if (!lib.length) continue;
    const track = rm.kind === "side" ? "side" : "main";
    const rmMeta = { slug: rm.slug, title: plainText(rm.title || rm.slug), icon: rm.icon || "🗺️", accent: rm.accent || null, kind: track };

    const ensure = src => {
      const key = src.url || src.id;
      let entry = byKey.get(key);
      if (!entry) {
        entry = {
          key,
          id: src.id,
          title: src.title || src.id,
          by: src.by || "",
          edition: src.edition || "",
          kind: src.kind || "book",
          free: !!src.free,
          url: src.url || null,
          get: src.get || "",
          tracks: new Set(),
          roadmaps: [],
          rmSlugs: new Set(),
          items: [],
          seenLeaves: new Set(),
        };
        byKey.set(key, entry);
      }
      entry.tracks.add(track);
      if (!entry.rmSlugs.has(rm.slug)) {
        entry.rmSlugs.add(rm.slug);
        entry.roadmaps.push(rmMeta);
      }
      return entry;
    };

    // Ensure every catalogued source appears even if no day currently matches it
    for (const src of lib) ensure(src);

    for (const day of rm.days) {
      for (const { src, items } of daySources(rm, day)) {
        const entry = ensure(src);
        for (const it of items) {
          const leafKey = `${rm.slug}:${it.id}`;
          if (entry.seenLeaves.has(leafKey)) continue;
          entry.seenLeaves.add(leafKey);
          const leafObj = rm.leavesById ? rm.leavesById.get(it.id) : null;
          const ownerTask = leafObj && leafObj.parent ? rm.tasksById.get(leafObj.parent) : (rm.tasksById ? rm.tasksById.get(it.id) : null);
          const curDayId = ownerTask ? (currentDay(rm, rm.slug, ownerTask) || day.id) : day.id;
          const curDayObj = (rm.daysById && rm.daysById.get(curDayId)) || day;
          const eff = dayDate(rm, rm.slug, curDayObj) || curDayObj.date || "";
          entry.items.push({
            slug: rm.slug,
            rmTitle: rmMeta.title,
            rmIcon: rmMeta.icon,
            dayId: curDayObj.id,
            dayTitle: plainText(curDayObj.title || curDayObj.id),
            date: eff,
            leafId: it.id,
            label: it.label,
            est: it.est || 0,
            done: !!it.done,
          });
        }
      }
    }
  }

  const out = [];
  for (const entry of byKey.values()) {
    entry.items.sort((a, b) => {
      if (a.date !== b.date) {
        if (!a.date) return 1;
        if (!b.date) return -1;
        return a.date < b.date ? -1 : 1;
      }
      if (a.slug !== b.slug) return a.slug < b.slug ? -1 : 1;
      return a.leafId < b.leafId ? -1 : a.leafId > b.leafId ? 1 : 0;
    });
    const totalLeaves = entry.items.length;
    const doneLeaves = entry.items.reduce((n, i) => n + (i.done ? 1 : 0), 0);
    const totalMins = entry.items.reduce((n, i) => n + (i.est || 0), 0);
    const doneMins = entry.items.reduce((n, i) => n + (i.done ? (i.est || 0) : 0), 0);
    const nextItem = entry.items.find(i => !i.done) || null;
    out.push({
      key: entry.key,
      id: entry.id,
      title: entry.title,
      by: entry.by,
      edition: entry.edition,
      kind: entry.kind,
      free: entry.free,
      url: entry.url,
      get: entry.get,
      tracks: [...entry.tracks],
      roadmaps: entry.roadmaps,
      items: entry.items,
      totalLeaves,
      doneLeaves,
      totalMins,
      doneMins,
      remainingMins: Math.max(0, totalMins - doneMins),
      pct: totalLeaves ? (totalMins > 0 ? pct(doneMins, totalMins) : pct(doneLeaves, totalLeaves)) : 0,
      nextItem,
    });
  }

  // Sort: sources with upcoming work ordered by next scheduled date, then completed, then unscheduled
  out.sort((a, b) => {
    const aNext = (a.nextItem && a.nextItem.date) || "9999-99-99";
    const bNext = (b.nextItem && b.nextItem.date) || "9999-99-99";
    if (aNext !== bNext) return aNext < bNext ? -1 : 1;
    return a.title.localeCompare(b.title);
  });
  return out;
}

/* ------------------------------------------------------------------ *
 *  Global #/library view
 * ------------------------------------------------------------------ */
export function renderLibrary(mount) {
  mount.innerHTML = "";
  const view = el("div.library-view");
  const all = buildLibraryIndex();

  // Hero
  const hero = el("div.hero.library-hero");
  const top = el("div.hero-top");
  top.append(el("div.hero-ico", { text: "📚" }));
  const tb = el("div");
  tb.append(el("h1", { text: "Library" }));
  tb.append(el("p.sub", { text: "Every catalogued book, paper, docs site, and course across your roadmaps." }));
  top.append(tb);
  hero.append(top);
  view.append(hero);

  if (!all.length) {
    view.append(el("div.center-note", { style: "padding:var(--s8)" },
      el("div.big", { text: "📚" }),
      "No catalogued library sources yet."));
    mount.append(view);
    return;
  }

  // Summary strip
  const freeN = all.filter(s => s.free).length;
  const matchedN = all.filter(s => s.totalLeaves > 0).length;
  const totalLeaves = all.reduce((n, s) => n + s.totalLeaves, 0);
  const doneLeaves = all.reduce((n, s) => n + s.doneLeaves, 0);
  const strip = el("div.stats-strip.lib-kpis");
  const mkKpi = (k, v, sub) => el("div.kpi", {},
    el("div.k", { text: k }),
    el("div.v", { text: v }, sub ? el("small", { text: " " + sub }) : null));
  strip.append(
    mkKpi("Sources", String(all.length), `${matchedN} linked`),
    mkKpi("Access", `${freeN} free`, `${all.length - freeN} paid`),
    mkKpi("Progress", `${pct(doneLeaves, totalLeaves)}%`, `${doneLeaves}/${totalLeaves} entries`),
  );
  view.append(strip);

  // Filter state
  let fTrack = "all";
  let fKind = "all";
  let fAccess = "all";
  let fQuery = "";
  const expanded = new Set();

  const kinds = [...new Set(all.map(s => s.kind))].sort();
  const hasMain = all.some(s => s.tracks.includes("main"));
  const hasSide = all.some(s => s.tracks.includes("side"));

  const controls = el("div.lib-controls");
  const search = el("input.lib-search", {
    type: "search",
    placeholder: "Filter by title, author, or edition…",
    "aria-label": "Filter library sources",
  });
  controls.append(search);

  const chipGroup = (label, opts, getter, setter) => {
    const grp = el("div.lib-chip-grp", { role: "group", "aria-label": label });
    for (const [val, text] of opts) {
      const b = el("button.lib-chip", { type: "button", text, dataset: { val } });
      b.addEventListener("click", () => { setter(val); paint(); });
      grp.append(b);
    }
    grp._sync = () => {
      for (const b of grp.children) {
        const on = b.dataset.val === getter();
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      }
    };
    return grp;
  };

  const chipRow = el("div.lib-chips");
  const groups = [];
  if (hasMain || hasSide) {
    const gTrack = chipGroup("Track", [["all", "All tracks"], ["main", "Main"], ["side", "Side"]],
      () => fTrack, v => { fTrack = v; });
    groups.push(gTrack); chipRow.append(gTrack);
  }
  const gAccess = chipGroup("Access", [["all", "All"], ["free", "Free"], ["paid", "Paid"]],
    () => fAccess, v => { fAccess = v; });
  groups.push(gAccess); chipRow.append(gAccess);

  const gKind = chipGroup("Kind", [["all", "All types"], ...kinds.map(k => [k, KIND_LABEL[k] || k])],
    () => fKind, v => { fKind = v; });
  groups.push(gKind); chipRow.append(gKind);

  controls.append(chipRow);
  view.append(controls);

  const list = el("div.lib-list");
  view.append(list);
  mount.append(view);

  const matches = src => {
    if (fTrack !== "all" && !src.tracks.includes(fTrack)) return false;
    if (fKind !== "all" && src.kind !== fKind) return false;
    if (fAccess === "free" && !src.free) return false;
    if (fAccess === "paid" && src.free) return false;
    if (fQuery) {
      const hay = `${src.title} ${src.by} ${src.edition} ${src.get}`.toLowerCase();
      if (!hay.includes(fQuery)) return false;
    }
    return true;
  };

  const paint = () => {
    for (const g of groups) g._sync();
    const shown = all.filter(matches);
    list.innerHTML = "";

    if (!shown.length) {
      list.append(el("div.lib-empty", { text: "No sources match these filters." }));
      return;
    }

    for (const src of shown) {
      const isOpen = expanded.has(src.key);
      const card = el("article.lib-card" + (src.totalLeaves && src.doneLeaves === src.totalLeaves ? ".done" : ""),
        { dataset: { source: src.id } });

      const head = el("div.lib-head");
      head.append(el("span.lib-ico", { text: KIND_ICO[src.kind] || "📘", "aria-hidden": "true" }));
      const titleWrap = el("div.lib-title-wrap");
      const titleEl = src.url
        ? el("a.lib-title", { href: src.url, target: "_blank", rel: "noopener noreferrer", text: src.title })
        : el("span.lib-title", { text: src.title });
      titleWrap.append(titleEl);
      const meta = [src.by, src.edition].filter(Boolean).join(" · ");
      if (meta) titleWrap.append(el("div.lib-meta", { text: meta }));
      head.append(titleWrap);

      const tags = el("div.lib-tags");
      tags.append(el("span.lib-tag" + (src.free ? ".is-free" : ""), { text: src.free ? "free" : "paid" }));
      for (const rm of src.roadmaps) {
        const rb = el("span.lib-rm", { text: `${rm.icon} ${rm.title}` });
        if (rm.accent) rb.style.setProperty("--rm-accent", rm.accent);
        tags.append(rb);
      }
      head.append(tags);
      card.append(head);

      if (src.get) card.append(el("div.lib-get", { text: src.get }));

      if (src.totalLeaves > 0) {
        const prog = el("div.lib-prog");
        const bar = el("div.lib-bar");
        bar.append(el("i", { style: `width:${src.pct}%` }));
        prog.append(bar);
        prog.append(el("span.lib-pct", {
          text: `${src.doneLeaves}/${src.totalLeaves} · ${src.pct}%`
            + (src.remainingMins ? ` · ${fmtMins(src.remainingMins)} left` : " · complete"),
        }));
        card.append(prog);
      }

      const foot = el("div.lib-foot");
      if (src.nextItem) {
        const jump = el("a.lib-next", { href: `#/${src.nextItem.slug}/${src.nextItem.dayId}` });
        jump.append(
          el("span.ln-k", { text: "Next scheduled:" }),
          el("span.ln-v", { text: `${src.nextItem.date ? fmtDateHuman(src.nextItem.date) + " · " : ""}${src.nextItem.dayTitle}` }),
        );
        foot.append(jump);
      } else if (src.totalLeaves > 0) {
        foot.append(el("span.lib-complete", { text: "✓ All entries completed" }));
      } else {
        foot.append(el("span.lib-unlinked", { text: "Reference source (no scheduled entries)" }));
      }

      if (src.items.length) {
        const expBtn = el("button.btn.sm.ghost.lib-expand", {
          type: "button",
          "aria-expanded": isOpen ? "true" : "false",
          text: isOpen ? `Hide entries (${src.items.length})` : `Show entries (${src.items.length})`,
        });
        expBtn.addEventListener("click", () => {
          if (expanded.has(src.key)) expanded.delete(src.key); else expanded.add(src.key);
          paint();
        });
        foot.append(expBtn);
      }
      card.append(foot);

      if (isOpen && src.items.length) {
        const ul = el("div.lib-entries");
        for (const it of src.items) {
          const row = el("div.lib-entry" + (it.done ? ".is-done" : ""));
          row.append(el("span.le-check", { text: it.done ? "✓" : "○", "aria-hidden": "true" }));
          const body = el("div.le-body");
          const lbl = el("span.le-label");
          lbl.innerHTML = it.label;
          body.append(lbl);
          const link = el("a.le-day", { href: `#/${it.slug}/${it.dayId}`,
            text: `${it.rmIcon} ${it.date ? fmtDateHuman(it.date) + " · " : ""}${it.dayTitle}` });
          body.append(link);
          row.append(body);
          if (it.est) row.append(el("span.le-est", { text: fmtMins(it.est) }));
          ul.append(row);
        }
        card.append(ul);
      }

      list.append(card);
    }
  };

  search.addEventListener("input", () => { fQuery = search.value.trim().toLowerCase(); paint(); });
  paint();
}
