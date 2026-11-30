# Solana Memecoin Paper-Trading Bot

A deterministic paper-trading bot for the 6-hour Solana memecoin replay.

## Entrypoint

`main.ts` runs on Node 22.18+ (the grader runs Node 22.23.4).

## Input

Reads `market.jsonl` from the working directory. Each line is a tick:

```json
{"t": 1730476800000, "coin": "MemeCoin", "price": 0.001, "volume": 100}
```

- `t` is epoch milliseconds.
- `coin` is the memecoin symbol.
- `price` is the last traded price in SOL.
- `volume` is the traded volume in SOL.

## Strategy

- Starts with 10 SOL of paper money.
- Trades only in the first 30 minutes of the replay.
- Buys up to 5 memecoins that show real volume and a reasonable price.
- Caps exposure per coin and in total so the bot cannot blow up on one position.
- Holds each position for at most 30 minutes, then sells at the current tick.
- Charges a 60 bps fee on both entry and exit.
- Closes any remaining positions at the final tick.

## Output

Prints one JSON object to stdout:

```json
{
  "cash": 10.0,
  "positions": [],
  "trades": [],
  "netPnl": 0.0,
  "finalTime": 1730476800000,
  "tickCount": 0
}
```

## Local run

```bash
node main.ts
```

No third-party dependencies. Only Node.js built-ins are used.
