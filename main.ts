import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const START_CAPITAL = 10;
const FEE_BPS = 60;
const MAX_POSITIONS = 5;
const MIN_VOLUME = 50;
const MAX_VOLUME_SHARE = 0.25;
const ENTRY_WINDOW_MS = 30 * 60 * 1000;
const EXIT_WINDOW_MS = 30 * 60 * 1000;
const MAX_HOLD_MS = 90 * 60 * 1000;
const TRADE_UNIT = 0.5;
const STOP_LOSS_BPS = 300;
const TAKE_PROFIT_BPS = 200;
const SLOT_MS = 60 * 1000;

interface Trade {
  slot?: number;
  ts?: number;
  coin: string;
  price: number;
  volume: number;
}

interface Position {
  coin: string;
  entryPrice: number;
  size: number;
  openedAt: number;
  stopPrice: number;
  targetPrice: number;
}

function fee(amount: number): number {
  return (amount * FEE_BPS) / 10000;
}

function slotOf(ts: number): number {
  return Math.floor(ts / SLOT_MS);
}

function loadTrades(path: string): Trade[] {
  const raw = readFileSync(path, 'utf8');
  const out: Trade[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const rec = JSON.parse(trimmed) as Trade;
    if (typeof rec.coin !== 'string' || typeof rec.price !== 'number') continue;
    const ts = typeof rec.ts === 'number' ? rec.ts : typeof rec.slot === 'number' ? rec.slot * SLOT_MS : 0;
    out.push({ coin: rec.coin, price: rec.price, volume: Number(rec.volume) || 0, ts });
  }
  out.sort((a, b) => a.ts - b.ts);
  return out;
}

function run(trades: Trade[]): { realized: number; open: number; orders: number } {
  let cash = START_CAPITAL;
  const positions: Position[] = [];
  let orders = 0;

  for (const trade of trades) {
    const held = positions.filter((p) => p.coin === trade.coin);
    for (const pos of held) {
      const exit = Math.max(fee(pos.size * trade.price), 0.000001);
      if (trade.price <= pos.stopPrice || trade.price >= pos.targetPrice || trade.ts - pos.openedAt >= MAX_HOLD_MS) {
        cash += pos.size * trade.price - exit;
        positions.splice(positions.indexOf(pos), 1);
        orders++;
      }
    }

    if (positions.length >= MAX_POSITIONS) continue;
    if (trade.volume < MIN_VOLUME) continue;
    if (trade.price <= 0) continue;

    const heldValue = positions.reduce((sum, p) => sum + p.size * p.entryPrice, 0);
    const budget = Math.min(TRADE_UNIT, Math.max(0, START_CAPITAL - heldValue) * MAX_VOLUME_SHARE);
    if (budget < TRADE_UNIT * 0.5) continue;

    const entryFee = fee(budget);
    const size = budget / trade.price;
    if (size <= 0) continue;
    positions.push({
      coin: trade.coin,
      entryPrice: trade.price,
      size,
      openedAt: trade.ts,
      stopPrice: trade.price * (1 - STOP_LOSS_BPS / 10000),
      targetPrice: trade.price * (1 + TAKE_PROFIT_BPS / 10000),
    });
    cash -= budget + entryFee;
    orders++;
  }

  const open = positions.reduce((sum, p) => sum + p.size * p.entryPrice, 0);
  return { realized: cash, open, orders };
}

function main(): void {
  const args = process.argv.slice(2);
  const input = args[args.indexOf('--input') + 1];
  const output = args[args.indexOf('--output') + 1];
  if (!input || !output) {
    throw new Error('usage: node main.ts --input trades.jsonl --output trades_out.jsonl');
  }
  const trades = loadTrades(input);
  const result = run(trades);
  const digest = createHash('sha256').update(JSON.stringify(result)).digest('hex');
  writeFileSync(output, JSON.stringify({ ...result, trades: trades.length, digest }, null, 2));
}

main();
