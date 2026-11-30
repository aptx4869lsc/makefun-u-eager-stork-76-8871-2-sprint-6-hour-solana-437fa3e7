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

const INITIAL_SOL = 10;
const FEE_BPS = 60;
const MAX_POSITIONS = 5;
const HOLD_MS = 30 * 60 * 1000;
const TRAILING_STOP_BPS = 200;
const MAX_POSITION_SOL = 2;

function fee(amount: number): number {
  return (amount * FEE_BPS) / 10000;
}

function loadTrades(path: string): Trade[] {
  const raw = readFileSync(path, 'utf8');
  const trades: Trade[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Trade;
      if (obj && typeof obj.t === 'number' && typeof obj.price === 'number') {
        trades.push(obj);
      }
    } catch {
      // skip malformed lines
    }
  }
  trades.sort((a, b) => a.t - b.t);
  return trades;
}

function pickEntry(trades: Trade[], open: Position[], t: number): Trade | null {
  const seen = new Set<string>();
  for (const tr of trades) {
    if (tr.t !== t) continue;
    if (tr.side !== 'buy') continue;
    if (open.some((p) => p.coin === tr.coin)) continue;
    if (seen.has(tr.coin)) continue;
    seen.add(tr.coin);
    if (tr.price <= 0) continue;
    return tr;
  }
  return null;
}

function closePosition(pos: Position, price: number, t: number, cash: number, positions: Position[], trades: Trade[]) {
  const proceeds = pos.size * price;
  const feeAmount = fee(proceeds);
  const net = proceeds - feeAmount;
  const pnl = net - pos.size * pos.entryPrice - fee(pos.size * pos.entryPrice);
  cash += net;
  positions.splice(positions.indexOf(pos), 1);
  return { pnl, cash, t };
}

function run(trades: Trade[]) {
  let cash = INITIAL_SOL;
  const positions: Position[] = [];
  let realizedPnl = 0;
  const closed: Array<{ coin: string; pnl: number; t: number }> = [];
  const priceMap = new Map<string, { price: number; t: number }>();

  for (const tr of trades) {
    priceMap.set(tr.coin, { price: tr.price, t: tr.t });

    // mark-to-market on latest price for open positions
    for (const pos of positions) {
      const latest = priceMap.get(pos.coin);
      if (!latest) continue;
      const up = latest.price >= pos.entryPrice;
      if (up) {
        pos.stopPrice = Math.max(pos.stopPrice, latest.price * (1 - TRAILING_STOP_BPS / 10000));
        pos.targetPrice = Math.max(pos.targetPrice, latest.price * 1.5);
      }
      if (latest.price <= pos.stopPrice || latest.price >= pos.targetPrice || latest.t - pos.entryT >= HOLD_MS) {
        const result = closePosition(pos, latest.price, latest.t, cash, positions, trades);
        realizedPnl += result.pnl;
        closed.push({ coin: pos.coin, pnl: result.pnl, t: result.t });
        break;
      }
    }

    if (positions.length < MAX_POSITIONS) {
      const entry = pickEntry(trades, positions, tr.t);
      if (entry) {
        const size = Math.min(MAX_POSITION_SOL, cash / (entry.price * (1 + FEE_BPS / 10000)));
        if (size > 0 && entry.price * size <= cash) {
          const cost = entry.price * size;
          const entryFee = fee(cost);
          cash -= cost + entryFee;
          positions.push({
            coin: entry.coin,
            entryPrice: entry.price,
            size,
            entryT: entry.t,
            stopPrice: entry.price * 0.95,
            targetPrice: entry.price * 1.5,
          });
        }
      }
    }
  }

  // close anything left at the final price
  for (const pos of [...positions]) {
    const latest = priceMap.get(pos.coin);
    const price = latest ? latest.price : pos.entryPrice;
    const result = closePosition(pos, price, latest ? latest.t : pos.entryT, cash, positions, trades);
    realizedPnl += result.pnl;
    closed.push({ coin: pos.coin, pnl: result.pnl, t: result.t });
  }

  const netPnl = realizedPnl;
  return { netPnl, cash, closed };
}

function main() {
  const args = process.argv.slice(2);
  const path = args[0] || join(dirname(fileURLToPath(import.meta.url)), 'trades.jsonl');
  const trades = loadTrades(path);
  const result = run(trades);
  console.log(JSON.stringify({ net_pnl_sol: Number(result.netPnl.toFixed(8)), closed: result.closed.length }));
}

main();
