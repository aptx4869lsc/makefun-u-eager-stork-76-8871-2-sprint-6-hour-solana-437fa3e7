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
const MAX_SPREAD_BPS = 200;
const MAX_VOLATILITY = 0.5;
const MAX_AGE_MS = 6 * 60 * 60 * 1000;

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
  cost: number;
  fee: number;
}

function parseTicks(raw: string): Tick[] {
  const ticks: Tick[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Tick;
      if (typeof obj.t === 'number' && typeof obj.coin === 'string' &&
          typeof obj.price === 'number' && typeof obj.volume === 'number') {
        ticks.push({ t: obj.t, coin: obj.coin, price: obj.price, volume: obj.volume });
      }
    } catch {
      // skip malformed line
    }
  }
  ticks.sort((a, b) => a.t - b.t);
  return ticks;
}

function feeOf(amount: number): number {
  return Math.round((amount * FEE_BPS) / 10000 * 1e6) / 1e6;
}

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function eligible(t: Tick, byCoin: Map<string, Tick[]>): boolean {
  if (t.price < MIN_PRICE || t.price > MAX_PRICE) return false;
  if (t.volume < MIN_VOLUME) return false;
  const series = byCoin.get(t.coin);
  if (!series || series.length < 3) return false;
  const recent = series.filter((x) => x.t >= t.t - 60 * 1000);
  if (recent.length < 3) return false;
  const mean = recent.reduce((s, x) => s + x.price, 0) / recent.length;
  const variance = recent.reduce((s, x) => s + (x.price - mean) ** 2, 0) / recent.length;
  const std = Math.sqrt(variance);
  if (mean > 0 && std / mean > MAX_VOLATILITY) return false;
  const first = recent[0].price;
  if (first > 0 && Math.abs(t.price - first) / first > MAX_SPREAD_BPS / 10000) return false;
  return true;
}

function main(): void {
  const raw = readFileSync('market.jsonl', 'utf8');
  const ticks = parseTicks(raw);
  if (ticks.length === 0) {
    console.log(JSON.stringify({ netPnl: 0, trades: 0, cash: START_CAPITAL }));
    return;
  }

  const byCoin = new Map<string, Tick[]>();
  for (const t of ticks) {
    const list = byCoin.get(t.coin) ?? [];
    list.push(t);
    byCoin.set(t.coin, list);
  }

  const positions: Position[] = [];
  let cash = START_CAPITAL;
  let trades = 0;
  const startTime = ticks[0].t;
  const endTime = ticks[ticks.length - 1].t;

  for (const tick of ticks) {
    const age = tick.t - startTime;
    if (age > MAX_AGE_MS) break;

    // exits first
    for (let i = positions.length - 1; i >= 0; i--) {
      const p = positions[i];
      const held = tick.t - p.entryTime;
      if (held < EXIT_WINDOW_MS) continue;
      if (held > MAX_HOLD_MS) {
        const proceeds = round6(p.units * tick.price);
        const fee = feeOf(proceeds);
        cash = round6(cash + proceeds - fee);
        trades++;
        positions.splice(i, 1);
        continue;
      }
      const series = byCoin.get(p.coin) ?? [];
      const recent = series.filter((x) => x.t >= tick.t - 60 * 1000 && x.t <= tick.t);
      if (recent.length < 2) continue;
      const high = Math.max(...recent.map((x) => x.price));
      const low = Math.min(...recent.map((x) => x.price));
      const pullback = tick.price <= high * (1 - 0.02);
      if (pullback && tick.price >= low) {
        const proceeds = round6(p.units * tick.price);
        const fee = feeOf(proceeds);
        cash = round6(cash + proceeds - fee);
        trades++;
        positions.splice(i, 1);
      }
    }

    // entries
    if (positions.length < MAX_POSITIONS && age >= ENTRY_WINDOW_MS) {
      if (eligible(tick, byCoin)) {
        const heldCoins = new Set(positions.map((p) => p.coin));
        if (!heldCoins.has(tick.coin)) {
          const budget = Math.min(TRADE_UNIT, cash);
          if (budget >= tick.price) {
            const units = round6(budget / tick.price);
            const cost = round6(units * tick.price);
            const fee = feeOf(cost);
            if (cost + fee <= cash) {
              cash = round6(cash - cost - fee);
              positions.push({
                coin: tick.coin,
                entryPrice: tick.price,
                entryTime: tick.t,
                units,
                cost,
                fee,
              });
              trades++;
            }
          }
        }
      }
    }
  }

  // close remaining at last tick
  const last = ticks[ticks.length - 1];
  const lastPriceByCoin = new Map<string, number>();
  for (let i = ticks.length - 1; i >= 0; i--) {
    const t = ticks[i];
    if (!lastPriceByCoin.has(t.coin)) lastPriceByCoin.set(t.coin, t.price);
  }
  for (const p of positions) {
    const price = lastPriceByCoin.get(p.coin) ?? p.entryPrice;
    const proceeds = round6(p.units * price);
    const fee = feeOf(proceeds);
    cash = round6(cash + proceeds - fee);
    trades++;
  }

  const netPnl = round6(cash - START_CAPITAL);
  const digest = createHash('sha256')
    .update(JSON.stringify({ netPnl, trades, cash }))
    .digest('hex');
  console.log(JSON.stringify({ netPnl, trades, cash, digest }));
}

main();
