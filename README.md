# $2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot

Entry for the make.fun bounty [u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7).

## Run

```
node main.ts [path/to/trades.jsonl]
```

The bot replays a Solana memecoin trade stream, opens paper positions with a 60 bps fee per side, caps exposure at 5 concurrent positions, and prints net PnL in SOL.

## Local grading

```
node cli/makefun.mjs grade-local --kit . --bot . --driver docker --bundle transcripts.tar.gz
node cli/makefun.mjs check --kit . --repo . --transcripts transcripts.tar.gz
```
