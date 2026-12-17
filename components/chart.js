import { ASSETS, TIMEFRAMES, getOHLCV } from "../data/markets.js";

const activeCharts = new Set();

export function destroyAllCharts() {
  for (const cleanup of activeCharts) {
    cleanup();
  }
  activeCharts.clear();
}

export function mountCandlestickTerminal(container, options = {}) {
  if (!container) return;

  const {
    initialAsset = "SPX",
    initialTf = "1D",
    mode = "widget", // "widget" | "full" | "compact"
    t = k => k,
    onOpenFull = null
  } = options;

  let currentAsset = initialAsset;
  let currentTf = initialTf;

  const height = mode === "full" ? 420 : mode === "compact" ? 240 : 320;
  const uid = `tv_${Math.random().toString(36).slice(2, 9)}`;

  container.innerHTML = `
    <div class="chart-shell bg-[#0F172A] border border-[#1E293B] rounded-lg overflow-hidden shadow-lg text-[#E2E8F0]">
      <!-- Header -->
      <div class="px-4 py-3 border-b border-[#1E293B] bg-[#0F172A] flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2 min-w-0">
          <span class="w-2 h-2 rounded-full bg-[#10B981] shrink-0"></span>
          <span class="font-bold text-[14px] text-white truncate">${t("liveTerminal")}</span>
        </div>
        <div class="flex items-center gap-2">
          <span class="mono text-[10px] px-2 py-0.5 rounded bg-[#1E293B] text-[#CBD5E1] font-medium">${t("sample")}</span>
          ${onOpenFull ? `<button type="button" id="${uid}_open" class="text-[12px] font-semibold text-[#38BDF8] hover:text-white hover:underline flex items-center gap-1 shrink-0">${t("openTerminal")} <i data-lucide="arrow-up-right" class="w-3.5 h-3.5"></i></button>` : ""}
        </div>
      </div>

      <!-- Asset Switcher & Timeframes -->
      <div class="px-4 py-2.5 border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-2 bg-[#0F172A] min-w-0">
        <div class="flex flex-wrap items-center gap-1.5 min-w-0 max-w-full" id="${uid}_assets">
          ${ASSETS.map(a => `
            <button type="button" data-asset="${a.id}" class="asset-tab ${a.id === currentAsset ? "active" : ""}">
              ${mode === "compact" ? a.symbol : `${a.name} (${a.symbol})`}
            </button>
          `).join("")}
        </div>
        <div class="flex items-center gap-1 bg-[#1E293B] p-0.5 rounded-md border border-[#334155]" id="${uid}_tfs">
          ${TIMEFRAMES.map(tf => `
            <button type="button" data-tf="${tf.id}" class="tf-btn mono ${tf.id === currentTf ? "active" : ""}">${tf.label}</button>
          `).join("")}
        </div>
      </div>

      <!-- Live OHLCV Crosshair Readout Bar -->
      <div class="px-4 py-2 bg-[#0F172A] border-b border-[#1E293B] flex flex-wrap items-center justify-between gap-3 text-[12px] mono" id="${uid}_ohlc"></div>

      <!-- Chart Canvas Container -->
      <div id="${uid}_canvas" class="chart-canvas-host" style="height:${height}px;width:100%;position:relative;background:#0F172A;"></div>
    </div>
  `;

  const chartHost = container.querySelector(`#${uid}_canvas`);
  const ohlcBar = container.querySelector(`#${uid}_ohlc`);
  const assetsWrap = container.querySelector(`#${uid}_assets`);
  const tfsWrap = container.querySelector(`#${uid}_tfs`);
  const openBtn = container.querySelector(`#${uid}_open`);

  if (openBtn && onOpenFull) {
    openBtn.addEventListener("click", () => onOpenFull(currentAsset));
  }

  let chart = null;
  let candleSeries = null;
  let volumeSeries = null;
  let resizeObserver = null;
  let resizeRaf = 0;
  let lastRender = null;

  function formatNum(val, dec) {
    return Number(val).toLocaleString("en-US", {
      minimumFractionDigits: dec,
      maximumFractionDigits: dec
    });
  }

  function updateOHLCReadout(bar, summary, asset, volValue = null) {
    const d = asset.decimals;
    const isUp = bar.close >= bar.open;
    const pct = (((bar.close - bar.open) / bar.open) * 100).toFixed(2);
    const pctColor = isUp ? "text-[#10B981]" : "text-[#EF4444]";
    const sign = Number(pct) >= 0 ? "+" : "";
    const volText = volValue !== null ? `<span>Vol <b class="text-white">${Number(volValue).toLocaleString("en-US")}</b></span>` : "";

    ohlcBar.innerHTML = `
      <div class="flex items-center gap-2">
        <span class="font-bold text-white">${asset.symbol}</span>
        <span class="font-bold text-[13px] ${pctColor}">${formatNum(bar.close, d)}</span>
        <span class="pill ${isUp ? "up" : "dn"}">${sign}${pct}%</span>
      </div>
      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[#94A3B8]">
        <span>O <b class="text-white">${formatNum(bar.open, d)}</b></span>
        <span>H <b class="text-[#10B981]">${formatNum(bar.high, d)}</b></span>
        <span>L <b class="text-[#EF4444]">${formatNum(bar.low, d)}</b></span>
        <span>C <b class="text-white">${formatNum(bar.close, d)}</b></span>
        ${volText}
      </div>
    `;
  }

  function renderData() {
    const data = getOHLCV(currentAsset, currentTf);
    const { candles, volumes, asset, summary } = data;
    const lastBar = candles[candles.length - 1];
    const lastVol = volumes[volumes.length - 1]?.value ?? null;
    lastRender = { candles, asset };
    updateOHLCReadout(lastBar, summary, asset, lastVol);

    if (window.LightweightCharts && chart) {
      candleSeries.applyOptions({
        priceFormat: {
          type: "price",
          precision: asset.decimals,
          minMove: 1 / Math.pow(10, asset.decimals)
        }
      });
      candleSeries.setData(candles);
      volumeSeries.setData(volumes);
      chart.timeScale().fitContent();
    } else {
      renderCanvasFallback(chartHost, candles, asset);
    }
  }

  if (window.LightweightCharts) {
    chart = window.LightweightCharts.createChart(chartHost, {
      width: chartHost.clientWidth || 600,
      height,
      layout: {
        background: { type: "solid", color: "#0F172A" },
        textColor: "#94A3B8",
        fontFamily: "'JetBrains Mono', monospace",
        fontSize: 11
      },
      grid: {
        vertLines: { color: "#1E293B" },
        horzLines: { color: "#1E293B" }
      },
      crosshair: {
        mode: window.LightweightCharts.CrosshairMode.Normal,
        vertLine: { color: "#64748B", width: 1, style: 2, labelBackgroundColor: "#1D4ED8" },
        horzLine: { color: "#64748B", width: 1, style: 2, labelBackgroundColor: "#1D4ED8" }
      },
      rightPriceScale: {
        borderColor: "#1E293B",
        scaleMargins: { top: 0.1, bottom: 0.24 }
      },
      timeScale: {
        borderColor: "#1E293B",
        timeVisible: currentTf === "1H" || currentTf === "4H",
        secondsVisible: false
      }
    });

    candleSeries = chart.addCandlestickSeries({
      upColor: "#10B981",
      downColor: "#EF4444",
      borderVisible: false,
      wickUpColor: "#10B981",
      wickDownColor: "#EF4444"
    });

    volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: "volume" },
      priceScaleId: "",
      scaleMargins: { top: 0.8, bottom: 0 }
    });

    chart.subscribeCrosshairMove(param => {
      const data = getOHLCV(currentAsset, currentTf);
      if (!param || !param.time || !param.seriesData) {
        const lastBar = data.candles[data.candles.length - 1];
        const lastVol = data.volumes[data.volumes.length - 1]?.value ?? null;
        updateOHLCReadout(lastBar, data.summary, data.asset, lastVol);
        return;
      }
      const bar = param.seriesData.get(candleSeries);
      const vol = param.seriesData.get(volumeSeries);
      if (bar) {
        updateOHLCReadout(bar, data.summary, data.asset, vol?.value ?? null);
      }
    });

  }

  // Debounced with requestAnimationFrame so resizing stays smooth at 60fps
  const scheduleResize = () => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      const w = chartHost.clientWidth;
      if (w <= 0) return;
      if (chart) {
        chart.applyOptions({ width: Math.floor(w) });
      } else if (lastRender) {
        renderCanvasFallback(chartHost, lastRender.candles, lastRender.asset);
      }
    });
  };

  if (typeof ResizeObserver !== "undefined") {
    resizeObserver = new ResizeObserver(scheduleResize);
    resizeObserver.observe(chartHost);
  } else {
    window.addEventListener("resize", scheduleResize, { passive: true });
  }

  assetsWrap.addEventListener("click", e => {
    const btn = e.target.closest("[data-asset]");
    if (!btn) return;
    currentAsset = btn.dataset.asset;
    assetsWrap.querySelectorAll("[data-asset]").forEach(el => {
      el.classList.toggle("active", el.dataset.asset === currentAsset);
    });
    renderData();
  });

  tfsWrap.addEventListener("click", e => {
    const btn = e.target.closest("[data-tf]");
    if (!btn) return;
    currentTf = btn.dataset.tf;
    tfsWrap.querySelectorAll("[data-tf]").forEach(el => {
      el.classList.toggle("active", el.dataset.tf === currentTf);
    });
    if (chart) {
      chart.applyOptions({
        timeScale: { timeVisible: currentTf === "1H" || currentTf === "4H" }
      });
    }
    renderData();
  });

  renderData();

  if (window.lucide) {
    window.lucide.createIcons({ root: container });
  }

  const cleanup = () => {
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    resizeRaf = 0;
    if (resizeObserver) resizeObserver.disconnect();
    else window.removeEventListener("resize", scheduleResize);
    if (chart) {
      chart.remove();
      chart = null;
    }
  };
  activeCharts.add(cleanup);

  return {
    setAsset(assetId) {
      currentAsset = assetId;
      assetsWrap.querySelectorAll("[data-asset]").forEach(el => {
        el.classList.toggle("active", el.dataset.asset === currentAsset);
      });
      renderData();
    },
    destroy: cleanup
  };
}

function renderCanvasFallback(host, candles, asset) {
  host.innerHTML = `<canvas style="width:100%;height:100%;display:block;"></canvas>`;
  const canvas = host.querySelector("canvas");
  const w = host.clientWidth || 600;
  const h = host.clientHeight || 300;
  canvas.width = w * 2;
  canvas.height = h * 2;
  const ctx = canvas.getContext("2d");
  ctx.scale(2, 2);
  ctx.fillStyle = "#0F172A";
  ctx.fillRect(0, 0, w, h);

  let min = Infinity, max = -Infinity;
  for (const c of candles) {
    if (c.low < min) min = c.low;
    if (c.high > max) max = c.high;
  }
  const pad = 16;
  const step = (w - pad * 2) / candles.length;
  const scaleY = v => h - pad - ((v - min) / (max - min || 1)) * (h - pad * 2);

  ctx.strokeStyle = "#1E293B";
  ctx.lineWidth = 1;
  for (let i = 1; i <= 4; i++) {
    const y = (h / 5) * i;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  candles.forEach((c, i) => {
    const x = pad + i * step + step / 2;
    const isUp = c.close >= c.open;
    const color = isUp ? "#10B981" : "#EF4444";
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x, scaleY(c.high));
    ctx.lineTo(x, scaleY(c.low));
    ctx.stroke();

    const top = scaleY(Math.max(c.open, c.close));
    const bot = scaleY(Math.min(c.open, c.close));
    const bw = Math.max(2, step * 0.65);
    ctx.fillRect(x - bw / 2, top, bw, Math.max(1.5, bot - top));
  });
}
