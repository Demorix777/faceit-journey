/* =========================================================================
   ХАЙЛАЙТЫ — медиа-архив
   =========================================================================
   - Метаданные клипов: localStorage ("clips")
   - Локальные .mp4: IndexedDB (файл не покидает машину)
   - YouTube / TikTok: embed по ссылке
   - «Демка + таймкод»: ссылка на матч FACEIT и копирование таймкода
   ========================================================================= */

window.CS2 = window.CS2 || {};

(function (CS2) {
  "use strict";

  var util = CS2.util;
  var Store = CS2.Store;
  var Media = CS2.Media;

  var CLIPS_KEY = "clips";

  /* Стартовые клипы: короткие сгенерированные ролики, чтобы галерея
     сразу выглядела живой. Удаляются обычной кнопкой. */
  var SEED = [
    {
      id: "seed-clutch",
      title: "1v3 clutch на Mirage",
      type: "local",
      url: "assets/media/sample-clutch.mp4",
      tags: ["Clutch", "Mirage", "4LVL"],
      description: "Три раунда подряд на B — с двумя флешками и без поддержки.",
      createdAt: "2026-11-18T21:40:00Z",
      sample: true,
    },
    {
      id: "seed-ace",
      title: "ACE на Ancient",
      type: "local",
      url: "assets/media/sample-ace.mp4",
      tags: ["Ace", "Ancient", "5LVL"],
      description: "Пятифраг на выходе через mid — вход без потерь.",
      createdAt: "2026-11-12T19:12:00Z",
      sample: true,
    },
    {
      id: "seed-awp",
      title: "AWP flick на Dust2",
      type: "local",
      url: "assets/media/sample-awp.mp4",
      tags: ["AWP", "Dust2", "Flick"],
      description: "Разворот на длинный угол после инфо от тиммейта.",
      createdAt: "2026-11-05T22:03:00Z",
      sample: true,
    },
  ];

  var state = {
    clips: [],        // то, что видно сейчас (публичный фид + локальные)
    publicClips: [],  // из data/clips.json (лежит в репозитории, видят все)
    filter: "all",
    type: "youtube",
    mediaUrls: [],
  };

  function $(id) { return document.getElementById(id); }

  /* ------------------------------ источники ------------------------------- */

  /** Клипы, добавленные в этом браузере (localStorage) */
  function localClips() {
    var saved = Store.get(CLIPS_KEY, null);
    return Array.isArray(saved) ? saved : [];
  }

  function hiddenIds() {
    var arr = Store.get("clips.hidden", []);
    return Array.isArray(arr) ? arr : [];
  }

  /** Публичный фид из репозитория — его видят все посетители */
  function loadPublicClips() {
    return fetch("data/clips.json", { cache: "no-store" })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (json) {
        if (!json) return;
        var list = Array.isArray(json) ? json : (json.clips || []);
        state.publicClips = list.map(normalizeClip).filter(Boolean);
        rebuild();
        render();
      })
      .catch(function () {
        // file:// или нет файла — работаем на локальных клипах
      });
  }

  function normalizeClip(c) {
    if (!c || !c.title) return null;
    var out = Object.assign({}, c);
    out.id = out.id || util.uid("clip");
    out.createdAt = out.createdAt || new Date().toISOString();
    out.tags = Array.isArray(out.tags) ? out.tags : [];
    out.type = out.type || "link";
    if ((out.type === "youtube" || out.type === "tiktok") && !out.provider && out.url) {
      out.provider = util.parseVideoLink(out.url) || {};
    }
    return out;
  }

  /** Смешиваем публичные и локальные клипы, уважая скрытые */
  function rebuild() {
    var hidden = hiddenIds();
    var publicList = (state.publicClips || [])
      .filter(function (c) { return hidden.indexOf(c.id) < 0; })
      .map(function (c) { return Object.assign({}, c, { source: "public" }); });

    var publicIds = publicList.map(function (c) { return c.id; });
    var localList = localClips()
      .filter(function (c) { return publicIds.indexOf(c.id) < 0 && hidden.indexOf(c.id) < 0; })
      .map(function (c) { return Object.assign({}, c, { source: "local" }); });

    var all = publicList.concat(localList);

    // Первый запуск без файла фида — показываем встроенный набор
    if (!all.length && !state.publicClips.length) {
      all = SEED.map(function (c) { return Object.assign({}, c, { source: "seed" }); });
    }

    state.clips = all.sort(function (a, b) { return new Date(b.createdAt) - new Date(a.createdAt); });
  }

  /* ------------------------------- рендер -------------------------------- */

  function allTags() {
    var counts = {};
    state.clips.forEach(function (c) {
      (c.tags || []).forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
    });
    return Object.keys(counts).sort(function (a, b) { return counts[b] - counts[a]; }).slice(0, 9);
  }

  function renderFilters() {
    var host = $("tag-filters");
    var tags = allTags();
    host.innerHTML = '<button class="tagbtn' + (state.filter === "all" ? " is-active" : "") +
      '" data-tag="all">Все (' + state.clips.length + ")</button>" +
      tags.map(function (t) {
        return '<button class="tagbtn' + (state.filter === t ? " is-active" : "") +
          '" data-tag="' + util.escape(t) + '">#' + util.escape(t) + "</button>";
      }).join("");
  }

  function thumbHTML(clip) {
    if (clip.type === "youtube" && clip.provider && clip.provider.thumb) {
      return '<img src="' + util.escape(clip.provider.thumb) + '" alt="" loading="lazy" ' +
        'onerror="this.style.display=\'none\';this.parentNode.querySelector(\'.hl__placeholder\').style.display=\'grid\'" />' +
        '<div class="hl__placeholder" style="display:none">YOUTUBE</div>';
    }
    if (clip.type === "local") {
      if (clip.url) {
        return '<video src="' + util.escape(clip.url) + '#t=1" muted preload="metadata" playsinline></video>';
      }
      if (clip.mediaKey) {
        // подставим blob-URL после рендера (асинхронно, из IndexedDB)
        return '<video data-media-key="' + util.escape(clip.mediaKey) + '" muted preload="metadata" playsinline></video>';
      }
    }
    if (clip.type === "tiktok") return '<div class="hl__placeholder">TIKTOK</div>';
    if (clip.type === "demo") return '<div class="hl__placeholder">DEMO · ' + util.escape(clip.timecode || "") + "</div>";
    return '<div class="hl__placeholder">VIDEO</div>';
  }

  function badgeHTML(clip) {
    var first = (clip.tags && clip.tags[0]) || "";
    return '<span class="hl__badge hl__badge--accent">' + util.escape(first || clip.type) + "</span>" +
      (clip.sample ? '<span class="hl__badge">демо</span>' : "");
  }

  function cardHTML(clip) {
    var admin = CS2.Auth && CS2.Auth.isAdmin();
    var del = admin
      ? '<button class="hl__del" data-del="' + util.escape(clip.id) + '" title="Удалить" aria-label="Удалить клип">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>' +
        "</button>"
      : "";

    return '<article class="hl" data-id="' + util.escape(clip.id) + '" tabindex="0" role="button" aria-label="' +
      util.escape(clip.title) + '">' +
      del +
      '<div class="hl__thumb">' +
        thumbHTML(clip) +
        '<div class="hl__badges">' + badgeHTML(clip) + "</div>" +
        '<div class="hl__play"><i><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></i></div>' +
        (clip.duration ? '<span class="hl__duration">' + util.fmtDuration(clip.duration) + "</span>" : "") +
      "</div>" +
      '<div class="hl__body">' +
        '<h3 class="hl__title">' + util.escape(clip.title) + "</h3>" +
        (clip.description ? '<p class="hl__desc">' + util.escape(clip.description) + "</p>" : "") +
        '<div class="hl__foot">' +
          (clip.tags || []).slice(0, 4).map(function (t) {
            return '<span class="hl__tag">#' + util.escape(t) + "</span>";
          }).join("") +
          '<span class="hl__date">' + util.fmtDate(clip.createdAt) + "</span>" +
        "</div>" +
      "</div>" +
    "</article>";
  }

  function render() {
    renderFilters();
    var host = $("highlight-grid");
    var list = state.clips.filter(function (c) {
      return state.filter === "all" || (c.tags || []).indexOf(state.filter) >= 0;
    });

    host.innerHTML = list.map(cardHTML).join("") +
      (CS2.Auth && CS2.Auth.isAdmin()
        ? '<div class="add-tile" id="add-tile" role="button" tabindex="0">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M12 5v14M5 12h14"/></svg>' +
            "<span>Добавить хайлайт</span></div>"
        : "");

    hydrateMedia(host);
  }

  /** Достаём локальные видео из IndexedDB и подставляем blob-URL */
  function hydrateMedia(host) {
    state.mediaUrls.forEach(function (u) { try { URL.revokeObjectURL(u); } catch (e) {} });
    state.mediaUrls = [];

    host.querySelectorAll("video[data-media-key]").forEach(function (v) {
      var key = v.getAttribute("data-media-key");
      Media.get(key).then(function (rec) {
        if (!rec || !rec.blob) { placeholderFor(v, "ФАЙЛ ПОТЕРЯН"); return; }
        var url = URL.createObjectURL(rec.blob);
        state.mediaUrls.push(url);
        v.src = url + "#t=1";
      }).catch(function () { placeholderFor(v, "ФАЙЛ ПОТЕРЯН"); });
    });

    // Если браузер не умеет декодировать файл (нет H.264/HEVC) — не оставляем
    // чёрный прямоугольник, а показываем заметку вместо постера.
    host.querySelectorAll(".hl__thumb video").forEach(function (v) {
      v.addEventListener("error", function () { placeholderFor(v, "ЛОКАЛЬНЫЙ КЛИП"); });
      v.addEventListener("loadedmetadata", function () { clearTimeout(v.__guard); });
      v.__guard = setTimeout(function () {
        if (v.readyState === 0 && v.isConnected) placeholderFor(v, "ЛОКАЛЬНЫЙ КЛИП");
      }, 6000);
    });
  }

  /** Заменяет <video> на текстовую заглушку */
  function placeholderFor(video, label) {
    if (!video || !video.parentNode) return;
    var div = document.createElement("div");
    div.className = "hl__placeholder";
    div.textContent = label;
    video.parentNode.replaceChild(div, video);
  }

  /** Автоплей со звуком; если браузер запретил — стартуем без звука */
  function tryPlay(video) {
    var p = video.play();
    if (p && p.catch) {
      p.catch(function () {
        video.muted = true;
        video.play().catch(function () {
          /* совсем запрещено — остаются нативные контролы */
        });
        util.toast("Автоплей без звука: включи звук в плеере");
      });
    }
  }

  /* -------------------------------- viewer ------------------------------- */

  function openViewer(clip) {
    var modal = $("viewer-modal");
    var body = $("viewer-body");
    var title = $("viewer-title");
    var desc = $("viewer-desc");

    title.textContent = clip.title;
    desc.innerHTML = (clip.description ? util.escape(clip.description) + "<br>" : "") +
      '<span class="mono" style="color:#6b6b7b;font-size:11px">' +
      util.fmtDateTime(clip.createdAt) + " · " + (clip.tags || []).map(function (t) { return "#" + t; }).join(" ") +
      "</span>";

    body.innerHTML = "";

    if (clip.type === "youtube" && clip.provider && clip.provider.embed) {
      body.innerHTML = '<iframe src="' + util.escape(clip.provider.embed) +
        '" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>';
    } else if (clip.type === "tiktok" && clip.provider && clip.provider.embed) {
      body.innerHTML = '<iframe src="' + util.escape(clip.provider.embed) +
        '" allow="encrypted-media; fullscreen" allowfullscreen></iframe>';
    } else if (clip.type === "local") {
      // Клип из публичного фида без файла в репозитории
      if (!clip.url && !clip.mediaKey) {
        body.innerHTML = '<div class="viewer__empty">Файл этого клипа не опубликован<br>' +
          '<span style="color:#6b6b7b;font-size:11px">Положи .mp4 в assets/media и укажи путь в data/clips.json</span></div>';
        modal.hidden = false;
        document.body.style.overflow = "hidden";
        return;
      }

      var video = document.createElement("video");
      video.controls = true;
      video.autoplay = true;
      video.playsInline = true;
      video.preload = "auto";
      if (clip.url) video.src = clip.url;
      body.appendChild(video);

      // Если браузер не может проиграть файл (кодек/сеть) — объясняем это,
      // а не оставляем бесконечный спиннер.
      var guard = setTimeout(function () {
        if (video.readyState === 0 && video.isConnected) {
          body.innerHTML = '<div class="viewer__empty">Браузер не смог загрузить видео<br>' +
            '<span style="color:#6b6b7b;font-size:11px">Обычно это кодек H.264/HEVC, который не поддерживается сборкой браузера</span><br><br>' +
            (clip.url ? '<a class="btn btn--sm btn--ghost" href="' + util.escape(clip.url) + '" target="_blank" rel="noopener">Открыть файл отдельно</a>' : "") +
            "</div>";
        }
      }, 6000);
      video.addEventListener("loadedmetadata", function () { clearTimeout(guard); });

      if (!clip.url && clip.mediaKey) {
        Media.get(clip.mediaKey).then(function (rec) {
          if (!rec) {
            clearTimeout(guard);
            body.innerHTML = '<div class="viewer__empty">Файл не найден в локальном хранилище<br>(браузер мог очистить IndexedDB)</div>';
            return;
          }
          var url = URL.createObjectURL(rec.blob);
          state.mediaUrls.push(url);
          video.src = url;
          tryPlay(video);
        });
      } else {
        tryPlay(video);
      }
    } else if (clip.type === "demo") {
      body.innerHTML = '<div class="viewer__empty">' +
        "Клип привязан к демке FACEIT<br><br>" +
        '<span class="mono" style="color:#ff8a6b">' + util.escape(clip.matchId || "match id не указан") + "</span><br>" +
        "Таймкод: <b class=\"mono\">" + util.escape(clip.timecode || "—") + "</b><br><br>" +
        '<a class="btn btn--primary btn--sm" href="' + util.escape(clip.matchUrl || ("https://www.faceit.com/ru/cs2/room/" + (clip.matchId || ""))) +
        '" target="_blank" rel="noopener">Открыть матч на FACEIT</a></div>';
    } else {
      body.innerHTML = '<div class="viewer__empty">Внешняя ссылка<br><br><a class="btn btn--sm btn--ghost" href="' +
        util.escape(clip.url) + '" target="_blank" rel="noopener">Открыть</a></div>';
    }

    modal.hidden = false;
    document.body.style.overflow = "hidden";
  }

  /* ------------------------------ добавление ----------------------------- */

  function setType(type) {
    state.type = type;
    $("clip-type").querySelectorAll("button").forEach(function (b) {
      b.classList.toggle("is-active", b.getAttribute("data-type") === type);
    });
    $("clip-url-field").hidden = type === "local";
    $("clip-file-field").hidden = type !== "local";
    $("clip-demo-fields").hidden = type !== "demo";

    var label = $("clip-url-field").querySelector(".field__label");
    var input = $("clip-url-field").querySelector("input");
    if (type === "youtube") { label.textContent = "Ссылка YouTube"; input.placeholder = "https://youtube.com/shorts/…"; }
    if (type === "tiktok") { label.textContent = "Ссылка TikTok"; input.placeholder = "https://tiktok.com/@you/video/…"; }
  }

  function openAdd() {
    $("clip-modal").hidden = false;
    document.body.style.overflow = "hidden";
    setType("youtube");
    setTimeout(function () { $("clip-form").querySelector("input[name=title]").focus(); }, 60);
  }

  function closeModals() {
    $("clip-modal").hidden = true;
    $("viewer-modal").hidden = true;
    document.body.style.overflow = "";
    var viewer = $("viewer-body");
    if (viewer) viewer.innerHTML = "";
  }

  function submitClip(e) {
    e.preventDefault();
    var form = e.target;
    var err = $("clip-error");
    var data = new FormData(form);
    var title = String(data.get("title") || "").trim();
    var tags = String(data.get("tags") || "").split(",")
      .map(function (t) { return t.trim().replace(/^#/, ""); })
      .filter(Boolean).slice(0, 6);

    if (!title) { err.hidden = false; err.textContent = "Название обязательно"; return; }

    var clip = {
      id: util.uid("clip"),
      title: title,
      description: String(data.get("description") || "").trim(),
      tags: tags.length ? tags : ["Highlight"],
      createdAt: new Date().toISOString(),
      type: state.type,
    };

    function finish() {
      var arr = localClips();
      arr.unshift(clip);
      Store.set(CLIPS_KEY, arr);
      rebuild();
      render();
      form.reset();
      closeModals();
      util.toast("Клип добавлен — виден тебе. Для всех: экспорт clips.json в настройках", "ok");
    }

    if (state.type === "local") {
      var file = data.get("video");
      if (!file || !file.size) { err.hidden = false; err.textContent = "Выбери видео файл"; return; }
      if (file.size > 120 * 1024 * 1024) { err.hidden = false; err.textContent = "Файл больше 120 МБ — сожми или залей на YouTube"; return; }

      clip.mediaKey = clip.id;
      err.hidden = true;
      Media.put(clip.id, file, { name: file.name }).then(function () {
        clip.fileName = file.name;
        // длительность попробуем достать из метаданных
        var probe = document.createElement("video");
        probe.preload = "metadata";
        var url = URL.createObjectURL(file);
        probe.onloadedmetadata = function () {
          clip.duration = probe.duration || 0;
          URL.revokeObjectURL(url);
          finish();
        };
        probe.onerror = function () { URL.revokeObjectURL(url); finish(); };
        probe.src = url;
      }).catch(function (e2) {
        err.hidden = false;
        err.textContent = "Не смог сохранить файл в IndexedDB: " + e2.message;
      });
      return;
    }

    if (state.type === "youtube" || state.type === "tiktok") {
      var url = String(data.get("url") || "").trim();
      if (!url) { err.hidden = false; err.textContent = "Нужна ссылка"; return; }
      var parsed = util.parseVideoLink(url);
      if (!parsed || !parsed.provider) { err.hidden = false; err.textContent = "Не похоже на ссылку YouTube/TikTok"; return; }
      // если тип выбран вручную, но ссылка от другого сервиса — подчиняемся ссылке
      if (parsed.provider === "youtube" && state.type === "tiktok" && !/tiktok/i.test(url)) {
        clip.type = "youtube";
      }
      clip.provider = parsed;
      clip.url = url;
      clip.thumb = parsed.thumb || "";
      err.hidden = true;
      finish();
      return;
    }

    if (state.type === "demo") {
      var matchId = String(data.get("matchId") || "").trim();
      var timecode = String(data.get("timecode") || "").trim();
      if (!matchId) { err.hidden = false; err.textContent = "Укажи Match ID из FACEIT"; return; }
      clip.matchId = matchId;
      clip.timecode = timecode;
      clip.matchUrl = "https://www.faceit.com/ru/cs2/room/" + matchId;
      clip.tags = ["Demo"].concat(tags).slice(0, 6);
      err.hidden = true;
      finish();
    }
  }

  /* ------------------------------- события ------------------------------- */

  function bind() {
    var grid = $("highlight-grid");

    grid.addEventListener("click", function (e) {
      var del = e.target.closest("[data-del]");
      if (del) {
        e.stopPropagation();
        var id = del.getAttribute("data-del");
        var clip = state.clips.filter(function (c) { return c.id === id; })[0];
        if (!confirm("Удалить этот клип?")) return;

        if (clip && clip.source === "public") {
          // Публичный клип лежит в репозитории: скрываем только у себя
          var hidden = hiddenIds();
          if (hidden.indexOf(id) < 0) hidden.push(id);
          Store.set("clips.hidden", hidden);
          util.toast("Скрыт в этом браузере. Для всех — убери из data/clips.json");
        } else {
          Store.set(CLIPS_KEY, localClips().filter(function (c) { return c.id !== id; }));
          Media.del(id).catch(function () {});
          util.toast("Клип удалён");
        }

        rebuild();
        render();
        return;
      }

      if (e.target.closest("#add-tile")) { openAdd(); return; }
      var card = e.target.closest(".hl");
      if (card) {
        var clip = state.clips.filter(function (c) { return c.id === card.getAttribute("data-id"); })[0];
        if (clip) openViewer(clip);
      }
    });

    grid.addEventListener("keydown", function (e) {
      if (e.key !== "Enter" && e.key !== " ") return;
      var card = e.target.closest(".hl");
      if (card) {
        e.preventDefault();
        var clip = state.clips.filter(function (c) { return c.id === card.getAttribute("data-id"); })[0];
        if (clip) openViewer(clip);
      }
    });

    $("tag-filters").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-tag]");
      if (!btn) return;
      state.filter = btn.getAttribute("data-tag");
      render();
    });

    $("btn-add-clip").addEventListener("click", openAdd);
    $("clip-type").addEventListener("click", function (e) {
      var btn = e.target.closest("[data-type]");
      if (btn) setType(btn.getAttribute("data-type"));
    });
    $("clip-form").addEventListener("submit", submitClip);

    document.querySelectorAll("#clip-modal [data-close], #viewer-modal [data-close]").forEach(function (b) {
      b.addEventListener("click", closeModals);
    });

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeModals();
    });
  }

  function init() {
    rebuild();
    render();
    bind();
    loadPublicClips();
  }

  /** Перерисовка при входе/выходе из админки */
  function refreshAdmin() {
    rebuild();
    render();
  }

  /**
   * Экспорт клипов для публикации: скачивается как clips.json,
   * кладётся в data/ и коммитится — после этого клипы видят все.
   * Локальные .mp4 помечаются needsFile: файл нужно положить в assets/media.
   */
  function exportData() {
    var clips = state.clips.map(function (c) {
      var out = {
        id: c.id,
        title: c.title,
        type: c.type,
        tags: c.tags || [],
        description: c.description || "",
        createdAt: c.createdAt,
      };
      if (c.url) out.url = c.url;
      if (c.provider) out.provider = c.provider;
      if (c.thumb) out.thumb = c.thumb;
      if (c.matchId) out.matchId = c.matchId;
      if (c.timecode) out.timecode = c.timecode;
      if (c.duration) out.duration = c.duration;
      if (c.mediaKey && !c.url) out.needsFile = true;   // файл остался в браузере
      return out;
    });

    return JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), clips: clips }, null, 2);
  }

  CS2.Highlights = {
    init: init,
    render: render,
    refreshAdmin: refreshAdmin,
    exportData: exportData,
    state: state,
  };
})(window.CS2);
