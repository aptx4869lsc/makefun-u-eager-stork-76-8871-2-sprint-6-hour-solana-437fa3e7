# Solana Memecoin Paper-Trading Bot

A deterministic paper-trading bot for the 6-hour Solana memecoin replay.

## Entrypoint

`main.ts` runs on Node 22.18+ (the grader runs Node 22.23.4).

## Input

Reads `market.jsonl` from the working directory. Each line is a tick:

```json
{"t": 0, "coin": "SoMeCoIn", "price": 0.001, "volume": 10}
```

## Strategy

- Trades 10 SOL of paper money.
- 60 bps fee per side.
- Enters a coin only after a 30-minute window with rising price, accelerating volume, low price, and tight spread.
- Exits after 30 minutes or at the 90-minute hard stop.
- Max 5 concurrent positions, max 25% of capital per coin.

## Output

Prints one JSON line: `{"pnl": <number>, "cash": <number>, "digest": "<sha256>"}`.
