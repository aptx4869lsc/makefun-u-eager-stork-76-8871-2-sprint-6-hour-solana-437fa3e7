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
const MAX_HOLD_MS = 30 * 60 * 1000;
const TRADE_WINDOW_MS = 6 * 60 * 60 * 1000;

function fee(amount: number, price: number): number {
  return (amount * price * FEE_BPS) / 10000;
}

function main(): void {
  const args = process.argv.slice(2);
  const dataPath =
    args[0] ||
    join(dirname(fileURLToPath(import.meta.url)), 'trades.jsonl');

  const raw = readFileSync(dataPath, 'utf8');
  const trades: Trade[] = raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Trade);

  trades.sort((a, b) => a.t - b.t);

  const startT = trades.length > 0 ? trades[0].t : 0;
  const endT = startT + TRADE_WINDOW_MS;

  let cash = INITIAL_CAPITAL;
  const positions: Position[] = [];
  const closedPnl: number[] = [];

  const openPositionFor = (coin: string): Position | undefined =>
    positions.find((p) => p.coin === coin);

  const closePosition = (pos: Position, price: number, t: number): void => {
    const gross = pos.size * price;
    const exitFee = fee(pos.size, price);
    const entryFee = fee(pos.size, pos.entryPrice);
    const pnl = gross - entryFee - exitFee;
    cash += gross - exitFee;
    closedPnl.push(pnl);
    positions.splice(positions.indexOf(pos), 1);
    void t;
  };

  for (const trade of trades) {
    if (trade.t > endT) break;

    if (trade.side === 'buy') {
      if (openPositionFor(trade.coin)) continue;
      if (positions.length >= MAX_POSITIONS) continue;

      const size = Math.min(cash * 0.5, 5);
      if (size <= 0) continue;

      const entryFee = fee(size, trade.price);
      if (entryFee > cash) continue;

      cash -= size * trade.price + entryFee;
      positions.push({
        coin: trade.coin,
        entryPrice: trade.price,
        size,
        entryT: trade.t,
        stopPrice: trade.price * (1 - STOP_BPS / 10000),
        targetPrice: trade.price * (1 + TARGET_BPS / 10000),
      });
      continue;
    }

    const pos = openPositionFor(trade.coin);
    if (!pos) continue;

    if (
      trade.price <= pos.stopPrice ||
      trade.price >= pos.targetPrice ||
      trade.t - pos.entryT >= MAX_HOLD_MS
    ) {
      closePosition(pos, trade.price, trade.t);
    }
  }

  for (const pos of [...positions]) {
    const lastTrade = trades
      .filter((t) => t.coin === pos.coin && t.t <= endT)
      .sort((a, b) => b.t - a.t)[0];
    const exitPrice = lastTrade ? lastTrade.price : pos.entryPrice;
    closePosition(pos, exitPrice, endT);
  }

  const netPnl = closedPnl.reduce((sum, p) => sum + p, 0);

  console.log(JSON.stringify({ net_pnl_sol: Number(netPnl.toFixed(8)) }));
}

main();
