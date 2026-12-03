import { makeStrategist } from './strategy/strategist'

export const marshalBot = makeStrategist({
  key: 'marshal',
  name: 'Marshal',
  blurb: 'Hunts eliminations and plans three captures ahead',
  attackThreshold: 0.4,
  minSurvivors: 1.6,
  lossAversion: 0.2,
  plans: new Set(['expand', 'consolidate', 'deny', 'cycle', 'decapitate']),
  holdDiscipline: 1,
  modelsOpponents: true,
  cardPatience: true,
  retaliates: true,
  huntsEliminations: true,
  readsTable: true,
  usesPlans: true,
  formsCoalitions: true,
  sweepDepth: 3,
  draftsChokepoints: true,
  profilesOpponents: true,
})
