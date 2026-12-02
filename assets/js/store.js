/* =========================================================================
   STORE + UTILS
   - localStorage: чек-лист коуча, добавленные клипы (метаданные), настройки
   - IndexedDB: сами видеофайлы локальных клипов (в localStorage нельзя — 5 МБ)
   - утилиты: форматирование дат/чисел, уровни FACEIT, SVG-бейдж уровня, тосты
   ========================================================================= */

window.CS2 = window.CS2 || {};

(function (CS2) {
  "use strict";

  /* ------------------------------ localStorage ------------------------------ */

  var PREFIX = "cs2road.";

  var Store = {
    get: function (key, fallback) {
      try {
        var raw = localStorage.getItem(PREFIX + key);
        if (raw === null) return fallback;
        return JSON.parse(raw);
      } catch (e) {
        console.warn("[store] не смог прочитать", key, e);
        return fallback;
      }
    },
    set: function (key, value) {
      try {
        localStorage.setItem(PREFIX + key, JSON.stringify(value));
        return true;
      } catch (e) {
        console.warn("[store] не смог записать", key, e);
        return false;
      }
    },
    remove: function (key) {
      try { localStorage.removeItem(PREFIX + key); } catch (e) {}
    },
  };

  /* -------------------------------- IndexedDB ------------------------------- */
  /* Храним бинарники клипов. Ключ — id клипа, значение — { blob, type, name }.
     Всё локально: файл никуда не уходит. */

  var DB_NAME = "cs2road-media";
  var STORE_NAME = "clips";
  var dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      if (!("indexedDB" in window)) return reject(new Error("IndexedDB недоступен"));
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
    return dbPromise;
  }

  function withStore(mode, fn) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(STORE_NAME, mode);
        var store = tx.objectStore(STORE_NAME);
        var req = fn(store);
        tx.oncomplete = function () { resolve(req && req.result); };
        tx.onerror = function () { reject(tx.error); };
      });
    });
  }

  var Media = {
    put: function (id, blob, meta) {
      return withStore("readwrite", function (s) {
        return s.put({ blob: blob, type: blob.type, name: (meta && meta.name) || "clip.mp4" }, id);
      });
    },
    get: function (id) {
      return withStore("readonly", function (s) { return s.get(id); });
    },
    del: function (id) {
      return withStore("readwrite", function (s) { return s.delete(id); });
    },
  };

  /* --------------------------------- УТИЛИТЫ -------------------------------- */

  var MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];

  var util = {
    clamp: function (v, min, max) { return Math.min(max, Math.max(min, v)); },

    pct: function (value, total) {
      if (!total) return 0;
      return util.clamp((value / total) * 100, 0, 100);
    },

    /** «20 ноя» / «20 ноя 2025» (если год не текущий) */
    fmtDate: function (iso) {
      var d = new Date(iso);
      if (isNaN(d)) return "—";
      var s = d.getDate() + " " + MONTHS[d.getMonth()];
      if (d.getFullYear() !== new Date().getFullYear()) s += " " + d.getFullYear();
      return s;
    },

    /** «20 ноя · 21:14» */
    fmtDateTime: function (iso) {
      var d = new Date(iso);
      if (isNaN(d)) return "—";
      var hh = String(d.getHours()).padStart(2, "0");
      var mm = String(d.getMinutes()).padStart(2, "0");
      return util.fmtDate(iso) + " · " + hh + ":" + mm;
    },

    timeAgo: function (iso) {
      var diff = (Date.now() - new Date(iso).getTime()) / 1000;
      if (isNaN(diff)) return "—";
      if (diff < 3600) return Math.max(1, Math.round(diff / 60)) + " мин назад";
      if (diff < 86400) return Math.round(diff / 3600) + " ч назад";
      if (diff < 86400 * 7) return Math.round(diff / 86400) + " дн назад";
      return util.fmtDate(iso);
    },

    /** +26 / −24 — с настоящим минусом-тире для моноширинного шрифта */
    signed: function (n) { return (n > 0 ? "+" : n < 0 ? "−" : "") + Math.abs(n); },

    num: function (n, digits) {
      if (n === null || n === undefined || isNaN(n)) return "—";
      return Number(n).toFixed(digits === undefined ? 2 : digits);
    },

    escape: function (str) {
      return String(str === null || str === undefined ? "" : str)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    },

    uid: function (prefix) {
      return (prefix || "id") + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
    },

    /** Копирование в буфер с фоллбэком для http:// (navigator.clipboard требует https/localhost) */
    copy: function (text) {
      if (navigator.clipboard && window.isSecureContext) {
        return navigator.clipboard.writeText(text);
      }
      return new Promise(function (resolve, reject) {
        var ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand("copy"); resolve(); }
        catch (e) { reject(e); }
        finally { document.body.removeChild(ta); }
      });
    },

    debounce: function (fn, ms) {
      var t = null;
      return function () {
        var args = arguments, self = this;
        clearTimeout(t);
        t = setTimeout(function () { fn.apply(self, args); }, ms);
      };
    },

    /** Русские склонения: plural(21, "победа", "победы", "побед") → "победа" */
    plural: function (n, one, few, many) {
      var abs = Math.abs(Number(n) || 0) % 100;
      var last = abs % 10;
      if (abs > 10 && abs < 20) return many;
      if (last > 1 && last < 5) return few;
      if (last === 1) return one;
      return many;
    },

    toast: function (message, kind) {
      var host = document.getElementById("toasts");
      if (!host) return;
      var el = document.createElement("div");
      el.className = "toast" + (kind ? " toast--" + kind : "");
      el.innerHTML = '<i class="toast__dot"></i><span>' + util.escape(message) + "</span>";
      host.appendChild(el);
      setTimeout(function () {
        el.classList.add("is-out");
        setTimeout(function () { el.remove(); }, 260);
      }, 2600);
    },

    /** Простейший парсер ссылок YouTube / TikTok */
    parseVideoLink: function (url) {
      url = String(url || "").trim();
      if (!url) return null;

      // youtu.be/ID | youtube.com/watch?v=ID | youtube.com/shorts/ID | /embed/ID | /live/ID
      var m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([\w-]{6,})/i);
      if (m) {
        return {
          provider: "youtube",
          id: m[1],
          embed: "https://www.youtube-nocookie.com/embed/" + m[1] + "?autoplay=1&rel=0",
          thumb: "https://i.ytimg.com/vi/" + m[1] + "/hqdefault.jpg",
        };
      }

      m = url.match(/tiktok\.com\/.*\/video\/(\d+)/i) || url.match(/tiktok\.com\/embed\/v2\/(\d+)/i);
      if (m) {
        return {
          provider: "tiktok",
          id: m[1],
          embed: "https://www.tiktok.com/embed/v2/" + m[1],
          thumb: "",
        };
      }
      if (/tiktok\.com/i.test(url)) {
        // короткая ссылка vm.tiktok.com — превью не построить, но ссылку откроем
        return { provider: "tiktok", id: "", embed: "", thumb: "", raw: url };
      }

      return { provider: "link", id: "", embed: "", thumb: "", raw: url };
    },

    /** Таймкод "24:15" / "1:05:00" → секунды */
    parseTimecode: function (str) {
      var parts = String(str || "").trim().split(":").map(Number);
      if (!parts.length || parts.some(isNaN)) return 0;
      return parts.reduce(function (acc, p) { return acc * 60 + p; }, 0);
    },

    fmtDuration: function (sec) {
      sec = Math.round(sec || 0);
      var m = Math.floor(sec / 60), s = sec % 60;
      return m + ":" + String(s).padStart(2, "0");
    },
  };

  /* ------------------------------ УРОВНИ FACEIT ------------------------------
     Официальные границы Elo. Используются для бейджа, прогресс-баров и графика. */

  var LEVELS = [
    { level: 1, min: 100, max: 500 },
    { level: 2, min: 501, max: 750 },
    { level: 3, min: 751, max: 900 },
    { level: 4, min: 901, max: 1050 },
    { level: 5, min: 1051, max: 1200 },
    { level: 6, min: 1201, max: 1350 },
    { level: 7, min: 1351, max: 1530 },
    { level: 8, min: 1531, max: 1750 },
    { level: 9, min: 1751, max: 2000 },
    { level: 10, min: 2001, max: 99999 },
  ];

  function levelForElo(elo) {
    elo = Number(elo) || 0;
    for (var i = 0; i < LEVELS.length; i++) {
      if (elo <= LEVELS[i].max) return LEVELS[i];
    }
    return LEVELS[LEVELS.length - 1];
  }

  function levelBand(level) {
    return LEVELS[util.clamp(level, 1, 10) - 1];
  }

  /** Цветовая пара для бейджа: низкие — серебро, 7-8 — оранжевый, 9-10 — красный */
  function levelColors(level) {
    if (level >= 10) return ["#ff2a55", "#a3002a"];
    if (level === 9) return ["#ff5500", "#ff2a55"];
    if (level >= 7) return ["#ff8a3d", "#ff5500"];
    if (level === 6) return ["#e7e7ef", "#9a9aa8"];
    if (level === 5) return ["#cfcfda", "#8a8a99"];
    if (level === 4) return ["#b0b0be", "#6e6e7c"];
    return ["#8a8a99", "#4a4a58"];
  }

  /**
   * SVG-бейдж уровня FACEIT-стиля (щит + цифра).
   * uid нужен, чтобы градиенты в двух бейджах на странице не конфликтовали.
   */
  function levelBadge(level, uid) {
    level = util.clamp(Number(level) || 1, 1, 10);
    uid = uid || "b" + level;
    var c = levelColors(level);
    return [
      '<svg viewBox="0 0 92 100" width="100%" height="100%" role="img" aria-label="FACEIT уровень ' + level + '">',
      '<defs>',
      '<linearGradient id="lvl-' + uid + '" x1="0" y1="0" x2="0.4" y2="1">',
      '<stop offset="0" stop-color="' + c[0] + '"/><stop offset="1" stop-color="' + c[1] + '"/>',
      "</linearGradient>",
      '<linearGradient id="lvlsh-' + uid + '" x1="0" y1="0" x2="0" y2="1">',
      '<stop offset="0" stop-color="#ffffff" stop-opacity=".22"/>',
      '<stop offset=".55" stop-color="#ffffff" stop-opacity="0"/>',
      "</linearGradient>",
      "</defs>",
      // внешний щит
      '<path d="M46 1.5 89 19v42.5L46 98.5 3 61.5V19z" fill="#0b0b0e" stroke="' + c[0] + '" stroke-opacity=".45" stroke-width="2"/>',
      // внутренний щит с градиентом
      '<path d="M46 7 84 22.5V59L46 92 8 59V22.5z" fill="url(#lvl-' + uid + ')"/>',
      '<path d="M46 7 84 22.5V59L46 92 8 59V22.5z" fill="url(#lvlsh-' + uid + ')"/>',
      // блик-«стекло»
      '<path d="M46 7 84 22.5V34L46 19 8 34V22.5z" fill="#ffffff" fill-opacity=".10"/>',
      // цифра
      '<text x="46" y="60" text-anchor="middle" font-family="JetBrains Mono, monospace"',
      ' font-size="' + (level === 10 ? 34 : 38) + '" font-weight="700" fill="#0a0a0c" fill-opacity=".82">' + level + "</text>",
      "</svg>",
    ].join("");
  }

  /** Аббревиатура карты для квадратной иконки */
  function mapGlyph(mapName) {
    var m = {
      Mirage: "MIR", Ancient: "ANC", Dust2: "D2", Inferno: "INF",
      Nuke: "NUK", Anubis: "ANB", Vertigo: "VRT", Train: "TRN",
      Overpass: "OVP", Cache: "CCH",
    };
    return m[mapName] || String(mapName || "?").slice(0, 3).toUpperCase();
  }

  /** de_mirage → Mirage, если API не отдал человекочитаемое имя */
  function prettifyMap(map) {
    return String(map || "")
      .replace(/^de_/, "")
      .replace(/^\w/, function (c) { return c.toUpperCase(); });
  }

  CS2.Store = Store;
  CS2.Media = Media;
  CS2.util = util;
  CS2.LEVELS = LEVELS;
  CS2.levelForElo = levelForElo;
  CS2.levelBand = levelBand;
  CS2.levelColors = levelColors;
  CS2.levelBadge = levelBadge;
  CS2.mapGlyph = mapGlyph;
  CS2.prettifyMap = prettifyMap;
})(window.CS2);
