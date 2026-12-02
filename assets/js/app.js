/* =========================================================================
   APP — контроллер интерфейса
   =========================================================================
   Отвечает за: вкладки, шапку профиля, прогресс-бары, метрики, таблицу
   матчей (фильтры/сортировка/пагинация), график и связку с коучем.
   Данные приходят из CS2.Faceit.loadAll() в едином формате.
   ========================================================================= */

window.CS2 = window.CS2 || {};

(function (CS2) {
  "use strict";

  var CONFIG = CS2.CONFIG;
  var util = CS2.util;
  var Store = CS2.Store;

  var state = {
    aggregates: null,
    matches: [],          // хронологически: старые → новые
    source: "mock",
    period: CONFIG.defaultPeriod || "all",
    filterMap: "all",
    filterResult: "all",
    sortKey: "date",
    sortDir: -1,
    shown: CONFIG.matchesPerPage || 20,
    loading: false,
  };

  var chart = null;
  var dom = {};

  function $(id) { return document.getElementById(id); }

  /* ------------------------------- утилиты ------------------------------- */

  /** Последние N матчей (хронологически) */
  function tail(arr, n) {
    if (n === "all" || n === undefined) return arr.slice();
    return arr.slice(-Number(n));
  }

  function avg(list, key) {
    if (!list.length) return 0;
    return list.reduce(function (s, m) { return s + (Number(m[key]) || 0); }, 0) / list.length;
  }

  /** Сравнение последних 20 матчей с предыдущими 20 — для стрелок тренда */
  function trend(key) {
    var a = state.matches;
    if (a.length < 6) return null;
    var recent = a.slice(-Math.min(20, Math.floor(a.length / 2)));
    var prev = a.slice(-Math.min(40, a.length), -recent.length);
    if (!prev.length) return null;
    var d = avg(recent, key) - avg(prev, key);
    return { delta: d, recent: avg(recent, key), prev: avg(prev, key) };
  }

  function trendHTML(t, digits, invert) {
    if (!t) return '<span class="trend trend--flat">—</span>';
    var d = t.delta;
    var sign = (invert ? -1 : 1) * d;
    var cls = Math.abs(d) < 0.05 ? "trend--flat" : (sign > 0 ? "trend--up" : "trend--down");
    var arrow = Math.abs(d) < 0.05 ? "→" : (d > 0 ? "↑" : "↓");
    return '<span class="trend ' + cls + '">' + arrow + " " + Math.abs(d).toFixed(digits === undefined ? 2 : digits) + "</span>";
  }

  /* --------------------------- шапка профиля ----------------------------- */

  function renderProfile() {
    var a = state.aggregates;
    if (!a) return;

    var elo = Math.round(a.currentElo || 0);
    var level = a.level || CS2.levelForElo(elo).level;
    var band = CS2.levelBand(level);
    var nextLevel = Math.min(10, level + 1);
    var nextBand = CS2.levelBand(nextLevel);

    // Бейдж
    dom.profileBadge.innerHTML = CS2.levelBadge(level, "profile");

    dom.profileNick.textContent = a.nickname || CONFIG.nickname;
    dom.profileElo.textContent = elo;
    dom.profileRegion.textContent = (a.country ? a.country + " · " : "") + "CS2";

    dom.profileSub.textContent = [
      "Level " + level,
      a.matches + " " + util.plural(a.matches, "матч", "матча", "матчей"),
      a.winrate + "% WR",
      util.num(a.kd, 2) + " K/D",
    ].join("  ·  ");

    // Дельта за последние 5 матчей
    var last5 = state.matches.slice(-5);
    var sum5 = last5.reduce(function (s, m) { return s + (m.eloDelta || 0); }, 0);
    dom.profileEloDelta.textContent = sum5 ? util.signed(sum5) + " за 5" : "";
    dom.profileEloDelta.style.color = sum5 > 0 ? "#4ff09b" : sum5 < 0 ? "#ff7b96" : "var(--text-mute)";

    // Прогресс до следующего уровня
    if (level >= 10) {
      dom.levelProgressLabel.textContent = "максимальный уровень";
      dom.levelProgressValue.textContent = "10 / 10";
      dom.levelProgressFoot.textContent = "Цель достигнута — можно целиться в 2500+";
      dom.levelBar.style.width = "100%";
    } else {
      var span = nextBand.min - band.min;
      var done = elo - band.min;
      var p = util.pct(done, span);
      dom.levelProgressLabel.textContent = "до " + nextLevel + " LVL";
      dom.levelProgressValue.textContent = elo + " / " + nextBand.min;
      dom.levelBar.style.width = p + "%";
      dom.levelProgressFoot.textContent = "осталось " + (nextBand.min - elo) + " Elo  ·  ≈" +
        Math.max(1, Math.ceil((nextBand.min - elo) / (CONFIG.eloPerWin || 25))) + " " +
        util.plural(Math.max(1, Math.ceil((nextBand.min - elo) / (CONFIG.eloPerWin || 25))), "победа", "победы", "побед");
    }

    // Общий путь 3 LVL → 10 LVL
    var startElo = a.seasonStartElo || CONFIG.seasonStartElo || 751;
    var target = CONFIG.targetElo || 2001;
    var total = Math.max(1, target - startElo);
    var passed = util.clamp(elo - startElo, 0, total);
    var roadPct = util.pct(passed, total);

    dom.roadProgressValue.textContent = Math.round(roadPct) + "%";
    dom.roadBar.style.width = roadPct + "%";

    var remaining = Math.max(0, target - elo);
    dom.roadProgressFoot.textContent = startElo + " → " + elo + " → " + target + " Elo";
    dom.goalElo.textContent = remaining ? remaining + " Elo" : "ГОТОВО";
    dom.goalElo.style.color = remaining ? "" : "#4ff09b";

    // Оценка «сколько матчей осталось» с учётом текущего винрейта
    var wr = util.clamp(a.winrate || 50, 1, 99) / 100;
    var winGain = CONFIG.eloPerWin || 25;
    var lossDrop = winGain - 2;
    var avgPerMatch = wr * winGain - (1 - wr) * lossDrop;
    var winsNeeded = Math.ceil(remaining / winGain);
    var matchesNeeded = avgPerMatch > 0 ? Math.ceil(remaining / avgPerMatch) : Infinity;

    dom.goalWins.innerHTML = remaining
      ? "≈ <b>" + winsNeeded + "</b> " + util.plural(winsNeeded, "победа", "победы", "побед") + " по +" + winGain + "<br>или <b>" +
        (isFinite(matchesNeeded) ? matchesNeeded : "∞") + "</b> " +
        util.plural(matchesNeeded, "матч", "матча", "матчей") + " при " + a.winrate + "% WR"
      : "Ты на 10 LVL. GG.";

    // Форма: последние 12
    var last12 = state.matches.slice(-12);
    dom.formStrip.innerHTML = last12.map(function (m) {
      return '<span class="form-pill form-pill--' + (m.result === "win" ? "win" : "loss") + '" title="' +
        util.escape(CS2.prettifyMap(m.map) + " · " + m.score + " · " + util.signed(m.eloDelta)) + '">' +
        (m.result === "win" ? "W" : "L") + "</span>";
    }).join("");

    // Ссылка на профиль
    if (a.faceitUrl) $("btn-faceit").href = a.faceitUrl;
    else $("btn-faceit").href = "https://www.faceit.com/ru/players/" + encodeURIComponent(a.nickname || CONFIG.nickname) + "/cs2";
  }

  /* -------------------------------- аура --------------------------------- */

  /** Кэш ауры по matchId, чтобы сортировка не пересчитывала всё каждый раз */
  var auraCache = {};

  function auraOf(m) {
    if (!CS2.Aura) return 0;
    if (auraCache[m.matchId] === undefined) auraCache[m.matchId] = CS2.Aura.forMatch(m).score;
    return auraCache[m.matchId];
  }

  function auraClass(score) {
    return score >= 60 ? "aura-cell--pos" : score <= -60 ? "aura-cell--neg" : "aura-cell--mid";
  }

  function renderAura() {
    if (!CS2.Aura || !state.matches.length || !dom.auraValue) return;

    var overall = CS2.Aura.overall(state.matches);
    var tier = overall.tier;

    dom.auraValue.textContent = (overall.score > 0 ? "+" : overall.score < 0 ? "−" : "") + Math.abs(overall.score);
    dom.auraValue.classList.toggle("is-negative", overall.score < 0);
    dom.auraTier.textContent = tier.name;
    dom.auraTier.style.color = tier.color;
    dom.auraDesc.textContent = tier.desc;

    var positive = state.matches.filter(function (m) { return auraOf(m) > 0; }).length;
    dom.auraMeta.innerHTML =
      "<span>матчей <b>" + overall.matches + "</b></span>" +
      "<span>в плюсе <b>" + Math.round((positive / overall.matches) * 100) + "%</b></span>" +
      "<span>тренд <b style=\"color:" + (overall.delta >= 0 ? "#4ff09b" : "#ff7b96") + "\">" +
        util.signed(overall.delta) + "</b> за 10 матчей</span>";

    dom.auraReasons.innerHTML = overall.reasons.slice(0, 5).map(function (r) {
      return '<div class="aura-reason">' +
        '<span class="aura-reason__label"><span>' + util.escape(r.label) + "</span>" +
          (r.note ? '<span class="aura-reason__note">' + util.escape(r.note) + "</span>" : "") + "</span>" +
        '<span class="aura-reason__value' + (r.value < 0 ? " aura-reason__value--neg" : "") + '">' +
          util.signed(r.value) + "</span>" +
      "</div>";
    }).join("");

    dom.auraSpark.innerHTML = CS2.Aura.sparkline(overall.series, {
      color: overall.score >= 0 ? "#ff5500" : "#ff2a55",
    });

    if (overall.best && overall.worst) {
      dom.auraExtremes.innerHTML =
        "<div><span>лучший матч</span><b>" + util.escape(overall.best.match.mapName) + " " +
          util.signed(overall.best.aura.score) + "</b></div>" +
        "<div><span>худший матч</span><b>" + util.escape(overall.worst.match.mapName) + " " +
          util.signed(overall.worst.aura.score) + "</b></div>";
    }
  }

  /* ------------------------------ метрики -------------------------------- */

  var ICONS = {
    kd: '<svg class="metric__icon" viewBox="0 0 24 24"><path d="M4 19V5M4 19h16M8 15l4-6 3 3 4-6"/></svg>',
    adr: '<svg class="metric__icon" viewBox="0 0 24 24"><path d="M12 3v18M5 8l7-5 7 5M5 12h14M5 16h14"/></svg>',
    win: '<svg class="metric__icon" viewBox="0 0 24 24"><path d="M6 21V4h9l-1.5 4L15 12H6"/></svg>',
    streak: '<svg class="metric__icon" viewBox="0 0 24 24"><path d="M13 2L4 14h6l-1 8 9-12h-6z"/></svg>',
    map: '<svg class="metric__icon" viewBox="0 0 24 24"><path d="M3 7l6-3 6 3 6-3v13l-6 3-6-3-6 3zM9 4v13M15 7v13"/></svg>',
  };

  function metricCard(opts) {
    return '<article class="card metric card--hover metric--' + (opts.mod || "default") + '">' +
      '<div class="metric__top">' +
        '<span class="metric__label">' + util.escape(opts.label) + "</span>" +
        (ICONS[opts.icon] || ICONS.kd) +
      "</div>" +
      '<div class="metric__value">' + opts.value + "</div>" +
      '<div class="metric__foot">' + opts.foot + "</div>" +
    "</article>";
  }

  function renderMetrics() {
    var a = state.aggregates;
    if (!a) return;

    var tKd = trend("kd");
    var tAdr = trend("adr");
    var tHs = trend("hs");

    var cards = [
      metricCard({
        label: "K / D",
        icon: "kd",
        value: util.num(a.kd, 2),
        foot: trendHTML(tKd, 2) + "<span>к последним 20</span>",
      }),
      metricCard({
        label: "ADR",
        icon: "adr",
        value: util.num(a.adr, 1),
        foot: trendHTML(tAdr, 1) + "<span>HS " + a.hs + "% " + trendHTML(tHs, 0) + "</span>",
      }),
      metricCard({
        label: "Winrate",
        icon: "win",
        value: a.winrate + "<small>%</small>",
        foot: '<span class="mono" style="color:#4ff09b">' + a.wins + "W</span>" +
          '<span class="mono" style="color:#ff7b96">' + a.losses + "L</span>" +
          "<span>· " + a.matches + " матчей</span>",
      }),
      metricCard({
        mod: "streak",
        label: "Текущий стрик",
        icon: "streak",
        value: (a.streak && a.streak.length ? a.streak.length : 0) + (a.streak && a.streak.type === "win" ? "W" : "L"),
        foot: '<span class="streak-badge streak-badge--' + (a.streak && a.streak.type === "win" ? "win" : "loss") + '">' +
          (a.streak && a.streak.type === "win" ? "победная серия" : "серия поражений") + "</span>",
      }),
      metricCard({
        label: "Лучшая карта",
        icon: "map",
        value: '<span class="metric__map"><span class="mapglyph">' + CS2.mapGlyph(a.bestMap && a.bestMap.mapName) + "</span>" +
          '<span style="font-size:.62em;letter-spacing:-.02em">' + util.escape((a.bestMap && a.bestMap.mapName) || "—") + "</span></span>",
        foot: a.bestMap
          ? "<span style=\"color:#4ff09b\">" + a.bestMap.winrate + "% WR</span><span>· " + a.bestMap.games + " " +
            util.plural(a.bestMap.games, "матч", "матча", "матчей") + "</span>"
          : "<span>мало данных</span>",
      }),
    ];

    dom.metricsGrid.innerHTML = cards.join("");
  }

  /* -------------------------------- карты -------------------------------- */

  function renderMaps() {
    var a = state.aggregates;
    if (!a || !a.mapStats || !a.mapStats.length) return;

    dom.mapsCount.textContent = a.mapStats.length + " карт";
    dom.mapList.innerHTML = a.mapStats.map(function (m) {
      var weak = m.winrate < 45;
      return '<div class="map-row">' +
        '<span class="map-row__name"><span class="mapglyph" style="width:22px;height:22px;border-radius:6px;font-size:8px">' +
          CS2.mapGlyph(m.mapName) + "</span>" + util.escape(m.mapName) + "</span>" +
        '<div class="map-row__bar"><div class="map-row__fill' + (weak ? " map-row__fill--weak" : "") +
          '" style="width:' + m.winrate + '%"></div></div>' +
        '<span class="map-row__pct" style="color:' + (weak ? "#8a8a99" : "#4ff09b") + '">' + m.winrate + "%</span>" +
        '<span class="map-row__games">' + m.games + " " +
          util.plural(m.games, "игра", "игры", "игр") + "</span>" +
      "</div>";
    }).join("");
  }

  /* ------------------------------- график -------------------------------- */

  function renderChart() {
    var slice = state.period === "all" ? state.matches : tail(state.matches, state.period);
    if (!chart) chart = CS2.Chart.create($("elo-chart"), $("chart-tooltip"));
    chart.render(slice, { targetElo: CONFIG.targetElo });

    // Активная кнопка периода
    dom.periodSwitch.querySelectorAll("button").forEach(function (b) {
      b.classList.toggle("is-active", String(b.getAttribute("data-period")) === String(state.period));
    });
  }

  /* ------------------------------- матчи --------------------------------- */

  function filteredMatches() {
    var list = state.matches.slice();

    if (state.filterMap !== "all") {
      list = list.filter(function (m) { return m.mapName === state.filterMap; });
    }
    if (state.filterResult !== "all") {
      list = list.filter(function (m) { return m.result === state.filterResult; });
    }

    var key = state.sortKey, dir = state.sortDir;
    list.sort(function (a, b) {
      var va, vb;
      if (key === "date") { va = new Date(a.date); vb = new Date(b.date); }
      else if (key === "score") { va = a.score || ""; vb = b.score || ""; }
      else if (key === "mapName") { va = a.mapName || ""; vb = b.mapName || ""; }
      else if (key === "aura") { va = auraOf(a); vb = auraOf(b); }
      else { va = Number(a[key]) || 0; vb = Number(b[key]) || 0; }
      if (va < vb) return -1 * dir;
      if (va > vb) return 1 * dir;
      return 0;
    });

    return list;
  }

  function rowHTML(m) {
    var win = m.result === "win";
    var d = Math.round(m.eloDelta || 0);
    return "<tr>" +
      '<td class="cell-date"><span class="mtable__date">' + util.fmtDate(m.date) +
        "<small>" + new Date(m.date).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }) + "</small></span></td>" +
      '<td class="cell-map"><span class="mapcell"><span class="mapglyph">' + CS2.mapGlyph(m.mapName) + "</span>" +
        util.escape(m.mapName || CS2.prettifyMap(m.map)) + "</span></td>" +
      '<td class="cell-score" data-label="Счёт"><span class="scorecell">' + util.escape(m.score || "—") + "</span></td>" +
      '<td class="cell-result"><span class="result-pill result-pill--' + (win ? "win" : "loss") + '">' +
        (win ? "победа" : "луз") + "</span></td>" +
      '<td class="cell-elo ta-r" data-label="Elo"><span class="elo-delta-cell elo-delta-cell--' +
        (d >= 0 ? "up" : "down") + '">' + util.signed(d) + "</span></td>" +
      '<td class="cell-kda ta-r" data-label="K/D/A"><span class="kda"><b>' + (m.kills || 0) + "</b><span> / </span>" +
        (m.deaths || 0) + "<span> / </span>" + (m.assists || 0) + "</span></td>" +
      '<td class="cell-adr ta-r" data-label="ADR"><span class="numcell ' + (m.adr >= 90 ? "numcell--hot" : m.adr < 65 ? "numcell--cold" : "") + '">' +
        Math.round(m.adr || 0) + "</span></td>" +
      '<td class="cell-hs ta-r" data-label="HS%"><span class="numcell">' + Math.round(m.hs || 0) + "%</span></td>" +
      '<td class="cell-aura ta-r" data-label="Аура"><span class="aura-cell ' + auraClass(auraOf(m)) + '">' +
        util.signed(auraOf(m)) + "</span></td>" +
      '<td class="cell-actions ta-r"><div class="row-actions">' +
        '<button class="mini-btn" data-demo="' + util.escape(m.matchId) + '" title="Открыть матч и скачать демо">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3v12m0 0l-4-4m4 4l4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"/></svg>Демо</button>' +
        '<button class="mini-btn" data-analyze="' + util.escape(m.matchId) + '" title="Открыть разбор этого матча">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 3l2 5 5 .7-3.6 3.5.9 5-4.3-2.4-4.3 2.4.9-5L5 8.7 10 8z"/></svg>Разбор</button>' +
      "</div></td>" +
    "</tr>";
  }

  function renderMatches() {
    var list = filteredMatches();
    var page = list.slice(0, state.shown);

    dom.matchesCount.textContent = list.length + " матчей" + (list.length !== state.matches.length ? " (фильтр)" : "");
    dom.matchesBody.innerHTML = page.length
      ? page.map(rowHTML).join("")
      : '<tr><td colspan="10"><div class="empty-state"><b>Ничего не найдено</b>Сбрось фильтры карты или результата.</div></td></tr>';

    dom.matchesShown.textContent = page.length + " из " + list.length;
    $("btn-more").style.display = page.length < list.length ? "" : "none";

    // Подсветка активной сортировки
    document.querySelectorAll(".mtable thead th[data-sort]").forEach(function (th) {
      var active = th.getAttribute("data-sort") === state.sortKey;
      th.classList.toggle("is-sorted", active);
      th.classList.toggle("is-asc", active && state.sortDir === 1);
    });
  }

  function fillMapFilter() {
    var counts = {};
    state.matches.forEach(function (m) {
      var name = m.mapName || CS2.prettifyMap(m.map);
      counts[name] = (counts[name] || 0) + 1;
    });
    var names = Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; });
    dom.filterMap.innerHTML = '<option value="all">Все карты (' + state.matches.length + ")</option>" +
      names.map(function (n) {
        return '<option value="' + util.escape(n) + '">' + util.escape(n) + " (" + counts[n] + ")</option>";
      }).join("");
  }

  /* ------------------------------- источники ------------------------------ */

  function setSource(source, note) {
    var badge = $("source-badge");
    var label = $("source-label");
    badge.classList.toggle("is-live", source === "live");
    label.textContent = source === "live" ? "LIVE API" : "MOCK DATA";
    badge.title = note || "";
    state.source = source;
  }

  /* -------------------------------- вкладки ------------------------------- */

  var TITLES = {
    dashboard: { title: "Путь к 10 LVL", eyebrow: "сезон · 3 → 10 lvl" },
    matches: { title: "Последние матчи", eyebrow: "история · фильтры" },
    coach: { title: "ИИ-Разбор и Ошибки", eyebrow: "ai coach · демки" },
    highlights: { title: "Хайлайты и Демки", eyebrow: "медиа-архив" },
  };

  function switchTab(tab) {
    document.querySelectorAll(".navbtn").forEach(function (b) {
      var active = b.getAttribute("data-tab") === tab;
      b.classList.toggle("is-active", active);
      if (active) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });

    document.querySelectorAll(".view").forEach(function (v) {
      var active = v.getAttribute("data-view") === tab;
      v.classList.toggle("is-active", active);
      v.hidden = !active;
    });

    var meta = TITLES[tab] || TITLES.dashboard;
    $("page-title").textContent = meta.title;
    $("page-eyebrow").textContent = meta.eyebrow;
    document.title = meta.title + " — ROAD TO 10";

    // График нужно перерисовать после показа вкладки (пока hidden — размеры 0)
    if (tab === "dashboard" && chart) {
      requestAnimationFrame(function () { renderChart(); });
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  /* -------------------------------- данные -------------------------------- */

  function renderAll() {
    renderProfile();
    renderAura();
    renderMetrics();
    renderMaps();
    fillMapFilter();
    renderMatches();
    renderChart();

    CS2.Coach.init();
    CS2.Coach.setData(state.aggregates, state.matches);
  }

  function load(opts) {
    opts = opts || {};
    if (state.loading) return Promise.resolve();
    state.loading = true;

    var btn = $("btn-refresh");
    btn.classList.add("is-busy");

    return CS2.Faceit.loadAll().then(function (res) {
      state.aggregates = res.aggregates;
      state.matches = res.matches.slice().sort(function (a, b) { return new Date(a.date) - new Date(b.date); });
      auraCache = {};
      setSource(res.source, res.note);
      renderAll();

      if (res.error) {
        util.toast("API недоступен: показываю мок-данные", "err");
      } else if (opts.userAction) {
        util.toast(res.source === "live" ? "Данные обновлены из FACEIT" : "Ключ не задан — данные демо", res.source === "live" ? "ok" : "err");
      }
    }).catch(function (err) {
      console.error(err);
      util.toast("Ошибка загрузки: " + err.message, "err");
    }).then(function () {
      state.loading = false;
      btn.classList.remove("is-busy");
    });
  }

  /* -------------------------------- события ------------------------------- */

  function bind() {
    // Вкладки
    document.querySelectorAll(".navbtn").forEach(function (btn) {
      btn.addEventListener("click", function () { switchTab(btn.getAttribute("data-tab")); });
    });

    // Период графика
    dom.periodSwitch.addEventListener("click", function (e) {
      var btn = e.target.closest("button[data-period]");
      if (!btn) return;
      state.period = btn.getAttribute("data-period");
      renderChart();
    });

    // Фильтр по карте
    dom.filterMap.addEventListener("change", function () {
      state.filterMap = dom.filterMap.value;
      state.shown = CONFIG.matchesPerPage || 20;
      renderMatches();
    });

    // Фильтр по результату
    dom.filterResult.addEventListener("click", function (e) {
      var btn = e.target.closest("button[data-result]");
      if (!btn) return;
      state.filterResult = btn.getAttribute("data-result");
      dom.filterResult.querySelectorAll("button").forEach(function (b) {
        b.classList.toggle("is-active", b === btn);
      });
      state.shown = CONFIG.matchesPerPage || 20;
      renderMatches();
    });

    // Сортировка
    document.querySelectorAll(".mtable thead th[data-sort]").forEach(function (th) {
      th.addEventListener("click", function () {
        var key = th.getAttribute("data-sort");
        if (state.sortKey === key) state.sortDir *= -1;
        else { state.sortKey = key; state.sortDir = key === "mapName" ? 1 : -1; }
        renderMatches();
      });
    });

    // «Показать ещё»
    $("btn-more").addEventListener("click", function () {
      state.shown += CONFIG.matchesPerPage || 20;
      renderMatches();
    });

    // Кнопки в строках таблицы
    dom.matchesBody.addEventListener("click", function (e) {
      var demo = e.target.closest("[data-demo]");
      if (demo) {
        var id = demo.getAttribute("data-demo");
        window.open("https://www.faceit.com/ru/cs2/room/" + id, "_blank", "noopener");
        return;
      }
      var analyze = e.target.closest("[data-analyze]");
      if (analyze) {
        var matchId = analyze.getAttribute("data-analyze");
        switchTab("coach");
        var sel = $("coach-match");
        if (sel) {
          sel.value = matchId;
          sel.dispatchEvent(new Event("change"));
        }
      }
    });

    // Обновление
    $("btn-refresh").addEventListener("click", function () { load({ userAction: true }); });

    // Ресайз: график перерисовываем (debounce уже внутри Chart)
    window.addEventListener("orientationchange", function () {
      setTimeout(function () { renderChart(); }, 200);
    });
  }

  /* -------------------------------- запуск -------------------------------- */

  function init() {
    dom = {
      profileBadge: $("profile-badge"),
      profileNick: $("profile-nick"),
      profileElo: $("profile-elo"),
      profileRegion: $("profile-region"),
      profileSub: $("profile-sub"),
      profileEloDelta: $("profile-elo-delta"),
      levelProgressLabel: $("level-progress-label"),
      levelProgressValue: $("level-progress-value"),
      levelProgressFoot: $("level-progress-foot"),
      levelBar: $("level-bar"),
      roadProgressValue: $("road-progress-value"),
      roadBar: $("road-bar"),
      roadProgressFoot: $("road-progress-foot"),
      goalElo: $("goal-elo"),
      goalWins: $("goal-wins"),
      formStrip: $("form-strip"),
      metricsGrid: $("metrics-grid"),
      auraValue: $("aura-value"),
      auraTier: $("aura-tier"),
      auraDesc: $("aura-desc"),
      auraMeta: $("aura-meta"),
      auraReasons: $("aura-reasons"),
      auraSpark: $("aura-spark"),
      auraExtremes: $("aura-extremes"),
      mapList: $("map-list"),
      mapsCount: $("maps-count"),
      periodSwitch: $("period-switch"),
      matchesBody: $("matches-body"),
      matchesCount: $("matches-count"),
      matchesShown: $("matches-shown"),
      filterMap: $("filter-map"),
      filterResult: $("filter-result"),
    };

    bind();
    CS2.Highlights.init();
    if (CS2.AdminUI) CS2.AdminUI.init();
    switchTab("dashboard");

    // Стартовые клипы уходят в localStorage только при первом заходе —
    // после удаления они не «воскресают» (loadClips видит сохранённый массив).

    if (CONFIG.autoFetch !== false) load();
    else {
      setSource("mock", "autoFetch выключен");
    }
  }

  CS2.App = {
    init: init,
    state: state,
    renderAll: renderAll,
    switchTab: switchTab,
    reload: function () { return load({ userAction: true }); },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})(window.CS2);
