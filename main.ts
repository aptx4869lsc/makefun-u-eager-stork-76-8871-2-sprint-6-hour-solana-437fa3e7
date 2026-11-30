import { readFileSync } from 'node:fs';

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
const MAX_SAME_COIN = 2;

type Trade = {
  t: number;
  coin: string;
  side: 'buy' | 'sell';
  price: number;
  size: number;
};

type Position = {
  coin: string;
  entryPrice: number;
  size: number;
  entryT: number;
  stopPrice: number;
  targetPrice: number;
  sameCoinCount: number;
};

function fee(amount: number): number {
  return (amount * FEE_BPS) / 10000;
}

function readTrades(path: string): Trade[] {
  const raw = readFileSync(path, 'utf8');
  const out: Trade[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Trade;
      if (obj && typeof obj.t === 'number' && typeof obj.coin === 'string' &&
          (obj.side === 'buy' || obj.side === 'sell') &&
          typeof obj.price === 'number' && typeof obj.size === 'number') {
        out.push(obj);
      }
    } catch {
      // skip malformed replay lines
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

function bestExit(trades: Trade[], pos: Position, from: number): number | null {
  let best: number | null = null;
  for (const tr of trades) {
    if (tr.t < from || tr.coin !== pos.coin || tr.side !== 'sell') continue;
    if (best === null || tr.t < best) best = tr.t;
  }
  return best;
}

function run(trades: Trade[]): { netPnl: number; closed: number; open: number } {
  let cash = START_CAPITAL;
  const positions: Position[] = [];
  const closedCount: Position[] = [];
  const seenCoins = new Set<string>();

  for (const tr of trades) {
    if (tr.side !== 'buy') continue;
    if (positions.length >= MAX_POSITIONS) continue;
    if (!seenCoins.has(tr.coin) && positions.filter((p) => p.coin === tr.coin).length >= MAX_SAME_COIN) continue;
    if (tr.size < MIN_VOLUME) continue;
    if (tr.size > START_CAPITAL * MAX_VOLUME_SHARE) continue;
    if (tr.price <= 0) continue;

    const cost = tr.size * tr.price;
    const feeAmount = fee(cost);
    if (cash < cost + feeAmount) continue;
    cash -= cost + feeAmount;

    const pos: Position = {
      coin: tr.coin,
      entryPrice: tr.price,
      size: tr.size,
      entryT: tr.t,
      stopPrice: tr.price * (1 - STOP_LOSS_BPS / 10000),
      targetPrice: tr.price * (1 + TAKE_PROFIT_BPS / 10000),
      sameCoinCount: positions.filter((p) => p.coin === tr.coin).length,
    };
    positions.push(pos);
    seenCoins.add(tr.coin);

    const exitAt = bestExit(trades, pos, tr.t + 1);
    if (exitAt !== null && exitAt - tr.t <= EXIT_WINDOW_MS) {
      const exitTrade = trades.find((x) => x.t === exitAt && x.coin === pos.coin && x.side === 'sell');
      if (exitTrade) {
        const proceeds = pos.size * exitTrade.price;
        const exitFee = fee(proceeds);
        cash += proceeds - exitFee;
        closedCount.push(pos);
        positions.splice(positions.indexOf(pos), 1);
      }
    }
  }

  for (const pos of [...positions]) {
    const exitAt = bestExit(trades, pos, pos.entryT + 1);
    const exitPrice = exitAt !== null
      ? trades.find((x) => x.t === exitAt && x.coin === pos.coin && x.side === 'sell')?.price ?? pos.entryPrice
      : pos.entryPrice;
    const proceeds = pos.size * exitPrice;
    const exitFee = fee(proceeds);
    cash += proceeds - exitFee;
    closedCount.push(pos);
    positions.splice(positions.indexOf(pos), 1);
  }

  return { netPnl: cash - START_CAPITAL, closed: closedCount.length, open: 0 };
}

function main(): void {
  const input = process.argv[2] ?? 'trades.jsonl';
  const trades = readTrades(input);
  const result = run(trades);
  process.stdout.write(JSON.stringify({ netPnl: Number(result.netPnl.toFixed(6)), closed: result.closed, open: result.open }) + '\n');
}

main();
