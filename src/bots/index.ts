import { colonelBot } from './colonel'
import { generalBot } from './general'
import { marshalBot } from './marshal'
import { POOL } from './pool'
import { easyBot } from './easy'
import { randomBot } from './random'
import type { Bot } from './types'

// Weakest first. `easy` and `random` are benchmark rungs, not opponents to pick.
export const BOTS: Bot[] = [colonelBot, generalBot, marshalBot]

// Strongest first. `easy` and `random` never change, so tier-vs-`easy` measures real strength.
export const BENCH_LADDER: Bot[] = [marshalBot, generalBot, colonelBot, easyBot, randomBot]

// `POOL` stays off the bench ladder: it is a diagnostic, not something to rank.
export const ALL_BOTS: Bot[] = [...BENCH_LADDER, ...POOL]

export const BOT_BY_KEY: Record<string, Bot> = Object.fromEntries(ALL_BOTS.map((b) => [b.key, b]))

export const DEFAULT_BOT = generalBot.key

export type { Bot }
