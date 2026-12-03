# risk

Risk in the browser, with bots that are actually good.

Play at [risk.konradkopp.com](https://risk.konradkopp.com). 2 to 6 players, any mix of
humans and bots.

![A game mid-attack](screenshot.png)

- Three bot levels, from Colonel to Marshal; Marshal beats General 67/33 heads-up
- Every game replays exactly from one seed
- After a game, a review grades each of your moves before the dice, so a good attack
  that lost the roll is bad luck, not a mistake
- Playable from the keyboard

```sh
npm install
npm run dev
```

## Rules

Standard Risk, except:

- Territories are dealt at random and turn order is drawn.
- Card sets pay 4, 6, 8, 10, 12, 15, 20, 25, then +5 each.
- Attacks repeat until the territory falls or one army is left.
- One fortify per turn, through connected territories you own.

| key | |
| --- | --- |
| `Space` | main action |
| `←` `→` | fewer or more, `Shift` for min or max |
| `Shift`+click | deploy all |
| `Esc` | deselect |
| `⌘Z` | undo before rolling |

## Bots

All three run the same code and differ in what they consider, so the easier ones are
not the hard one with random mistakes added.

- Colonel expands and holds continents.
- General also breaks your continents, cycles cards and gives up ground it can't hold.
- Marshal also hunts eliminations and plans three captures ahead.

General beats Colonel 53/47 heads-up (`npm run bench`). Design and results, including
what didn't work, are in [`BOTS.md`](BOTS.md). A new bot implements `Bot` in
`src/bots/types.ts` and goes in `BOTS` in `src/bots/index.ts`.

## Development

| command | |
| --- | --- |
| `npm test` | rules tests |
| `npm run sim` | bot games with invariants checked every move |
| `npm run bench` | bot head-to-heads |
| `npm run exploit` | looks for a strategy a level can't answer |
| `npm run smoke` | browser tests, after `npm run build` |

`src/games/kessel` is Kessel, a shelved wargame of encirclements. It's not in the UI but
its tests still run. See [`KESSEL.md`](KESSEL.md).

Code is MIT. The map in `data/` is derived from
[`Risk_board.svg`](https://commons.wikimedia.org/wiki/File:Risk_board.svg) by Gr0gmint
on Wikimedia Commons, CC BY-SA 3.0 (`data/LICENSE`). "RISK" is a Hasbro trademark; no
Hasbro artwork is used.
