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

const STARTING_SOL = 10;
const FEE_BPS = 60;
const MAX_POSITIONS = 5;
const STOP_BPS = 300;
const TARGET_BPS = 800;
const HOLD_MS = 30 * 60 * 1000;
const ENTRY_WINDOW_MS = 6 * 60 * 60 * 1000;

function fee(amount: number, bps: number): number {
  return amount * (bps / 10_000);
}

function loadTrades(path: string): Trade[] {
  const raw = readFileSync(path, 'utf8');
  const trades: Trade[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Trade;
      if (typeof obj.t === 'number' && typeof obj.coin === 'string' &&
          typeof obj.price === 'number' && typeof obj.size === 'number' &&
          (obj.side === 'buy' || obj.side === 'sell')) {
        trades.push(obj);
      }
    } catch {
      // skip malformed lines
    }
  }
  trades.sort((a, b) => a.t - b.t);
  return trades;
}

function run(path: string): number {
  const trades = loadTrades(path);
  if (trades.length === 0) return 0;

  const startT = trades[0].t;
  const endT = startT + ENTRY_WINDOW_MS;

  let cash = STARTING_SOL;
  const positions: Position[] = [];
  const closedCoins = new Set<string>();

  for (const trade of trades) {
    if (trade.t > endT) break;

    // close positions on stop, target, or timeout
    for (let i = positions.length - 1; i >= 0; i--) {
      const pos = positions[i];
      const shouldClose =
        trade.coin === pos.coin && trade.side === 'sell' &&
        (trade.price <= pos.stopPrice || trade.price >= pos.targetPrice ||
         trade.t - pos.entryT >= HOLD_MS);
      if (shouldClose) {
        const gross = trade.price * pos.size;
        const exitFee = fee(gross, FEE_BPS);
        const entryFee = fee(pos.entryPrice * pos.size, FEE_BPS);
        cash += gross - exitFee - entryFee;
        positions.splice(i, 1);
        closedCoins.add(pos.coin);
      }
    }

    // open new positions on buy signals
    if (trade.side === 'buy' && !closedCoins.has(trade.coin) &&
        positions.length < MAX_POSITIONS && trade.price > 0) {
      const size = Math.min(cash * 0.8 / trade.price, 1000);
      if (size <= 0) continue;
      const entryFee = fee(trade.price * size, FEE_BPS);
      if (entryFee > cash) continue;
      cash -= trade.price * size + entryFee;
      positions.push({
        coin: trade.coin,
        entryPrice: trade.price,
        size,
        entryT: trade.t,
        stopPrice: trade.price * (1 - STOP_BPS / 10_000),
        targetPrice: trade.price * (1 + TARGET_BPS / 10_000),
      });
    }
  }

  // close any remaining positions at last known price
  for (const pos of positions) {
    const lastTrade = trades[trades.length - 1];
    const gross = lastTrade.price * pos.size;
    const exitFee = fee(gross, FEE_BPS);
    const entryFee = fee(pos.entryPrice * pos.size, FEE_BPS);
    cash += gross - exitFee - entryFee;
  }

  return cash - STARTING_SOL;
}

const args = process.argv.slice(2);
const tradesPath = args[0] ?? join(dirname(fileURLToPath(import.meta.url)), 'trades.jsonl');
const pnl = run(tradesPath);
console.log(pnl.toFixed(6));
