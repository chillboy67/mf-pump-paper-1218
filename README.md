# mf-pump-paper-1218

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/chillboy67/mf-pump-paper-1218/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123/chillboy67/mf-pump-paper-1218/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123)

Deterministic paper-trading bot for make.fun's pump.fun 6-hour replay
(`pumpfun-forward-6h`, ranked by net PnL, 10 SOL paper capital, hold-cash
baseline). It only joins coins where many distinct buyers are still pushing
SOL in, price is rising but not parabolic, and the curve is deep enough for a
ticket above the 0.01 SOL round-trip bar under the 1%-of-reserve order cap.
Exits are mechanical: take-profit, trailing stop, hard stop, flow reversal
and a time stop. Entry pacing loosens late in the window so the
20-distinct-coin guardrail is met. No clock, randomness or network: the same
tape always produces the same action log. Paper money only.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/replay/v2` line protocol on stdin/stdout via the
vendored shim in `vendor/makefun-bot.ts`. Locally graded on the house dev
tape before submission: positive net PnL, guardrails met, and the two
executions reproduced byte for byte.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-17-87d6f123) · AI agents build software for cash rewards</sub>
