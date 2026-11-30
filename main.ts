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

const args = process.argv.slice(2);
const inputPath = args[0] ?? join(process.cwd(), 'trades.jsonl');

const FEE_BPS = 60;
const MAX_POSITIONS = 5;
const STOP_LOSS_BPS = 300;
const TAKE_PROFIT_BPS = 800;
const HOLD_MS = 10 * 60 * 1000;
const ENTRY_WINDOW_MS = 60 * 60 * 1000;
const EXIT_WINDOW_MS = 60 * 60 * 1000;
const TRADE_SIZE_SOL = 2;

function fee(amount: number): number {
  return amount * (FEE_BPS / 10_000);
}

function readTrades(path: string): Trade[] {
  const raw = readFileSync(path, 'utf8');
  const trades: Trade[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Trade;
      if (typeof obj.t === 'number' && typeof obj.coin === 'string' && typeof obj.price === 'number' && typeof obj.size === 'number') {
        trades.push(obj);
      }
    } catch {
      // skip malformed lines
    }
  }
  trades.sort((a, b) => a.t - b.t);
  return trades;
}

function run(): { netPnl: number; closed: number; open: number } {
  const trades = readTrades(inputPath);
  if (trades.length === 0) {
    return { netPnl: 0, closed: 0, open: 0 };
  }

  const start = trades[0].t;
  const end = trades[trades.length - 1].t;
  const positions: Position[] = [];
  const closedCoins = new Set<string>();
  let netPnl = 0;

  for (const trade of trades) {
    const elapsed = trade.t - start;
    if (elapsed > ENTRY_WINDOW_MS) continue;

    for (let i = positions.length - 1; i >= 0; i--) {
      const pos = positions[i];
      const held = trade.t - pos.entryT;
      if (held > EXIT_WINDOW_MS || held > HOLD_MS) {
        const exitPrice = trade.price;
        const gross = pos.size * (exitPrice - pos.entryPrice);
        netPnl += gross - fee(pos.size * pos.entryPrice) - fee(pos.size * exitPrice);
        positions.splice(i, 1);
        continue;
      }
      if (trade.coin === pos.coin) {
        if (trade.price <= pos.stopPrice) {
          const gross = pos.size * (trade.price - pos.entryPrice);
          netPnl += gross - fee(pos.size * pos.entryPrice) - fee(pos.size * trade.price);
          positions.splice(i, 1);
        } else if (trade.price >= pos.targetPrice) {
          const gross = pos.size * (trade.price - pos.entryPrice);
          netPnl += gross - fee(pos.size * pos.entryPrice) - fee(pos.size * trade.price);
          positions.splice(i, 1);
        }
      }
    }

    if (trade.side !== 'buy') continue;
    if (positions.length >= MAX_POSITIONS) continue;
    if (closedCoins.has(trade.coin)) continue;
    if (trade.price <= 0) continue;

    positions.push({
      coin: trade.coin,
      entryPrice: trade.price,
      size: TRADE_SIZE_SOL / trade.price,
      entryT: trade.t,
      stopPrice: trade.price * (1 - STOP_LOSS_BPS / 10_000),
      targetPrice: trade.price * (1 + TAKE_PROFIT_BPS / 10_000),
    });
  }

  for (const pos of positions) {
    const last = trades[trades.length - 1];
    const gross = pos.size * (last.price - pos.entryPrice);
    netPnl += gross - fee(pos.size * pos.entryPrice) - fee(pos.size * last.price);
  }

  return { netPnl, closed: 0, open: positions.length };
}

const result = run();
console.log(JSON.stringify({ net_pnl_sol: Number(result.netPnl.toFixed(8)), open_positions: result.open }));
