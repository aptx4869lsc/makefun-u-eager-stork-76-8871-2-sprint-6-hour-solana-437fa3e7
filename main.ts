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
const TAKE_PROFIT_BPS = 200;

interface Trade {
  t: number;
  coin: string;
  side: 'buy' | 'sell';
  price: number;
  size: number;
}

interface Position {
  coin: string;
  entryPrice: number;
  size: number;
  entryT: number;
  peakPrice: number;
}

function fee(amount: number): number {
  return amount * (FEE_BPS / 10_000);
}

function eligible(trades: Trade[], coin: string, t: number): boolean {
  const window = trades.filter(
    (x) => x.coin === coin && x.t >= t - ENTRY_WINDOW_MS && x.t <= t,
  );
  if (window.length < 5) return false;
  const volume = window.reduce((s, x) => s + x.size * x.price, 0);
  if (volume < MIN_VOLUME) return false;
  const buys = window.filter((x) => x.side === 'buy').length;
  return buys / window.length >= 0.6;
}

function run(path: string): number {
  const raw = readFileSync(path, 'utf8');
  const trades: Trade[] = raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Trade);
  trades.sort((a, b) => a.t - b.t);

  let cash = START_CAPITAL;
  const positions: Position[] = [];
  const openCoins = new Set<string>();
  const traded = new Set<string>();

  for (const trade of trades) {
    if (trade.side !== 'buy') continue;
    if (positions.length >= MAX_POSITIONS) continue;
    if (openCoins.has(trade.coin)) continue;
    if (!eligible(trades, trade.coin, trade.t)) continue;
    if (trade.price <= 0) continue;

    const size = Math.min(TRADE_UNIT, cash / (trade.price * (1 + FEE_BPS / 10_000)));
    if (size < 0.01) continue;

    const cost = size * trade.price;
    cash -= cost + fee(cost);
    positions.push({
      coin: trade.coin,
      entryPrice: trade.price,
      size,
      entryT: trade.t,
      peakPrice: trade.price,
    });
    openCoins.add(trade.coin);
    traded.add(trade.coin);
  }

  for (const pos of positions) {
    const later = trades
      .filter((x) => x.coin === pos.coin && x.t > pos.entryT)
      .sort((a, b) => a.t - b.t);
    let exitPrice = pos.entryPrice;
    for (const tick of later) {
      if (tick.t - pos.entryT > MAX_HOLD_MS) break;
      if (tick.side === 'sell' && tick.price > 0) exitPrice = tick.price;
      pos.peakPrice = Math.max(pos.peakPrice, tick.price);
    }
    const proceeds = pos.size * exitPrice;
    cash += proceeds - fee(proceeds);
  }

  return cash - START_CAPITAL;
}

const path = process.argv[2] ?? 'trades.jsonl';
const pnl = run(path);
console.log(JSON.stringify({ net_pnl_sol: Number(pnl.toFixed(6)) }));
