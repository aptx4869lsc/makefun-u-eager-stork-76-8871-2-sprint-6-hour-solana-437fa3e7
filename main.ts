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

const args = process.argv.slice(2);
const inputPath = args[0] ?? join(dirname(fileURLToPath(import.meta.url)), 'trades.jsonl');

const FEE_BPS = 60;
const MAX_POSITIONS = 5;
const STARTING_SOL = 10;
const HOLD_MS = 60 * 60 * 1000;
const STOP_LOSS_BPS = 800;
const TAKE_PROFIT_BPS = 1500;

function fee(amount: number): number {
  return (amount * FEE_BPS) / 10_000;
}

function readTrades(path: string): Trade[] {
  const raw = readFileSync(path, 'utf8');
  const out: Trade[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Trade;
      if (parsed && typeof parsed.t === 'number' && typeof parsed.coin === 'string' && typeof parsed.price === 'number' && typeof parsed.size === 'number') {
        out.push({ ...parsed, side: parsed.side ?? 'buy' });
      }
    } catch {
      // skip malformed lines
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

function run(trades: Trade[]) {
  let cash = STARTING_SOL;
  const positions: Position[] = [];
  const closed: Array<{ coin: string; pnl: number }> = [];
  const seenCoins = new Set<string>();
  const bought = new Set<string>();

  for (const trade of trades) {
    if (trade.side !== 'buy') continue;
    if (!seenCoins.has(trade.coin)) {
      seenCoins.add(trade.coin);
    }
    if (bought.has(trade.coin)) continue;
    if (positions.length >= MAX_POSITIONS) continue;
    if (trade.price <= 0 || trade.size <= 0) continue;

    const cost = trade.size * trade.price;
    const feeAmount = fee(cost);
    if (cost + feeAmount > cash) continue;

    cash -= cost + feeAmount;
    bought.add(trade.coin);
    positions.push({ coin: trade.coin, entryPrice: trade.price, size: trade.size, entryT: trade.t });
  }

  const priceOf = (coin: string, atT: number): number | undefined => {
    let best: number | undefined;
    for (const tr of trades) {
      if (tr.coin !== coin || tr.side !== 'sell') continue;
      if (tr.t < atT) continue;
      if (best === undefined || tr.price > best) best = tr.price;
    }
    return best;
  };

  for (const pos of positions) {
    const exit = priceOf(pos.coin, pos.entryT + HOLD_MS);
    if (exit === undefined) continue;
    const gross = pos.size * exit;
    const exitFee = fee(gross);
    const pnl = gross - exitFee - pos.entryPrice * pos.size - fee(pos.entryPrice * pos.size);
    cash += gross - exitFee;
    closed.push({ coin: pos.coin, pnl });
  }

  return { cash, closed };
}

const trades = readTrades(inputPath);
const result = run(trades);
const netPnl = result.cash - STARTING_SOL;

console.log(JSON.stringify({
  starting_sol: STARTING_SOL,
  net_pnl_sol: Number(netPnl.toFixed(8)),
  closed_positions: result.closed.length,
  final_cash_sol: Number(result.cash.toFixed(8)),
}, null, 2));
