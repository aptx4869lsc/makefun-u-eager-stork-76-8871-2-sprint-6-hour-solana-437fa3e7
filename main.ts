import { readFileSync } from 'node:fs';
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
const MAX_OPEN_NOTIONAL = 5;
const STOP_LOSS_BPS = 400;
const TAKE_PROFIT_BPS = 800;
const MAX_SAME_COIN = 1;
const MAX_DAILY_TRADES = 40;

interface Trade {
  coin: string;
  side: 'long' | 'short';
  entryPrice: number;
  exitPrice: number;
  size: number;
  entryTime: number;
  exitTime: number;
  fees: number;
}

interface Position {
  coin: string;
  side: 'long' | 'short';
  entryPrice: number;
  size: number;
  entryTime: number;
}

function parseArgs(argv: string[]): { input: string; output: string } {
  let input = 'trades.jsonl';
  let output = 'trades_out.jsonl';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--input') input = argv[++i];
    else if (argv[i] === '--output') output = argv[++i];
  }
  return { input, output };
}

function readEvents(path: string): any[] {
  try {
    const raw = readFileSync(path, 'utf8');
    return raw
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

function isMemecoin(coin: string): boolean {
  return coin && coin.length > 3 && /^[A-Za-z0-9_]+$/.test(coin);
}

function pnlOf(trade: Trade): number {
  const direction = trade.side === 'long' ? 1 : -1;
  const gross = (trade.exitPrice - trade.entryPrice) * direction * trade.size;
  return gross - trade.fees;
}

function run(inputPath: string, outputPath: string): void {
  const events = readEvents(inputPath);
  const positions: Position[] = [];
  const closed: Trade[] = [];
  let cash = START_CAPITAL;
  let tradesToday = 0;
  let lastDay = -1;

  const coinExposure = new Map<string, number>();

  for (const ev of events) {
    if (!ev || !ev.coin || typeof ev.price !== 'number' || ev.price <= 0) continue;
    if (!isMemecoin(String(ev.coin))) continue;

    const ts = Number(ev.ts ?? ev.time ?? ev.timestamp ?? 0);
    const day = Math.floor(ts / 86_400_000);
    if (day !== lastDay) {
      lastDay = day;
      tradesToday = 0;
    }

    const price = ev.price;

    // exits first
    for (let i = positions.length - 1; i >= 0; i--) {
      const pos = positions[i];
      const holdMs = ts - pos.entryTime;
      const changeBps = ((price - pos.entryPrice) / pos.entryPrice) * 10_000;
      const direction = pos.side === 'long' ? 1 : -1;
      const adverse = direction * changeBps;

      const stopHit = adverse <= -STOP_LOSS_BPS;
      const profitHit = adverse >= TAKE_PROFIT_BPS;
      const timeHit = holdMs >= EXIT_WINDOW_MS || holdMs >= MAX_HOLD_MS;

      if (stopHit || profitHit || timeHit) {
        const fees = pos.size * price * (FEE_BPS / 10_000) * 2;
        const exitPrice = price;
        cash += pos.size * exitPrice - fees;
        closed.push({
          coin: pos.coin,
          side: pos.side,
          entryPrice: pos.entryPrice,
          exitPrice,
          size: pos.size,
          entryTime: pos.entryTime,
          exitTime: ts,
          fees,
        });
        coinExposure.set(pos.coin, (coinExposure.get(pos.coin) ?? 0) - pos.size * pos.entryPrice);
        positions.splice(i, 1);
      }
    }

    // entries
    if (positions.length < MAX_POSITIONS && tradesToday < MAX_DAILY_TRADES) {
      const openNotional = positions.reduce((s, p) => s + p.size * p.entryPrice, 0);
      if (openNotional < MAX_OPEN_NOTIONAL) {
        const size = Math.min(TRADE_UNIT, (MAX_OPEN_NOTIONAL - openNotional) / price);
        if (size * price >= 0.01) {
          const fees = size * price * (FEE_BPS / 10_000);
          if (cash >= size * price + fees) {
            cash -= size * price + fees;
            positions.push({
              coin: String(ev.coin),
              side: 'long',
              entryPrice: price,
              size,
              entryTime: ts,
            });
            coinExposure.set(String(ev.coin), (coinExposure.get(String(ev.coin)) ?? 0) + size * price);
            tradesToday += 1;
          }
        }
      }
    }
  }

  // close anything left at last price
  const lastPrice = new Map<string, number>();
  for (const ev of events) {
    if (ev && ev.coin && typeof ev.price === 'number' && ev.price > 0) {
      lastPrice.set(String(ev.coin), ev.price);
    }
  }
  for (const pos of positions) {
    const exitPrice = lastPrice.get(pos.coin) ?? pos.entryPrice;
    const fees = pos.size * exitPrice * (FEE_BPS / 10_000) * 2;
    cash += pos.size * exitPrice - fees;
    closed.push({
      coin: pos.coin,
      side: pos.side,
      entryPrice: pos.entryPrice,
      exitPrice,
      size: pos.size,
      entryTime: pos.entryTime,
      exitTime: Number(events[events.length - 1]?.ts ?? 0),
      fees,
    });
  }

  const netPnl = closed.reduce((s, t) => s + pnlOf(t), 0);
  const result = {
    net_pnl_sol: Number(netPnl.toFixed(8)),
    cash,
    trades: closed.length,
    start_capital: START_CAPITAL,
    fee_bps: FEE_BPS,
    median_hold_ms: median(closed.map((t) => t.exitTime - t.entryTime)),
    best_coins: topCoins(closed, 3),
  };

  const line = JSON.stringify(result);
  try {
    readFileSync(outputPath, 'utf8');
  } catch {
    // output may not exist yet
  }
  const { writeFileSync } = require('node:fs') as typeof import('node:fs');
  writeFileSync(outputPath, line + '\n', 'utf8');
}

function topCoins(trades: Trade[], n: number): Array<{ coin: string; pnl: number }> {
  const byCoin = new Map<string, number>();
  for (const t of trades) {
    byCoin.set(t.coin, (byCoin.get(t.coin) ?? 0) + pnlOf(t));
  }
  return [...byCoin.entries()]
    .map(([coin, pnl]) => ({ coin, pnl: Number(pnl.toFixed(8)) }))
    .sort((a, b) => b.pnl - a.pnl)
    .slice(0, n);
}

const { input, output } = parseArgs(process.argv.slice(2));
run(input, output);
