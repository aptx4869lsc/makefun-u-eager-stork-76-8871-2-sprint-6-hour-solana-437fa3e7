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

type Tick = {
  t: number;
  coin: string;
  price: number;
  volume: number;
};

type Position = {
  coin: string;
  entryPrice: number;
  entryT: number;
  size: number;
  notional: number;
};

type Market = Map<string, Tick[]>;

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function fee(notional: number): number {
  return notional * (FEE_BPS / 10_000);
}

function loadTicks(): Tick[] {
  const raw = readFileSync('market.jsonl', 'utf8');
  const ticks: Tick[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = JSON.parse(trimmed) as Tick;
    if (
      typeof parsed.t === 'number' &&
      typeof parsed.coin === 'string' &&
      typeof parsed.price === 'number' &&
      typeof parsed.volume === 'number'
    ) {
      ticks.push(parsed);
    }
  }
  return ticks;
}

function buildMarket(ticks: Tick[]): Market {
  const market: Market = new Map();
  for (const tick of ticks) {
    let series = market.get(tick.coin);
    if (!series) {
      series = [];
      market.set(tick.coin, series);
    }
    series.push(tick);
  }
  return market;
}

function recentVolume(series: Tick[], endIndex: number): number {
  let volume = 0;
  for (let i = Math.max(0, endIndex - 60); i <= endIndex; i += 1) {
    volume += series[i].volume;
  }
  return volume;
}

function momentum(series: Tick[], endIndex: number): number {
  if (endIndex < 20) return 0;
  const recent = series[endIndex].price;
  const base = series[endIndex - 20].price;
  if (base <= 0) return 0;
  return recent / base - 1;
}

function pickCoin(market: Market, t: number, cash: number, held: Set<string>): string | null {
  let best: { coin: string; score: number } | null = null;
  for (const [coin, series] of market) {
    if (held.has(coin)) continue;
    const index = series.findIndex((tick) => tick.t === t);
    if (index < 20) continue;
    const vol = recentVolume(series, index);
    if (vol < MIN_VOLUME) continue;
    const mom = momentum(series, index);
    if (mom <= 0.02) continue;
    const score = mom * Math.log1p(vol);
    if (!best || score > best.score) best = { coin, score };
  }
  if (!best) return null;
  const series = market.get(best!.coin)!;
  const index = series.findIndex((tick) => tick.t === t);
  const notional = Math.min(cash * MAX_VOLUME_SHARE, series[index].price * 100);
  if (notional < 1) return null;
  return best!.coin;
}

function run(): { netPnl: number; trades: number } {
  const ticks = loadTicks();
  if (ticks.length === 0) return { netPnl: 0, trades: 0 };
  const market = buildMarket(ticks);
  const sorted = [...ticks].sort((a, b) => a.t - b.t || a.coin.localeCompare(b.coin));
  let cash = START_CAPITAL;
  let positions: Position[] = [];
  let trades = 0;
  const equityLog: { t: number; equity: number }[] = [];

  for (const tick of sorted) {
    const t = tick.t;
    positions = positions.filter((position) => {
      const series = market.get(position.coin)!;
      const current = series.find((candidate) => candidate.t === t);
      if (!current) return true;
      const holdMs = t - position.entryT;
      const exitTrigger = holdMs >= EXIT_WINDOW_MS || current.price <= position.entryPrice * 0.92;
      if (!exitTrigger) return true;
      const proceeds = position.size * current.price;
      cash += proceeds - fee(proceeds);
      trades += 1;
      return false;
    });

    if (positions.length < MAX_POSITIONS) {
      const coin = pickCoin(market, t, cash, new Set(positions.map((p) => p.coin)));
      if (coin && t - sorted[0].t <= ENTRY_WINDOW_MS) {
        const series = market.get(coin)!;
        const index = series.findIndex((candidate) => candidate.t === t);
        const price = series[index].price;
        const notional = Math.min(cash * MAX_VOLUME_SHARE, price * 100);
        const cost = notional + fee(notional);
        if (cost <= cash && notional > 0) {
          positions.push({
            coin,
            entryPrice: price,
            entryT: t,
            size: notional / price,
            notional,
          });
          cash -= cost;
          trades += 1;
        }
      }
    }

    let equity = cash;
    for (const position of positions) {
      const series = market.get(position.coin)!;
      const current = series.find((candidate) => candidate.t === t);
      if (current) equity += position.size * current.price;
    }
    equityLog.push({ t, equity });
  }

  for (const position of positions) {
    const series = market.get(position.coin)!;
    const last = series[series.length - 1];
    const proceeds = position.size * last.price;
    cash += proceeds - fee(proceeds);
    trades += 1;
  }

  const netPnl = cash - START_CAPITAL;
  const hash = createHash('sha256').update(`${netPnl.toFixed(8)}:${trades}`).digest('hex');
  if (hash.length !== 64) throw new Error('bad hash');
  return { netPnl, trades };
}

const result = run();
process.stdout.write(`${JSON.stringify({ net_pnl_sol: result.netPnl, trades: result.trades })}\n`);
