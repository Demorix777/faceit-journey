/* =========================================================================
   АУРА — шуточная, но полностью детерминированная метрика
   =========================================================================
   Считается из реальных цифр матча (K/D, ADR, HS%, entry kills, MVP,
   utility damage, мультикиллы, результат). Это не «магия» и не LLM:
   одна и та же демка всегда даёт одну и ту же ауру, а рядом видно,
   ИЗ ЧЕГО она сложилась — блок «почему».

   Шкала: примерно −250 … +450.
     +220 и выше — АУРА БОГА
     +140 … +219 — фармит ауру
      +60 … +139 — аура в плюсе
      −59 …  +59 — серая аура (NPC)
     −149 …  −60 — аура просела
      ниже −149  — «−1000 аура»
   ========================================================================= */

window.CS2 = window.CS2 || {};

(function (CS2) {
  "use strict";

  var util = CS2.util;

  function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }
  function r(v) { return Math.round(v); }

  var TIERS = [
    { min: 220, name: "АУРА БОГА", color: "#ff2a55", desc: "с тобой не хотят попадать в один матч" },
    { min: 140, name: "фармит ауру", color: "#ff5500", desc: "стабильно выше среднего по серверу" },
    { min: 60, name: "аура в плюсе", color: "#ffb020", desc: "спокойная игра с перевесом в свою пользу" },
    { min: -59, name: "серая аура", color: "#8a8a99", desc: "NPC-режим: ни туда, ни сюда" },
    { min: -149, name: "аура просела", color: "#ff7b96", desc: "слишком много лишних смертей" },
    { min: -1e9, name: "−1000 аура", color: "#ff2a55", desc: "этот матч лучше забыть" },
  ];

  function tier(score) {
    for (var i = 0; i < TIERS.length; i++) {
      if (score >= TIERS[i].min) return TIERS[i];
    }
    return TIERS[TIERS.length - 1];
  }

  /* --------------------------- аура одного матча -------------------------- */

  /**
   * @param {object} m матч в нашем формате
   * @returns {{score:number, reasons:Array, tier:object}}
   */
  function forMatch(m) {
    if (!m) return { score: 0, reasons: [], tier: tier(0) };

    var kills = Number(m.kills) || 0;
    var deaths = Number(m.deaths) || 0;
    var kd = Number(m.kd) || (deaths ? kills / deaths : kills);
    var adr = Number(m.adr) || 0;
    var hs = Number(m.hs) || 0;
    var entry = Number(m.entryKills) || 0;
    var mvps = Number(m.mvps) || 0;
    var ud = Number(m.utilityDamage) || 0;
    var triples = Number(m.tripleKills) || 0;
    var quadros = Number(m.quadroKills) || 0;
    var pentas = Number(m.pentaKills) || 0;

    var reasons = [];
    function add(label, value, note) {
      if (!value) return;
      reasons.push({ label: label, value: r(value), note: note || "" });
    }

    // K/D — основной вклад
    var kdPart = clamp((kd - 1) * 180, -200, 200);
    add(
      "K/D " + kd.toFixed(2),
      kdPart,
      kd >= 1.3 ? "убиваешь почти вдвое больше, чем умираешь"
        : kd >= 1.1 ? "перевес по фрагам"
        : kd < 0.8 ? "умираешь чаще, чем убиваешь"
        : "примерный паритет"
    );

    // Урон за раунд
    if (adr) {
      add(
        "ADR " + r(adr),
        clamp((adr - 72) * 1.8, -90, 90),
        adr >= 95 ? "очень много урона за раунд"
          : adr >= 82 ? "рабочий урон"
          : adr < 60 ? "почти не наносишь урон"
          : "урон ниже среднего"
      );
    }

    // Хедшоты
    if (hs) {
      add(
        "HS " + r(hs) + "%",
        clamp((hs - 42) * 1.2, -30, 30),
        hs >= 52 ? "чистые хедшоты" : hs < 34 ? "стрельба в тело" : "обычная точность"
      );
    }

    // Входы в раунд
    add("Entry " + entry, entry * 8, entry >= 3 ? "открываешь раунды для команды" : "");

    // MVP
    add("MVP " + mvps, mvps * 6, mvps >= 4 ? "тащишь раунды" : "");

    // Гранаты
    if (ud) {
      add(
        "Гранаты " + r(ud),
        clamp((ud - 130) * 0.25, -30, 30),
        ud >= 220 ? "гранаты реально работают" : ud < 90 ? "гранаты летят в молоко" : ""
      );
    }

    // Мультикиллы
    var multi = triples * 5 + quadros * 12 + pentas * 30;
    if (multi) {
      add("Мультикиллы", multi, pentas ? "ЭЙС" : quadros ? "квадра-килл" : "трипл");
    }

    // Результат матча
    add(m.result === "win" ? "Победа" : "Поражение", m.result === "win" ? 60 : -50,
      m.result === "win" ? "команда забрала матч" : "минус за проигранный матч");

    var score = r(reasons.reduce(function (s, x) { return s + x.value; }, 0));

    // Сортируем: сначала то, что сильнее всего повлияло
    reasons.sort(function (a, b) { return Math.abs(b.value) - Math.abs(a.value); });

    return { score: score, reasons: reasons, tier: tier(score) };
  }

  /* --------------------------- аура по демке ------------------------------ */

  /** Аура по report.json от demo_analyzer.py */
  function forReport(report) {
    if (!report) return { score: 0, reasons: [], tier: tier(0) };
    var s = report.summary || {};
    var u = report.utility || {};
    var early = report.early_deaths || {};
    var reasons = [];

    var kd = Number(s.kd) || 1;
    reasons.push({
      label: "K/D " + kd.toFixed(2),
      value: r(clamp((kd - 1) * 180, -200, 200)),
      note: kd >= 1.15 ? "перевес по фрагам" : kd < 0.85 ? "умираешь чаще, чем убиваешь" : "паритет",
    });

    var adr = Number(s.adr) || 0;
    if (adr) reasons.push({
      label: "ADR " + r(adr),
      value: r(clamp((adr - 72) * 1.8, -90, 90)),
      note: adr >= 85 ? "рабочий урон" : "мало урона",
    });

    var hs = Number(s.hs_pct) || 0;
    if (hs) reasons.push({
      label: "HS " + r(hs) + "%",
      value: r(clamp((hs - 42) * 1.2, -30, 30)),
      note: hs >= 50 ? "чистые хедшоты" : "",
    });

    var unused = u.unused_at_death;
    if (unused !== undefined && unused !== null) {
      reasons.push({
        label: "Не брошено гранат: " + unused,
        value: -Math.min(40, unused * 4),
        note: "умер с гранатами в инвентаре",
      });
    }

    var ct = early.ct_pct;
    if (ct !== undefined && ct !== null && ct > 20) {
      reasons.push({
        label: "Ранние смерти CT: " + r(ct) + "%",
        value: -Math.min(45, r((ct - 20) * 1.6)),
        note: "пики без информации в первые 20 секунд",
      });
    }

    var ud = Number(u.damage) || 0;
    if (ud) reasons.push({
      label: "Гранаты " + r(ud),
      value: r(clamp((ud - 130) * 0.25, -30, 30)),
      note: ud >= 200 ? "гранаты работают" : "мало урона от гранат",
    });

    var score = r(reasons.reduce(function (acc, x) { return acc + x.value; }, 0));
    reasons.sort(function (a, b) { return Math.abs(b.value) - Math.abs(a.value); });
    return { score: score, reasons: reasons, tier: tier(score) };
  }

  /* ----------------------------- общая аура ------------------------------- */

  function avg(list) {
    if (!list.length) return 0;
    return list.reduce(function (s, x) { return s + x; }, 0) / list.length;
  }

  function overall(matches) {
    var arr = (matches || []).slice().sort(function (a, b) { return new Date(a.date) - new Date(b.date); });
    var scored = arr.map(function (m) {
      var a = forMatch(m);
      return { match: m, aura: a };
    });

    if (!scored.length) {
      return { score: 0, tier: tier(0), matches: 0, reasons: [], series: [], best: null, worst: null, top: [], bottom: [], delta: 0 };
    }

    var scores = scored.map(function (x) { return x.aura.score; });
    var score = r(avg(scores));

    // Последние 10 против предыдущих 10 — «аура растёт или падает»
    var last10 = scores.slice(-10);
    var prev10 = scores.slice(-20, -10);
    var delta = prev10.length ? r(avg(last10) - avg(prev10)) : 0;

    var sortedByAura = scored.slice().sort(function (a, b) { return b.aura.score - a.aura.score; });

    // Общие причины: усредняем вклад каждого типа по всем матчам
    var agg = {};
    var resultSum = 0;
    scored.forEach(function (x) {
      x.aura.reasons.forEach(function (rs) {
        if (rs.label === "Победа" || rs.label === "Поражение") { resultSum += rs.value; return; }
        var key = rs.label.replace(/[-\d.,%\s]+$/, "").trim() || rs.label;
        if (!agg[key]) agg[key] = { label: key, value: 0 };
        agg[key].value += rs.value;
      });
    });

    var n = scored.length;
    var winrate = Math.round(100 * arr.filter(function (m) { return m.result === "win"; }).length / n);

    var reasons = Object.keys(agg).map(function (k) {
      return { label: agg[k].label, value: Math.round(agg[k].value / n), note: "" };
    });
    reasons.push({
      label: "Результат матчей",
      value: Math.round(resultSum / n),
      note: "винрейт " + winrate + "%",
    });
    reasons.sort(function (a, b) { return Math.abs(b.value) - Math.abs(a.value); });

    return {
      score: score,
      tier: tier(score),
      matches: scored.length,
      delta: delta,
      series: scores.slice(-20),
      best: sortedByAura[0],
      worst: sortedByAura[sortedByAura.length - 1],
      top: sortedByAura.slice(0, 3),
      bottom: sortedByAura.slice(-3).reverse(),
      reasons: reasons,
    };
  }

  /* --------------------------- мини-спарклайн ----------------------------- */

  /** SVG-спарклайн ауры по матчам (строкой, вставляется в innerHTML) */
  function sparkline(values, opts) {
    opts = opts || {};
    var w = opts.width || 220;
    var h = opts.height || 46;
    var pad = 4;
    if (!values || values.length < 2) {
      return '<svg viewBox="0 0 ' + w + ' ' + h + '" width="100%" height="100%"></svg>';
    }

    var min = Math.min.apply(null, values.concat([0]));
    var max = Math.max.apply(null, values.concat([0]));
    var span = max - min || 1;
    var x = function (i) { return pad + (i / (values.length - 1)) * (w - pad * 2); };
    var y = function (v) { return pad + (1 - (v - min) / span) * (h - pad * 2); };

    var line = values.map(function (v, i) { return (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1); }).join(" ");
    var area = line + " L" + x(values.length - 1).toFixed(1) + " " + (h - pad) + " L" + pad + " " + (h - pad) + " Z";
    var zeroY = y(0).toFixed(1);
    var lastX = x(values.length - 1);
    var lastY = y(values[values.length - 1]);

    var color = opts.color || "#ff5500";
    var gid = "auraSpark" + Math.random().toString(36).slice(2, 7);

    return '<svg viewBox="0 0 ' + w + " " + h + '" width="100%" height="100%" preserveAspectRatio="none">' +
      '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0" stop-color="' + color + '" stop-opacity=".35"/>' +
        '<stop offset="1" stop-color="' + color + '" stop-opacity="0"/>' +
      "</linearGradient></defs>" +
      '<line x1="0" x2="' + w + '" y1="' + zeroY + '" y2="' + zeroY + '" stroke="#2a2a34" stroke-width="1" stroke-dasharray="3 4"/>' +
      '<path d="' + area + '" fill="url(#' + gid + ')"/>' +
      '<path d="' + line + '" fill="none" stroke="' + color + '" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>' +
      '<circle cx="' + lastX.toFixed(1) + '" cy="' + lastY.toFixed(1) + '" r="2.6" fill="' + color + '"/>' +
      "</svg>";
  }

  CS2.Aura = {
    forMatch: forMatch,
    forReport: forReport,
    overall: overall,
    tier: tier,
    sparkline: sparkline,
    TIERS: TIERS,
  };
})(window.CS2);
