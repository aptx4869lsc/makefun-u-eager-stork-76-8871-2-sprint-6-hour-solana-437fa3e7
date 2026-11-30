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

const MAX_CONCURRENT = 5;
const FEE_BPS = 60;
const STOP_BPS = 300;
const TARGET_BPS = 600;
const HOLD_MS = 10 * 60 * 1000;
const SLOTS: Record<string, boolean> = {};

function fee(amount: number): number {
  return amount * (FEE_BPS / 10_000);
}

function openPosition(trades: Trade[], i: number): number {
  const t = trades[i];
  if (Object.keys(SLOTS).length >= MAX_CONCURRENT) return i;
  if (t.side !== 'buy' || t.size <= 0 || t.price <= 0) return i;
  if (SLOTS[t.coin]) return i;
  SLOTS[t.coin] = true;
  positions.push({
    coin: t.coin,
    entryPrice: t.price,
    size: t.size,
    entryT: t.t,
    stopPrice: t.price * (1 - STOP_BPS / 10_000),
    targetPrice: t.price * (1 + TARGET_BPS / 10_000),
  });
  return i + 1;
}

const positions: Position[] = [];

function closePosition(p: Position, price: number, t: number): void {
  const gross = (price - p.entryPrice) * p.size;
  const fees = fee(p.entryPrice * p.size) + fee(price * p.size);
  netPnl += gross - fees;
  delete SLOTS[p.coin];
}

let netPnl = 0;

function run(trades: Trade[]): void {
  let i = 0;
  while (i < trades.length) {
    const t = trades[i];
    for (const p of positions) {
      if (t.coin === p.coin && t.side === 'sell' && t.price <= p.stopPrice) {
        closePosition(p, t.price, t.t);
        positions.splice(positions.indexOf(p), 1);
      }
    }
    if (positions.length === 0 || (positions.length < MAX_CONCURRENT && !SLOTS[t.coin])) {
      i = openPosition(trades, i);
      continue;
    }
    i++;
  }
  for (const p of positions) {
    const last = trades[trades.length - 1];
    closePosition(p, last.price, last.t);
  }
  positions.length = 0;
}

function main(): void {
  const args = process.argv.slice(2);
  const path = args[0] || join(dirname(fileURLToPath(import.meta.url)), 'trades.jsonl');
  const raw = readFileSync(path, 'utf8');
  const trades: Trade[] = raw
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));
  trades.sort((a, b) => a.t - b.t);
  run(trades);
  console.log(netPnl.toFixed(6));
}

main();
