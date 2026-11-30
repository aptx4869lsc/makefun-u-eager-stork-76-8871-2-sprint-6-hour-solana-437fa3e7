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
  openedAt: number;
  bestPrice: number;
}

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

function feeRate(trade: Trade): number {
  const raw = trade.fee_bps;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw < 10000) {
    return raw / 10000;
  }
  return FEE_BPS / 10000;
}

function readReplay(path: string): Trade[] {
  const text = readFileSync(path, 'utf8');
  const trades: Trade[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    const record = parsed as Record<string, unknown>;
    const t = Number(record.t);
    const coin = String(record.coin ?? '');
    const side = String(record.side ?? '');
    const price = Number(record.price);
    const size = Number(record.size);
    if (!Number.isFinite(t) || !coin || (side !== 'buy' && side !== 'sell') || !Number.isFinite(price) || price <= 0 || !Number.isFinite(size) || size <= 0) {
      continue;
    }
    trades.push({ t, coin, side, price, size, fee_bps: Number(record.fee_bps) });
  }
  trades.sort((a, b) => a.t - b.t);
  return trades;
}

function run(trades: Trade[]): { netPnl: number; grossPnl: number; fees: number; tradesPlaced: number } {
  let cash = START_CAPITAL;
  let invested = 0;
  const positions: Position[] = [];
  let feesPaid = 0;
  let tradesPlaced = 0;
  const volumeByCoin = new Map<string, number>();

  for (const trade of trades) {
    for (const position of positions) {
      if (trade.coin !== position.coin || trade.side !== 'sell') continue;
      const heldMs = trade.t - position.openedAt;
      const stopLoss = position.entryPrice * (1 - STOP_LOSS_BPS / 10000);
      const takeProfit = position.entryPrice * (1 + TAKE_PROFIT_BPS / 10000);
      const shouldClose = heldMs >= EXIT_WINDOW_MS || heldMs >= MAX_HOLD_MS || trade.price <= stopLoss || trade.price >= takeProfit;
      if (!shouldClose) continue;
      const rate = feeRate(trade);
      const proceeds = trade.size * trade.price * (1 - rate);
      cash += proceeds;
      invested -= position.size * position.entryPrice;
      feesPaid += position.size * position.entryPrice * rate + trade.size * trade.price * rate;
      tradesPlaced += 1;
      volumeByCoin.set(position.coin, (volumeByCoin.get(position.coin) ?? 0) + trade.size * trade.price);
      positions.splice(positions.indexOf(position), 1);
    }

    if (trade.side !== 'buy' || positions.length >= MAX_POSITIONS) continue;
    const heldMs = trade.t - (positions.length ? positions[positions.length - 1].openedAt : trade.t);
    if (heldMs > ENTRY_WINDOW_MS) continue;
    const coinVolume = volumeByCoin.get(trade.coin) ?? 0;
    if (coinVolume > 0 && coinVolume / START_CAPITAL > MAX_VOLUME_SHARE) continue;
    const notional = Math.min(TRADE_UNIT, cash);
    if (notional < 0.01) continue;
    const rate = feeRate(trade);
    const size = notional / trade.price;
    const cost = notional * (1 + rate);
    if (cost > cash) continue;
    cash -= cost;
    invested += notional;
    feesPaid += notional * rate;
    tradesPlaced += 1;
    volumeByCoin.set(trade.coin, coinVolume + notional);
    positions.push({ coin: trade.coin, entryPrice: trade.price, size, openedAt: trade.t, bestPrice: trade.price });
  }

  const markPrice = (position: Position): number => trades.length ? trades[trades.length - 1].price : position.entryPrice;
  for (const position of positions) {
    cash += position.size * markPrice(position);
    invested -= position.size * position.entryPrice;
  }

  const grossPnl = START_CAPITAL - cash + invested;
  const netPnl = grossPnl - feesPaid;
  return { netPnl, grossPnl, fees: feesPaid, tradesPlaced };
}

function main(): void {
  const here = typeof __dirname !== 'undefined'
    ? __dirname
    : dirname(fileURLToPath(import.meta.url));
  const replayPath = process.argv[2] ?? join(here, 'trades.jsonl');
  const trades = readReplay(replayPath);
  const result = run(trades);
  console.log(JSON.stringify({
    startCapital: START_CAPITAL,
    tradesRead: trades.length,
    tradesPlaced: result.tradesPlaced,
    grossPnl: Number(result.grossPnl.toFixed(8)),
    fees: Number(result.fees.toFixed(8)),
    netPnl: Number(result.netPnl.toFixed(8)),
  }));
}

main();
