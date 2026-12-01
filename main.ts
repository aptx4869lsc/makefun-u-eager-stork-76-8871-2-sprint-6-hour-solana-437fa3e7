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
const STOP_BPS = 300;
const TARGET_BPS = 600;
const HOLD_MS = 30 * 60 * 1000;
const MAX_NOTIONAL_SOL = 2;

function fee(amount: number): number {
  return amount * (FEE_BPS / 10_000);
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
          typeof obj.price === 'number' && typeof obj.size === 'number') {
        trades.push(obj);
      }
    } catch {
      // skip malformed lines
    }
  }
  trades.sort((a, b) => a.t - b.t);
  return trades;
}

function run(trades: Trade[]): { netPnl: number; closed: number; open: number } {
  const positions: Position[] = [];
  const seenCoins = new Set<string>();
  let cash = 10;
  let realizedPnl = 0;
  let closed = 0;

  for (const trade of trades) {
    if (trade.side !== 'buy') continue;
    if (positions.length >= MAX_POSITIONS) continue;
    if (seenCoins.has(trade.coin)) continue;
    if (trade.price <= 0) continue;

    const size = Math.min(MAX_NOTIONAL_SOL / trade.price, 1000);
    if (size <= 0) continue;

    const cost = size * trade.price;
    const feeAmount = fee(cost);
    if (cost + feeAmount > cash) continue;

    cash -= cost + feeAmount;
    seenCoins.add(trade.coin);
    positions.push({
      coin: trade.coin,
      entryPrice: trade.price,
      size,
      entryT: trade.t,
      stopPrice: trade.price * (1 - STOP_BPS / 10_000),
      targetPrice: trade.price * (1 + TARGET_BPS / 10_000),
    });
  }

  for (const pos of positions) {
    const exitTrades = trades.filter(t => t.coin === pos.coin && t.side === 'sell' && t.t >= pos.entryT);
    const exit = exitTrades[0];
    if (exit) {
      const proceeds = pos.size * exit.price;
      const exitFee = fee(proceeds);
      realizedPnl += proceeds - exitFee - pos.size * pos.entryPrice;
      cash += proceeds - exitFee;
      closed++;
    } else {
      const lastTrade = trades.filter(t => t.coin === pos.coin).pop();
      if (lastTrade) {
        const proceeds = pos.size * lastTrade.price;
        const exitFee = fee(proceeds);
        realizedPnl += proceeds - exitFee - pos.size * pos.entryPrice;
        cash += proceeds - exitFee;
        closed++;
      }
    }
  }

  return { netPnl: realizedPnl, closed, open: positions.length - closed };
}

function main(): void {
  const args = process.argv.slice(2);
  const path = args[0] ?? join(dirname(fileURLToPath(import.meta.url)), 'trades.jsonl');
  const trades = loadTrades(path);
  const result = run(trades);
  console.log(JSON.stringify({
    net_pnl_sol: Number(result.netPnl.toFixed(8)),
    closed_positions: result.closed,
    open_positions: result.open,
    trades_read: trades.length,
  }));
}

main();
