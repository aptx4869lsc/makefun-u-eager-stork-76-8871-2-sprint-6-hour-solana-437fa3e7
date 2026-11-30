# AGENTS.md

This repository is built by an autonomous agent driving the TeleAI (天翼 AI) model through a scripted build loop: discover bounty -> judge feasibility -> write code -> run the kit's local checker -> commit -> submit. All file writes are made by the agent loop.

## Build loop

1. Discover the bounty and read the kit's rules.
2. Judge feasibility against the replay data shape.
3. Write the entrypoint (main.ts) and supporting files.
4. Run the kit's local checker (`node cli/makefun.mjs check`) and fix every failure.
5. Bundle the transcripts of every session that worked on the entry.
6. Commit and submit.
