/* =========================================================================
   FACEIT DATA API v4 — клиент
   =========================================================================
   Документация: https://developers.faceit.com/docs/tools/data-api
   Базовый URL:  https://open.faceit.com/data/v4

   Три режима работы (выбирается автоматически):
   1. proxy  — задан CONFIG.proxyUrl: браузер ходит на свой server.js,
               ключ остаётся на сервере. Рекомендуется для деплоя.
   2. direct — задан CONFIG.apiKey: браузер ходит в FACEIT напрямую.
               Только для локальной машины, ключ виден в DevTools.
   3. mock   — ключа нет: отдаём CS2.MOCK (реалистичный сезон из 112 матчей).

   Наружу модуль отдаёт одну форму данных:
     { aggregates: {...}, matches: [...], source: "live"|"mock", note: string }
   поэтому рендер в app.js вообще не знает, откуда пришли цифры.
   ========================================================================= */

window.CS2 = window.CS2 || {};

(function (CS2) {
  "use strict";

  var BASE = "https://open.faceit.com/data/v4";
  var util = CS2.util;
  var CONFIG = CS2.CONFIG;

  /* -------------------------------- запросы -------------------------------- */

  function isProxy() { return !!(CONFIG.proxyUrl && String(CONFIG.proxyUrl).trim()); }
  function hasKey() { return !!(CONFIG.apiKey && String(CONFIG.apiKey).trim()); }

  function apiMode() {
    if (isProxy()) return "proxy";
    if (hasKey()) return "direct";
    return "mock";
  }

  /**
   * GET к FACEIT API.
   * path — например "/players?nickname=Demorix777" (без базового адреса).
   */
  function request(path, params) {
    var base = isProxy() ? String(CONFIG.proxyUrl).replace(/\/+$/, "") + "/api/faceit" : BASE;
    var url = base + path;
    if (params) {
      var qs = Object.keys(params)
        .filter(function (k) { return params[k] !== undefined && params[k] !== null; })
        .map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(params[k]); })
        .join("&");
      if (qs) url += (url.indexOf("?") >= 0 ? "&" : "?") + qs;
    }

    var headers = { Accept: "application/json" };
    if (!isProxy() && hasKey()) headers.Authorization = "Bearer " + String(CONFIG.apiKey).trim();

    return fetch(url, { headers: headers, mode: "cors", cache: "no-store" }).then(function (res) {
      if (res.status === 401) throw new Error("401: ключ FACEIT неверный или истёк — проверь CONFIG.apiKey");
      if (res.status === 403) throw new Error("403: ключу не разрешён этот метод — выдай права в App Studio");
      if (res.status === 404) throw new Error("404: игрок или матч не найден — проверь ник");
      if (res.status === 429) throw new Error("429: превышен лимит запросов FACEIT — подожди минуту");
      if (!res.ok) throw new Error("FACEIT API " + res.status + " " + res.statusText);
      return res.json();
    }).catch(function (err) {
      if (err instanceof TypeError) {
        // Самая частая причина: CORS/офлайн. Подсказываем, что делать.
        throw new Error("Сеть/CORS: браузер не пустил запрос к FACEIT. Подними server.js и укажи proxyUrl");
      }
      throw err;
    });
  }

  /* ------------------------------ эндпоинты -------------------------------- */

  var Api = {
    /** Профиль: ник, аватар, страна, Elo, уровень, ID */
    getPlayer: function (nickname) {
      return request("/players", { nickname: nickname });
    },

    /** Пожизненная статистика CS2 (K/D, ADR, HS%, Win Rate) */
    getLifetimeStats: function (playerId) {
      return request("/players/" + encodeURIComponent(playerId) + "/stats/cs2");
    },

    /** История матчей: там есть Elo после каждого матча */
    getHistory: function (playerId, limit, offset) {
      return request("/players/" + encodeURIComponent(playerId) + "/history", {
        game: "cs2", offset: offset || 0, limit: limit || 100,
      });
    },

    /** Статистика по матчам (K/D/A, ADR, HS%, карта) */
    getMatchStatsList: function (playerId, limit, offset) {
      return request("/players/" + encodeURIComponent(playerId) + "/games/cs2/stats", {
        offset: offset || 0, limit: limit || 100,
      });
    },

    /** Детальная статистика конкретного матча */
    getMatchStats: function (matchId) {
      return request("/matches/" + encodeURIComponent(matchId) + "/stats");
    },
  };

  /* ------------------------------- нормализация ----------------------------- */

  /** Достаёт значение по нескольким возможным ключам (FACEIT любит менять регистр) */
  function pick(obj, keys, fallback) {
    if (!obj) return fallback;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];
      // регистронезависимый поиск
      var found = Object.keys(obj).filter(function (x) { return x.toLowerCase() === k.toLowerCase(); })[0];
      if (found && obj[found] !== undefined && obj[found] !== null && obj[found] !== "") return obj[found];
    }
    return fallback;
  }

  function num(v, fallback) {
    var n = parseFloat(String(v === undefined || v === null ? "" : v).replace("%", "").replace(",", "."));
    return isNaN(n) ? (fallback === undefined ? 0 : fallback) : n;
  }

  /** Запись истории FACEIT → наш матч */
  function normalizeHistoryItem(item, playerId) {
    var startedAt = item.started_at || item.finished_at || new Date().toISOString();
    var score = pick(item, ["results"], {}) || {};
    var scoreObj = score.score || {};
    var winner = score.winner;

    // ищем свою команду, чтобы понять победа/поражение
    var myFaction = null;
    var teams = item.teams || {};
    ["faction1", "faction2"].forEach(function (f) {
      var players = (teams[f] && teams[f].players) || [];
      if (players.some(function (p) { return p.player_id === playerId; })) myFaction = f;
    });

    var result = null;
    if (myFaction && winner) result = winner === myFaction ? "win" : "loss";
    else if (winner) {
      // без состава: FACEIT кладёт faction1 как нашу сторону в /history
      result = winner === "faction1" ? "win" : "loss";
    }

    var s1 = num(scoreObj.faction1, 0);
    var s2 = num(scoreObj.faction2, 0);

    return {
      matchId: item.match_id || item.matchId,
      date: startedAt,
      faceitUrl: item.faceit_url ? item.faceit_url.replace("{lang}", "ru") : "",
      result: result,
      score: (s1 || s2) ? (myFaction === "faction2" ? s2 + ":" + s1 : s1 + ":" + s2) : "",
      elo: item.elo !== undefined ? num(item.elo) : null,
      competition: item.competition_name || "",
    };
  }

  /** Запись /games/cs2/stats → наш матч (без Elo — его доклеим из history) */
  function normalizeStatsItem(item) {
    var st = item.stats || {};
    var map = st.Map || item.map || st.map || "unknown";
    var kills = num(pick(st, ["Kills"], 0));
    var deaths = num(pick(st, ["Deaths"], 0));
    var assists = num(pick(st, ["Assists"], 0));
    var res = String(pick(st, ["Result"], "")).toLowerCase();

    return {
      matchId: item.matchId || item.match_id,
      date: item.startedAt || item.started_at || item.finishedAt || new Date().toISOString(),
      map: String(map),
      mapName: CS2.prettifyMap(map),
      result: res === "1" || res === "win" ? "win" : res === "0" || res === "loss" ? "loss" : null,
      score: "",
      rounds: num(pick(st, ["Rounds"], 0)),
      kills: kills,
      deaths: deaths,
      assists: assists,
      kd: num(pick(st, ["K/D Ratio"], deaths ? kills / deaths : kills), 0),
      kr: num(pick(st, ["K/R Ratio"], 0)),
      adr: num(pick(st, ["ADR"], 0)),
      hs: num(pick(st, ["Headshots %", "Headshots"], 0)),
      sniperKills: num(pick(st, ["Sniper Kills"], 0)),
      utilityDamage: num(pick(st, ["Utility Damage"], 0)),
      mvps: num(pick(st, ["MVPs"], 0)),
      tripleKills: num(pick(st, ["Triple Kills"], 0)),
      quadroKills: num(pick(st, ["Quadro Kills"], 0)),
      pentaKills: num(pick(st, ["Penta Kills"], 0)),
    };
  }

  /**
   * Слияние истории (Elo) и статистики (K/D/ADR) по matchId.
   * Elo-дельту считаем как разницу с предыдущим матчем в хронологии.
   */
  function mergeMatches(historyItems, statsItems, currentElo) {
    var byStats = {};
    statsItems.forEach(function (row) {
      if (row.matchId) byStats[row.matchId] = row;
    });

    var merged = historyItems.map(function (h) {
      var s = byStats[h.matchId] || {};
      var out = Object.assign({}, s, h);
      // поля из статистики приоритетнее для карты/цифр, из истории — для Elo
      out.map = s.map || h.map || "unknown";
      out.mapName = s.mapName || CS2.prettifyMap(out.map);
      out.result = h.result || s.result || "loss";
      return out;
    });

    // Если история пустая — собираем хотя бы из статистики
    if (!merged.length) merged = statsItems.slice();

    // Хронологический порядок (старые → новые) для расчёта дельт
    merged.sort(function (a, b) { return new Date(a.date) - new Date(b.date); });

    var lastKnown = null;
    merged.forEach(function (m) {
      if (m.elo !== null && m.elo !== undefined) {
        if (lastKnown !== null) m.eloDelta = m.elo - lastKnown;
        lastKnown = m.elo;
      }
    });

    // Если Elo в истории нет — восстанавливаем назад от текущего
    if (lastKnown === null && currentElo) {
      var elo = currentElo;
      for (var i = merged.length - 1; i >= 0; i--) {
        var m = merged[i];
        var delta = m.result === "win" ? (CONFIG.eloPerWin || 25) : -(CONFIG.eloPerWin ? CONFIG.eloPerWin - 2 : 23);
        m.elo = elo;
        m.eloDelta = delta;
        elo -= delta;
      }
    }

    // Нормализуем: eloDelta по умолчанию 0, eloAfter = elo, eloBefore = elo - delta
    merged.forEach(function (m) {
      if (m.eloDelta === undefined || m.eloDelta === null || isNaN(m.eloDelta)) {
        m.eloDelta = m.result === "win" ? (CONFIG.eloPerWin || 25) : -(CONFIG.eloPerWin ? CONFIG.eloPerWin - 2 : 23);
      }
      m.eloDelta = Math.round(m.eloDelta);
      m.eloAfter = m.elo !== undefined ? Math.round(m.elo) : null;
      m.eloBefore = m.eloAfter !== null ? m.eloAfter - m.eloDelta : null;
      if (!m.kd && m.deaths) m.kd = +(m.kills / m.deaths).toFixed(2);
    });

    return merged; // новые в конце — так удобнее для графика
  }

  /* ------------------------------- агрегаты -------------------------------- */

  /**
   * Считает все цифры дашборда из массива матчей.
   * Используется и для live-данных, и для мока (единый источник правды).
   */
  function computeAggregates(matches, opts) {
    opts = opts || {};
    var arr = matches.slice().sort(function (a, b) { return new Date(a.date) - new Date(b.date); });
    var wins = arr.filter(function (m) { return m.result === "win"; });
    var losses = arr.filter(function (m) { return m.result === "loss"; });

    var kills = arr.reduce(function (s, m) { return s + (m.kills || 0); }, 0);
    var deaths = arr.reduce(function (s, m) { return s + (m.deaths || 0); }, 0);
    var assists = arr.reduce(function (s, m) { return s + (m.assists || 0); }, 0);
    var rounds = arr.reduce(function (s, m) { return s + (m.rounds || 0); }, 0);
    var adrSum = arr.reduce(function (s, m) { return s + (m.adr || 0); }, 0);
    var hsSum = arr.reduce(function (s, m) { return s + (m.hs || 0); }, 0);

    // Статистика по картам
    var mapAgg = {};
    arr.forEach(function (m) {
      var key = m.mapName || CS2.prettifyMap(m.map);
      if (!key || key === "unknown") return;
      var row = mapAgg[key] || (mapAgg[key] = { mapName: key, map: m.map, games: 0, wins: 0, kd_k: 0, kd_d: 0, adr: 0 });
      row.games++;
      if (m.result === "win") row.wins++;
      row.kd_k += m.kills || 0;
      row.kd_d += m.deaths || 0;
      row.adr += m.adr || 0;
    });

    var mapStats = Object.keys(mapAgg).map(function (k) {
      var r = mapAgg[k];
      return {
        mapName: r.mapName,
        map: r.map,
        games: r.games,
        wins: r.wins,
        winrate: Math.round((r.wins / r.games) * 100),
        kd: +(r.kd_k / Math.max(1, r.kd_d)).toFixed(2),
        adr: Math.round(r.adr / r.games),
      };
    }).sort(function (a, b) { return b.games - a.games; });

    // Стрик: считаем с конца
    var streak = { type: "none", length: 0 };
    if (arr.length) {
      var last = arr[arr.length - 1].result;
      for (var i = arr.length - 1; i >= 0; i--) {
        if (arr[i].result === last) streak.length++;
        else break;
      }
      streak.type = last;
    }

    var eligible = mapStats.filter(function (m) { return m.games >= Math.min(5, arr.length); });
    var bestMap = (eligible.length ? eligible : mapStats).slice().sort(function (a, b) { return b.winrate - a.winrate || b.games - a.games; })[0] || null;
    var worstMap = (eligible.length ? eligible : mapStats).slice().sort(function (a, b) { return a.winrate - b.winrate || b.games - a.games; })[0] || null;

    var lastElo = null;
    for (var j = arr.length - 1; j >= 0; j--) {
      if (arr[j].eloAfter) { lastElo = arr[j].eloAfter; break; }
    }

    return {
      nickname: opts.nickname || (CONFIG.nickname || "player"),
      currentElo: opts.currentElo || lastElo || 0,
      seasonStartElo: opts.seasonStartElo || (arr.length && arr[0].eloBefore) || CONFIG.seasonStartElo || 751,
      targetElo: CONFIG.targetElo || 2001,
      level: opts.level || CS2.levelForElo(opts.currentElo || lastElo || 0).level,
      matches: arr.length,
      wins: wins.length,
      losses: losses.length,
      winrate: arr.length ? Math.round((wins.length / arr.length) * 100) : 0,
      kd: +(kills / Math.max(1, deaths)).toFixed(2),
      kr: rounds ? +((kills + assists) / rounds).toFixed(2) : 0,
      adr: arr.length ? +(adrSum / arr.length).toFixed(1) : 0,
      hs: arr.length ? Math.round(hsSum / arr.length) : 0,
      avgKills: arr.length ? +(kills / arr.length).toFixed(1) : 0,
      avgDeaths: arr.length ? +(deaths / arr.length).toFixed(1) : 0,
      avgAssists: arr.length ? +(assists / arr.length).toFixed(1) : 0,
      totalKills: kills,
      totalDeaths: deaths,
      streak: streak,
      bestMap: bestMap,
      worstMap: worstMap,
      favoriteMap: mapStats[0] || null,
      mapStats: mapStats,
    };
  }

  /* -------------------------------- загрузка -------------------------------- */

  var state = { mode: "mock", note: "", loading: false };

  /**
   * Загружает всё, что нужно дашборду.
   * Никогда не «падает» наружу: при ошибке возвращает мок + текст причины,
   * чтобы интерфейс остался живым.
   */
  function loadAll() {
    var mode = apiMode();
    state.mode = mode;
    state.loading = true;

    if (mode === "mock") {
      state.loading = false;
      var mock = JSON.parse(JSON.stringify(CS2.MOCK));
      // пересчитываем агрегаты на случай, если в config поменяли targetElo
      mock.aggregates = CS2.computeAggregates(mock.matches, {
        nickname: CONFIG.nickname,
        currentElo: mock.aggregates.currentElo,
        seasonStartElo: mock.aggregates.seasonStartElo,
        level: mock.aggregates.level,
      });
      state.note = "Мок-данные: ключ FACEIT не задан";
      return Promise.resolve({ aggregates: mock.aggregates, matches: mock.matches, source: "mock", note: state.note });
    }

    var limit = CONFIG.historyLimit || 100;

    return Api.getPlayer(CONFIG.nickname).then(function (player) {
      var playerId = player.player_id;
      var game = (player.games && player.games.cs2) || {};
      var currentElo = num(game.faceit_elo, 0);
      var level = num(game.skill_level, CS2.levelForElo(currentElo).level);

      // Запросы независимы — тянем параллельно, но не роняем всё из-за одного
      return Promise.all([
        Api.getHistory(playerId, limit).catch(function () { return { items: [] }; }),
        Api.getMatchStatsList(playerId, limit).catch(function () { return { items: [] }; }),
        Api.getLifetimeStats(playerId).catch(function () { return null; }),
      ]).then(function (res) {
        var historyItems = (res[0].items || []).map(function (it) {
          return normalizeHistoryItem(it, playerId);
        });
        var statsItems = (res[1].items || []).map(normalizeStatsItem);
        var matches = mergeMatches(historyItems, statsItems, currentElo);

        var aggregates = computeAggregates(matches, {
          nickname: player.nickname,
          currentElo: currentElo,
          level: level,
          seasonStartElo: CONFIG.seasonStartElo,
        });

        // Пожизненные цифры точнее, чем средние по последним 100 матчам
        var lifetime = res[2] && res[2].lifetime;
        if (lifetime) {
          aggregates.kd = num(pick(lifetime, ["K/D Ratio"], aggregates.kd), aggregates.kd);
          aggregates.adr = num(pick(lifetime, ["ADR"], aggregates.adr), aggregates.adr);
          aggregates.hs = Math.round(num(pick(lifetime, ["Total Headshots %"], aggregates.hs), aggregates.hs));
          aggregates.winrate = Math.round(num(pick(lifetime, ["Win Rate %"], aggregates.winrate), aggregates.winrate));
          aggregates.matches = num(pick(lifetime, ["Matches"], aggregates.matches), aggregates.matches);
          aggregates.wins = num(pick(lifetime, ["Wins"], aggregates.wins), aggregates.wins);
          aggregates.losses = Math.max(0, aggregates.matches - aggregates.wins);
        }

        aggregates.playerId = playerId;
        aggregates.avatar = player.avatar || "";
        aggregates.country = player.country || "";
        aggregates.faceitUrl = player.faceit_url ? player.faceit_url.replace("{lang}", "ru") : "";

        state.loading = false;
        state.note = mode === "proxy" ? "Данные из FACEIT через локальный прокси" : "Данные из FACEIT API (ключ в браузере)";
        return { aggregates: aggregates, matches: matches, source: "live", note: state.note, player: player };
      });
    }).catch(function (err) {
      state.loading = false;
      console.warn("[faceit] живой API недоступен:", err);
      var mock = JSON.parse(JSON.stringify(CS2.MOCK));
      mock.aggregates = CS2.computeAggregates(mock.matches, {
        nickname: CONFIG.nickname,
        currentElo: mock.aggregates.currentElo,
        seasonStartElo: mock.aggregates.seasonStartElo,
        level: mock.aggregates.level,
      });
      state.note = "Мок-данные. Причина: " + err.message;
      return {
        aggregates: mock.aggregates,
        matches: mock.matches,
        source: "mock",
        note: state.note,
        error: err.message,
      };
    });
  }

  CS2.Faceit = {
    BASE: BASE,
    Api: Api,
    loadAll: loadAll,
    computeAggregates: computeAggregates,
    normalizeStatsItem: normalizeStatsItem,
    normalizeHistoryItem: normalizeHistoryItem,
    mode: function () { return apiMode(); },
    state: state,
  };

  // Короткий доступ для других модулей (coach.js, app.js)
  CS2.computeAggregates = computeAggregates;
})(window.CS2);
