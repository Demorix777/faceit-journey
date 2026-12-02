/* =========================================================================
   НАСТРОЙКИ + АВТОРИЗАЦИЯ (админ-режим)
   =========================================================================
   ВАЖНО, ЧЕСТНО:
   Сайт статический, поэтому «пароль» — это ШИРМА, а не защита. Он прячет
   кнопки от случайных гостей, но любой, кто откроет исходники, увидит его.
   Ключи (FACEIT / LLM) хранятся только в localStorage ЭТОГО браузера и
   никуда не отправляются, кроме самих сервисов. На GitHub они не попадают.

   Что даёт админ-режим:
     • кнопку «Добавить клип» и удаление клипов
     • панель настроек: ник, FACEIT API key, ключ LLM
     • экспорт clips.json для публикации хайлайтов всем посетителям
   ========================================================================= */

window.CS2 = window.CS2 || {};

(function (CS2) {
  "use strict";

  var KEY = "settings";
  var AUTH_KEY = "auth";
  var SESSION_DAYS = 14;

  /* ------------------------------- настройки ------------------------------ */

  // Снимок значений из config.js на момент загрузки страницы.
  // Нужен, чтобы «очистить поле» возвращало именно значение из конфига,
  // а не то, что уже успело примениться.
  var BASE = null;

  function configDefaults() {
    if (!BASE) {
      BASE = {
        nickname: CS2.CONFIG.nickname || "",
        apiKey: CS2.CONFIG.apiKey || "",
        proxyUrl: CS2.CONFIG.proxyUrl || "",
        targetElo: CS2.CONFIG.targetElo || 2001,
        llmKey: CS2.CONFIG.llmKey || "",
        llmProvider: CS2.CONFIG.llmProvider || "openai",
        llmModel: CS2.CONFIG.llmModel || "",
      };
    }
    return Object.assign({}, BASE);
  }

  var Settings = {
    /** Значения по умолчанию — из config.js */
    defaults: configDefaults,

    /** Текущие настройки: localStorage поверх config.js */
    get: function () {
      var saved = CS2.Store.get(KEY, {});
      var base = Settings.defaults();
      Object.keys(saved).forEach(function (k) {
        if (saved[k] !== undefined && saved[k] !== null && saved[k] !== "") base[k] = saved[k];
      });
      return base;
    },

    /** Сохранить часть настроек (пустая строка = сбросить к config.js) */
    set: function (patch) {
      var saved = CS2.Store.get(KEY, {});
      Object.keys(patch).forEach(function (k) {
        var v = patch[k];
        if (v === "" || v === null || v === undefined) delete saved[k];
        else saved[k] = v;
      });
      CS2.Store.set(KEY, saved);
      Settings.apply();
    },

    /** Переносит настройки в CONFIG — дальше весь код читает только CONFIG */
    apply: function () {
      var s = Settings.get();
      CS2.CONFIG.nickname = s.nickname || CS2.CONFIG.nickname;
      CS2.CONFIG.apiKey = s.apiKey || "";
      CS2.CONFIG.proxyUrl = s.proxyUrl || "";
      CS2.CONFIG.targetElo = Number(s.targetElo) || 2001;
      CS2.CONFIG.llmKey = s.llmKey || "";
      CS2.CONFIG.llmProvider = s.llmProvider || "openai";
      CS2.CONFIG.llmModel = s.llmModel || "";
    },

    hasKey: function () {
      var s = Settings.get();
      return !!(s.apiKey || s.proxyUrl);
    },

    hasLLM: function () {
      return !!Settings.get().llmKey;
    },
  };

  /* ----------------------------- авторизация ------------------------------ */

  var authListeners = [];

  function password() {
    return CS2.CONFIG.adminPassword || "Demor131313";
  }

  function readAuth() {
    try {
      var raw = localStorage.getItem("cs2road." + AUTH_KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      if (!obj.exp || obj.exp < Date.now()) return null;
      return obj;
    } catch (e) { return null; }
  }

  var Auth = {
    isAdmin: function () { return !!readAuth(); },

    login: function (pass) {
      if (String(pass) !== password()) return false;
      var exp = Date.now() + SESSION_DAYS * 864e5;
      try { localStorage.setItem("cs2road." + AUTH_KEY, JSON.stringify({ exp: exp, at: Date.now() })); }
      catch (e) { return false; }
      emit();
      return true;
    },

    logout: function () {
      try { localStorage.removeItem("cs2road." + AUTH_KEY); } catch (e) {}
      emit();
    },

    /** Подписка на смену режима (для перерисовки UI) */
    onChange: function (fn) {
      authListeners.push(fn);
      return function () {
        authListeners = authListeners.filter(function (f) { return f !== fn; });
      };
    },
  };

  function emit() {
    authListeners.forEach(function (fn) { try { fn(Auth.isAdmin()); } catch (e) { console.warn(e); } });
  }

  /* ------------------------- публикация хайлайтов ------------------------- */

  /** Скачивает файл из строки (для экспорта clips.json) */
  function download(filename, text) {
    var blob = new Blob([text], { type: "application/json;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  CS2.Settings = Settings;
  CS2.Auth = Auth;
  CS2.download = download;

  // Сразу применяем сохранённые настройки к CONFIG — до первого запроса данных
  Settings.apply();
})(window.CS2);
