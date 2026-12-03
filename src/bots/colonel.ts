import { makeStrategist } from './strategy/strategist'

export const colonelBot = makeStrategist({
  key: 'colonel',
  name: 'Colonel',
  blurb: 'Takes a continent and holds it',
  // Low on purpose: expansion compounds, so caution costs more than the armies it saves.
  attackThreshold: 0.4,
  minSurvivors: 1.6,
  lossAversion: 0.2,
  plans: new Set(['expand', 'consolidate']),
})
