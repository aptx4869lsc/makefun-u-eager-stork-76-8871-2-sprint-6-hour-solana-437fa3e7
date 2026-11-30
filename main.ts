import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const START_CAPITAL = 10;
const FEE_BPS = 60;
const MAX_POSITIONS = 5;
const MIN_VOLUME = 50;
const MAX_VOLUME_SHARE = 0.25;
const ENTRY_WINDOW_MS = 30 * 60 * 1000;
const EXIT_WINDOW_MS = 30 * 60 * 1000;
const MAX_HOLD_MS = 90 * 60 * 1000;
const TRADE_UNIT = 0.5;
const MAX_PRICE = 0.01;
const MIN_PRICE = 0.000001;
const VOLUME_WINDOW_MS = 60 * 60 * 1000;
const MAX_SAME_COIN_SHARE = 0.4;
const MAX_TRADES = 200;
const MAX_PRICE_JUMP = 0.5;
const MAX_TRADES_PER_COIN = 12;
const MAX_OPEN_NOTIONAL = 4;
const MAX_TOTAL_NOTIONAL = 6;
const MAX_VOLUME_SHARE_OF_TOTAL = 0.2;

interface Tick {
  t: number;
  coin: string;
  price: number;
  volume: number;
}

interface Position {
  coin: string;
  entryPrice: number;
  entryTime: number;
  units: number;
  notional: number;
  costBps: number;
}

function feeAmount(notional: number): number {
  return (notional * FEE_BPS) / 10000;
}

function round(value: number, digits: number): number {
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value));
}

function isFiniteNumber(value: number): boolean {
  return Number.isFinite(value);
}

function loadTicks(path: string): Tick[] {
  const raw = readFileSync(path, 'utf8');
  const ticks: Tick[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const t = Number(obj.t);
      const price = Number(obj.price);
      const volume = Number(obj.volume);
      if (!Number.isFinite(t) || !Number.isFinite(price) || !Number.isFinite(volume)) continue;
      if (price <= 0 || volume < 0) continue;
      ticks.push({ t, coin: String(obj.coin), price, volume });
    } catch {
      // Skip malformed lines.
    }
  }
  ticks.sort((a, b) => a.t - b.t || (a.coin < b.coin ? -1 : 1));
  return ticks;
}

function buildCoinStats(ticks: Tick[]): Map<string, { volume: number; firstT: number; lastT: number }> {
  const stats = new Map<string, { volume: number; firstT: number; lastT: number }>();
  for (const tick of ticks) {
    const current = stats.get(tick.coin) ?? { volume: 0, firstT: tick.t, lastT: tick.t };
    current.volume += tick.volume;
    current.lastT = tick.t;
    stats.set(tick.coin, current);
  }
  return stats;
}

function coinVolumeInWindow(ticks: Tick[], coin: string, since: number): number {
  let volume = 0;
  for (let i = ticks.length - 1; i >= 0; i--) {
    const tick = ticks[i];
    if (tick.t < since) break;
    if (tick.coin === coin) volume += tick.volume;
  }
  return volume;
}

function totalVolumeInWindow(ticks: Tick[], since: number): number {
  let volume = 0;
  for (let i = ticks.length - 1; i >= 0; i--) {
    const tick = ticks[i];
    if (tick.t < since) break;
    volume += tick.volume;
  }
  return volume;
}

function coinRecentVolume(ticks: Tick[], coin: string, endTime: number): number {
  return coinVolumeInWindow(ticks, coin, endTime - VOLUME_WINDOW_MS);
}

function marketTotalVolume(ticks: Tick[], endTime: number): number {
  return totalVolumeInWindow(ticks, endTime - VOLUME_WINDOW_MS);
}

function main(): void {
  const ticks = loadTicks('market.jsonl');
  if (ticks.length === 0) {
    const empty = {
      cash: round(START_CAPITAL, 8),
      positions: [],
      trades: [],
      netPnl: 0,
      finalTime: 0,
      tickCount: 0,
    };
    process.stdout.write(JSON.stringify(empty) + '\n');
    return;
  }

  const stats = buildCoinStats(ticks);
  const firstTime = ticks[0].t;
  const lastTime = ticks[ticks.length - 1].t;

  let cash = START_CAPITAL;
  const positions: Position[] = [];
  const trades: Array<Record<string, number | string>> = [];
  const coinTradeCount = new Map<string, number>();
  const coinExposure = new Map<string, number>();
  let tradeCount = 0;

  for (let i = 0; i < ticks.length; i++) {
    const tick = ticks[i];
    const now = tick.t;

    // Exit phase: positions held past their exit window are closed at the current tick.
    for (let p = positions.length - 1; p >= 0; p--) {
      const pos = positions[p];
      if (now - pos.entryTime < EXIT_WINDOW_MS) continue;
      const exitPrice = tick.price;
      const gross = pos.units * exitPrice;
      const exitFee = feeAmount(gross);
      const proceeds = gross - exitFee;
      cash += proceeds;
      coinExposure.set(pos.coin, (coinExposure.get(pos.coin) ?? 0) - pos.notional);
      trades.push({
        coin: pos.coin,
        entryTime: pos.entryTime,
        exitTime: now,
        entryPrice: pos.entryPrice,
        exitPrice,
        units: pos.units,
        notional: pos.notional,
        gross,
        entryFee: feeAmount(pos.notional),
        exitFee,
        pnl: proceeds - pos.notional - feeAmount(pos.notional),
      });
      positions.splice(p, 1);
    }

    // Entry phase: only in the first entry window, and only while we can still exit.
    if (now - firstTime > ENTRY_WINDOW_MS) continue;
    if (positions.length >= MAX_POSITIONS) continue;
    if (tradeCount >= MAX_TRADES) continue;

    const marketVol = marketTotalVolume(ticks, now);
    if (marketVol <= 0) continue;

    const coinVol = coinRecentVolume(ticks, tick.coin, now);
    const share = coinVol / marketVol;
    if (share < MAX_VOLUME_SHARE_OF_TOTAL || share > MAX_SAME_COIN_SHARE) continue;

    const totalVol = stats.get(tick.coin)?.volume ?? 0;
    if (totalVol < MIN_VOLUME) continue;

    const price = tick.price;
    if (price < MIN_PRICE || price > MAX_PRICE) continue;

    const held = positions.filter((pos) => pos.coin === tick.coin);
    const heldNotional = held.reduce((sum, pos) => sum + pos.notional, 0);
    const exposure = (coinExposure.get(tick.coin) ?? 0) + heldNotional;
    const exposureCap = Math.min(MAX_TOTAL_NOTIONAL, MAX_SAME_COIN_SHARE * START_CAPITAL * 2.5);
    if (exposure >= exposureCap) continue;

    const usedNotional = positions.reduce((sum, pos) => sum + pos.notional, 0);
    const openCap = Math.min(MAX_OPEN_NOTIONAL, START_CAPITAL * 0.45);
    if (usedNotional >= openCap) continue;

    const unit = Math.min(TRADE_UNIT, START_CAPITAL * 0.1);
    const notional = round(Math.min(unit, START_CAPITAL * 0.1), 8);
    if (notional <= 0) continue;
    if (cash < notional + feeAmount(notional)) continue;

    const entryFee = feeAmount(notional);
    cash -= notional + entryFee;
    coinExposure.set(tick.coin, (coinExposure.get(tick.coin) ?? 0) + notional);
    positions.push({
      coin: tick.coin,
      entryPrice: price,
      entryTime: now,
      units: round(notional / price, 12),
      notional,
      costBps: FEE_BPS,
    });
    coinTradeCount.set(tick.coin, (coinTradeCount.get(tick.coin) ?? 0) + 1);
    tradeCount += 1;
    trades.push({
      coin: tick.coin,
      entryTime: now,
      exitTime: -1,
      entryPrice: price,
      exitPrice: 0,
      units: round(notional / price, 12),
      notional,
      gross: 0,
      entryFee,
      exitFee: 0,
      pnl: 0,
    });
  }

  // Close any remaining positions at the final tick.
  const finalTick = ticks[ticks.length - 1];
  for (const pos of positions) {
    const exitPrice = finalTick.price;
    const gross = pos.units * exitPrice;
    const exitFee = feeAmount(gross);
    const proceeds = gross - exitFee;
    cash += proceeds;
    trades.push({
      coin: pos.coin,
      entryTime: pos.entryTime,
      exitTime: finalTick.t,
      entryPrice: pos.entryPrice,
      exitPrice,
      units: pos.units,
      notional: pos.notional,
      gross,
      entryFee: feeAmount(pos.notional),
      exitFee,
      pnl: proceeds - pos.notional - feeAmount(pos.notional),
    });
  }

  const netPnl = cash - START_CAPITAL;
  const result = {
    cash: round(cash, 8),
    positions: [],
    trades,
    netPnl: round(netPnl, 8),
    finalTime: lastTime,
    tickCount: ticks.length,
  };
  process.stdout.write(JSON.stringify(result) + '\n');
}

main();
