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

interface Trade {
  ts: number;
  coin: string;
  side: 'buy' | 'sell';
  price: number;
  size: number;
}

interface Position {
  coin: string;
  entryPrice: number;
  size: number;
  openedAt: number;
  bestPrice: number;
}

function fee(amount: number): number {
  return (amount * FEE_BPS) / 10000;
}

function eligible(trades: Trade[], coin: string, windowMs: number): number {
  const now = trades[trades.length - 1]?.ts ?? 0;
  const recent = trades.filter(
    (t) =>
      t.coin === coin &&
      t.side === 'buy' &&
      t.ts >= now - windowMs &&
      t.ts <= now,
  );
  return recent.reduce((sum, t) => sum + t.size * t.price, 0);
}

function run(trades: Trade[]): { netPnl: number; positions: number } {
  let cash = START_CAPITAL;
  const open: Position[] = [];
  const closed: Position[] = [];

  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    const now = t.ts;

    for (const p of [...open]) {
      if (now - p.openedAt >= MAX_HOLD_MS) {
        const proceeds = p.size * t.price;
        cash += proceeds - fee(proceeds);
        closed.push({ ...p, entryPrice: t.price });
        open.splice(open.indexOf(p), 1);
        continue;
      }
      if (t.coin === p.coin && t.side === 'sell') {
        const proceeds = p.size * t.price;
        cash += proceeds - fee(proceeds);
        closed.push({ ...p, entryPrice: t.price });
        open.splice(open.indexOf(p), 1);
      }
    }

    if (t.side !== 'buy') continue;
    if (open.length >= MAX_POSITIONS) continue;
    if (cash < TRADE_UNIT) continue;

    const vol = eligible(trades.slice(0, i + 1), t.coin, ENTRY_WINDOW_MS);
    if (vol < MIN_VOLUME) continue;
    if (vol > MAX_VOLUME_SHARE * START_CAPITAL) continue;

    const spend = Math.min(TRADE_UNIT, cash);
    const feeAmount = fee(spend);
    cash -= spend + feeAmount;
    open.push({
      coin: t.coin,
      entryPrice: t.price,
      size: spend / t.price,
      openedAt: now,
      bestPrice: t.price,
    });
  }

  for (const p of open) {
    const last = trades.filter((x) => x.coin === p.coin).pop();
    const price = last?.price ?? p.entryPrice;
    const proceeds = p.size * price;
    cash += proceeds - fee(proceeds);
  }

  const netPnl = cash - START_CAPITAL;
  return { netPnl, positions: closed.length };
}

function main(): void {
  const input = process.argv[2];
  if (!input) {
    console.error('usage: node main.ts <trades.jsonl>');
    process.exit(1);
  }

  const raw = readFileSync(input, 'utf8');
  const trades: Trade[] = raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Trade)
    .sort((a, b) => a.ts - b.ts);

  const result = run(trades);
  const digest = createHash('sha256')
    .update(JSON.stringify({ trades: trades.length, result }))
    .digest('hex');

  writeFileSync(
    'result.json',
    JSON.stringify(
      {
        input,
        trades: trades.length,
        netPnl: Number(result.netPnl.toFixed(8)),
        closedPositions: result.positions,
        digest,
      },
      null,
      2,
    ),
  );

  console.log(
    `net PnL: ${result.netPnl.toFixed(8)} SOL over ${trades.length} trades`,
  );
}

main();
