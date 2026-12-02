/* =========================================================================
   ИИ-КОУЧ
   =========================================================================
   Два источника данных:
   1) История матчей (мок или FACEIT API) — из неё считаются поведенческие
      паттерны: карта-провал, тильт после поражений, просадка ADR, HS%,
      урон от гранат, снайперские киллы, экономика.
   2) report.json от demo_analyzer.py — реальные цифры из .dem файла
      (ранние смерти, неиспользованные гранаты, точность первого выстрела).

   Всё, что можно посчитать — считаем сами (детерминированно). LLM-часть
   опциональна и приходит внутри report.json (поле "ai").
   ========================================================================= */

window.CS2 = window.CS2 || {};

(function (CS2) {
  "use strict";

  var util = CS2.util;
  var Store = CS2.Store;

  /* ----------------------------- состояние ------------------------------- */

  var state = {
    aggregates: null,
    matches: [],
    selectedMatchId: null,
    report: null,       // отчёт из demo_analyzer.py
    analysis: null,     // { score, verdict, breakdown, issues, drills }
  };

  var dom = {};

  function $(id) { return document.getElementById(id); }

  /* --------------------------- анализ истории ---------------------------- */

  function avg(arr) {
    if (!arr.length) return 0;
    return arr.reduce(function (s, x) { return s + x; }, 0) / arr.length;
  }

  function pct(part, total) { return total ? Math.round((part / total) * 100) : 0; }

  /** Хронологический массив (старые → новые) */
  function chronological(matches) {
    return (matches || []).slice().sort(function (a, b) { return new Date(a.date) - new Date(b.date); });
  }

  function analyzeHistory(matches, aggregates) {
    var arr = chronological(matches);
    var issues = [];
    var drills = [];
    var breakdown = [];

    var wins = arr.filter(function (m) { return m.result === "win"; });
    var losses = arr.filter(function (m) { return m.result === "loss"; });

    /* --- 1. Карта-провал ------------------------------------------------- */
    var maps = (aggregates && aggregates.mapStats) || [];
    var weak = maps.filter(function (m) { return m.games >= 4; })
      .sort(function (a, b) { return a.winrate - b.winrate; })[0];
    if (weak && weak.winrate < 45) {
      issues.push({
        id: "weak-map-" + weak.mapName,
        severity: weak.winrate < 33 ? "high" : "mid",
        title: weak.mapName + " тянет рейтинг вниз",
        body: "На <b>" + weak.mapName + "</b> " + weak.winrate + "% побед за " + weak.games +
          " матчей (K/D " + util.num(weak.kd, 2) + ", ADR " + weak.adr + "). Каждая третья игра здесь — минус Elo.",
        fix: "Перед игрой — 10 минут раскидок именно на " + weak.mapName + " + один рефреш позиций. Либо бань карту, пока не подтянешь.",
        metric: weak.games + " матчей",
      });
      drills.push({ id: "drill-map-" + weak.mapName, title: "Раскидки на " + weak.mapName, detail: "10 минут перед сессией · 5 гранат с каждой ключевой позиции" });
    }

    /* --- 2. Тильт -------------------------------------------------------- */
    // Сравниваем винрейт в матче сразу после поражения и после победы.
    var afterLoss = 0, afterLossWins = 0, afterWin = 0, afterWinWins = 0;
    for (var i = 1; i < arr.length; i++) {
      if (arr[i - 1].result === "loss") { afterLoss++; if (arr[i].result === "win") afterLossWins++; }
      else if (arr[i - 1].result === "win") { afterWin++; if (arr[i].result === "win") afterWinWins++; }
    }
    var wrAfterLoss = pct(afterLossWins, afterLoss);
    var wrAfterWin = pct(afterWinWins, afterWin);
    if (afterLoss >= 4 && wrAfterLoss + 8 < wrAfterWin) {
      issues.push({
        id: "tilt",
        severity: wrAfterLoss < 40 ? "high" : "mid",
        title: "Тильт после поражения",
        body: "Сразу после проигранного матча винрейт падает до <b>" + wrAfterLoss + "%</b> (после победы — " +
          wrAfterWin + "%). Это не механика, а состояние: спешка в первых раундах и лишние дуэли.",
        fix: "Правило двух поражений подряд: стоп на 15 минут. Разминка в DM или разбор одной смерти перед новой очередью.",
        metric: wrAfterLoss + "% / " + wrAfterWin + "%",
      });
      drills.push({ id: "drill-tilt", title: "Правило двух поражений", detail: "2 луза подряд → пауза 15 мин, без «отыграться»" });
    }

    /* --- 3. Урон от гранат ----------------------------------------------- */
    var utilValues = arr.map(function (m) { return m.utilityDamage || 0; }).filter(Boolean);
    var utilAvg = Math.round(avg(utilValues));
    if (utilValues.length && utilAvg < 130) {
      issues.push({
        id: "utility",
        severity: utilAvg < 90 ? "high" : "mid",
        title: "Урон от гранат ниже нормы",
        body: "Средний utility damage — <b>" + utilAvg + "</b> за матч (норма для 7 LVL — 150+). Гранаты покупаются, но летят «наугад» или остаются в инвентаре.",
        fix: "3 готовых раскидки на карту (смок + молотов на выход) и правило: не умирать с неиспользованной гранатой.",
        metric: utilAvg + " dmg",
      });
      drills.push({ id: "drill-utility", title: "Сет из 3 раскидок", detail: "Smoke + molotov на выход — отработать в оффлайн-сервере" });
    }

    /* --- 4. ADR-тренд ----------------------------------------------------- */
    var recent = arr.slice(-12);
    var prev = arr.slice(-32, -12);
    var adrRecent = Math.round(avg(recent.map(function (m) { return m.adr || 0; })));
    var adrPrev = Math.round(avg(prev.map(function (m) { return m.adr || 0; })));
    if (prev.length >= 8 && adrPrev && adrRecent < adrPrev - 6) {
      issues.push({
        id: "adr-drop",
        severity: "mid",
        title: "Просадка урона в последних матчах",
        body: "ADR упал с <b>" + adrPrev + "</b> до <b>" + adrRecent + "</b> за последние " + recent.length +
          " игр. Обычно причина — пассивные позиции и поздние ротации вместоtrade-ов.",
        fix: "Играть активнее: занимать пространство в первые 30 секунд, а не ждать в собственной зоне.",
        metric: adrPrev + " → " + adrRecent,
      });
    }

    /* --- 5. HS% ------------------------------------------------------------ */
    var hs = Math.round(avg(arr.map(function (m) { return m.hs || 0; })));
    if (hs && hs < 42) {
      issues.push({
        id: "hs",
        severity: hs < 32 ? "high" : "low",
        title: "Низкий процент хедшотов",
        body: "Средний HS% — <b>" + hs + "%</b>. Много урона уходит в тело на дистанции, где хватает одного тапа.",
        fix: "15 минут aim_botz / Fast Aim: только тапы по голове, без спрея. Дистанция — средняя и дальняя.",
        metric: hs + "%",
      });
      drills.push({ id: "drill-hs", title: "Тап-тренировка", detail: "15 мин aim_botz: только одиночные тапы" });
    }

    /* --- 6. Снайперка в экономически слабых раундах ----------------------- */
    var sniperWins = avg(wins.map(function (m) { return m.sniperKills || 0; }));
    var sniperLosses = avg(losses.map(function (m) { return m.sniperKills || 0; }));
    if (wins.length >= 5 && losses.length >= 5 && sniperWins > 3) {
      var drop = Math.round(((sniperWins - sniperLosses) / Math.max(1, sniperWins)) * 100);
      if (drop > 25) {
        issues.push({
          id: "awp-economy",
          severity: "mid",
          title: "AWP работает только на полном закупе",
          body: "В победах — <b>" + util.num(sniperWins, 1) + "</b> снайперских киллов, в поражениях — <b>" +
            util.num(sniperLosses, 1) + "</b> (−" + drop + "%). AWP берётся и в полу-эко, где её теряют в первые секунды.",
          fix: "Не брать AWP в раундах с закупом ниже 4200 на тиму. Вместо этого — дешёвый рифл и контроль карты.",
          metric: "−" + drop + "%",
        });
      }
    }

    /* --- 7. Слишком много смертей / агрессия ------------------------------ */
    var deathsAvg = avg(arr.map(function (m) { return m.deaths || 0; }));
    var roundsAvg = avg(arr.map(function (m) { return m.rounds || 20; })) || 20;
    var deathRate = deathsAvg / roundsAvg;
    if (roundsAvg && deathRate > 0.68) {
      issues.push({
        id: "overpeek",
        severity: "mid",
        title: "Слишком много смертей за раунд",
        body: "Вы умираете в <b>" + Math.round(deathRate * 100) + "%</b> раундов (" + util.num(deathsAvg, 1) +
          " смертей на " + Math.round(roundsAvg) + " раундов). Агрессивные пики без поддержки стоят раундов на CT.",
        fix: "Первый контакт — только с поддержкой тиммейта или после гранаты. Не пикать одному в первые 20 секунд.",
        metric: Math.round(deathRate * 100) + "%",
      });
      drills.push({ id: "drill-peek", title: "Дисциплина пиков", detail: "5 матчей: не пикать первым без флешки/тиммейта" });
    }

    /* --- 8. Клатчи/вход (если есть entryKills) --------------------------- */
    var entryWins = avg(wins.map(function (m) { return m.entryKills || 0; }));
    var entryLosses = avg(losses.map(function (m) { return m.entryKills || 0; }));
    if (wins.length >= 5 && entryWins && entryWins < entryLosses) {
      issues.push({
        id: "entry",
        severity: "low",
        title: "Входы в раунд пассивные",
        body: "В победах opening kills — <b>" + util.num(entryWins, 1) + "</b>, в поражениях — <b>" +
          util.num(entryLosses, 1) + "</b>. Раунды выигрываются не первым контактом, а ошибками врага.",
        fix: "2 раза за половину идти на вход с флешкой от тиммейта. Цель — не фраг, а пространство.",
        metric: util.num(entryWins, 1) + " / " + util.num(entryLosses, 1),
      });
    }

    /* --- 9. Винрейт ниже цели -------------------------------------------- */
    var wr = aggregates ? aggregates.winrate : pct(wins.length, arr.length);
    if (wr < 60) {
      issues.push({
        id: "winrate",
        severity: "low",
        title: "Темп набора Elo ниже цели",
        body: "Для стабильного подъёма к 10 LVL нужен винрейт <b>58–60%</b>. Сейчас — <b>" + wr + "%</b>: сезон идёт, но ап медленный.",
        fix: "Играть 2–3 матча в день сфокусированно, а не 8 подряд. Качество очереди важнее объёма.",
        metric: wr + "%",
      });
    }

    /* --- скоринг ---------------------------------------------------------- */
    var scoreParts = [
      { label: "aim", value: Math.round(util.clamp(((aggregates.kd - 0.7) / 0.8) * 100, 0, 100)) },
      { label: "adr", value: Math.round(util.clamp((adrRecent / 95) * 100, 0, 100)) },
      { label: "utility", value: Math.round(util.clamp((utilAvg / 180) * 100, 0, 100)) },
      { label: "maps", value: Math.round(util.clamp(wr * 1.4, 0, 100)) },
      { label: "tilt", value: Math.round(util.clamp(wrAfterLoss ? wrAfterLoss * 1.45 : 70, 0, 100)) },
    ];
    var score = Math.round(avg(scoreParts.map(function (p) { return p.value; })));
    breakdown = scoreParts.map(function (p) { return { label: p.label, value: p.value }; });

    // Сортируем ошибки: сначала критичные
    var order = { high: 0, mid: 1, low: 2 };
    issues.sort(function (a, b) { return order[a.severity] - order[b.severity]; });

    var verdict =
      score >= 78 ? "Форма на уровне 8–9 LVL. Держи темп и не расширяй пул карт."
      : score >= 65 ? "Крепкая база 6–7 LVL: механика есть, решает дисциплина и utility."
      : score >= 50 ? "Есть фундамент, но 2–3 привычки съедают по 20–30 Elo в неделю."
      : "Пока игра держится на индивидуальных раундах. Начни с трёх пунктов чек-листа.";

    return { score: score, verdict: verdict, breakdown: breakdown, issues: issues, drills: drills, source: "history" };
  }

  /* ------------------------- анализ report.json -------------------------- */

  /** Нормализует отчёт demo_analyzer.py в ту же структуру, что и история */
  function analyzeReport(report) {
    var issues = [];
    var drills = [];
    var breakdown = [];

    var s = report.summary || {};
    var early = report.early_deaths || {};
    var utility = report.utility || {};
    var firstShot = report.first_shot || report.first_shot_accuracy || {};
    var ai = report.ai || {};

    // Ранние смерти
    var ct = early.ct_pct !== undefined ? early.ct_pct : (early.ct && early.ct.pct);
    var t = early.t_pct !== undefined ? early.t_pct : (early.t && early.t.pct);
    if (ct !== undefined && ct !== null) {
      issues.push({
        id: "early-ct",
        severity: ct >= 25 ? "high" : "mid",
        title: "Ранние смерти на CT",
        body: "<b>" + Math.round(ct) + "%</b> смертей на CT приходится на первые 20 секунд раунда. Это пики без информации и без поддержки.",
        fix: "Держать угол дальше, пикать только после флешки или инфо от тиммейта.",
        metric: Math.round(ct) + "%",
      });
      drills.push({ id: "drill-early-ct", title: "Пики только с поддержкой", detail: "5 матчей CT: ноль соло-пиков в первые 20 сек" });
    }
    if (t !== undefined && t !== null && t >= 30) {
      issues.push({
        id: "early-t",
        severity: "mid",
        title: "Потери на T в первые секунды",
        body: "<b>" + Math.round(t) + "%</b> смертей на T — до выхода на точку. Значит вход идёт без гранат и без договорённости.",
        fix: "Один колл на раунд, выход только после смока/молотова.",
        metric: Math.round(t) + "%",
      });
    }

    // Гранаты
    var unused = utility.unused_at_death !== undefined ? utility.unused_at_death : utility.unused;
    if (unused !== undefined && unused !== null && unused > 3) {
      issues.push({
        id: "unused-nades",
        severity: unused > 7 ? "high" : "mid",
        title: "Умираешь с гранатами в руках",
        body: "<b>" + unused + "</b> гранат не использовано к моменту смерти (куплено " +
          (utility.bought || "?") + ", брошено " + (utility.used || "?") + "). Это потерянный утилити-раунд.",
        fix: "Правило: граната живёт максимум 15 секунд после покупки. Не нашёл применение — отдай тиммейту.",
        metric: unused + " шт",
      });
      drills.push({ id: "drill-nades", title: "Ноль неиспользованных гранат", detail: "3 матча: перед каждым раундом — план на каждую гранату" });
    }
    if (utility.damage !== undefined && utility.damage < 120) {
      issues.push({
        id: "util-damage",
        severity: "mid",
        title: "Низкий урон от гранат",
        body: "Utility damage за матч — <b>" + Math.round(utility.damage) + "</b>. Молотовы и хе не работают на выход/удержание.",
        fix: "Раскидки на 3 ключевых зонах + молотов на «популярные» углы после смока.",
        metric: Math.round(utility.damage) + " dmg",
      });
    }

    // Первый выстрел
    if (firstShot.accuracy_pct !== undefined) {
      issues.push({
        id: "first-shot",
        severity: firstShot.accuracy_pct < 40 ? "high" : "low",
        title: "Точность первого выстрела",
        body: "Первый выстрел попадает в <b>" + util.num(firstShot.accuracy_pct, 1) + "%</b> случаев (" +
          (firstShot.shots || "?") + " выстрелов). Именно первый выстрел решает дуэль.",
        fix: "Crosshair placement на уровне головы + стоп-шот. 15 минут DM без движения во время стрельбы.",
        metric: util.num(firstShot.accuracy_pct, 1) + "%",
      });
      drills.push({ id: "drill-crosshair", title: "Пре-эйм и стоп-шот", detail: "15 мин DM: только стоп-шоты, без спрея" });
    }

    // Экономика
    var eco = report.economy || {};
    if (eco.force_buy_pct !== undefined && eco.force_buy_pct > 20) {
      issues.push({
        id: "force-buy",
        severity: "mid",
        title: "Слишком частые форс-баи",
        body: "<b>" + Math.round(eco.force_buy_pct) + "%</b> раундов — форс без шансов. Это ломает экономику на 2 раунда вперёд.",
        fix: "Пропускать раунд полностью, если закуп ниже 3000 на тиму. Один сейв-раунд = два полных.",
        metric: Math.round(eco.force_buy_pct) + "%",
      });
    }

    // Если LLM вернул свои формулировки — используем их как тексты (структура та же)
    if (Array.isArray(ai.issues) && ai.issues.length) {
      ai.issues.forEach(function (it, i) {
        issues.push({
          id: "ai-" + i,
          severity: it.severity || "mid",
          title: it.title || "Паттерн из демки",
          body: util.escape(it.body || it.detail || ""),
          fix: util.escape(it.fix || ""),
          metric: it.metric || "AI",
        });
      });
    }

    if (Array.isArray(ai.drills)) {
      ai.drills.forEach(function (d, i) {
        drills.push({
          id: "ai-drill-" + i,
          title: typeof d === "string" ? d : (d.title || "Тренировка"),
          detail: typeof d === "string" ? "" : (d.detail || ""),
        });
      });
    }

    var score = ai.score || Math.round(util.clamp(
      100 - issues.reduce(function (sum, it) { return sum + (it.severity === "high" ? 12 : it.severity === "mid" ? 7 : 3); }, 0),
      25, 96
    ));

    breakdown = [
      { label: "aim", value: Math.round(util.clamp(((s.kd || 1) / 1.4) * 100, 0, 100)) },
      { label: "adr", value: Math.round(util.clamp(((s.adr || 70) / 100) * 100, 0, 100)) },
      { label: "utility", value: Math.round(util.clamp(((utility.damage || 100) / 180) * 100, 0, 100)) },
      { label: "first shot", value: Math.round(util.clamp((firstShot.accuracy_pct || 45) * 2, 0, 100)) },
      { label: "discipline", value: Math.round(util.clamp(100 - (ct || 15) * 2, 0, 100)) },
    ];

    return {
      score: score,
      verdict: ai.summary || "Разбор по демке: " + (report.match && report.match.map ? CS2.prettifyMap(report.match.map) : "матч") +
        ". Ниже — паттерны, которые видны в цифрах.",
      breakdown: breakdown,
      issues: issues,
      drills: drills,
      source: "demo",
      raw: report,
    };
  }

  /* ------------------------------ аура матча ------------------------------ */

  /** Какой матч сейчас в фокусе: демка → выбранный → последний */
  function focusAura() {
    if (state.report && CS2.Aura) {
      return {
        aura: CS2.Aura.forReport(state.report),
        title: (state.report.match && state.report.match.map ? CS2.prettifyMap(state.report.match.map) : "Демка") +
          (state.report.match && state.report.match.score ? " · " + state.report.match.score : ""),
        chip: "демка",
        match: null,
      };
    }
    if (CS2.Aura) {
      var m = null;
      if (state.selectedMatchId) {
        m = state.matches.filter(function (x) { return x.matchId === state.selectedMatchId; })[0];
      }
      if (!m) m = state.matches[state.matches.length - 1];
      if (m) {
        return {
          aura: CS2.Aura.forMatch(m),
          title: CS2.prettifyMap(m.map) + " · " + (m.score || "—") + " · " + util.fmtDate(m.date),
          chip: m.result === "win" ? "победа" : "луз",
          match: m,
        };
      }
    }
    return { aura: { score: 0, reasons: [], tier: CS2.Aura ? CS2.Aura.tier(0) : { name: "—", color: "#8a8a99" } }, title: "Нет данных", chip: "—", match: null };
  }

  function renderAuraMatch() {
    if (!CS2.Aura || !dom.auraMatchScore) return;
    var f = focusAura();
    var aura = f.aura;

    dom.auraMatchTitle.textContent = f.title;
    dom.auraMatchChip.textContent = f.chip;
    dom.auraMatchChip.className = "chip " + (f.chip === "победа" ? "chip--live" : f.chip === "луз" ? "chip--danger" : "");

    dom.auraMatchScore.textContent = util.signed(aura.score);
    dom.auraMatchScore.style.color = aura.score >= 60 ? "#4ff09b" : aura.score <= -60 ? "#ff7b96" : "#ffc36b";
    dom.auraMatchTier.textContent = aura.tier.name;
    dom.auraMatchTier.style.color = aura.tier.color;

    dom.auraMatchReasons.innerHTML = aura.reasons.slice(0, 6).map(function (r) {
      return '<span class="aura-chip ' + (r.value >= 0 ? "aura-chip--pos" : "aura-chip--neg") + '" title="' +
        util.escape(r.note || "") + '">' + util.escape(r.label) + " " + util.signed(r.value) + "</span>";
    }).join("") || '<span class="aura-chip">нет данных</span>';

    renderAuraTops();
  }

  /** Топ и дно по ауре — кликабельно, переключает матч */
  function renderAuraTops() {
    if (!dom.auraTops || !state.matches.length) return;
    var scored = state.matches.map(function (m) {
      return { m: m, aura: CS2.Aura.forMatch(m).score };
    }).sort(function (a, b) { return b.aura - a.aura; });

    var top = scored.slice(0, 3);
    var bottom = scored.slice(-3).reverse();

    function rows(list) {
      return list.map(function (x) {
        return '<div class="aura-top__row" data-aura-match="' + util.escape(x.m.matchId) + '" style="cursor:pointer">' +
          "<span>" + util.escape(x.m.mapName) + " · " + util.escape(x.m.score || "—") + "</span>" +
          '<b style="color:' + (x.aura >= 0 ? "#4ff09b" : "#ff7b96") + '">' + util.signed(x.aura) + "</b>" +
        "</div>";
      }).join("");
    }

    dom.auraTops.innerHTML =
      '<div><p class="aura-top__title">топ ауры</p>' + rows(top) + "</div>" +
      '<div><p class="aura-top__title">дно ауры</p>' + rows(bottom) + "</div>";
  }

  /* -------------------------------- ИИ ----------------------------------- */

  function aiProvider() {
    var s = CS2.Settings ? CS2.Settings.get() : {};
    var provider = s.llmProvider || "openai";
    var model = s.llmModel || (provider === "gemini" ? "gemini-2.5-flash" : "gpt-4o-mini");
    var base = provider === "gemini"
      ? "https://generativelanguage.googleapis.com/v1beta/openai"
      : "https://api.openai.com/v1";
    return { provider: provider, model: model, base: base, key: s.llmKey || "" };
  }

  /** Подсказка под кнопкой ИИ: есть ключ или нет */
  function refreshAIHint() {
    if (!dom.aiRun || !dom.aiStatus) return;
    var p = aiProvider();
    var ready = !!p.key;
    dom.aiRun.classList.toggle("is-ready", ready);
    dom.btnAiRun.disabled = !ready;
    dom.aiStatus.textContent = ready
      ? "ключ есть: " + (p.provider === "gemini" ? "Gemini" : "OpenAI") + " · " + p.model
      : "нужен ключ LLM — он в настройках админки (3 клика по бейджу уровня)";
  }

  /** Собираем компактный пакет данных для модели */
  function buildAIPayload() {
    var a = state.aggregates || {};
    var recent = state.matches.slice(-12).map(function (m) {
      return {
        date: (m.date || "").slice(0, 10),
        map: m.mapName,
        result: m.result,
        score: m.score,
        kills: m.kills, deaths: m.deaths, assists: m.assists,
        kd: m.kd, adr: m.adr, hs: m.hs,
        elo_delta: m.eloDelta,
        aura: CS2.Aura ? CS2.Aura.forMatch(m).score : null,
      };
    });

    var overallAura = CS2.Aura ? CS2.Aura.overall(state.matches) : null;

    return {
      player: CS2.CONFIG.nickname,
      target_elo: CS2.CONFIG.targetElo,
      season: {
        current_elo: a.currentElo, level: a.level, matches: a.matches,
        winrate: a.winrate, kd: a.kd, adr: a.adr, hs: a.hs,
        streak: a.streak, best_map: a.bestMap && a.bestMap.mapName,
        worst_map: a.worstMap && a.worstMap.mapName,
      },
      aura: overallAura ? {
        overall: overallAura.score,
        tier: overallAura.tier.name,
        trend_last_10: overallAura.delta,
      } : null,
      focus_aura: focusAura().aura.score,
      recent_matches: recent,
      demo_report: state.report || null,
      rule_based_issues: (state.analysis && state.analysis.issues || []).map(function (i) {
        return { title: i.title, severity: i.severity, metric: i.metric };
      }).slice(0, 6),
    };
  }

  var AI_PROMPT = 'Ты — тренер по CS2 уровня FACEIT 10. Тебе дают JSON со статистикой игрока. ' +
    'Верни СТРОГО JSON без markdown: {"summary": "1-2 предложения по-русски без воды", "score": 0-100, ' +
    '"issues": [{"title": "кратко", "body": "2 предложения с конкретными цифрами", "fix": "конкретное действие", ' +
    '"severity": "high|mid|low", "metric": "число"}], "drills": [{"title": "тренировка", "detail": "как и сколько"}]}. ' +
    'issues максимум 4, только то, что реально следует из цифр. Учитывай поле aura как игровую метрику.';

  function runAI() {
    var p = aiProvider();
    if (!p.key) {
      util.toast("Сначала вставь ключ LLM в настройках админки", "err");
      if (CS2.AdminUI && CS2.Auth && CS2.Auth.isAdmin()) CS2.AdminUI.openSettings();
      else if (CS2.AdminUI) CS2.AdminUI.openLogin();
      return;
    }

    dom.aiRun.classList.add("is-busy");
    dom.btnAiRun.querySelector("span").textContent = "ИИ думает…";
    dom.aiStatus.textContent = "запрос к " + p.model + "…";

    var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, 60000) : null;

    fetch(p.base + "/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + p.key,
      },
      body: JSON.stringify({
        model: p.model,
        temperature: 0.5,
        messages: [
          { role: "system", content: "Ты строгий, но полезный тренер по CS2. Отвечаешь только валидным JSON." },
          { role: "user", content: AI_PROMPT + "\n\nДАННЫЕ:\n" + JSON.stringify(buildAIPayload()) },
        ],
      }),
      signal: controller ? controller.signal : undefined,
    }).then(function (res) {
      if (res.status === 401) throw new Error("401: ключ LLM неверный");
      if (res.status === 429) throw new Error("429: лимит запросов, попробуй позже");
      if (!res.ok) throw new Error("LLM ответил " + res.status);
      return res.json();
    }).then(function (json) {
      var text = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
      if (!text) throw new Error("пустой ответ модели");
      var start = text.indexOf("{");
      var end = text.lastIndexOf("}");
      if (start < 0 || end < 0) throw new Error("в ответе нет JSON");
      var ai = JSON.parse(text.slice(start, end + 1));
      applyAI(ai, p);
    }).catch(function (err) {
      console.warn("[ai]", err);
      var msg = String(err.message || err);
      if (err.name === "AbortError") msg = "таймаут 60 секунд";
      if (/Failed to fetch|NetworkError/i.test(msg)) msg = "сеть/CORS: браузер не пустил запрос к LLM API";
      util.toast("ИИ не сработал: " + msg, "err");
      dom.aiStatus.textContent = "ошибка: " + msg;
    }).then(function () {
      if (timer) clearTimeout(timer);
      dom.aiRun.classList.remove("is-busy");
      dom.btnAiRun.querySelector("span").textContent = "Разобрать через ИИ";
      // Подсказку не перезаписываем: если была ошибка — она остаётся на экране
    });
  }

  /** Вливаем ответ модели в текущий разбор */
  function applyAI(ai, meta) {
    if (!state.analysis) return;
    var analysis = state.analysis;

    if (ai.summary) analysis.verdict = String(ai.summary);
    if (typeof ai.score === "number") analysis.score = Math.max(0, Math.min(100, Math.round(ai.score)));

    if (Array.isArray(ai.issues) && ai.issues.length) {
      analysis.issues = ai.issues.slice(0, 5).map(function (it, i) {
        return {
          id: "ai-" + i,
          severity: ["high", "mid", "low"].indexOf(it.severity) >= 0 ? it.severity : "mid",
          title: String(it.title || "Паттерн"),
          body: util.escape(String(it.body || it.detail || "")),
          fix: util.escape(String(it.fix || "")),
          metric: it.metric ? util.escape(String(it.metric)) : "ии",
        };
      });
    }

    if (Array.isArray(ai.drills) && ai.drills.length) {
      analysis.drills = ai.drills.slice(0, 6).map(function (d, i) {
        var title = typeof d === "string" ? d : String(d.title || "Тренировка");
        var detail = typeof d === "string" ? "" : String(d.detail || "");
        return { id: "ai-drill-" + i, title: title, detail: detail };
      });
    }

    analysis.ai = true;
    analysis.aiMeta = meta;
    renderAll();
    util.toast("ИИ-разбор готов (" + meta.model + ")", "ok");
  }

  /* ------------------------------ чек-лист ------------------------------- */

  var CHECK_KEY = "coach.checklist";

  function checklistFor(analysis) {
    var base = [
      { id: "warmup", title: "Разминка 15 минут", detail: "DM или aim_botz — до первой очереди, а не после" },
      { id: "two-loss", title: "Стоп после двух поражений", detail: "Пауза 15 минут, без «отыграться»" },
      { id: "crosshair", title: "Пре-эйм на уровне головы", detail: "Каждый угол — заранее, до выхода" },
    ];

    // Тренировки из анализа + базовые привычки, без дублей
    var items = [];
    (analysis.drills || []).forEach(function (d) {
      items.push({ id: d.id, title: d.title, detail: d.detail || "" });
    });
    base.forEach(function (b) {
      if (!items.some(function (i) { return i.id === b.id; })) items.push(b);
    });

    // Отмечаем выполненные из localStorage
    var saved = Store.get(CHECK_KEY, {});
    items.forEach(function (it) { it.done = !!saved[it.id]; });
    return items;
  }

  /* ------------------------------- рендер -------------------------------- */

  function renderScore(analysis) {
    var score = analysis.score;
    var ring = dom.ringFill;
    if (ring) {
      var circumference = 2 * Math.PI * 52; // r=52
      ring.style.strokeDasharray = circumference;
      ring.style.strokeDashoffset = circumference * (1 - score / 100);
    }
    dom.scoreValue.textContent = score;
    dom.scoreVerdict.textContent = analysis.verdict;

    dom.scoreRows.innerHTML = (analysis.breakdown || []).map(function (b) {
      return '<div class="score-row">' +
        '<span class="score-row__label">' + util.escape(b.label) + "</span>" +
        '<div class="score-row__bar"><div class="score-row__fill" style="width:' + b.value + '%"></div></div>' +
        '<span class="score-row__val">' + b.value + "</span>" +
        "</div>";
    }).join("");
  }

  var SEV_LABEL = { high: "критично", mid: "средне", low: "мелочь" };

  function renderIssues(analysis) {
    var list = analysis.issues || [];
    dom.issuesCount.textContent = list.length ? list.length + " шт" : "чисто";

    if (!list.length) {
      dom.issueList.innerHTML =
        '<div class="empty-state"><b>Паттернов не найдено</b>Данных пока мало — сыграй ещё 5–10 матчей или загрузи report.json из демки.</div>';
      return;
    }

    dom.issueList.innerHTML = list.map(function (it) {
      return '<article class="issue issue--' + it.severity + '">' +
        '<div class="issue__head">' +
          "<h4 class=\"issue__title\">" + util.escape(it.title) + "</h4>" +
          '<span class="issue__head-right">' +
            (it.metric ? '<span class="issue__metric">' + util.escape(it.metric) + "</span>" : "") +
            '<span class="sev sev--' + it.severity + '">' + SEV_LABEL[it.severity] + "</span>" +
          "</span>" +
        "</div>" +
        '<p class="issue__body">' + it.body + "</p>" +
        (it.fix
          ? '<div class="issue__fix"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg><span>' + it.fix + "</span></div>"
          : "") +
        "</article>";
    }).join("");
  }

  function renderChecklist(analysis) {
    var items = checklistFor(analysis);
    state.checklist = items;

    dom.checklist.innerHTML = items.map(function (it) {
      return '<label class="check-item">' +
        '<input type="checkbox" data-check="' + it.id + '"' + (it.done ? " checked" : "") + " />" +
        '<span class="check-box"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12l5 5L20 7"/></svg></span>' +
        '<span class="check-text"><b>' + util.escape(it.title) + "</b>" +
        (it.detail ? "<em>" + util.escape(it.detail) + "</em>" : "") + "</span>" +
        "</label>";
    }).join("");

    updateChecklistProgress();
  }

  function updateChecklistProgress() {
    if (!state.checklist) return;
    var done = state.checklist.filter(function (i) { return i.done; }).length;
    dom.checklistProgress.textContent = done + " / " + state.checklist.length;
  }

  function renderReport(report) {
    if (!report) { dom.reportCard.hidden = true; return; }
    dom.reportCard.hidden = false;

    var s = report.summary || {};
    var rows = [
      { label: "Карта", value: report.match && report.match.map ? CS2.prettifyMap(report.match.map) : "—" },
      { label: "Счёт", value: (report.match && report.match.score) || "—" },
      { label: "K / D", value: (s.kills || 0) + " / " + (s.deaths || 0) },
      { label: "ADR", value: Math.round(s.adr || 0) },
      { label: "HS%", value: Math.round(s.hs_pct || 0) + "%" },
      { label: "Раундов", value: s.rounds || "—" },
    ];

    dom.reportGrid.innerHTML = rows.map(function (r) {
      return '<div class="report-stat"><div class="report-stat__label">' + util.escape(r.label) +
        '</div><div class="report-stat__value">' + util.escape(r.value) + "</div></div>";
    }).join("");

    dom.reportChip.textContent = report.ai ? "parsed + ai" : "parsed";
  }

  function renderAll() {
    if (!state.analysis) return;
    renderScore(state.analysis);
    renderIssues(state.analysis);
    renderChecklist(state.analysis);
    renderReport(state.report);
    renderAuraMatch();
    refreshAIHint();

    if (state.analysis.ai) {
      dom.sourceChip.textContent = "ии";
      dom.sourceChip.className = "chip chip--orange";
    } else {
      dom.sourceChip.textContent = state.analysis.source === "demo" ? "демка" : "история";
      dom.sourceChip.className = "chip " + (state.analysis.source === "demo" ? "chip--live" : "");
    }
  }

  /* ------------------------------- события ------------------------------- */

  function bind() {
    if (dom.btnAiRun) dom.btnAiRun.addEventListener("click", runAI);

    if (dom.auraTops) {
      dom.auraTops.addEventListener("click", function (e) {
        var row = e.target.closest("[data-aura-match]");
        if (!row) return;
        var id = row.getAttribute("data-aura-match");
        state.selectedMatchId = id;
        if (dom.matchSelect) {
          dom.matchSelect.value = id;
          dom.matchSelect.dispatchEvent(new Event("change"));
        }
      });
    }

    dom.checklist.addEventListener("change", function (e) {
      var input = e.target.closest("input[data-check]");
      if (!input) return;
      var id = input.getAttribute("data-check");
      var item = (state.checklist || []).filter(function (i) { return i.id === id; })[0];
      if (item) item.done = input.checked;

      var saved = Store.get(CHECK_KEY, {});
      saved[id] = input.checked;
      Store.set(CHECK_KEY, saved);
      updateChecklistProgress();

      var total = state.checklist.length;
      var done = state.checklist.filter(function (i) { return i.done; }).length;
      if (done === total && total > 0) util.toast("Чек-лист закрыт. Так держать.", "ok");
    });

    $("btn-reset-checklist").addEventListener("click", function () {
      Store.remove(CHECK_KEY);
      (state.checklist || []).forEach(function (i) { i.done = false; });
      dom.checklist.querySelectorAll('input[type="checkbox"]').forEach(function (i) { i.checked = false; });
      updateChecklistProgress();
      util.toast("Прогресс чек-листа сброшен");
    });

    // Выбор матча для разбора
    dom.matchSelect.addEventListener("change", function () {
      state.selectedMatchId = dom.matchSelect.value;
      state.report = null;
      state.analysis = analyzeHistory(filterOne(state.selectedMatchId), state.aggregates);
      // Анализ одного матча беден — берём контекст последних матчей + фокус
      renderAll();
      util.toast("Фокус на матче: " + (state.analysis.issues[0] ? state.analysis.issues[0].title : "без явных ошибок"));
    });

    // Загрузка файла (клик по зоне и по кнопке)
    dom.dropzone.addEventListener("click", function (e) {
      if (e.target.closest("button")) return; // кнопка обрабатывается отдельно
      dom.fileInput.click();
    });
    dom.dropzone.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); dom.fileInput.click(); }
    });
    $("btn-browse").addEventListener("click", function (e) {
      e.stopPropagation();
      dom.fileInput.click();
    });
    dom.fileInput.addEventListener("change", function () {
      if (dom.fileInput.files && dom.fileInput.files[0]) handleFile(dom.fileInput.files[0]);
    });

    // Drag & drop
    ["dragenter", "dragover"].forEach(function (evt) {
      dom.dropzone.addEventListener(evt, function (e) {
        e.preventDefault();
        dom.dropzone.classList.add("is-over");
      });
    });
    ["dragleave", "drop"].forEach(function (evt) {
      dom.dropzone.addEventListener(evt, function (e) {
        e.preventDefault();
        if (evt === "dragleave" && e.relatedTarget && dom.dropzone.contains(e.relatedTarget)) return;
        dom.dropzone.classList.remove("is-over");
      });
    });
    dom.dropzone.addEventListener("drop", function (e) {
      var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (file) handleFile(file);
    });

    $("btn-copy-cmd").addEventListener("click", function () {
      var cmd = dom.cmd.querySelector("code").textContent;
      util.copy(cmd).then(function () {
        util.toast("Команда скопирована", "ok");
      }).catch(function () {
        util.toast("Не удалось скопировать — выдели вручную", "err");
      });
    });
  }

  /** Для выбора конкретного матча: берём этот матч + последние 15 для контекста */
  function filterOne(matchId) {
    var idx = state.matches.findIndex(function (m) { return m.matchId === matchId; });
    if (idx < 0) return state.matches;
    var start = Math.max(0, idx - 15);
    return state.matches.slice(start, idx + 1);
  }

  function handleFile(file) {
    var name = (file.name || "").toLowerCase();

    if (name.endsWith(".json")) {
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var report = JSON.parse(reader.result);
          loadReport(report, file.name);
        } catch (err) {
          util.toast("Это не валидный JSON: " + err.message, "err");
        }
      };
      reader.readAsText(file);
      return;
    }

    if (name.endsWith(".dem")) {
      util.toast("Браузер не парсит .dem — запусти demo_analyzer.py (команда ниже)", "err");
      var cmd = dom.cmd.querySelector("code");
      cmd.textContent = "python demo_analyzer.py \"" + file.name + "\" --player " + (CS2.CONFIG.nickname || "player");
      dom.dropzone.classList.add("is-over");
      setTimeout(function () { dom.dropzone.classList.remove("is-over"); }, 900);
      return;
    }

    util.toast("Нужен .dem или report.json", "err");
  }

  /* -------------------------------- API ---------------------------------- */

  function setData(aggregates, matches) {
    state.aggregates = aggregates;
    state.matches = chronological(matches);

    // Список матчей в селекте (последние 30)
    var recent = state.matches.slice(-30).reverse();
    dom.matchSelect.innerHTML = '<option value="">Вся история (' + state.matches.length + " матчей)</option>" +
      recent.map(function (m) {
        var d = new Date(m.date);
        return '<option value="' + m.matchId + '">' +
          util.fmtDate(m.date) + " · " + CS2.prettifyMap(m.map) + " · " + m.score + " · " +
          util.signed(m.eloDelta) + "</option>";
      }).join("");

    state.selectedMatchId = "";
    state.report = null;
    state.analysis = analyzeHistory(state.matches, aggregates);
    renderAll();

    if (!bind.done) { bind(); bind.done = true; }
  }

  function loadReport(report, fileName) {
    state.report = report;
    state.analysis = analyzeReport(report);
    renderAll();
    util.toast("Отчёт " + (fileName || "report.json") + " загружен", "ok");
    var card = $("report-card");
    if (card) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function init() {
    dom = {
      scoreValue: $("score-value"),
      scoreVerdict: $("score-verdict"),
      scoreRows: $("score-rows"),
      ringFill: $("ring-fill"),
      issueList: $("issue-list"),
      issuesCount: $("issues-count"),
      checklist: $("checklist"),
      checklistProgress: $("checklist-progress"),
      sourceChip: $("coach-source-chip"),
      reportCard: $("report-card"),
      reportGrid: $("report-grid"),
      reportChip: $("report-chip"),
      matchSelect: $("coach-match"),
      dropzone: $("dropzone"),
      fileInput: $("file-input"),
      cmd: $("analyzer-cmd"),
      auraMatchTitle: $("aura-match-title"),
      auraMatchChip: $("aura-match-chip"),
      auraMatchScore: $("aura-match-score"),
      auraMatchTier: $("aura-match-tier"),
      auraMatchReasons: $("aura-match-reasons"),
      auraTops: $("aura-tops"),
      aiRun: document.querySelector(".ai-run"),
      aiStatus: $("ai-status"),
      btnAiRun: $("btn-ai-run"),
    };
  }

  CS2.Coach = {
    init: init,
    setData: setData,
    loadReport: loadReport,
    analyzeHistory: analyzeHistory,
    analyzeReport: analyzeReport,
    refreshAIHint: refreshAIHint,
    state: state,
  };
})(window.CS2);
