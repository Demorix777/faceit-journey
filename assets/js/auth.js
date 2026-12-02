/* =========================================================================
   АДМИН-ИНТЕРФЕЙС
   =========================================================================
   Секретный вход:
     • 3 быстрых клика по бейджу уровня в шапке профиля
     • или Ctrl + Shift + A
   Пароль берётся из CONFIG.adminPassword (assets/js/config.js).

   Это ШИРМА, а не безопасность: статический сайт не может проверять пароль
   на сервере. Задача — спрятать кнопки от случайных гостей.
   ========================================================================= */

window.CS2 = window.CS2 || {};

(function (CS2) {
  "use strict";

  var util = CS2.util;
  var Settings = CS2.Settings;
  var Auth = CS2.Auth;

  var dom = {};
  var clickCount = 0;
  var clickTimer = null;

  function $(id) { return document.getElementById(id); }

  /* ---------------------------- видимость --------------------------------- */

  function applyAdminUI() {
    var admin = Auth.isAdmin();
    document.body.classList.toggle("is-admin", admin);

    ["btn-settings", "rail-admin", "btn-add-clip"].forEach(function (id) {
      var el = $(id);
      if (el) el.hidden = !admin;
    });

    // Дочерние модули подстраивают свои кнопки
    if (CS2.Highlights && CS2.Highlights.refreshAdmin) CS2.Highlights.refreshAdmin();
    if (CS2.Coach && CS2.Coach.refreshAIHint) CS2.Coach.refreshAIHint();
  }

  /* ------------------------------ модалки --------------------------------- */

  function openModal(el) {
    if (!el) return;
    el.hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeModal(el) {
    if (!el) return;
    el.hidden = true;
    if (!document.querySelector(".modal:not([hidden])")) document.body.style.overflow = "";
  }

  function openLogin() {
    if (Auth.isAdmin()) { openSettings(); return; }
    dom.loginError.hidden = true;
    dom.loginForm.reset();
    openModal($("login-modal"));
    setTimeout(function () {
      var input = dom.loginForm.querySelector("input[name=password]");
      if (input) input.focus();
    }, 60);
  }

  function openSettings() {
    if (!Auth.isAdmin()) { openLogin(); return; }
    var s = Settings.get();

    var f = dom.settingsForm;
    f.nickname.value = s.nickname || "";
    f.targetElo.value = s.targetElo || "";
    f.apiKey.value = s.apiKey || "";
    f.proxyUrl.value = s.proxyUrl || "";
    f.llmProvider.value = s.llmProvider || "openai";
    f.llmModel.value = s.llmModel || "";
    f.llmKey.value = s.llmKey || "";

    $("settings-error").hidden = true;
    openModal($("settings-modal"));
  }

  /* ------------------------------ обработчики ----------------------------- */

  function bindLogin() {
    dom.loginForm.addEventListener("submit", function (e) {
      e.preventDefault();
      var value = dom.loginForm.password.value;
      if (Auth.login(value)) {
        dom.loginError.hidden = true;
        closeModal($("login-modal"));
        applyAdminUI();
        util.toast("Админ-режим включён", "ok");
        CS2.App.reload();
      } else {
        dom.loginError.hidden = false;
        dom.loginError.textContent = "Неверный пароль";
        dom.loginForm.classList.remove("shake");
        void dom.loginForm.offsetWidth;
        dom.loginForm.classList.add("shake");
        dom.loginForm.password.select();
      }
    });
  }

  function bindSettings() {
    dom.settingsForm.addEventListener("submit", function (e) {
      e.preventDefault();
      var f = dom.settingsForm;
      var err = $("settings-error");

      var nickname = f.nickname.value.trim();
      var apiKey = f.apiKey.value.trim();
      var proxyUrl = f.proxyUrl.value.trim();

      if (!nickname) { err.hidden = false; err.textContent = "Ник не может быть пустым"; return; }
      if (apiKey && !/^[A-Za-z0-9-]{10,}$/.test(apiKey)) {
        err.hidden = false;
        err.textContent = "Ключ FACEIT выглядит подозрительно — скопируй его целиком из App Studio";
        return;
      }
      if (proxyUrl && !/^https?:\/\//.test(proxyUrl)) {
        err.hidden = false;
        err.textContent = "Прокси должен начинаться с http:// или https://";
        return;
      }

      Settings.set({
        nickname: nickname,
        targetElo: Number(f.targetElo.value) || 2001,
        apiKey: apiKey,
        proxyUrl: proxyUrl,
        llmProvider: f.llmProvider.value,
        llmModel: f.llmModel.value.trim(),
        llmKey: f.llmKey.value.trim(),
      });

      err.hidden = true;
      closeModal($("settings-modal"));
      util.toast("Настройки сохранены", "ok");
      CS2.Coach.refreshAIHint();
      CS2.App.reload();
    });

    // Экспорт хайлайтов для публикации
    $("btn-export-clips").addEventListener("click", function () {
      if (!CS2.Highlights || !CS2.Highlights.exportData) return;
      var json = CS2.Highlights.exportData();
      CS2.download("clips.json", json);
      util.toast("clips.json скачан — положи в data/ и закоммить", "ok");
    });

    // Полный сброс локальных данных
    $("btn-clear-local").addEventListener("click", function () {
      if (!confirm("Удалить локальные клипы, чек-лист и настройки? Действие необратимо.")) return;
      ["clips", "coach.checklist", "settings"].forEach(function (k) { CS2.Store.remove(k); });
      try { indexedDB.deleteDatabase("cs2road-media"); } catch (e) {}
      util.toast("Локальные данные очищены, перезагружаю…");
      setTimeout(function () { location.reload(); }, 700);
    });
  }

  function bindSecret() {
    // Три быстрых клика по бейджу уровня
    var badge = $("profile-badge");
    if (badge) {
      badge.style.cursor = "pointer";
      badge.addEventListener("click", function () {
        clickCount++;
        clearTimeout(clickTimer);
        clickTimer = setTimeout(function () { clickCount = 0; }, 1400);
        if (clickCount >= 3) {
          clickCount = 0;
          openLogin();
        }
      });
    }

    // Ctrl + Shift + A
    document.addEventListener("keydown", function (e) {
      if (e.ctrlKey && e.shiftKey && (e.key === "A" || e.key === "a" || e.code === "KeyA")) {
        e.preventDefault();
        openLogin();
      }
    });

    // Кнопка настроек в шапке
    var gear = $("btn-settings");
    if (gear) gear.addEventListener("click", openSettings);

    // Выход
    var logout = $("btn-logout");
    if (logout) {
      logout.addEventListener("click", function () {
        Auth.logout();
        applyAdminUI();
        util.toast("Вы вышли из админки");
      });
    }

    // Закрытие модалок
    document.querySelectorAll("#login-modal [data-close], #settings-modal [data-close]").forEach(function (b) {
      b.addEventListener("click", function () {
        closeModal(b.closest(".modal"));
      });
    });

    document.addEventListener("keydown", function (e) {
      if (e.key !== "Escape") return;
      closeModal($("login-modal"));
      closeModal($("settings-modal"));
    });
  }

  function init() {
    dom.loginForm = $("login-form");
    dom.loginError = $("login-error");
    dom.settingsForm = $("settings-form");
    if (!dom.loginForm || !dom.settingsForm) return;

    bindLogin();
    bindSettings();
    bindSecret();
    applyAdminUI();

    Auth.onChange(function () { applyAdminUI(); });
  }

  CS2.AdminUI = { init: init, applyAdminUI: applyAdminUI, openLogin: openLogin, openSettings: openSettings };
})(window.CS2);
