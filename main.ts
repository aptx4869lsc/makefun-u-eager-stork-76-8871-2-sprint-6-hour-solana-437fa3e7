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

const START_CAPITAL = 10;
const FEE_BPS = 60;
const MAX_POSITIONS = 5;
const POSITION_SOL = 2;
const STOP_BPS = 300;
const TARGET_BPS = 800;
const HOLD_MS = 30 * 60 * 1000;
const TRADE_FEE_BPS = 60;

function feeRate(feeBps?: number): number {
  const bps = feeBps ?? TRADE_FEE_BPS;
  return Math.min(Math.max(bps, 0), 1000) / 10000;
}

function buyCost(size: number, price: number, feeBps?: number): number {
  return size * price * (1 + feeRate(feeBps));
}

function sellProceeds(size: number, price: number, feeBps?: number): number {
  return size * price * (1 - feeRate(feeBps));
}

function readTrades(path: string): Trade[] {
  const raw = readFileSync(path, 'utf8');
  const out: Trade[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Trade;
      if (
        typeof parsed.t === 'number' &&
        typeof parsed.coin === 'string' &&
        (parsed.side === 'buy' || parsed.side === 'sell') &&
        typeof parsed.price === 'number' &&
        typeof parsed.size === 'number'
      ) {
        out.push(parsed);
      }
    } catch {
      // Skip malformed replay lines.
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

function run(trades: Trade[]): number {
  let cash = START_CAPITAL;
  const open: Position[] = [];
  let realized = 0;

  const closePosition = (position: Position, price: number, t: number): void => {
    const proceeds = sellProceeds(position.size, price);
    cash += proceeds;
    realized += proceeds - position.size * position.entryPrice;
    open.splice(open.indexOf(position), 1);
  };

  for (const trade of trades) {
    for (const position of [...open]) {
      if (trade.coin !== position.coin) continue;
      if (trade.price <= position.stopPrice || trade.price >= position.targetPrice || trade.t - position.entryT >= HOLD_MS) {
        closePosition(position, trade.price, trade.t);
      }
    }

    if (trade.side !== 'buy' || open.length >= MAX_POSITIONS) continue;
    const cost = buyCost(POSITION_SOL / trade.price, trade.price);
    if (cost > cash) continue;
    cash -= cost;
    open.push({
      coin: trade.coin,
      entryPrice: trade.price,
      size: POSITION_SOL / trade.price,
      entryT: trade.t,
      stopPrice: trade.price * (1 - STOP_BPS / 10000),
      targetPrice: trade.price * (1 + TARGET_BPS / 10000),
    });
  }

  for (const position of [...open]) {
    const lastPrice = Math.max(...trades.filter((t) => t.coin === position.coin).map((t) => t.price), position.entryPrice);
    closePosition(position, lastPrice, trades.length ? trades[trades.length - 1].t : position.entryT);
  }

  return cash - START_CAPITAL + realized;
}

function main(): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const replay = process.argv[2]
    ? join(process.cwd(), process.argv[2])
    : join(here, 'trades.jsonl');
  const trades = readTrades(replay);
  const pnl = run(trades);
  console.log(pnl.toFixed(8));
}

main();
