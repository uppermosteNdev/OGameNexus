import {
  calculateMSU,
  Cost,
  DEFAULT_RATES,
  getAnomalyBuildingLevel,
  getLifeformBuildingLevel,
  getLifeformTechLevel,
} from './amortizationCalc';

export interface InvestmentLineItem {
  key: string;
  name: string;
  icon: string;
  totalLevels: number;
  msu: number;
  applies: boolean;
  note?: string;
}

export interface GameplayInvestmentsBreakdown {
  expedition: InvestmentLineItem[];
  expeditionTotalMsu: number;
  orion: InvestmentLineItem[];
  orionTotalMsu: number;
  rates: { metal: number; crystal: number; deuterium: number };
}

interface BuildingSpec {
  id: number;
  name: string;
  icon: string;
  base: Cost;
  factor: number;
  lifeformId?: number;
  isLifeform?: boolean;
}

interface TechSpec {
  id: number;
  gkId: number;
  name: string;
  icon: string;
  base: Cost;
  factor: number;
}

const EXPEDITION_TECHS: TechSpec[] = [
  { id: 16, gkId: 14204, name: 'Telekinetic Tractor Beam', icon: '/icons/lifeforms/kaelesh-tech-t4-large.jpg', base: { metal: 20000, crystal: 15000, deuterium: 7500 }, factor: 1.5 },
  { id: 20, gkId: 14205, name: 'Enhanced Sensor Technology', icon: '/icons/lifeforms/kaelesh-tech-t5-large.jpg', base: { metal: 25000, crystal: 20000, deuterium: 10000 }, factor: 1.5 },
  { id: 44, gkId: 14211, name: 'Sixth Sense', icon: '/icons/lifeforms/kaelesh-tech-t11-large.jpg', base: { metal: 120000, crystal: 30000, deuterium: 25000 }, factor: 1.5 },
  { id: 72, gkId: 14218, name: 'Kaelesh Discoverer Enhancement', icon: '/icons/lifeforms/kaelesh-tech-t18-large.jpg', base: { metal: 300000, crystal: 180000, deuterium: 120000 }, factor: 1.7 },
  { id: 12, gkId: 14203, name: 'Psionic Network', icon: '/icons/lifeforms/kaelesh-tech-t3-large.jpg', base: { metal: 15000, crystal: 10000, deuterium: 5000 }, factor: 1.5 },
];

const METROPOLIS_SPEC: BuildingSpec = {
  id: 11111,
  name: 'Metropolis',
  icon: '/icons/lifeforms/humans-building-11-large.jpg',
  base: { metal: 80000, crystal: 35000, deuterium: 60000 },
  factor: 1.5,
  lifeformId: 1,
  isLifeform: true,
};

const HPT_SPEC: BuildingSpec = {
  id: 13107,
  name: 'High-Performance Transformer',
  icon: '/icons/lifeforms/mechas-building-7-large.jpg',
  base: { metal: 35000, crystal: 15000, deuterium: 10000 },
  factor: 1.5,
  lifeformId: 3,
  isLifeform: true,
};

const CMP_SPEC: BuildingSpec = {
  id: 13111,
  name: 'Chip Mass Production',
  icon: '/icons/lifeforms/mechas-building-11-large.jpg',
  base: { metal: 55000, crystal: 50000, deuterium: 30000 },
  factor: 1.5,
  lifeformId: 3,
  isLifeform: true,
};

const ORION_BUILDINGS: BuildingSpec[] = [
  { id: 45, name: 'Interstellar Anomaly Scanner', icon: '/icons/facilities/interstellar_anomaly_scanner_large.jpg', base: { metal: 90, crystal: 45, deuterium: 15 }, factor: 1.5 },
  { id: 4001, name: 'Intergalactic Recovery Centre', icon: '/icons/facilities/intergalactic_recovery_centre_large.jpg', base: { metal: 75000, crystal: 52500, deuterium: 22500 }, factor: 1.5 },
  { id: 4002, name: 'Lithium Electrolysis Lab', icon: '/icons/facilities/lithium_electrolysis_lab_large.jpg', base: { metal: 52500, crystal: 37500, deuterium: 37500 }, factor: 1.5 },
  { id: 4003, name: 'Metal Recycling Unit', icon: '/icons/facilities/metal_recycling_unit_large.jpg', base: { metal: 112500, crystal: 37500, deuterium: 18000 }, factor: 1.5 },
  { id: 4004, name: 'Crystal Finishing Station', icon: '/icons/facilities/crystal_finishing_station_large.jpg', base: { metal: 37500, crystal: 67500, deuterium: 27000 }, factor: 1.5 },
  { id: 4005, name: 'Anomaly Analysis Centre', icon: '/icons/facilities/anomaly_analysis_centre_large.jpg', base: { metal: 67500, crystal: 37500, deuterium: 22500 }, factor: 1.5 },
  { id: 4006, name: 'High-Pressure Deuterium Tanks', icon: '/icons/facilities/high-pressure_deuterium_tanks_large.jpg', base: { metal: 30000, crystal: 37500, deuterium: 45000 }, factor: 1.5 },
  { id: 4007, name: 'Catalytic Convertor', icon: '/icons/facilities/catalytic_convertor_large.jpg', base: { metal: 127500, crystal: 112500, deuterium: 52500 }, factor: 1.5 },
];

const MECHAN_GENERAL_SPEC: TechSpec = {
  id: 71,
  gkId: 13218,
  name: 'Mechan General Enhancement',
  icon: '/icons/lifeforms/mechas-tech-t18-large.jpg',
  base: { metal: 300000, crystal: 180000, deuterium: 120000 },
  factor: 1.7,
};

function cumulativeStandardCost(base: Cost, factor: number, level: number): Cost {
  let metal = 0;
  let crystal = 0;
  let deuterium = 0;
  for (let l = 1; l <= level; l++) {
    const mult = Math.pow(factor, l - 1);
    metal += Math.floor(base.metal * mult);
    crystal += Math.floor(base.crystal * mult);
    deuterium += Math.floor(base.deuterium * mult);
  }
  return { metal, crystal, deuterium };
}

function cumulativeLifeformCost(base: Cost, factor: number, level: number): Cost {
  let metal = 0;
  let crystal = 0;
  let deuterium = 0;
  for (let l = 1; l <= level; l++) {
    const mult = Math.pow(factor, l - 1) * l;
    metal += Math.floor(base.metal * mult);
    crystal += Math.floor(base.crystal * mult);
    deuterium += Math.floor(base.deuterium * mult);
  }
  return { metal, crystal, deuterium };
}

function sumTechInvestment(planets: any[], spec: TechSpec, rates: { metal: number; crystal: number; deuterium: number }): InvestmentLineItem {
  let totalLevels = 0;
  let metal = 0;
  let crystal = 0;
  let deuterium = 0;

  for (const p of planets) {
    const lvl = Math.max(getLifeformTechLevel(p, spec.id), getLifeformTechLevel(p, spec.gkId));
    if (lvl <= 0) continue;
    totalLevels += lvl;
    const c = cumulativeLifeformCost(spec.base, spec.factor, lvl);
    metal += c.metal;
    crystal += c.crystal;
    deuterium += c.deuterium;
  }

  return {
    key: `tech_${spec.id}`,
    name: spec.name,
    icon: spec.icon,
    totalLevels,
    msu: calculateMSU({ metal, crystal, deuterium }, rates),
    applies: totalLevels > 0,
  };
}

function sumLfBuildingInvestment(
  planets: any[],
  spec: BuildingSpec,
  rates: { metal: number; crystal: number; deuterium: number },
  note?: string
): InvestmentLineItem {
  let totalLevels = 0;
  let metal = 0;
  let crystal = 0;
  let deuterium = 0;

  for (const p of planets) {
    if (spec.lifeformId && Number(p?.lifeformId) !== spec.lifeformId) continue;
    const lvl = getLifeformBuildingLevel(p, spec.id);
    if (lvl <= 0) continue;
    totalLevels += lvl;
    const c = cumulativeLifeformCost(spec.base, spec.factor, lvl);
    metal += c.metal;
    crystal += c.crystal;
    deuterium += c.deuterium;
  }

  return {
    key: `lf_bld_${spec.id}`,
    name: spec.name,
    icon: spec.icon,
    totalLevels,
    msu: calculateMSU({ metal, crystal, deuterium }, rates),
    applies: totalLevels > 0,
    note,
  };
}

function sumAnomalyBuildingInvestment(
  planets: any[],
  spec: BuildingSpec,
  rates: { metal: number; crystal: number; deuterium: number }
): InvestmentLineItem {
  let totalLevels = 0;
  let metal = 0;
  let crystal = 0;
  let deuterium = 0;

  for (const p of planets) {
    const lvl = getAnomalyBuildingLevel(p, spec.id);
    if (lvl <= 0) continue;
    totalLevels += lvl;
    const c = cumulativeStandardCost(spec.base, spec.factor, lvl);
    metal += c.metal;
    crystal += c.crystal;
    deuterium += c.deuterium;
  }

  return {
    key: `anom_bld_${spec.id}`,
    name: spec.name,
    icon: spec.icon,
    totalLevels,
    msu: calculateMSU({ metal, crystal, deuterium }, rates),
    applies: totalLevels > 0,
  };
}

export function calculateGameplayInvestments(
  planets: any[],
  rawRates?: { metal?: number; crystal?: number; deuterium?: number } | null
): GameplayInvestmentsBreakdown {
  const rates = {
    metal: Number(rawRates?.metal) > 0 ? Number(rawRates!.metal) : DEFAULT_RATES.metal,
    crystal: Number(rawRates?.crystal) > 0 ? Number(rawRates!.crystal) : DEFAULT_RATES.crystal,
    deuterium: Number(rawRates?.deuterium) > 0 ? Number(rawRates!.deuterium) : DEFAULT_RATES.deuterium,
  };

  const onlyPlanets = (planets || []).filter((p) => p && p.type !== 'moon');

  const expTechItems = EXPEDITION_TECHS.map((spec) => sumTechInvestment(onlyPlanets, spec, rates));
  const hasExpLfTech = expTechItems.some((t) => t.totalLevels > 0);

  const mechanGeneralItem = sumTechInvestment(onlyPlanets, MECHAN_GENERAL_SPEC, rates);
  const hasOrionLfTech = mechanGeneralItem.totalLevels > 0;

  const baseMetropolis = sumLfBuildingInvestment(onlyPlanets, METROPOLIS_SPEC, rates, 'Human planets');
  const baseHpt = sumLfBuildingInvestment(onlyPlanets, HPT_SPEC, rates, 'Mecha planets');
  const baseCmp = sumLfBuildingInvestment(onlyPlanets, CMP_SPEC, rates, 'Mecha planets');

  const withLfGate = (item: InvestmentLineItem, hasLfTech: boolean, label: string): InvestmentLineItem => {
    const applies = item.totalLevels > 0 && hasLfTech;
    const note =
      item.totalLevels > 0 && !hasLfTech
        ? `${item.note ? `${item.note} · ` : ''}No ${label} LF tech`
        : item.note;
    return { ...item, applies, note };
  };

  const expedition: InvestmentLineItem[] = [
    ...expTechItems,
    withLfGate(baseMetropolis, hasExpLfTech, 'Expedition'),
    withLfGate(baseHpt, hasExpLfTech, 'Expedition'),
    withLfGate(baseCmp, hasExpLfTech, 'Expedition'),
  ];

  const orion: InvestmentLineItem[] = [
    ...ORION_BUILDINGS.map((spec) => sumAnomalyBuildingInvestment(onlyPlanets, spec, rates)),
    mechanGeneralItem,
    withLfGate(baseMetropolis, hasOrionLfTech, 'Orion'),
    withLfGate(baseHpt, hasOrionLfTech, 'Orion'),
    withLfGate(baseCmp, hasOrionLfTech, 'Orion'),
  ];

  const expeditionTotalMsu = expedition.reduce((sum, item) => sum + (item.applies ? item.msu : 0), 0);
  const orionTotalMsu = orion.reduce((sum, item) => sum + (item.applies ? item.msu : 0), 0);

  return {
    expedition,
    expeditionTotalMsu,
    orion,
    orionTotalMsu,
    rates,
  };
}
