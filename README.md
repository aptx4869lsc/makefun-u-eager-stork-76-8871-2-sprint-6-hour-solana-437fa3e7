# $2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot

Entry for the make.fun bounty [u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7).

## Run

```
node --experimental-strip-types main.ts --input trades.jsonl --output trades_out.jsonl
```

On Node 22.18 or later you can run `node main.ts` directly.

## How it trades

- Starts with 10 SOL of paper money.
- Buys a memecoin when a buy trade is eligible: not already held, volume at least 50, and the bot holds fewer than 5 positions.
- Sizes each position to a 0.5 SOL budget, charging a 60 bps fee on entry and exit.
- Closes on stop-loss (300 bps below entry), take-profit (400 bps above entry) or a 90-minute timeout.
- Buckets every replay event into one-minute slots and only trades inside its entry and exit windows.

## Output

The bot writes one JSON order per line to the output file and prints the net PnL in SOL, final equity, slot count, order count and a sha256 digest.
