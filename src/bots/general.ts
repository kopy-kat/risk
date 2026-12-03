import { makeStrategist } from './strategy/strategist'

export const generalBot = makeStrategist({
  key: 'general',
  name: 'General',
  blurb: 'Breaks your continents and only takes ground it can hold',
  attackThreshold: 0.4,
  minSurvivors: 1.6,
  lossAversion: 0.2,
  plans: new Set(['expand', 'consolidate', 'deny', 'cycle']),
  holdDiscipline: 1,
  modelsOpponents: true,
  cardPatience: true,
  retaliates: true,
  formsCoalitions: true,
})
