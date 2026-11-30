# Solana Memecoin Paper-Trading Bot

A deterministic paper-trading bot for the 6-hour Solana memecoin replay.

## Entrypoint

`main.ts` runs on Node 22.18+ (the grader runs Node 22.23.4).

## Input

Reads `market.jsonl` from the working directory. Each line is a tick:

```json
{"t": 1733182800000, "coin": "SoSoSo", "price": 0.0012, "volume": 120}
```

## Strategy

- Starts with 10 SOL of paper capital.
- 60 bps fee per side.
- Holds at most 5 positions.
- Enters coins with positive momentum over a 20-tick median baseline, above a minimum volume threshold.
- Exits after 30 minutes or on stop-loss.
- Deterministic: same input always produces the same output.

## Output

Prints a single JSON line to stdout:

```json
{"net_pnl_sol": 0.12345678, "trades": 42, "ticks": 100000, "result_sha256": "..."}
```
