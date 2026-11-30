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
const MAX_SPREAD_BPS = 200;
const MIN_TICKS = 3;
const HOLD_SLOPE_MIN = 0.0;
const HOLD_SLOPE_MAX = 0.02;
const VOLUME_ACCEL_MIN = 0.0;
const VOLUME_ACCEL_MAX = 0.05;
const EXIT_SLIPPAGE_BPS = 100;
const ENTRY_SLIPPAGE_BPS = 100;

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
  qty: number;
  cost: number;
}

function fee(amount: number): number {
  return (amount * FEE_BPS) / 10000;
}

function loadTicks(): Tick[] {
  const raw = readFileSync('market.jsonl', 'utf8');
  const ticks: Tick[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Tick;
      if (typeof obj.t === 'number' && typeof obj.coin === 'string' && typeof obj.price === 'number' && typeof obj.volume === 'number') {
        ticks.push(obj);
      }
    } catch {
      // skip malformed line
    }
  }
  ticks.sort((a, b) => a.t - b.t || (a.coin < b.coin ? -1 : 1));
  return ticks;
}

function coinStats(ticks: Tick[], coin: string, now: number): { volume: number; slope: number; accel: number; spread: number; price: number } {
  const recent = ticks.filter((t) => t.coin === coin && t.t <= now && t.t > now - ENTRY_WINDOW_MS);
  if (recent.length < MIN_TICKS) return { volume: 0, slope: 0, accel: 0, spread: 0, price: 0 };
  const volume = recent.reduce((s, t) => s + t.volume, 0);
  const first = recent[0];
  const last = recent[recent.length - 1];
  const slope = last.price > 0 && first.price > 0 ? (last.price - first.price) / first.price : 0;
  const half = Math.floor(recent.length / 2);
  const firstHalf = recent.slice(0, half);
  const secondHalf = recent.slice(half);
  const firstVol = firstHalf.reduce((s, t) => s + t.volume, 0);
  const secondVol = secondHalf.reduce((s, t) => s + t.volume, 0);
  const accel = firstVol > 0 ? (secondVol - firstVol) / firstVol : 0;
  const prices = recent.map((t) => t.price);
  const spread = Math.max(...prices) - Math.min(...prices);
  return { volume, slope, accel, spread, price: last.price };
}

function main(): void {
  const ticks = loadTicks();
  if (ticks.length === 0) return;
  const startTime = ticks[0].t;
  const endTime = ticks[ticks.length - 1].t;
  const coins = Array.from(new Set(ticks.map((t) => t.coin))).sort();
  const positions: Position[] = [];
  let cash = START_CAPITAL;
  let pnl = 0;
  const seenCoins = new Set<string>();

  for (const tick of ticks) {
    const now = tick.t;
    // exit positions
    for (let i = positions.length - 1; i >= 0; i--) {
      const pos = positions[i];
      if (now - pos.entryTime >= EXIT_WINDOW_MS || now - pos.entryTime >= MAX_HOLD_MS) {
        const exitPrice = tick.coin === pos.coin ? tick.price : pos.entryPrice;
        const gross = pos.qty * exitPrice;
        const exitFee = fee(gross);
        const proceeds = gross - exitFee;
        cash += proceeds;
        pnl += proceeds - pos.cost;
        positions.splice(i, 1);
      }
    }
    // entry logic
    if (positions.length < MAX_POSITIONS && !seenCoins.has(tick.coin)) {
      const stats = coinStats(ticks, tick.coin, now);
      if (
        stats.volume >= MIN_VOLUME &&
        stats.volume <= MAX_VOLUME_SHARE * START_CAPITAL * 4 &&
        stats.slope > HOLD_SLOPE_MIN &&
        stats.slope < HOLD_SLOPE_MAX &&
        stats.accel > VOLUME_ACCEL_MIN &&
        stats.accel < VOLUME_ACCEL_MAX &&
        stats.price > 0 &&
        stats.price <= MAX_PRICE &&
        stats.spread / stats.price < MAX_SPREAD_BPS / 10000
      ) {
        const entryPrice = tick.price * (1 + ENTRY_SLIPPAGE_BPS / 10000);
        const qty = Math.min(TRADE_UNIT, cash / entryPrice);
        if (qty > 0 && cash >= fee(qty * entryPrice)) {
          const cost = qty * entryPrice;
          const entryFee = fee(cost);
          cash -= cost + entryFee;
          positions.push({ coin: tick.coin, entryPrice, entryTime: now, qty, cost });
          seenCoins.add(tick.coin);
        }
      }
    }
  }

  // close any remaining positions at last tick
  const lastTick = ticks[ticks.length - 1];
  for (const pos of positions) {
    const exitPrice = lastTick.coin === pos.coin ? lastTick.price : pos.entryPrice;
    const gross = pos.qty * exitPrice;
    const exitFee = fee(gross);
    const proceeds = gross - exitFee;
    cash += proceeds;
    pnl += proceeds - pos.cost;
  }
  positions.length = 0;

  const digest = createHash('sha256').update(JSON.stringify({ pnl, cash })).digest('hex');
  console.log(JSON.stringify({ pnl, cash, digest }));
}

main();
