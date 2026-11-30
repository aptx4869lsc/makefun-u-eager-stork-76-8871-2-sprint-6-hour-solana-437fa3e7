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
const MAX_OPEN_PER_SLOT = 2;

interface Trade {
  ts: number;
  coin: string;
  side: 'buy' | 'sell';
  price: number;
  size: number;
  volume: number;
}

interface Position {
  coin: string;
  entryPrice: number;
  size: number;
  openedAt: number;
  slot: number;
  stopPrice: number;
  targetPrice: number;
}

function fee(amount: number): number {
  return (amount * FEE_BPS) / 10000;
}

function slotOf(ts: number): number {
  return Math.floor(ts / SLOT_MS);
}

function eligible(trade: Trade): boolean {
  return trade.side === 'buy' && trade.volume >= MIN_VOLUME;
}

function pickEntry(trades: Trade[], open: Position[], cash: number, now: number): Trade | null {
  const candidates = trades.filter(
    (t) =>
      eligible(t) &&
      t.ts >= now - ENTRY_WINDOW_MS &&
      t.ts <= now &&
      !open.some((p) => p.coin === t.coin) &&
      t.size * t.price <= cash * MAX_VOLUME_SHARE
  );
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.volume - a.volume);
  return candidates[0];
}

function openPosition(trade: Trade, cash: number, slot: number): Position {
  const cost = trade.size * trade.price;
  const size = Math.min(TRADE_UNIT, Math.floor((cash * MAX_VOLUME_SHARE) / trade.price) || TRADE_UNIT);
  return {
    coin: trade.coin,
    entryPrice: trade.price,
    size,
    openedAt: trade.ts,
    slot,
    stopPrice: trade.price * (1 - STOP_LOSS_BPS / 10000),
    targetPrice: trade.price * (1 + TAKE_PROFIT_BPS / 10000)
  };
}

function closePosition(pos: Position, price: number, ts: number, log: Trade[]) {
  const gross = pos.size * price;
  const entryFee = fee(pos.size * pos.entryPrice);
  const exitFee = fee(gross);
  const net = gross - entryFee - exitFee;
  log.push({ ts, coin: pos.coin, side: 'sell', price, size: pos.size, volume: 0 });
  return { coin: pos.coin, net, entryPrice: pos.entryPrice, exitPrice: price, openedAt: pos.openedAt, closedAt: ts };
}

function run(inputPath: string, outputPath: string) {
  const raw = readFileSync(inputPath, 'utf8');
  const trades: Trade[] = raw
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Trade)
    .sort((a, b) => a.ts - b.ts);

  const log: Trade[] = [];
  const closed: Array<ReturnType<typeof closePosition>> = [];
  const open: Position[] = [];
  let cash = START_CAPITAL;
  const slotOpen = new Map<number, number>();

  for (const trade of trades) {
    const slot = slotOf(trade.ts);

    for (let i = open.length - 1; i >= 0; i--) {
      const pos = open[i];
      if (trade.coin !== pos.coin) continue;
      if (trade.ts - pos.openedAt > MAX_HOLD_MS ||
          trade.price <= pos.stopPrice ||
          trade.price >= pos.targetPrice) {
        const result = closePosition(pos, trade.price, trade.ts, log);
        closed.push(result);
        cash += result.net;
        open.splice(i, 1);
      }
    }

    if (open.length < MAX_POSITIONS) {
      const openedInSlot = slotOpen.get(slot) ?? 0;
      if (openedInSlot < MAX_OPEN_PER_SLOT) {
        const entry = pickEntry(trades, open, cash, trade.ts);
        if (entry) {
          const pos = openPosition(entry, cash, slot);
          const cost = pos.size * pos.entryPrice;
          if (cost <= cash) {
            cash -= cost + fee(cost);
            open.push(pos);
            slotOpen.set(slot, openedInSlot + 1);
            log.push({ ts: entry.ts, coin: entry.coin, side: 'buy', price: entry.price, size: pos.size, volume: entry.volume });
          }
        }
      }
    }
  }

  for (const pos of open) {
    const last = trades.filter((t) => t.coin === pos.coin).pop();
    const price = last ? last.price : pos.entryPrice;
    const result = closePosition(pos, price, last ? last.ts : pos.openedAt + MAX_HOLD_MS, log);
    closed.push(result);
    cash += result.net;
  }

  const summary = {
    startCapital: START_CAPITAL,
    finalCash: Number(cash.toFixed(6)),
    netPnl: Number((cash - START_CAPITAL).toFixed(6)),
    tradesOpened: log.filter((t) => t.side === 'buy').length,
    tradesClosed: log.filter((t) => t.side === 'sell').length,
    closed,
    digest: createHash('sha256').update(JSON.stringify(closed)).digest('hex')
  };

  writeFileSync(outputPath, JSON.stringify(summary, null, 2) + '\n');
}

const args = process.argv.slice(2);
const inputIdx = args.indexOf('--input');
const outputIdx = args.indexOf('--output');
const inputPath = inputIdx !== -1 ? args[inputIdx + 1] : 'trades.jsonl';
const outputPath = outputIdx !== -1 ? args[outputIdx + 1] : 'trades_out.jsonl';

run(inputPath, outputPath);
