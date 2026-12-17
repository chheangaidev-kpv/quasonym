export const ASSETS = [
  {
    id: "SPX",
    name: "S&P 500",
    symbol: "SPX",
    category: "US Equities",
    decimals: 2,
    basePrice: 5984.40,
    volatility: 0.0045,
    seed: 101
  },
  {
    id: "NDX",
    name: "Nasdaq 100",
    symbol: "NDX",
    category: "Tech Index",
    decimals: 2,
    basePrice: 21340.80,
    volatility: 0.0068,
    seed: 202
  },
  {
    id: "EURUSD",
    name: "EUR/USD",
    symbol: "EUR/USD",
    category: "Forex",
    decimals: 4,
    basePrice: 1.0542,
    volatility: 0.0018,
    seed: 303
  },
  {
    id: "XAUUSD",
    name: "Gold",
    symbol: "XAU/USD",
    category: "Commodities",
    decimals: 2,
    basePrice: 2658.50,
    volatility: 0.0052,
    seed: 404
  },
  {
    id: "BTCUSD",
    name: "Bitcoin",
    symbol: "BTC/USD",
    category: "Digital Assets",
    decimals: 2,
    basePrice: 98420.00,
    volatility: 0.0165,
    seed: 505
  }
];

export const TIMEFRAMES = [
  { id: "1H", label: "1H", stepSec: 3600, bars: 90, volMult: 0.45 },
  { id: "4H", label: "4H", stepSec: 14400, bars: 90, volMult: 0.75 },
  { id: "1D", label: "1D", stepSec: 86400, bars: 100, volMult: 1.0 },
  { id: "1W", label: "1W", stepSec: 604800, bars: 80, volMult: 1.8 }
];

function createRng(seed) {
  let s = seed * 9973 + 17;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const cache = new Map();

export function getOHLCV(assetId, tfId = "1D") {
  const key = `${assetId}_${tfId}`;
  if (cache.has(key)) return cache.get(key);

  const asset = ASSETS.find(a => a.id === assetId) || ASSETS[0];
  const tf = TIMEFRAMES.find(t => t.id === tfId) || TIMEFRAMES[2];
  const rng = createRng(asset.seed + tf.stepSec);

  const candles = [];
  const volumes = [];
  const nowSec = Math.floor(Date.UTC(2026, 11, 16, 14, 0, 0) / 1000);
  const startSec = nowSec - tf.bars * tf.stepSec;

  let price = asset.basePrice * (0.94 + rng() * 0.04);
  const volScale = asset.volatility * tf.volMult;

  for (let i = 0; i < tf.bars; i++) {
    const time = startSec + i * tf.stepSec;
    const drift = (rng() - 0.475) * volScale;
    const open = price;
    const close = Math.max(open * (1 + drift), open * 0.5);

    const wickUp = rng() * volScale * 0.65;
    const wickDn = rng() * volScale * 0.65;
    const high = Math.max(open, close) * (1 + wickUp);
    const low = Math.min(open, close) * (1 - wickDn);

    const round = v => Number(v.toFixed(asset.decimals));
    const isUp = close >= open;

    candles.push({
      time,
      open: round(open),
      high: round(high),
      low: round(low),
      close: round(close)
    });

    const baseVol = asset.id === "BTCUSD" ? 4500 : asset.id === "EURUSD" ? 12000 : 8500;
    const vol = Math.round(baseVol * (0.45 + rng() * 1.35) * (1 + Math.abs(drift) * 40));

    volumes.push({
      time,
      value: vol,
      color: isUp ? "rgba(16, 185, 129, 0.38)" : "rgba(239, 68, 68, 0.38)"
    });

    price = close;
  }

  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const changeAbs = last.close - prev.close;
  const changePct = (changeAbs / prev.close) * 100;

  let periodHigh = -Infinity;
  let periodLow = Infinity;
  for (const c of candles) {
    if (c.high > periodHigh) periodHigh = c.high;
    if (c.low < periodLow) periodLow = c.low;
  }

  const result = {
    asset,
    tf,
    candles,
    volumes,
    summary: {
      last: last.close,
      open: last.open,
      high: last.high,
      low: last.low,
      prevClose: prev.close,
      changeAbs: Number(changeAbs.toFixed(asset.decimals)),
      changePct: Number(changePct.toFixed(2)),
      periodHigh: Number(periodHigh.toFixed(asset.decimals)),
      periodLow: Number(periodLow.toFixed(asset.decimals))
    }
  };

  cache.set(key, result);
  return result;
}
