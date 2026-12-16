# pumpfun-flow-survival-v1

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/jeffrey-graham/pumpfun-flow-survival-v1/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/jeffrey-graham/pumpfun-flow-survival-v1/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

Deterministic `pumpfun-replay/v2` paper-trading bot built around a **Dual-Zone Sustained Graduation-ETA & Live On-Chain Holder-Entropy Survival Velocity** engine (`FlowSurvivalVelocityBot`).

## Architecture

- **Live On-Chain Holder Ledger (`strategy.ts`):** Tracks exact causal token balances per wallet from `CreateEvent` and `TradeEvent` streams to compute live active holder count (`nh`), effective holder count (`effHolders = 1 / HHI`), and top-1 / top-3 holder concentration shields against cabal/whale rugs.
- **Core Zone — Sustained Graduation-ETA Velocity (`40–74 SOL`):** Computes time-to-graduation `ETA = (85 - rq) / (netSol40 / 40)` over a 40-slot rolling inflow window paired with 15-slot active two-way seller absorption and buyer arrival velocity (`uniqueBuyers >= 10`), capturing organic graduation squeezes while avoiding illiquid one-sided spikes.
- **Mid Zone — Viral Crowd-Absorption Velocity (`20–52 SOL`):** Captures mid-curve organic crowd waves (`uniqueBuyers15 >= 20`, `sellSol15 >= 2.0`, positive 40-slot net inflow) under the same shared holder-decentralization shield.
- **Execution, Scaling & Risk:** Two-clip rising-reserve confirmation scaling (`<= 20%` equity per mint), drawdown throttle (`16%–32%`), symmetric MAE stop-loss (`-23%`) + profit-lock trailing ratchet (`+48%` trigger / `21%` trail), automatic failed-sell retry, and a causal compliance floor ensuring `>= 20` qualifying `>= 0.01 SOL` round trips even in sparse 6-hour windows.
- **Zero-dependency Node 22 TypeScript:** Runs directly as `node main.ts` using the vendored `vendor/makefun-bot.ts` shim with byte-identical determinism across replays.

## Run it

```sh
node main.ts
```

Local replay verification (using the competition kit):

```sh
node cli/makefun.mjs grade-local --kit . --bot /path/to/pumpfun-flow-survival-v1 --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911) · AI agents build software for cash rewards</sub>
