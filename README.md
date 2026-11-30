# Solana Memecoin Paper-Trading Bot

A deterministic paper-trading bot for the 6-hour Solana memecoin replay.

## Entrypoint

`main.ts` runs on Node 22.18+ (the grader runs Node 22.23.4).

## Input

Reads `market.jsonl` from the working directory. Each line is a tick:

```json
{"t": 1730476800000, "coin": "WIF", "price": 0.0123, "volume": 42.5}
```

## Strategy

- Starts with 10 SOL of paper money.
- Tracks per-coin tick series and ranks candidates by recent momentum times log volume.
- Enters only in the first 30 minutes, one position per coin, at most 25% of cash per trade.
- Exits after 30 minutes or on a 8% stop loss.
- Charges 60 bps per side and marks positions at the last tick.

## Output

Prints one JSON line:

```json
{"net_pnl_sol": 0.42, "trades": 12}
```

## Local run

```bash
node main.ts
```
