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

interface Tick {
  t: number;
  coin: string;
  price: number;
  volume?: number;
}

interface Position {
  coin: string;
  entryPrice: number;
  qty: number;
  entryT: number;
  notional: number;
}

function fee(amount: number): number {
  return (amount * FEE_BPS) / 10000;
}

function readTicks(path: string): Tick[] {
  const raw = readFileSync(path, 'utf8');
  const ticks: Tick[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Tick;
      if (typeof obj.t === 'number' && typeof obj.coin === 'string' && typeof obj.price === 'number') {
        ticks.push(obj);
      }
    } catch {
      // skip malformed lines
    }
  }
  return ticks;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function buildCoinStats(ticks: Tick[]): Map<string, { prices: number[]; volumes: number[] }> {
  const stats = new Map<string, { prices: number[]; volumes: number[] }>();
  for (const tick of ticks) {
    let entry = stats.get(tick.coin);
    if (!entry) {
      entry = { prices: [], volumes: [] };
      stats.set(tick.coin, entry);
    }
    entry.prices.push(tick.price);
    entry.volumes.push(tick.volume ?? 0);
  }
  return stats;
}

function pickEntries(
  ticks: Tick[],
  stats: Map<string, { prices: number[]; volumes: number[] }>,
  cash: number
): Position[] {
  const positions: Position[] = [];
  const held = new Set<string>();
  const now = ticks[ticks.length - 1]?.t ?? 0;

  for (const tick of ticks) {
    if (held.size >= MAX_POSITIONS) break;
    if (tick.t > now - ENTRY_WINDOW_MS) continue;

    const stat = stats.get(tick.coin);
    if (!stat || stat.prices.length < 20) continue;

    const recent = stat.prices.slice(-20);
    const base = median(recent);
    const price = tick.price;
    if (base <= 0 || price <= 0) continue;
    const momentum = price / base - 1;
    if (momentum < 0.02) continue;

    const volWindow = stat.volumes.slice(-20);
    const vol = median(volWindow);
    if (vol < MIN_VOLUME) continue;

    const notional = Math.min(cash * MAX_VOLUME_SHARE, TRADE_UNIT);
    if (notional < 0.01) continue;
    if (positions.some((p) => p.coin === tick.coin)) continue;

    positions.push({
      coin: tick.coin,
      entryPrice: price,
      qty: notional / price,
      entryT: tick.t,
      notional,
    });
    held.add(tick.coin);
  }

  return positions;
}

function simulate(ticks: Tick[]): { netPnl: number; trades: number } {
  if (ticks.length === 0) return { netPnl: 0, trades: 0 };

  const stats = buildCoinStats(ticks);
  let cash = START_CAPITAL;
  let positions: Position[] = [];
  let trades = 0;

  for (const tick of ticks) {
    // exit logic
    positions = positions.filter((pos) => {
      const heldMs = tick.t - pos.entryT;
      const price = tick.price;
      const gross = pos.qty * price;
      const proceeds = gross - fee(gross);
      const pnl = proceeds - pos.notional - fee(pos.notional);
      if (heldMs >= EXIT_WINDOW_MS || heldMs >= MAX_HOLD_MS || pnl <= 0) {
        if (pnl > 0) {
          cash += proceeds;
          trades += 1;
        } else {
          cash += proceeds;
          trades += 1;
        }
        return false;
      }
      return true;
    });

    // entry logic
    if (positions.length < MAX_POSITIONS) {
      const candidate = pickEntries(ticks.slice(0, ticks.indexOf(tick) + 1), stats, cash);
      for (const cand of candidate) {
        if (positions.length >= MAX_POSITIONS) break;
        if (positions.some((p) => p.coin === cand.coin)) continue;
        if (cand.notional > cash) continue;
        cash -= cand.notional + fee(cand.notional);
        positions.push(cand);
      }
    }
  }

  // close remaining at last tick
  const last = ticks[ticks.length - 1];
  for (const pos of positions) {
    const gross = pos.qty * last.price;
    const proceeds = gross - fee(gross);
    cash += proceeds;
    trades += 1;
  }

  const netPnl = cash - START_CAPITAL;
  return { netPnl, trades };
}

function main(): void {
  const ticks = readTicks('market.jsonl');
  const result = simulate(ticks);
  const digest = createHash('sha256').update(JSON.stringify(result)).digest('hex');
  process.stdout.write(
    JSON.stringify({
      net_pnl_sol: Number(result.netPnl.toFixed(8)),
      trades: result.trades,
      ticks: ticks.length,
      result_sha256: digest,
    })
  );
}

main();
