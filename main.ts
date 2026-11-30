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
}

const STARTING_SOL = 10;
const FEE_BPS = 60;
const MAX_POSITIONS = 5;
const MAX_HOLD_MS = 60 * 60 * 1000;
const STOP_LOSS_BPS = 400;
const TAKE_PROFIT_BPS = 800;
const MAX_NOTIONAL_FRACTION = 0.4;
const MAX_TRADE_USD = 100;

function fee(amount: number, bps: number): number {
  return amount * (bps / 10_000);
}

function loadTrades(path: string): Trade[] {
  const raw = readFileSync(path, 'utf8');
  const trades: Trade[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Trade;
      if (parsed && typeof parsed.coin === 'string' && typeof parsed.price === 'number') {
        trades.push(parsed);
      }
    } catch {
      // skip malformed lines
    }
  }
  return trades.sort((a, b) => a.t - b.t);
}

function pickCoin(trades: Trade[], open: Map<string, Position>, now: number): Trade | null {
  let best: Trade | null = null;
  let bestScore = -Infinity;
  for (const trade of trades) {
    if (trade.t > now) break;
    if (trade.side !== 'buy') continue;
    if (open.has(trade.coin)) continue;
    if (trade.price <= 0) continue;
    const score = Math.log1p(trade.size);
    if (score > bestScore) {
      bestScore = score;
      best = trade;
    }
  }
  return best;
}

function run(path: string): void {
  const trades = loadTrades(path);
  const open = new Map<string, Position>();
  const closed: Position[] = [];
  let cash = STARTING_SOL;
  let feesPaid = 0;

  for (const trade of trades) {
    if (trade.side === 'buy') {
      if (open.size >= MAX_POSITIONS) continue;
      if (open.has(trade.coin)) continue;
      if (trade.price <= 0) continue;
      const notional = Math.min(MAX_TRADE_USD, cash * MAX_NOTIONAL_FRACTION);
      if (notional <= 0) continue;
      const size = notional / trade.price;
      const feeAmount = fee(notional, FEE_BPS);
      if (feeAmount > cash) continue;
      cash -= feeAmount;
      feesPaid += feeAmount;
      open.set(trade.coin, { coin: trade.coin, entryPrice: trade.price, size, entryT: trade.t });
      continue;
    }

    const pos = open.get(trade.coin);
    if (!pos) continue;
    if (trade.price <= 0) continue;

    const elapsed = trade.t - pos.entryT;
    const priceChangeBps = ((trade.price - pos.entryPrice) / pos.entryPrice) * 10_000;
    const shouldClose =
      priceChangeBps <= -STOP_LOSS_BPS ||
      priceChangeBps >= TAKE_PROFIT_BPS ||
      elapsed >= MAX_HOLD_MS;

    if (!shouldClose) continue;

    const gross = pos.size * trade.price;
    const exitFee = fee(gross, FEE_BPS);
    cash += gross - exitFee;
    feesPaid += exitFee;
    closed.push({ ...pos, entryPrice: trade.price });
    open.delete(trade.coin);
  }

  const openValue = [...open.values()].reduce((sum, pos) => sum + pos.size * pos.entryPrice, 0);
  const netPnl = cash + openValue - STARTING_SOL;

  console.log(JSON.stringify({
    starting_sol: STARTING_SOL,
    cash_sol: Number(cash.toFixed(8)),
    open_value_sol: Number(openValue.toFixed(8)),
    net_pnl_sol: Number(netPnl.toFixed(8)),
    fees_paid_sol: Number(feesPaid.toFixed(8)),
    positions_opened: closed.length + open.size,
    positions_closed: closed.length,
    positions_open: open.size,
  }, null, 2));
}

const here = dirname(fileURLToPath(import.meta.url));
const input = process.argv[2] ?? join(here, 'trades.jsonl');
run(input);
