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

const MAX_POSITIONS = 5;
const FEE_BPS = 60;
const STOP_BPS = 300;
const TARGET_BPS = 800;
const HOLD_MS = 10 * 60 * 1000;
const TRADE_FILE = process.argv[2] ?? 'trades.jsonl';

function fee(amount: number, bps: number): number {
  return (amount * bps) / 10000;
}

function readTrades(path: string): Trade[] {
  const raw = readFileSync(path, 'utf8');
  const trades: Trade[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    trades.push(JSON.parse(trimmed) as Trade);
  }
  trades.sort((a, b) => a.t - b.t);
  return trades;
}

function run(trades: Trade[]): number {
  const positions: Position[] = [];
  let cash = 10;
  let realized = 0;
  const seen = new Set<string>();

  for (const trade of trades) {
    if (trade.side !== 'buy' || trade.price <= 0) continue;
    if (positions.length >= MAX_POSITIONS) continue;
    if (seen.has(trade.coin)) continue;

    const cost = trade.size * trade.price;
    const feeAmount = fee(cost, FEE_BPS);
    if (cost + feeAmount > cash) continue;

    cash -= cost + feeAmount;
    seen.add(trade.coin);
    positions.push({
      coin: trade.coin,
      entryPrice: trade.price,
      size: trade.size,
      entryT: trade.t,
      stopPrice: trade.price * (1 - STOP_BPS / 10000),
      targetPrice: trade.price * (1 + TARGET_BPS / 10000),
    });
  }

  for (const position of positions) {
    const later = trades.filter((t) => t.coin === position.coin && t.t > position.entryT);
    let exitPrice = 0;
    let exitT = position.entryT;

    for (const tick of later) {
      if (tick.price <= position.stopPrice) {
        exitPrice = position.stopPrice;
        exitT = tick.t;
        break;
      }
      if (tick.price >= position.targetPrice) {
        exitPrice = position.targetPrice;
        exitT = tick.t;
        break;
      }
      if (tick.t - position.entryT >= HOLD_MS) {
        exitPrice = tick.price;
        exitT = tick.t;
        break;
      }
    }

    if (exitPrice === 0) {
      const last = later[later.length - 1];
      exitPrice = last ? last.price : position.entryPrice;
      exitT = last ? last.t : position.entryT;
    }

    const proceeds = position.size * exitPrice;
    const exitFee = fee(proceeds, FEE_BPS);
    realized += proceeds - exitFee - position.size * position.entryPrice;
  }

  return realized;
}

const trades = readTrades(TRADE_FILE);
const netPnl = run(trades);
console.log(netPnl.toFixed(8));
