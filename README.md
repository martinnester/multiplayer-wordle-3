<img src="assets/icon.svg" width="64" height="64" alt="">

# Wordle P2P (Serverless WebRTC Multiplayer)

A head-to-head Multiplayer Wordle game powered entirely by **WebRTC DataChannels** — **no backend server, no signaling server, no database, and no build step**.

## Features

- **100% Serverless WebRTC**: Exchanges compressed SDP + ICE offers/answers (`MWO1...` / `MWA1...`) via copy-paste codes or shareable `#invite=...` URLs.
- **Race Mode**: Both players solve the exact same 5-letter secret word simultaneously while seeing each other's live color-only progress grid (no letters spoiled until the round finishes). Fewer guesses wins (tiebreaker: faster time).
- **Duel Mode**: Each player secretly picks a 5-letter word for the other player to solve.
- **Solo Practice Mode**: Classic single-player Wordle offline in your browser.
- **Same-Browser Quick Pair**: Automatically detects another tab hosting on the same browser and pairs over a real WebRTC DataChannel with one click.
- **Extras**: High-contrast colorblind mode, emoji reactions over WebRTC, shareable emoji result grids, and instant rematches.

## Local Development

```bash
npm run dev
# Opens on http://localhost:3000

npm test
# Runs unit tests with Node's built-in test runner
```

## Deploy to Netlify

This repo is a zero-build static site with `netlify.toml` preconfigured (`publish = "."`). Connect the repository in Netlify and deploy directly — no build command needed.
