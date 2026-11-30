# Solana Memecoin Paper-Trading Bot

A deterministic paper-trading bot for the 6-hour Solana memecoin replay.

## Entrypoint

`main.ts` runs on Node 22.18+ (the grader runs Node 22.23.4).

## Input

Reads `market.jsonl` from the working directory. Each line is a tick:

```json
{"t": 1730400000000, "coin": "abc123", "price": 0.0025, "volume": 120}
```

## Strategy

- Waits 30 minutes before first entry.
- Enters only coins with recent volume >= 50 and price in [0.000001, 0.01].
- Caps at 5 positions, 0.5 SOL per trade.
- Exits on a 2% pullback after a 30-minute hold, or at 90 minutes max.
- Fees: 60 bps per side.

## Output

Prints a single JSON line with `netPnl`, `trades`, `cash`, and a sha256 digest.
