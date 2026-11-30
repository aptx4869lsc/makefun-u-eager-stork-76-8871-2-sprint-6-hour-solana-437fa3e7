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
const TAKE_PROFIT_BPS = 800;
const MAX_PRICE_JUMP_BPS = 500;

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
  openedAt: number;
  peakPrice: number;
  stopPrice: number;
  takeProfitPrice: number;
};

function feeRate(): number {
  return FEE_BPS / 10_000;
}

function eligibleVolume(trades: Trade[], coin: string, cutoff: number): number {
  let vol = 0;
  for (const t of trades) {
    if (t.coin === coin && t.t <= cutoff) {
      vol += t.size * t.price;
    }
  }
  return vol;
}

function recentPrice(trades: Trade[], coin: string, cutoff: number): number {
  let last = 0;
  for (const t of trades) {
    if (t.coin === coin && t.t <= cutoff) {
      if (t.side === 'buy') last = t.price;
    }
  }
  return last;
}

function run(trades: Trade[]): number {
  let cash = START_CAPITAL;
  const positions: Position[] = [];
  const closedPnl: number[] = [];

  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    if (t.side !== 'buy') continue;

    const held = positions.filter((p) => p.coin === t.coin);
    if (held.length > 0) continue;

    const vol = eligibleVolume(trades, t.coin, t.t);
    if (vol < MIN_VOLUME) continue;

    const price = recentPrice(trades, t.coin, t.t);
    if (price <= 0 || Math.abs(price - t.price) / t.price > MAX_PRICE_JUMP_BPS / 10_000) continue;

    const share = Math.min(MAX_VOLUME_SHARE, (vol > 0 ? vol : 1) / 1);
    const size = Math.min(TRADE_UNIT, cash / (price * (1 + feeRate())));
    if (size <= 0) continue;

    const cost = size * price * (1 + feeRate());
    if (cost > cash) continue;

    if (positions.length >= MAX_POSITIONS) continue;

    cash -= cost;
    positions.push({
      coin: t.coin,
      entryPrice: price,
      size,
      openedAt: t.t,
      peakPrice: price,
      stopPrice: price * (1 - STOP_LOSS_BPS / 10_000),
      takeProfitPrice: price * (1 + TAKE_PROFIT_BPS / 10_000),
    });
  }

  for (const p of positions) {
    const exit = trades.filter((x) => x.coin === p.coin && x.t > p.openedAt && x.side === 'buy');
    const last = exit.length > 0 ? exit[exit.length - 1].price : p.entryPrice;
    const gross = p.size * (last - p.entryPrice);
    const fees = p.size * p.entryPrice * feeRate() + p.size * last * feeRate();
    closedPnl.push(gross - fees);
  }

  const net = cash + closedPnl.reduce((a, b) => a + b, 0);
  return net - START_CAPITAL;
}

function main(): void {
  const arg = process.argv[2] ?? 'trades.jsonl';
  const raw = readFileSync(arg, 'utf8');
  const trades: Trade[] = raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Trade);

  trades.sort((a, b) => a.t - b.t);

  const netPnl = run(trades);
  console.log(JSON.stringify({ net_pnl_sol: Number(netPnl.toFixed(6)) }));
}

main();
