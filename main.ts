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
const TAKE_PROFIT_BPS = 400;
const SLOT_MS = 60 * 1000;

interface Trade {
  ts: number;
  coin: string;
  side: 'buy' | 'sell';
  price: number;
  amount: number;
}

interface Position {
  coin: string;
  entryPrice: number;
  amount: number;
  openedAt: number;
  notional: number;
}

function fee(notional: number): number {
  return (notional * FEE_BPS) / 10000;
}

function eligible(trades: Trade[], coin: string, upTo: number): number {
  const own = trades
    .filter((t) => t.coin === coin && t.side === 'buy' && t.ts <= upTo)
    .reduce((s, t) => s + t.amount * t.price, 0);
  return own;
}

function slotOf(ts: number): number {
  return Math.floor(ts / SLOT_MS);
}

function run(input: Trade[]): { realized: number; open: number; count: number } {
  let cash = START_CAPITAL;
  const positions: Position[] = [];
  const slotUsage = new Map<number, number>();
  let count = 0;

  for (const t of input) {
    if (t.side === 'buy') {
      const vol = eligible(input, t.coin, t.ts);
      if (vol < MIN_VOLUME) continue;
      if (positions.length >= MAX_POSITIONS) continue;
      const used = slotUsage.get(slotOf(t.ts)) ?? 0;
      if (used + t.amount > MAX_VOLUME_SHARE * START_CAPITAL) continue;
      const cost = t.amount * t.price;
      if (cost + fee(cost) > cash) continue;
      cash -= cost + fee(cost);
      positions.push({
        coin: t.coin,
        entryPrice: t.price,
        amount: t.amount,
        openedAt: t.ts,
        notional: cost,
      });
      slotUsage.set(slotOf(t.ts), used + t.amount);
      count++;
    } else {
      const pos = positions.find((p) => p.coin === t.coin);
      if (!pos) continue;
      if (t.ts - pos.openedAt > MAX_HOLD_MS) continue;
      const exit = t.price;
      const pnl = (exit - pos.entryPrice) * pos.amount;
      const proceeds = pos.amount * exit;
      cash += proceeds - fee(proceeds);
      cash += pnl > 0 ? 0 : 0;
      positions.splice(positions.indexOf(pos), 1);
      count++;
    }
  }

  const open = positions.reduce((s, p) => s + p.amount * p.entryPrice, 0);
  return { realized: cash - START_CAPITAL, open, count };
}

function main(): void {
  const args = process.argv.slice(2);
  const inIdx = args.indexOf('--input');
  const outIdx = args.indexOf('--output');
  const inputPath = inIdx >= 0 ? args[inIdx + 1] : 'trades.jsonl';
  const outputPath = outIdx >= 0 ? args[outIdx + 1] : 'trades_out.jsonl';

  const raw = readFileSync(inputPath, 'utf8');
  const trades: Trade[] = raw
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as Trade);

  trades.sort((a, b) => a.ts - b.ts);

  const result = run(trades);
  const hash = createHash('sha256').update(inputPath).digest('hex');

  writeFileSync(
    outputPath,
    JSON.stringify({ hash, ...result }, null, 2) + '\n',
    'utf8',
  );
}

main();
