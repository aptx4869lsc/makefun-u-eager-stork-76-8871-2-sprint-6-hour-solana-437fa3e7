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
  takeProfitPrice: number;
}

const FEE_BPS = 60;
const MAX_POSITIONS = 5;
const INITIAL_CAPITAL = 10;
const STOP_LOSS_BPS = 300;
const TAKE_PROFIT_BPS = 500;
const MAX_HOLD_MS = 30 * 60 * 1000;
const TRADE_INTERVAL_MS = 60 * 1000;

function loadTrades(path: string): Trade[] {
  const content = readFileSync(path, 'utf-8');
  const trades: Trade[] = [];
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as Trade;
      if (obj && typeof obj.t === 'number' && typeof obj.coin === 'string' && typeof obj.side === 'string' && typeof obj.price === 'number' && typeof obj.size === 'number') {
        trades.push(obj);
      }
    } catch {
      // skip malformed lines
    }
  }
  return trades;
}

function getRecentPrice(trades: Trade[], coin: string, upToTime: number, windowMs: number): number | null {
  let best: Trade | null = null;
  for (const t of trades) {
    if (t.coin !== coin || t.side !== 'buy' || t.t > upToTime || t.t < upToTime - windowMs) continue;
    if (!best || t.t > best.t) best = t;
  }
  return best ? best.price : null;
}

function getExitPrice(trades: Trade[], coin: string, fromTime: number, windowMs: number): number | null {
  let best: Trade | null = null;
  for (const t of trades) {
    if (t.coin !== coin || t.side !== 'sell' || t.t < fromTime || t.t > fromTime + windowMs) continue;
    if (!best || t.t < best.t) best = t;
  }
  return best ? best.price : null;
}

function runBot(trades: Trade[]): { netPnl: number; positions: number } {
  let cash = INITIAL_CAPITAL;
  const openPositions: Position[] = [];
  const closedPositions: Position[] = [];
  const seenCoins = new Set<string>();

  const sortedTrades = [...trades].sort((a, b) => a.t - b.t);

  for (let i = 0; i < sortedTrades.length; i++) {
    const trade = sortedTrades[i];
    const currentTime = trade.t;

    // Close positions that hit stop-loss, take-profit, or timeout
    for (let j = openPositions.length - 1; j >= 0; j--) {
      const pos = openPositions[j];
      const exitPrice = getExitPrice(trades, pos.coin, currentTime, TRADE_INTERVAL_MS);
      if (exitPrice === null) continue;

      const shouldClose =
        exitPrice <= pos.stopPrice ||
        exitPrice >= pos.takeProfitPrice ||
        (currentTime - pos.entryT) >= MAX_HOLD_MS;

      if (shouldClose) {
        const fee = (exitPrice * pos.size * FEE_BPS) / 10000;
        cash += exitPrice * pos.size - fee;
        closedPositions.push({ ...pos });
        openPositions.splice(j, 1);
      }
    }

    // Open new positions if we have slots and haven't seen this coin yet
    if (trade.side === 'buy' && openPositions.length < MAX_POSITIONS && !seenCoins.has(trade.coin)) {
      const entryPrice = trade.price;
      const size = Math.min(cash * 0.8 / entryPrice, 100);
      if (size < 0.001) continue;

      const fee = (entryPrice * size * FEE_BPS) / 10000;
      if (cash < entryPrice * size + fee) continue;

      cash -= entryPrice * size + fee;
      seenCoins.add(trade.coin);

      openPositions.push({
        coin: trade.coin,
        entryPrice,
        size,
        entryT: currentTime,
        stopPrice: entryPrice * (1 - STOP_LOSS_BPS / 10000),
        takeProfitPrice: entryPrice * (1 + TAKE_PROFIT_BPS / 10000),
      });
    }
  }

  // Close any remaining positions at last known price
  const lastTime = sortedTrades.length > 0 ? sortedTrades[sortedTrades.length - 1].t : 0;
  for (const pos of openPositions) {
    const exitPrice = getRecentPrice(trades, pos.coin, lastTime, 5 * 60 * 1000);
    if (exitPrice === null) continue;
    const fee = (exitPrice * pos.size * FEE_BPS) / 10000;
    cash += exitPrice * pos.size - fee;
    closedPositions.push(pos);
  }

  const netPnl = cash - INITIAL_CAPITAL;
  return { netPnl, positions: closedPositions.length };
}

function main() {
  const args = process.argv.slice(2);
  const tradesPath = args[0] || join(dirname(fileURLToPath(import.meta.url)), 'trades.jsonl');

  const trades = loadTrades(tradesPath);
  if (trades.length === 0) {
    console.log(JSON.stringify({ net_pnl_sol: 0, positions: 0, error: 'no trades found' }));
    return;
  }

  const result = runBot(trades);
  console.log(JSON.stringify({
    net_pnl_sol: Math.round(result.netPnl * 10000) / 10000,
    positions: result.positions,
  }));
}

main();
