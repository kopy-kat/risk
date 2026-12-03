# Kessel

An operational wargame on province maps, played as campaigns of short historical
battles. You win by cutting supply and breaking cohesion rather than grinding stacks
down. It is shelved: the code and its checks remain, and the UI no longer offers it.

The one rule everything serves: a formation beaten in combat is pushed back, and is
destroyed only when it cannot retreat. Encirclement, not attrition, is how an army dies.

## Where the code lives

| path | what |
| --- | --- |
| `src/games/kessel/game.ts` | state, `applyMove`, turn resolution, command, objectives |
| `src/games/kessel/combat.ts` | attack and defence values, frontage, step loss |
| `src/games/kessel/movement.ts` | march, exploitation, rail, mud |
| `src/games/kessel/supply.ts` | supply network, depots, bands, `supplyNext` |
| `src/games/kessel/intel.ts` | fog of strength |
| `src/games/kessel/bot.ts` | the four doctrines, `decideFor` |
| `src/games/kessel/adapt.ts` | enemy caution learned from the player's tells |
| `src/games/kessel/evaluate.ts` | position score for the bots and the reviewer |
| `src/games/kessel/missions.ts` | stars, levels, mission lookup |
| `src/games/kessel/campaigns/` | the campaigns and their missions, as data |
| `src/review/kessel/` | the turn reviewer |
| `data/maps/<id>.*.json` | generated mission maps and their seeds |

Rules are pure functions on the same `applyMove` contract as Risk. `RULES_VERSION` in
`game.ts` and each mission's `name@version` id are part of the string a saved move list
replays under, so bump the version on any rules or mission edit.

## Rules

**A turn** is orders for one side, then one resolve. Seven provinces can be activated
(`ACTIVATIONS`); moving or attacking costs one for the province the order leaves from.
A formation with no order holds and digs in. A refit stands until the formation is whole.

**Formations** have `strength` (steps, 1 to 4), `cohesion` (0 to 100, lost fast,
regained in supply), `wear` (every 100 costs a step) and a type:

- infantry: moves 2, draws 1 supply, defends best
- armour: moves 4, draws 2, attacks hardest
- recon: moves 5, draws 1, weak in combat, sees two provinces out

**Movement** is an allowance spent over terrain and ends on entering ground an enemy
watches. A march takes the ground it crosses, so riding across a supply line cuts it. A
formation out of contact and in full supply can instead rail six along its own supply
network. Turns 9 and 10 of every ten are mud: marching halves, rail does not.

**Exploitation.** An assault costs two of the allowance and the rest (armour 2, recon 3,
infantry 0) is ridden on if the ground falls, to a destination named with the order.

**Command.** Each side has two headquarters. A formation more than three provinces of its
own ground from both is out of command: its move or attack is carried out a turn late.
A headquarters moves up to four and commands from there the next turn.

**Supply** enters at each side's rear and flows through friendly provinces outside enemy
zones of control. Depots (capacity 1 to 3, two draw per point) are railheads on that
network; one cut off from home issues nothing. Chains cost 1 per province, 2 through
forest, marsh or mountain. Bands:

| band | effect |
| --- | --- |
| 3 supplied | full |
| 2 strained | may not attack |
| 1 failing | combat halved, no cohesion recovered |
| 0 exhausted | loses strength each turn while an enemy presses the pocket |

A corps with no route home keeps its band the turn it is cut off and loses one each turn
after. `supplyNext` is the one place this is decided; bots and evaluation read it. A
corps under strength that refits on a live railhead at full supply regains a step every
three turns.

**Combat.** Attack value is strength × cohesion × supply × type; defence adds terrain and
entrenchment. The force ratio drives cohesion loss on both sides; a defender at zero
cohesion retreats one province. The only randomness is ±15% on the cohesion bill. Each
border admits its frontage (two across open ground, one across anything that funnels),
best attack value first, up to four in all. A formation that must retreat with nowhere
to go, including provinces already at their terrain's stack limit, surrenders.

**Objectives.** One list for both sides, scored when the last turn has been fought, with
ground held breaking ties. Decisive when the shares end half apart or more, clear from a
quarter, narrow below. A battle ends early only when a side has no corps left.

**Fog** hides strength, not position. Ownership and counter counts are public; type,
strength, cohesion and supply are visible only beside your formations or within two of
your recon. Bots and the reviewer see everything.

## Campaigns and missions

`CAMPAIGNS` in `campaigns/index.ts`: France 1940 (Germany, six battles), East 1941 (the
Soviet Union, seven), and single battles at Kiev, Uranus, Kursk, Falaise and Bastogne.
Each mission has its own map, order of battle, objectives (`aims`), turn limit, arrival
timetable and enemy doctrine.

- The player's formations are slots filled by the army carried out of the last battle;
  `fresh` ones always arrive. A lost battle is refought with the army it started with.
- Stars come from the verdict. A defence (`destroy`) scores stars by enemy corps
  destroyed. A breakout, relief or withdrawal (`save`) scores corps brought out with a
  route home, and saving `stars[0]` wins whatever the objectives say.
- An arrival detrains at the side's largest live railhead, or with `at` appears in place
  if its side still holds the ground.
- `levelled` hardens a battle up to `MAX_LEVEL`: per level it takes a turn off (adds one
  in a defence) and adds one enemy infantry corps by rail on turn 2.

Maps are generated, not drawn. A seeds file `data/maps/<id>.seeds.json` lists a real town
per province with lon/lat, terrain, depot and value; regenerate with
`npm run gen-map -- --map=<id>`, adding `--fetch=data/maps/europe.coast.json` for a new
map. Edit seeds and regenerate rather than patching geometry. Size a side's depots to its
army's draw, and keep rear depots more than two provinces from the front or the doctrines
garrison them instead of fighting.

## Bots

Four doctrines, one parameterised policy (`DOCTRINES` in `bot.ts`): Attrition, Maneuver,
Elastic Defence and Defence in Depth. They differ in how much they value closing a ring,
outrunning supply, refitting and cutting off enemy corps (`sever`). All of them garrison
threatened railheads and cities first, order in-command formations first, and send
headquarters where they command the most of the line.

Only Defence in Depth has `caution`: a corps with one way out or none is ordered first and
walks out rather than dig in, unless it stands on an objective. `adapt` raises an enemy's
caution by six times the share of its line the player has left with at most one way out,
capped at 2.

## Checks

| command | what it does |
| --- | --- |
| `npm run test:kessel` | rule assertions on a synthetic grid, plus a supply check on every mission's opening |
| `npm run sim:kessel -- 200` | bot-vs-bot soak with invariants checked after every move |
| `npm run bench:missions` | each doctrine from the player's side of every mission, with and without the adapted enemy; `-- sedan 300`, `--level 2` |
| `npm run exploit:kessel` | cross-entropy search over doctrine parameters for the setting that beats the missions' enemies; reports the gap over the best named doctrine |
| `npm run test:kessel-review` | properties the reviewer relies on |
| `npm run review-check:kessel` | whether the reviewer's loss separates good play from bad over paired games |

The reviewer prices a whole turn's orders against what each doctrine would have ordered
and against the player's orders with one fault changed, each resolved five times on shared
seeds. Loss is the gap to the best candidate in steps; luck is the actual resolution
against that average. It cannot convict a side that declines to advance, because loss
only measures the options a side opened.
