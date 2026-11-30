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
const INITIAL_SOL = 10;
const HOLD_MS = 30 * 60 * 1000;
const STOP_BPS = 300;
const TARGET_BPS = 800;
const TRADE_WINDOW_MS = 6 * 60 * 60 * 1000;
const TRADE_WINDOW_START = 0;

function fee(amount: number, bps: number = FEE_BPS): number {
  return amount * (bps / 10000);
}

function bestPrice(trades: Trade[], coin: string, side: 'buy' | 'sell', from: number, to: number): number | null {
  let best: number | null = null;
  for (const t of trades) {
    if (t.coin !== coin) continue;
    if (t.t < from || t.t > to) continue;
    if (side === 'buy' && t.side !== 'buy') continue;
    if (side === 'sell' && t.side !== 'sell') continue;
    if (best === null || t.price < best) best = t.price;
  }
  return best;
}

function paperTrade(trades: Trade[]): { netPnl: number; positions: number } {
  const sorted = [...trades].sort((a, b) => a.t - b.t);
  const open: Position[] = [];
  let cash = INITIAL_SOL;
  let realized = 0;
  let closed = 0;

  for (const t of sorted) {
    if (t.t < TRADE_WINDOW_START || t.t > TRADE_WINDOW_START + TRADE_WINDOW_MS) continue;

    for (let i = open.length - 1; i >= 0; i--) {
      const p = open[i];
      if (t.coin !== p.coin) continue;
      if (t.side !== 'sell') continue;
      if (t.price <= p.stopPrice || t.price >= p.targetPrice || t.t - p.entryT >= HOLD_MS) {
        const proceeds = t.price * p.size;
        const exitFee = fee(proceeds);
        const entryFee = fee(p.entryPrice * p.size);
        realized += proceeds - exitFee - p.entryPrice * p.size - entryFee;
        cash += proceeds - exitFee;
        open.splice(i, 1);
        closed++;
      }
    }

    if (t.side !== 'buy') continue;
    if (open.length >= MAX_POSITIONS) continue;
    if (t.price <= 0) continue;

    const stopPrice = t.price * (1 - STOP_BPS / 10000);
    const targetPrice = t.price * (1 + TARGET_BPS / 10000);
    const size = Math.min(cash * 0.5, 2);
    if (size < 0.01) continue;
    const cost = t.price * size;
    const entryFee = fee(cost);
    if (cost + entryFee > cash) continue;

    cash -= cost + entryFee;
    open.push({ coin: t.coin, entryPrice: t.price, size, entryT: t.t, stopPrice, targetPrice });
  }

  let unrealized = 0;
  for (const p of open) {
    const exit = bestPrice(sorted, p.coin, 'sell', p.entryT, p.entryT + HOLD_MS);
    const px = exit === null ? p.entryPrice : exit;
    unrealized += (px - p.entryPrice) * p.size - fee(px * p.size);
  }

  return { netPnl: realized + unrealized, positions: closed };
}

function main(): void {
  const args = process.argv.slice(2);
  const input = args[0] ?? join(dirname(fileURLToPath(import.meta.url)), 'trades.jsonl');
  const raw = readFileSync(input, 'utf8');
  const trades: Trade[] = raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Trade);

  const result = paperTrade(trades);
  process.stdout.write(
    JSON.stringify({
      net_pnl_sol: Number(result.netPnl.toFixed(8)),
      positions_opened: result.positions,
      initial_sol: INITIAL_SOL,
      fee_bps: FEE_BPS,
    }) + '\n',
  );
}

main();
