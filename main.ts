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

const MAX_OPEN = 5;
const FEE_BPS = 60;
const STOP_BPS = 300;
const TARGET_BPS = 800;
const HOLD_MS = 10 * 60 * 1000;
const COOLDOWN_MS = 2 * 60 * 1000;

function fee(amount: number, bps: number): number {
  return Math.round(amount * bps) / 10000;
}

function loadTrades(path: string): Trade[] {
  const raw = readFileSync(path, 'utf8');
  const out: Trade[] = [];
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    try {
      const o = JSON.parse(s);
      if (o && typeof o.t === 'number' && typeof o.coin === 'string' &&
          typeof o.price === 'number' && typeof o.size === 'number') {
        out.push({
          t: o.t,
          coin: o.coin,
          side: o.side === 'sell' ? 'sell' : 'buy',
          price: o.price,
          size: o.size,
          fee_bps: typeof o.fee_bps === 'number' ? o.fee_bps : FEE_BPS,
        });
      }
    } catch {
      // skip malformed line
    }
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

function run(trades: Trade[]): { netPnl: number; closed: number } {
  const open: Position[] = [];
  const lastBuy = new Map<string, number>();
  let cashPnl = 0;
  let closed = 0;

  for (const tr of trades) {
    if (tr.side !== 'buy') continue;
    if (tr.price <= 0) continue;

    const now = tr.t;
    for (let i = open.length - 1; i >= 0; i--) {
      const p = open[i];
      const held = now - p.entryT;
      const hitStop = tr.coin === p.coin && tr.price <= p.stopPrice;
      const hitTarget = tr.coin === p.coin && tr.price >= p.targetPrice;
      if (hitStop || hitTarget || held >= HOLD_MS) {
        const exitPrice = tr.price;
        const gross = p.size * exitPrice;
        const exitFee = fee(gross, FEE_BPS);
        const entryFee = fee(p.size * p.entryPrice, FEE_BPS);
        cashPnl += gross - exitFee - (p.size * p.entryPrice + entryFee);
        open.splice(i, 1);
        closed++;
      }
    }

    if (open.length >= MAX_OPEN) continue;
    const last = lastBuy.get(tr.coin);
    if (last !== undefined && now - last < COOLDOWN_MS) continue;

    const pos: Position = {
      coin: tr.coin,
      entryPrice: tr.price,
      size: tr.size,
      entryT: now,
      stopPrice: tr.price * (1 - STOP_BPS / 10000),
      targetPrice: tr.price * (1 + TARGET_BPS / 10000),
    };
    open.push(pos);
    lastBuy.set(tr.coin, now);
  }

  return { netPnl: cashPnl, closed };
}

function main(): void {
  const here = dirname(fileURLToPath(import.meta.url));
  const arg = process.argv[2];
  const path = arg ? arg : join(here, 'trades.jsonl');
  const trades = loadTrades(path);
  const r = run(trades);
  process.stdout.write(
    JSON.stringify({
      trades: trades.length,
      closed: r.closed,
      net_pnl_sol: Math.round(r.netPnl * 1e6) / 1e6,
    }) + '\n',
  );
}

main();
