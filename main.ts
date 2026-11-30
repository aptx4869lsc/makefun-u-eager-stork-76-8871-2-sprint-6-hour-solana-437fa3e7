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
const MAX_DRAWDOWN = 0.15;
const STOP_LOSS = 0.08;
const TAKE_PROFIT = 0.2;

interface Trade {
  t: number;
  coin: string;
  side: string;
  price: number;
  size: number;
}

interface Position {
  coin: string;
  entryPrice: number;
  size: number;
  openedAt: number;
  peak: number;
}

function fee(amount: number): number {
  return amount * (FEE_BPS / 10000);
}

function readReplay(path: string): Trade[] {
  const raw = readFileSync(path, 'utf8');
  const out: Trade[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed);
      if (row && typeof row.t === 'number' && typeof row.coin === 'string' && typeof row.price === 'number' && typeof row.size === 'number') {
        out.push({ t: row.t, coin: row.coin, side: row.side || 'buy', price: row.price, size: row.size });
      }
    } catch {
      // skip malformed replay lines
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

function eligible(trades: Trade[], coin: string, t: number): boolean {
  const recent = trades.filter((x) => x.coin === coin && x.t <= t && x.t > t - ENTRY_WINDOW_MS);
  if (recent.length < 3) return false;
  const volume = recent.reduce((sum, x) => sum + x.size, 0);
  return volume >= MIN_VOLUME;
}

function run(trades: Trade[]): { realized: number; open: number; count: number } {
  let cash = START_CAPITAL;
  let realized = 0;
  let count = 0;
  const positions: Position[] = [];
  const usedCoins = new Set<string>();

  for (const trade of trades) {
    const held = positions.filter((p) => p.coin === trade.coin);
    if (held.length > 0) {
      for (const pos of held) {
        const gain = (trade.price - pos.entryPrice) / pos.entryPrice;
        const drawdown = (pos.peak - trade.price) / pos.peak;
        const heldMs = trade.t - pos.openedAt;
        if (gain <= -STOP_LOSS || drawdown >= MAX_DRAWDOWN || gain >= TAKE_PROFIT || heldMs >= MAX_HOLD_MS) {
          const proceeds = pos.size * trade.price;
          cash += proceeds - fee(proceeds);
          realized += proceeds - fee(proceeds) - pos.size * pos.entryPrice;
          count++;
          positions.splice(positions.indexOf(pos), 1);
        } else {
          pos.peak = Math.max(pos.peak, trade.price);
        }
      }
      continue;
    }

    if (usedCoins.has(trade.coin)) continue;
    if (positions.length >= MAX_POSITIONS) continue;
    if (trade.side !== 'buy') continue;
    if (!eligible(trades, trade.coin, trade.t)) continue;

    const budget = Math.min(TRADE_UNIT, cash * (1 - MAX_VOLUME_SHARE));
    if (budget < TRADE_UNIT * 0.1) continue;
    const size = budget / trade.price;
    const cost = size * trade.price;
    if (cost + fee(cost) > cash) continue;
    cash -= cost + fee(cost);
    positions.push({ coin: trade.coin, entryPrice: trade.price, size, openedAt: trade.t, peak: trade.price });
    usedCoins.add(trade.coin);
  }

  const openValue = positions.reduce((sum, p) => sum + p.size * p.entryPrice, 0);
  return { realized, open: openValue, count };
}

function main(): void {
  const input = process.argv[2] || 'trades.jsonl';
  const trades = readReplay(input);
  const result = run(trades);
  const net = result.realized + result.open - START_CAPITAL;
  const digest = createHash('sha256').update(input + ':' + trades.length + ':' + net.toFixed(8)).digest('hex');
  writeFileSync('result.json', JSON.stringify({ net, realized: result.realized, open: result.open, trades: trades.length, sha256: digest }, null, 2));
  console.log(JSON.stringify({ net, realized: result.realized, open: result.open, trades: trades.length, sha256: digest }));
}

main();
