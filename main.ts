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
  size: number;
}

interface Position {
  coin: string;
  entryPrice: number;
  size: number;
  entryTs: number;
  slot: number;
}

function fee(amount: number): number {
  return (amount * FEE_BPS) / 10000;
}

function slotOf(ts: number): number {
  return Math.floor(ts / SLOT_MS);
}

function eligible(tr: Trade, held: Set<string>): boolean {
  if (held.has(tr.coin)) return false;
  if (tr.side !== 'buy') return false;
  if (tr.size < MIN_VOLUME) return false;
  return true;
}

function run(input: string, output: string): void {
  const lines = readFileSync(input, 'utf8').split('\n').filter((l) => l.trim().length > 0);
  const trades: Trade[] = lines.map((l) => JSON.parse(l) as Trade);
  trades.sort((a, b) => a.ts - b.ts);

  let cash = START_CAPITAL;
  const positions: Position[] = [];
  const held = new Set<string>();
  const orders: string[] = [];
  const slots = new Set<number>();

  for (const tr of trades) {
    slots.add(slotOf(tr.ts));

    for (let i = positions.length - 1; i >= 0; i--) {
      const p = positions[i];
      const heldMs = tr.ts - p.entryTs;
      if (heldMs > MAX_HOLD_MS) {
        const exitPrice = tr.price;
        const proceeds = p.size * exitPrice;
        cash += proceeds - fee(proceeds);
        orders.push(JSON.stringify({ coin: p.coin, action: 'close', ts: tr.ts, price: exitPrice, reason: 'timeout' }));
        positions.splice(i, 1);
        held.delete(p.coin);
        continue;
      }
      if (tr.coin === p.coin && tr.side === 'sell') {
        const exitPrice = tr.price;
        const proceeds = p.size * exitPrice;
        const lossBps = ((p.entryPrice - exitPrice) / p.entryPrice) * 10000;
        const gainBps = ((exitPrice - p.entryPrice) / p.entryPrice) * 10000;
        let reason = 'timeout';
        if (lossBps >= STOP_LOSS_BPS) reason = 'stop_loss';
        else if (gainBps >= TAKE_PROFIT_BPS) reason = 'take_profit';
        cash += proceeds - fee(proceeds);
        orders.push(JSON.stringify({ coin: p.coin, action: 'close', ts: tr.ts, price: exitPrice, reason }));
        positions.splice(i, 1);
        held.delete(p.coin);
      }
    }

    if (positions.length < MAX_POSITIONS && eligible(tr, held)) {
      const budget = Math.min(TRADE_UNIT, cash - fee(TRADE_UNIT * tr.price));
      if (budget <= 0) continue;
      const size = budget / tr.price;
      const cost = size * tr.price;
      if (cost + fee(cost) > cash) continue;
      cash -= cost + fee(cost);
      positions.push({ coin: tr.coin, entryPrice: tr.price, size, entryTs: tr.ts, slot: slotOf(tr.ts) });
      held.add(tr.coin);
      orders.push(JSON.stringify({ coin: tr.coin, action: 'open', ts: tr.ts, price: tr.price, size }));
    }
  }

  for (const p of positions) {
    const last = trades[trades.length - 1];
    const exitPrice = last ? last.price : p.entryPrice;
    const proceeds = p.size * exitPrice;
    cash += proceeds - fee(proceeds);
    orders.push(JSON.stringify({ coin: p.coin, action: 'close', ts: last ? last.ts : p.entryTs, price: exitPrice, reason: 'eod' }));
  }

  writeFileSync(output, orders.join('\n') + '\n');
  const digest = createHash('sha256').update(String(cash)).digest('hex');
  process.stdout.write(`net_pnl_sol=${cash - START_CAPITAL}\nfinal_equity=${cash}\nslots=${slots.size}\norders=${orders.length}\nsha256=${digest}\n`);
}

const args = process.argv.slice(2);
const inputIdx = args.indexOf('--input');
const outputIdx = args.indexOf('--output');
const input = inputIdx >= 0 ? args[inputIdx + 1] : 'trades.jsonl';
const output = outputIdx >= 0 ? args[outputIdx + 1] : 'trades_out.jsonl';
run(input, output);
