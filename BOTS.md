# Bots

Three tiers that differ in judgement, not in handicaps: Colonel (roughly RISK: Global
Domination's "Expert"), General (a good club player) and Marshal (aiming at top 1%).

`BOTS` in `src/bots/index.ts` is what a person picks from. `BENCH_LADDER` adds `easy`
and `random`, which never change: "tier vs `easy`" is the only number that says whether
a change made the bots stronger rather than rearranging the gaps between them.

## How the tiers differ

All three are `makeStrategist` (`src/bots/strategy/strategist.ts`) with different
`Doctrine` flags, so they read as one kind of player thinking about more or less.
Injected mistakes read as bugs, so no tier has any.

| | Colonel | General | Marshal |
| --- | --- | --- | --- |
| plans | expand, consolidate | + deny, cycle | + decapitate |
| holding ground | grabs it | declines ground it can't hold | same |
| cards | cashes on sight | holds with a purpose, banks once sets outweigh the map | + cashes a set *for* a kill |
| opponents | ignored | tracks income and threat | + hands, forced cash-ins, profiles the set-racer |
| the table | | gangs up on a runaway leader or bank | same |
| attacking | one capture at a time | one capture at a time | routes three captures deep |
| the opening | levels its ground | levels its ground | drafts the chokepoints |

All three share `attackThreshold` 0.4, `minSurvivors` 1.6 and `lossAversion` 0.2. A
change to shared code lifts every tier and usually narrows the head-to-head gaps.

## How they work

The layers, bottom up:

- **Combat** (`src/engine/combat.ts`): exact `winProb`, `expectedSurvivors`,
  `expectedDefendersLeft` and `chainOdds`, pinned in `scripts/test.ts` against 15/36
  for 1v1 and 2890/7776 for 3v2. Break-even attacker:defender is 3.0 against one
  defender, 2.0 against two, 1.5 against four, so the attacker's edge grows with size.
- **Evaluation** (`src/bots/strategy/evaluate.ts`, `assess`): positions in army units.
  Income is unfloored (`territories / 3`), because `floor` makes two captures in three
  worth nothing. `ARMY_WEIGHT` 0.5 and `EXPOSURE_WEIGHT` 0.25 treat armies as a means.
  It is calibrated to compare small local changes, which is why search fails on it.
- **Plans** (`plans.ts`): one intent per turn, rated in armies per army spent, and
  everything else serves it. Recomputed each call so bots stay pure functions of state.
  Marshal only, and only heads-up (`liveOpponents <= 1`).
- **Routes** (`sweep.ts`): Marshal prices captures three deep from stacks of four or
  more, in the units `targetValue` uses for one tile, and takes the better.
- **Coalition** (`coalition` in `evaluate.ts`), General and Marshal. The leader must be
  1.4× the runner-up and hold 45% of the board, and a bot joins only once someone else
  has hit the leader or the leader has hit it. Joined bots boost the leader's ground and
  discount everyone else by 0.6, so a free elimination is still taken.
- **Card economy.** `setsDominate` is true when the next cash-in beats every live
  player's ground income combined. Once it is, `shouldTrade` stops cashing at
  `PATIENCE_CEILING` (15) and spends a set on a kill or holds to the limit, and the
  coalition also targets the biggest armies-plus-bank with three or more cards.
  `killableRival` accepts force still in hand and allows 8 tiles when the prey holds
  three cards, so a cash is priced by the kill it buys. Marshal's `profilesOpponents`
  masses early against `sharkLikeness` (one dominant stack, little ground, a growing hand).
- **Opening.** Marshal drafts `CONTINENT_BORDERS` of its target continent. The others
  level their ground.
- **Occupy** reads `garrisonFor` on both sides of a capture and advances everything when
  the source has become interior.
- **Fortify** drains interior stacks into the front closest to falling and often moves
  nothing. Massing in one stack is the right policy; see the list below.
- **Retaliation**: anyone who took ground from us in the last two turns
  (`aggressorsAgainst`, read from the log) is weighted up. Win-rate neutral, kept for
  human-likeness, like the coalition.

Card cycling and card patience (General and Marshal) measure neutral at both table sizes.
Denial and hold discipline are scaled by live opponent count, because denial pays
heads-up and loses at four seats, and hold discipline does the reverse.

Human-likeness guardrails: no one-army trails behind a conquest, no thirty micro-fortifies,
no attacks on marginal EV, retaliate when attacked, don't optimise the last army.

### Why there is no search

Branching is modest (mean 34 legal moves, the tail all fortify) and a simulation step is
microseconds, so cost is not the obstacle. A max-n search with expectation chance nodes
lost to no search at every depth and got worse with depth, because it optimises `assess`
globally and `assess` only holds up as a local comparator. Search needs a leaf evaluation
fitted to outcomes first.

`npm run fit-eval` harvests mixed tables (tiers, pool, archived exploiters) and writes a
least-squares fit to `data/eval-weights.json`. It puts armies at 0.06 against the hand
0.5, exposure at about twice the hand weight, and raw territory count well above zero.
The linear fit ranks the winner first no better than the hand weights (47.0% vs 48.1%),
so `assess` keeps its constants and a non-linear model is the open item.

If search is retried: score every seat in one pass over the board rather than calling
`assess` per seat, count depth in turns rather than plies, and accept it only if it beats
Marshal outside the interval at both 2 and 4 seats with no rise in stalled games.

## The opponent pool

`src/bots/pool.ts`: one ten-parameter policy with five named points, outside
`BENCH_LADDER` because they are diagnostics, not tiers.

| point | what it does |
| --- | --- |
| `banker` | garrisons a home continent, banks armies, cashes into one sweep |
| `blitzer` | takes anything better than a coin flip and never stops |
| `camper` | holds one small continent very hard |
| `farmer` | one territory a turn for the card, cashed on sight |
| `cardShark` | farms a card a turn from one walking stack, banks sets until forced, then chains eliminations for their hands |

`cardShark` is the strategy people used to beat the bots, and the reason the card-economy
logic exists. `CASH_VALUES` runs to 25 and then +5 forever, so late in a long game a set
is worth more than the whole board, and self-play rarely gets there.

## Measuring

- `npm run bench` round-robins `BENCH_LADDER`, or a named pairing
  (`npm run bench -- marshal general 300 --players 4`). Every seed is played in every
  seat rotation, so map luck cancels, and the turn-order edge is reported separately.
  Results carry 95% Wilson intervals.
- Going first is worth 40–60 points heads-up and 10–15 at four seats. That is larger
  than the gap from Colonel to Marshal, so any comparison without seat rotation measures
  seating. The app shuffles seats from the seed (`drawForTurnOrder` in `App.tsx`).
- Don't read a pool number off `bench`: it cycles contenders, so two exploiters share a
  table and prop each other up. Use `npm run exploit -- --report`.
- `npm run exploit` is cross-entropy search over the pool's policy space against a tier
  (`--target`, `--players`, `--seeds`). Every candidate in a generation plays the same
  seeds. It reports exploitability, the best edge over an equal share, and archives
  anything outside the interval to `data/exploiters.json`, which seeds later searches
  and `fit-eval`. If it finds nothing, check the space can express the exploit you're
  worried about.
- `npm run sim` is the rules soak; with mixed seats it also prints win shares.
- `npm run study -- games.json` reads exported games and shows what the winner did.
- `scripts/parallel.ts` spreads games over cores in small batches and reassembles them in
  job order, so results match a serial run. `scripts/game-worker.ts` must call
  `register()` from `tsx/esm/api` before importing project files. Benchmarks use
  `createGame({ record: false })` so per-move cost doesn't grow with game length.

## Results

Win rate for the row, 95% Wilson interval. Heads-up is 300 seeds × 2 seat orders; four
seats is 200 seeds × 4 rotations.

```
                    2 seats        4 seats
marshal > general   66.6 ±3.8     63.2 ±3.3
marshal > colonel   70.0 ±3.7     58.0 ±3.4
general > colonel   53.2 ±4.0     56.2 ±3.5
marshal > easy      80.5 ±3.2     95.5 ±1.4
general > easy      71.7 ±3.6     88.3 ±2.2
colonel > easy      68.4 ±3.7     94.2 ±1.6
easy    > random    97.9 ±1.1
```

Stalled games are 2% or below in every pairing. General over Colonel heads-up is the thin
step. Colonel beating General against `easy` at four seats comes from seating: two
Generals aim their denial at each other while two Colonels farm the `easy` seats.

Mixed tables (`npm run sim -- 300`, seats drawn from `ALL_BOTS`):

```
marshal 28.3% · general 24.9% · colonel 15.8% · blitzer 11.3% · cardShark 8.7%
easy 8.3% · farmer 1.5% · random 1.1% · banker 0% · camper 0%
```

The pool against the tiers (`exploit -- --report`), 240 games per cell, equal share in
brackets:

```
                  4 seats (25.0%)   6 seats (16.7%)
banker                0.8 ±0.8          0.8 ±0.8
blitzer               6.9 ±3.1          1.6 ±1.4
camper                0.8 ±0.8          0.8 ±0.8
farmer                0.8 ±0.8          0.8 ±0.8
cardShark             6.1 ±2.9          8.2 ±3.4
```

Exploitability of Marshal at four seats is −8.9 ±6.4 (14 candidates × 8 generations ×
120 games, seed 12345). The search converges on the shark family and still lands under an
equal share.

What each Marshal addition is worth, ablated:

| addition | 2 seats | 4 seats |
| --- | --- | --- |
| plan layer | +10 | −12 (so gated off) |
| elimination hunting | 0 | +7.3 |
| table reading | +0.3 | +4.3 |
| cash-then-kill (vs General) | | +5.7 |
| route planning (vs General) | | +1.7 |
| chokepoint opening (vs `easy`) | +4.2 | 0 |

## The reviewer

`src/review/price.ts` grades a Risk game's moves at one ply, which is fine for judging
because the replies are already in the record. No bot imports it.

- The objective is own score minus the sum of rivals over a divisor fixed at the
  decision, so an elimination removes that rival's score. A mean would score it as a loss.
- Deploys are priced by `evalLine`: apply it, let Marshal finish the turn with attacks
  resolved to their likely board, each step discounted by the chance of reaching it,
  stopping at `MAX_CHAIN` attacks or the first elimination. `candidateMoves` adds a third and
  half of the pool on border tiles.
- Only deploys get a rollout. An attack's value is already exact over its outcomes, and
  rolling attacks or occupations out made `review-check` fail.
- Exposure is capped per territory at 12 (`MAX_SHORTFALL`) inside `price.ts` only.
  Uncapped, big stacks make Colonel's fortifies look worse than `easy`'s.

`npm run review-check` checks the grades against the ladder, averaged within each game
and differenced across paired seeds. It takes most of an hour. 40 games per tier, four
seats, mean armies given up per decision:

```
marshal 1.49  <  general 2.13      paired diff −0.41 ± 0.33   separated
general 2.13  <  colonel 2.36                  −0.33 ± 0.50   right order, inside error
colonel 2.36  <  easy    4.29                  −0.97 ± 0.97   right order, at the edge
easy    4.29  <  random  7.34                  −3.68 ± 1.06   separated
```

The metric is sensitive to game length: a tier whose games stall contributes many bad
decisions. If it disagrees with the bench, check stall rates first.

## Changes that measured worse

Points are win rate at 2 seats / 4 seats unless noted.

- Defend a threatened border with no continent bonus: −8 / −16.
- Scale the attack threshold by target value: +1.5 / −4.5.
- Colonel's attack threshold at 0.7 instead of 0.4: 55% against 67%.
- Turtle when the table turns on you: −7.5 at four.
- Take longer odds when clearly winning: +0.2 / −1.7.
- Coalition measured against the field average instead of the runner-up: −8 at four.
- Coalition at 30% of the board instead of 45%: −4 at four.
- Coalition without reciprocity: −6 at four.
- Gang up on the leader's continent bonus instead of their ground: −4.4 at four.
- Plan layer at reduced weight (`1/opponents`) instead of gated: 0 / −7.
- Split reinforcements between the plan and a threatened border: no effect.
- Defend first at a full table under the plan layer: −17 at four.
- Unscaled denial and hold discipline: 56.7% against 64.4% for scaled, four seats.
- Chokepoint opening for General: −4.2 against `easy` at four.
- Fortify ranking every (source, target) pair by relief: Colonel 67% to 46.5%; narrowed, inside the interval.
- Fortify massing forward toward the objective: inside the interval.
- One-ply lookahead against the strongest rival: +3 / −22.
- One-ply lookahead on own gain plus damage dealt: +2 / −23.
- The same with the evaluation fixed and table-size weighting: +4 / −10.
- Max-n search, Marshal vs General at four (58.8% without): depth 4 46.9%, depth 5 49.2%, depth 8 38.3%.
- `homeFocus` in the pool: made `banker` and `camper` worse.
- `cardShark` with `strikeScope` 0.8 instead of 0: half the win rate.
- Reviewer rollouts on attacks and occupations: `review-check` fails.
- The flat cash backstop in `shouldTrade` at 10, 15, 20 or 25: identical results.

## Open questions

- `cardShark` still takes 8.2 ±3.4 at six seats, half its share. Earlier profiling or a
  cheaper join rule are the candidates.
- General over Colonel is thin heads-up. It needs a General-only gain that holds at four
  seats.
- A plan layer that survives a full table.
- Two Marshals play near-identically; posture variation on top of tier would help
  multiplayer feel.
- Coalitions are invisible to the player. The recap could derive and show them without
  touching `decide`.
