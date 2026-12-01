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
  takeProfitPrice: number;
}

const FEE_BPS = 60;
const MAX_POSITIONS = 5;
const START_CAPITAL = 10;
const MAX_HOLD_MS = 30 * 60 * 1000;
const STOP_LOSS_BPS = 300;
const TAKE_PROFIT_BPS = 500;
const ENTRY_WINDOW_MS = 6 * 60 * 60 * 1000;
const EXIT_WINDOW_MS = 6 * 60 * 60 * 1000;

function fee(amount: number, bps: number): number {
  return Math.round(amount * bps / 10000 * 1e6) / 1e6;
}

function main(): void {
  const args = process.argv.slice(2);
  const dataPath = args[0] ?? join(dirname(fileURLToPath(import.meta.url)), 'trades.jsonl');
  const raw = readFileSync(dataPath, 'utf8');
  const lines = raw.split('\n').filter((l) => l.trim().length > 0);

  const trades: Trade[] = [];
  for (const line of lines) {
    try {
      trades.push(JSON.parse(line) as Trade);
    } catch {
      // skip malformed lines
    }
  }
  trades.sort((a, b) => a.t - b.t);

  const t0 = trades.length > 0 ? trades[0].t : 0;
  const tEnd = t0 + ENTRY_WINDOW_MS;

  let cash = START_CAPITAL;
  const positions: Position[] = [];
  const closed: Array<{ coin: string; pnl: number }> = [];

  for (const trade of trades) {
    if (trade.t > tEnd) break;

    if (trade.side === 'buy' && positions.length < MAX_POSITIONS) {
      const entryPrice = trade.price;
      const spend = Math.min(cash * 0.5, 2);
      if (spend <= 0 || entryPrice <= 0) continue;
      const size = spend / entryPrice;
      const cost = fee(spend, FEE_BPS);
      cash -= spend + cost;
      positions.push({
        coin: trade.coin,
        entryPrice,
        size,
        entryT: trade.t,
        stopPrice: entryPrice * (1 - STOP_LOSS_BPS / 10000),
        takeProfitPrice: entryPrice * (1 + TAKE_PROFIT_BPS / 10000),
      });
      continue;
    }

    if (trade.side === 'sell') {
      const idx = positions.findIndex((p) => p.coin === trade.coin);
      if (idx < 0) continue;
      const pos = positions[idx];
      const exitPrice = trade.price;
      const proceeds = pos.size * exitPrice;
      const feeAmount = fee(proceeds, FEE_BPS);
      cash += proceeds - feeAmount;
      const pnl = proceeds - feeAmount - pos.size * pos.entryPrice - fee(pos.size * pos.entryPrice, FEE_BPS);
      closed.push({ coin: trade.coin, pnl });
      positions.splice(idx, 1);
    }

    for (let i = positions.length - 1; i >= 0; i--) {
      const pos = positions[i];
      if (trade.t - pos.entryT > MAX_HOLD_MS) {
        const exitPrice = trade.price;
        const proceeds = pos.size * exitPrice;
        const feeAmount = fee(proceeds, FEE_BPS);
        cash += proceeds - feeAmount;
        const pnl = proceeds - feeAmount - pos.size * pos.entryPrice - fee(pos.size * pos.entryPrice, FEE_BPS);
        closed.push({ coin: pos.coin, pnl });
        positions.splice(i, 1);
      }
    }
  }

  for (const pos of positions) {
    const lastTrade = trades.filter((t) => t.coin === pos.coin).pop();
    const exitPrice = lastTrade ? lastTrade.price : pos.entryPrice;
    const proceeds = pos.size * exitPrice;
    const feeAmount = fee(proceeds, FEE_BPS);
    cash += proceeds - feeAmount;
    const pnl = proceeds - feeAmount - pos.size * pos.entryPrice - fee(pos.size * pos.entryPrice, FEE_BPS);
    closed.push({ coin: pos.coin, pnl });
  }

  const netPnl = cash - START_CAPITAL;
  const result = {
    start_capital: START_CAPITAL,
    net_pnl_sol: Math.round(netPnl * 1e6) / 1e6,
    positions_opened: closed.length + positions.length,
    positions_closed: closed.length,
  };
  console.log(JSON.stringify(result));
}

main();
