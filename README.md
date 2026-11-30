# $2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot

Entry for the make.fun bounty [u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7).

## Run

```
node --experimental-strip-types main.ts trades.jsonl
```

The bot reads a replay of Solana memecoin trades from `trades.jsonl`, opens paper positions with a 60 bps fee per side, caps at 5 concurrent positions, and prints net PnL in SOL.
