# PoolScout — Solana New-Pool Risk Scout Agent

**Live demo:** https://firmansyahgavine.github.io/poolscout/ (the current brief, generated from a real Coingecko capture — timestamp shown on the page)
**Demo video:** [demo-video.mp4](https://github.com/firmansyahgavine/poolscout/blob/main/demo-video.mp4) (2:11, English narration — the problem, a walk through the live brief, the trap list, the scoring method, and a real agent run; the file is also committed at the repo root).

New Solana pools appear every minute, and most of them are traps: no real liquidity, no real traders, or one-way sell flow dressed up as a launch. PoolScout is an autonomous agent that screens the newest Solana pools with Coingecko data, scores each one with a **transparent, fully documented heuristic**, drops the obvious traps with the reason written next to each one, and publishes a daily brief (`brief.md` + a static page) that a human can act on. Every figure in the brief is traceable to the API capture it came from — the raw capture is committed under `data/captures/`.

Built from 1 December 2026 onwards, during the hackathon window, for the **Coingecko API × Superteam Solana Hackathon — Long Tail: AI Agents track**. This is a new project, built for this track (a separate entry from the author's Analytics-track project).

## Screenshots

From the brief captured 2026-12-07T10:14:35Z (60 pools screened, 42 on the watchlist, 18 dropped as traps):

**The watchlist** — every pool scored, with the "why this score" breakdown per pool:

![PoolScout brief — watchlist](docs/screenshot-watchlist.png)

**Dropped as traps** — each drop published with its reason, plus the run notes:

![PoolScout brief — dropped as traps](docs/screenshot-traps.png)

**Method & sources** — the trap rules and the full scoring formula:

![PoolScout brief — method and scoring](docs/screenshot-scoring.png)

## Setup

No build step, no dependencies. Requires Node.js ≥ 18 (uses built-in `fetch`).

```bash
cp .env.example .env   # then paste your Coingecko API key into .env
node src/agent.mjs     # writes brief.md, index.html, data/captures/run-<timestamp>.json
```

Then open `index.html` in a browser, or serve the folder statically:

```bash
npx serve .
# or
python3 -m http.server 8080
```

The key is read from `.env` at runtime only. `.env` is git-ignored; the key is never written into any output file. **Never commit API keys.** Without a key the agent still runs: it skips the Analyst-only megafilter and scores the public GeckoTerminal new-pools feed.

## How Coingecko API is used

Coingecko data is the agent's entire input — there is no other data source and no simulated data:

- **Coingecko Onchain Megafilter** (`GET pro-api.coingecko.com/api/v3/onchain/pools/megafilter?networks=solana`, Analyst plan, `x-cg-pro-api-key` header) — a quality-leaning set of Solana pools.
- **GeckoTerminal API (Coingecko's on-chain API)** — `GET /networks/solana/new_pools` — the raw newest-first firehose where the traps actually live. The agent screens the **union** of both sources, deduplicated by pool address.
- **Coingecko onchain token info** (`GET /onchain/networks/solana/tokens/{address}/info`) — for the top candidates: GT score, website and social presence, folded into the score.
- **Risk scoring (max 100, all thresholds in `src/score.mjs`):** liquidity/reserve 30 · pool age 20 · unique traders (24h window) 15 · volume (24h window) 10 · buy/sell balance 10 · token info 15. Bands: ≥65 Lower (relative), 45–64 Elevated, 28–44 High, <28 Extreme.
- **Trap filter (dropped before ranking, reasons published):** reserve under $1,000; no meaningful trading activity; or ≥92% sells across ≥20 transactions.
- Every brief carries its capture timestamp and source labels; the raw normalized capture is saved to `data/captures/` so any number in the brief can be traced back to the API response behind it.

Data provided by [CoinGecko](https://www.coingecko.com) and [GeckoTerminal](https://www.geckoterminal.com), attributed on the brief page and here, per CoinGecko's attribution guide.

## How Solana is used

- The screened universe is **Solana on-chain data only**: every pool is a Solana DEX pool (network `solana` in both the megafilter and GeckoTerminal feeds), identified by its Solana pool address, with Solana base tokens resolved through the same onchain endpoints.
- The agent's decisions (score, keep, drop) are computed from Solana pool reserves, Solana transaction counts and Solana trader counts — Solana activity is the signal, not a backdrop.
- Roadmap (see `../BUILDLOG.md`): deliver the daily brief to a Telegram/Discord channel, and add a Solana Action/Blink that opens the current brief.

## Project layout

```
src/agent.mjs     the agent: fetch (megafilter + GeckoTerminal + token info) → score → filter → write outputs
src/score.mjs     pure scoring + trap rules (every threshold documented, unit-checkable)
src/render.mjs    brief.md and index.html rendering from the same scored data
brief.md          latest generated brief (real capture, timestamped)
index.html        latest generated brief as a static page (GitHub Pages demo)
demo-video.mp4    2:11 narrated demo video
docs/             screenshots of the brief page (embedded above)
data/captures/    raw captures behind each generated brief
.env.example      COINGECKO_API_KEY= (no real keys)
```

## Notes for judges

- Run it yourself: `cp .env.example .env`, add any Coingecko key (or none), `node src/agent.mjs` — a fresh brief with a fresh timestamp appears in under a minute.
- The scoring module is pure and inspectable: every point in the brief's "Why this score" line maps to a threshold in `src/score.mjs`.
- The score is a relative heuristic for brand-new pools — even the top band is high-risk in absolute terms, and the brief says so. PoolScout is a screening tool, not financial advice.
