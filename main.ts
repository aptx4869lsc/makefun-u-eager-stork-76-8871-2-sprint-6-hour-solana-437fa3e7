import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

interface Trade {
  t: number;
  coin: string;
  side: 'buy' | 'sell';
  price: number;
  size: number;
  fee_bps?: number;
}

interface Position {
  coin: string;
  entryPrice: number;
  size: number;
  entryT: number;
  stopPrice: number;
  targetPrice: number;
}

const FEE_BPS = 60;
const MAX_POSITIONS = 5;
const INITIAL_CAPITAL = 10;
const STOP_BPS = 300;
const TARGET_BPS = 800;
const HOLD_MS = 30 * 60 * 1000;
const TRADE_WINDOW_MS = 6 * 60 * 60 * 1000;
const TRADE_WINDOW_START_MS = 5 * 60 * 60 * 1000;

function fee(amount: number, bps: number = FEE_BPS): number {
  return amount * bps / 10000;
}

function loadTrades(path: string): Trade[] {
  const raw = readFileSync(path, 'utf8');
  const trades: Trade[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Trade;
      if (obj && typeof obj.t === 'number' && typeof obj.coin === 'string' && typeof obj.price === 'number' && typeof obj.size === 'number') {
        trades.push(obj);
      }
    } catch {
      // skip malformed lines
    }
  }
  trades.sort((a, b) => a.t - b.t);
  return trades;
}

function buildPriceHistory(trades: Trade[]): Map<string, { t: number; price: number }[]> {
  const history = new Map<string, { t: number; price: number }[]>();
  for (const trade of trades) {
    if (trade.side !== 'buy') continue;
    let list = history.get(trade.coin);
    if (!list) {
      list = [];
      history.set(trade.coin, list);
    }
    list.push({ t: trade.t, price: trade.price });
  }
  return history;
}

function priceAtOrBefore(history: { t: number; price: number }[], t: number): number | null {
  let lo = 0;
  let hi = history.length - 1;
  let best: number | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (history[mid].t <= t) {
      best = history[mid].price;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function run(trades: Trade[]): number {
  const history = buildPriceHistory(trades);
  if (trades.length === 0) return 0;
  const startT = trades[0].t;
  const endT = startT + TRADE_WINDOW_MS;
  const eligible = trades.filter((trade) => trade.t >= startT + TRADE_WINDOW_START_MS && trade.t < endT);
  let cash = INITIAL_CAPITAL;
  const positions: Position[] = [];
  const closed: { coin: string; pnl: number }[] = [];

  for (const trade of eligible) {
    for (let i = positions.length - 1; i >= 0; i--) {
      const pos = positions[i];
      const current = priceAtOrBefore(history.get(pos.coin) ?? [], trade.t);
      if (current === null) continue;
      if (current <= pos.stopPrice || current >= pos.targetPrice || trade.t - pos.entryT >= HOLD_MS) {
        const gross = pos.size * current;
        const exitFee = fee(gross);
        const proceeds = gross - exitFee;
        const pnl = proceeds - pos.entryPrice * pos.size - fee(pos.entryPrice * pos.size);
        cash += proceeds;
        closed.push({ coin: pos.coin, pnl });
        positions.splice(i, 1);
      }
    }

    if (positions.length >= MAX_POSITIONS) continue;
    if (trade.side !== 'buy') continue;
    const entryPrice = trade.price;
    const size = Math.min(2, cash / (entryPrice * (1 + FEE_BPS / 10000)));
    if (size < 0.000001) continue;
    const entryCost = entryPrice * size;
    const entryFee = fee(entryCost);
    if (entryFee > cash) continue;
    cash -= entryCost + entryFee;
    positions.push({
      coin: trade.coin,
      entryPrice,
      size,
      entryT: trade.t,
      stopPrice: entryPrice * (1 - STOP_BPS / 10000),
      targetPrice: entryPrice * (1 + TARGET_BPS / 10000),
    });
  }

  for (const pos of positions) {
    const current = priceAtOrBefore(history.get(pos.coin) ?? [], endT);
    const price = current ?? pos.entryPrice;
    const gross = pos.size * price;
    const exitFee = fee(gross);
    const proceeds = gross - exitFee;
    const pnl = proceeds - pos.entryPrice * pos.size - fee(pos.entryPrice * pos.size);
    cash += proceeds;
    closed.push({ coin: pos.coin, pnl });
  }

  const netPnl = cash - INITIAL_CAPITAL;
  const lines = [
    `net_pnl_sol=${netPnl.toFixed(8)}`,
    `cash_sol=${cash.toFixed(8)}`,
    `positions_opened=${closed.length}`,
    `best_coins=${closed.sort((a, b) => b.pnl - a.pnl).slice(0, 3).map((c) => `${c.coin}:${c.pnl.toFixed(4)}`).join(',')}`,
  ];
  for (const line of lines) console.log(line);
  return netPnl;
}

const here = dirname(fileURLToPath(import.meta.url));
const arg = process.argv[2] ?? join(here, 'trades.jsonl');
const trades = loadTrades(arg);
run(trades);
