/* =========================================================================
   ГРАФИК ELO — собственный SVG-рендер (без Chart.js и любых CDN).
   Почему свой: полный контроль над стилем, нулевые зависимости, работает
   офлайн и на GitHub Pages, весит меньше любого графика-библиотеки.

   Использование:
     var chart = CS2.Chart.create(svgEl, tooltipEl);
     chart.render(matches, { targetElo: 2001 });
     // matches — хронологический массив (старые → новые)
   ========================================================================= */

window.CS2 = window.CS2 || {};

(function (CS2) {
  "use strict";

  var NS = "http://www.w3.org/2000/svg";
  var util = CS2.util;

  function el(name, attrs) {
    var node = document.createElementNS(NS, name);
    if (attrs) Object.keys(attrs).forEach(function (k) { node.setAttribute(k, attrs[k]); });
    return node;
  }

  function create(svg, tooltip) {
    if (!svg) return { render: function () {} };

    var state = {
      matches: [],
      series: [],
      geometry: null,
      hoverIndex: -1,
    };

    var layerGrid, layerArea, layerLine, layerLevels, layerPoints, layerHover, overlay, defsNode;

    function ensureLayers() {
      if (layerGrid) return;
      layerGrid = el("g", { class: "ch-grid" });
      layerLevels = el("g", { class: "ch-levels" });
      layerArea = el("g", { class: "ch-area" });
      layerLine = el("g", { class: "ch-line" });
      layerPoints = el("g", { class: "ch-points" });
      layerHover = el("g", { class: "ch-hover", opacity: "0" });
      overlay = el("rect", { fill: "transparent", style: "cursor:crosshair" });

      svg.appendChild(layerGrid);
      svg.appendChild(layerLevels);
      svg.appendChild(layerArea);
      svg.appendChild(layerLine);
      svg.appendChild(layerPoints);
      svg.appendChild(layerHover);
      svg.appendChild(overlay);

      overlay.addEventListener("pointermove", onMove);
      overlay.addEventListener("pointerleave", onLeave);
      overlay.addEventListener("pointerdown", onMove);
      window.addEventListener("resize", util.debounce(function () { render(state.matches, state.opts); }, 120));
    }

    /* ---------------------------- построение ------------------------------ */

    function render(matches, opts) {
      ensureLayers();
      state.matches = matches || [];
      state.opts = opts || state.opts || {};

      var box = svg.getBoundingClientRect();
      var W = Math.max(320, box.width || 800);
      var H = Math.max(160, box.height || 260);

      svg.setAttribute("viewBox", "0 0 " + W + " " + H);
      svg.setAttribute("preserveAspectRatio", "none");

      // Чистим содержимое слоёв, но НЕ сами слои: на overlay висят обработчики
      [layerGrid, layerLevels, layerArea, layerLine, layerPoints, layerHover].forEach(function (g) {
        while (g.firstChild) g.removeChild(g.firstChild);
      });
      if (defsNode && defsNode.parentNode) defsNode.parentNode.removeChild(defsNode);
      layerHover.setAttribute("opacity", "0");
      if (tooltip) tooltip.hidden = true;
      state.hoverIndex = -1;

      var pad = { top: 22, right: 52, bottom: 28, left: 46 };
      var innerW = W - pad.left - pad.right;
      var innerH = H - pad.top - pad.bottom;

      var series = state.matches
        .filter(function (m) { return m.eloAfter !== null && m.eloAfter !== undefined && !isNaN(m.eloAfter); })
        .map(function (m) {
          return {
            elo: Math.round(m.eloAfter),
            date: m.date,
            map: m.mapName || CS2.prettifyMap(m.map),
            result: m.result,
            delta: m.eloDelta,
            kd: m.kd,
          };
        });

      if (!series.length) {
        var empty = el("text", {
          x: W / 2, y: H / 2, "text-anchor": "middle",
          fill: "#55555f", "font-size": "12", "font-family": "Inter, sans-serif",
        });
        empty.textContent = "Нет данных для графика";
        layerGrid.appendChild(empty);
        return;
      }

      state.series = series;

      var min = Math.min.apply(null, series.map(function (d) { return d.elo; }));
      var max = Math.max.apply(null, series.map(function (d) { return d.elo; }));
      var padY = Math.max(24, (max - min) * 0.14);
      var yMin = Math.floor((min - padY) / 25) * 25;
      var yMax = Math.ceil((max + padY) / 25) * 25;
      if (yMax - yMin < 100) { yMax += 50; yMin -= 50; }

      function xAt(i) {
        return pad.left + (series.length === 1 ? innerW / 2 : (i / (series.length - 1)) * innerW);
      }
      function yAt(v) {
        return pad.top + innerH - ((v - yMin) / (yMax - yMin)) * innerH;
      }

      state.geometry = { pad: pad, W: W, H: H, xAt: xAt, yAt: yAt, yMin: yMin, yMax: yMax };

      /* --- горизонтальная сетка + подписи Elo --- */
      var tickCount = 4;
      var tickStep = Math.pow(10, Math.floor(Math.log10((yMax - yMin) / tickCount)));
      // шаг из «круглых» значений: 25 / 50 / 100 / 250
      [25, 50, 100, 250, 500].some(function (s) {
        if ((yMax - yMin) / s <= 6) { tickStep = s; return true; }
        return false;
      });

      var firstTick = Math.ceil(yMin / tickStep) * tickStep;
      for (var v = firstTick; v <= yMax; v += tickStep) {
        var y = yAt(v);
        layerGrid.appendChild(el("line", {
          x1: pad.left, x2: W - pad.right, y1: y, y2: y,
          stroke: "#1f1f27", "stroke-width": "1",
          "stroke-dasharray": v === firstTick ? "0" : "2 6",
        }));
        var label = el("text", {
          x: pad.left - 10, y: y + 3.5, "text-anchor": "end",
          fill: "#5b5b69", "font-size": "9.5",
          "font-family": "JetBrains Mono, monospace",
        });
        label.textContent = v;
        layerGrid.appendChild(label);
      }

      /* --- границы уровней FACEIT внутри диапазона --- */
      CS2.LEVELS.forEach(function (band) {
        var boundary = band.min;
        if (boundary <= yMin || boundary >= yMax) return;
        var y = yAt(boundary);
        layerLevels.appendChild(el("line", {
          x1: pad.left, x2: W - pad.right, y1: y, y2: y,
          stroke: "#33333f", "stroke-width": "1", "stroke-dasharray": "4 5",
        }));
        var lbl = el("text", {
          x: W - pad.right + 8, y: y + 3.5,
          fill: "#6b6b7b", "font-size": "9",
          "font-family": "JetBrains Mono, monospace", "letter-spacing": ".06em",
        });
        lbl.textContent = "LVL " + band.level;
        layerLevels.appendChild(lbl);
      });

      /* --- область под линией --- */
      var linePath = series.map(function (d, i) {
        return (i ? "L" : "M") + xAt(i).toFixed(2) + " " + yAt(d.elo).toFixed(2);
      }).join(" ");

      var areaPath = linePath +
        " L" + xAt(series.length - 1).toFixed(2) + " " + (pad.top + innerH) +
        " L" + xAt(0).toFixed(2) + " " + (pad.top + innerH) + " Z";

      var gradId = "eloAreaGrad";
      var defs = el("defs");
      var grad = el("linearGradient", { id: gradId, x1: "0", y1: "0", x2: "0", y2: "1" });
      grad.appendChild(el("stop", { offset: "0", "stop-color": "#ff5500", "stop-opacity": ".34" }));
      grad.appendChild(el("stop", { offset: "55%", "stop-color": "#ff2a55", "stop-opacity": ".10" }));
      grad.appendChild(el("stop", { offset: "100%", "stop-color": "#ff2a55", "stop-opacity": "0" }));
      defs.appendChild(grad);

      var lineGrad = el("linearGradient", { id: "eloLineGrad", x1: "0", y1: "0", x2: "1", y2: "0" });
      lineGrad.appendChild(el("stop", { offset: "0", "stop-color": "#ff8a3d" }));
      lineGrad.appendChild(el("stop", { offset: ".6", "stop-color": "#ff5500" }));
      lineGrad.appendChild(el("stop", { offset: "1", "stop-color": "#ff2a55" }));
      defs.appendChild(lineGrad);

      var glow = el("filter", { id: "eloGlow", x: "-20%", y: "-20%", width: "140%", height: "140%" });
      var blur = el("feGaussianBlur", { stdDeviation: "4", result: "b" });
      var merge = el("feMerge");
      merge.appendChild(el("feMergeNode", { in: "b" }));
      merge.appendChild(el("feMergeNode", { in: "SourceGraphic" }));
      glow.appendChild(blur); glow.appendChild(merge);
      defs.appendChild(glow);
      defsNode = defs;
      svg.insertBefore(defs, overlay);

      var area = el("path", { d: areaPath, fill: "url(#" + gradId + ")", opacity: "0" });
      layerArea.appendChild(area);

      var line = el("path", {
        d: linePath, fill: "none",
        stroke: "url(#eloLineGrad)", "stroke-width": "2",
        "stroke-linejoin": "round", "stroke-linecap": "round",
        filter: "url(#eloGlow)",
      });
      layerLine.appendChild(line);

      /* --- анимация появления --- */
      try {
        var len = line.getTotalLength();
        line.style.strokeDasharray = len;
        line.style.strokeDashoffset = len;
        // форсируем reflow, чтобы transition сработал
        void line.getBoundingClientRect();
        line.style.transition = "stroke-dashoffset .9s cubic-bezier(.22,.61,.36,1)";
        line.style.strokeDashoffset = "0";
      } catch (e) { /* getTotalLength недоступен — просто показываем линию */ }

      requestAnimationFrame(function () {
        area.style.transition = "opacity .7s ease";
        area.style.opacity = "1";
      });

      /* --- подписи дат по X --- */
      var xLabelIdx = series.length === 1 ? [0] : [0, Math.floor((series.length - 1) / 2), series.length - 1];
      xLabelIdx.forEach(function (i, n) {
        var t = el("text", {
          x: xAt(i), y: H - 8,
          "text-anchor": n === 0 ? "start" : n === xLabelIdx.length - 1 ? "end" : "middle",
          fill: "#55555f", "font-size": "9.5",
          "font-family": "JetBrains Mono, monospace",
        });
        t.textContent = util.fmtDate(series[i].date);
        layerGrid.appendChild(t);
      });

      /* --- финальная точка --- */
      var last = series[series.length - 1];
      var lx = xAt(series.length - 1), ly = yAt(last.elo);

      var pulse = el("circle", { cx: lx, cy: ly, r: "4", fill: "#ff5500", opacity: ".35" });
      pulse.appendChild(el("animate", {
        attributeName: "r", values: "4;13;4", dur: "2.6s", repeatCount: "indefinite",
      }));
      pulse.appendChild(el("animate", {
        attributeName: "opacity", values: ".35;0;.35", dur: "2.6s", repeatCount: "indefinite",
      }));
      layerPoints.appendChild(pulse);
      layerPoints.appendChild(el("circle", { cx: lx, cy: ly, r: "4.5", fill: "#ff5500", stroke: "#0a0a0c", "stroke-width": "2" }));
      layerPoints.appendChild(el("circle", { cx: lx, cy: ly, r: "1.6", fill: "#fff" }));

      /* --- ховер-слой --- */
      var vline = el("line", { y1: pad.top, y2: pad.top + innerH, stroke: "#ff5500", "stroke-width": "1", "stroke-dasharray": "3 4", opacity: ".55" });
      var hdot = el("circle", { r: "5", fill: "#0a0a0c", stroke: "#ff5500", "stroke-width": "2.5" });
      layerHover.appendChild(vline);
      layerHover.appendChild(hdot);

      overlay.setAttribute("x", pad.left);
      overlay.setAttribute("y", pad.top);
      overlay.setAttribute("width", innerW);
      overlay.setAttribute("height", innerH);

      state.hover = { vline: vline, dot: hdot };
    }

    /* ------------------------------- события ------------------------------- */

    function onMove(evt) {
      var g = state.geometry;
      if (!g || !state.series.length) return;
      var box = svg.getBoundingClientRect();
      var x = evt.clientX - box.left;
      var idx = 0;

      if (state.series.length > 1) {
        var innerW = g.W - g.pad.left - g.pad.right;
        var t = util.clamp((x - g.pad.left) / innerW, 0, 1);
        idx = Math.round(t * (state.series.length - 1));
      }
      idx = util.clamp(idx, 0, state.series.length - 1);
      if (idx === state.hoverIndex) return;
      state.hoverIndex = idx;

      var d = state.series[idx];
      var cx = g.xAt(idx);
      var cy = g.yAt(d.elo);

      if (state.hover) {
        state.hover.vline.setAttribute("x1", cx);
        state.hover.vline.setAttribute("x2", cx);
        state.hover.dot.setAttribute("cx", cx);
        state.hover.dot.setAttribute("cy", cy);
        layerHover.setAttribute("opacity", "1");
      }

      if (tooltip) {
        var positive = (d.delta || 0) >= 0;
        tooltip.hidden = false;
        tooltip.innerHTML =
          '<div class="chart-tooltip__map">' + util.escape(d.map) + "</div>" +
          '<div class="chart-tooltip__row"><span>Elo</span><span class="mono">' + d.elo + "</span></div>" +
          '<div class="chart-tooltip__row"><span>Матч</span><span class="mono" style="color:' +
          (positive ? "#4ff09b" : "#ff7b96") + '">' + util.signed(d.delta || 0) + "</span></div>" +
          '<div class="chart-tooltip__row"><span>K/D</span><span class="mono">' + util.num(d.kd, 2) + "</span></div>" +
          '<div class="chart-tooltip__row"><span>Дата</span><span class="mono">' + util.fmtDate(d.date) + "</span></div>";

        var wrapBox = svg.parentElement.getBoundingClientRect();
        var left = cx + (box.left - wrapBox.left);
        var top = cy + (box.top - wrapBox.top) - 14;
        // не даём тултипу уехать за края
        var tw = tooltip.offsetWidth || 150;
        left = util.clamp(left, tw / 2 + 6, wrapBox.width - tw / 2 - 6);
        tooltip.style.left = left + "px";
        tooltip.style.top = Math.max(tooltip.offsetHeight + 4, top) + "px";
      }
    }

    function onLeave() {
      state.hoverIndex = -1;
      if (layerHover) layerHover.setAttribute("opacity", "0");
      if (tooltip) tooltip.hidden = true;
    }

    return {
      render: render,
      destroy: function () { svg.innerHTML = ""; },
    };
  }

  CS2.Chart = { create: create };
})(window.CS2);
