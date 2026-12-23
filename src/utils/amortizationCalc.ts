
const DEBUG_AMORTIZATION = false;
import { getProductionBoosters } from './items';
import { LIFEFORM_TECH_DATA, getLfTech } from '../db/lifeformTechData';

export function getAmortizationEntry(t: any) {
    if (!t) return null;
    let rawId = typeof t === 'object' ? (t.selectedTechId || t.techId || t.id) : t;
    if (!rawId) return null;

    const techObj = getLfTech(rawId);
    const internalId = techObj ? techObj.id : (rawId > 10000 ? ((rawId % 100 - 1) * 4 + Math.floor(rawId / 1000) % 10) : rawId);

    // 1. Direct match by internalId or rawId in AMORTIZATION_TABLE
    let entry = AMORTIZATION_TABLE.find(e => e.id === internalId || e.id === rawId);
    if (entry) return entry;

    return null;
}

export type AmortizationResourceTarget = 'all' | 'metal' | 'crystal' | 'deuterium';

export interface Cost {
    metal: number;
    crystal: number;
    deuterium: number;
}

export interface AmortizationItem {
    id?: number | null;
    techId?: number;
    name: string;
    type: AmortizationType;
    cost: Cost;
    msuCost: number;
    targetCost?: number;
    productionIncrease: number; // Value in active denomination (MSU or specific resource/h)
    targetResource?: AmortizationResourceTarget;
    prodDelta: Cost; // Raw resource values
    roiHours: number;
    planetId?: string;
    currentLevel: number;
    targetLevel?: number;
    details?: {
        unlockedColony?: boolean;
        unlockedExpoSlots?: number;
        costBreakdown?: {
            astroCost: Cost;
            minesCost: Cost;
            lifeformCost: Cost;
            colonyShipCost: Cost;
            orionCost?: Cost;
        };
        avgMineLevels?: { metal: number; crystal: number; deuterium: number };
        expoIncomeDelta?: Cost;
        colonyProdDelta?: Cost;
        orionIncomeDelta?: Cost;
    };
}

export enum AmortizationType {
    Mines = 1,
    LifeformProductionBuildings = 2,
    LifeformResearchBuildings = 3,
    LifeformProductionResearches = 4,
    LifeformExpeditionResearches = 5,
    PlasmaTechnology = 6,
    Astrophysics = 7,
    AnomalyBuildings = 8
}

export const DEFAULT_RATES = {
    metal: 3,
    crystal: 2,
    deuterium: 1
};

export const AMORTIZATION_TABLE = [
    // Mines
    {
        name: "Metal Mine",
        id: null,
        type: AmortizationType.Mines,
        baseCost: { metal: 60, crystal: 15, deuterium: 0 },
        costFormula: (level: number) => ({
            metal: Math.floor(60 * Math.pow(1.5, level - 1)),
            crystal: Math.floor(15 * Math.pow(1.5, level - 1)),
            deuterium: 0
        }),
        reduction: "mineralResearchCenter",
        effect: { type: "metal", value: "mine_formula" }
    },
    {
        name: "Crystal Mine",
        id: null,
        type: AmortizationType.Mines,
        baseCost: { metal: 48, crystal: 24, deuterium: 0 },
        costFormula: (level: number) => ({
            metal: Math.floor(48 * Math.pow(1.6, level - 1)),
            crystal: Math.floor(24 * Math.pow(1.6, level - 1)),
            deuterium: 0
        }),
        reduction: "mineralResearchCenter",
        effect: { type: "crystal", value: "mine_formula" }
    },
    {
        name: "Deuterium Mine",
        id: null,
        type: AmortizationType.Mines,
        baseCost: { metal: 225, crystal: 75, deuterium: 0 },
        costFormula: (level: number) => ({
            metal: Math.floor(225 * Math.pow(1.5, level - 1)),
            crystal: Math.floor(75 * Math.pow(1.5, level - 1)),
            deuterium: 0
        }),
        reduction: "mineralResearchCenter",
        effect: { type: "deuterium", value: "mine_formula" }
    },
    // LF Buildings
    { name: "High-Performance Transformer", id: 13107, type: AmortizationType.LifeformResearchBuildings, baseCost: { metal: 35000, crystal: 15000, deuterium: 10000 }, multiplier: 1.5, lifeformId: 3, effect: { type: "tech_bonus", value: 0.003 } },
    { name: "Chip Mass Production", id: 13111, type: AmortizationType.LifeformResearchBuildings, baseCost: { metal: 55000, crystal: 50000, deuterium: 30000 }, multiplier: 1.5, lifeformId: 3, effect: { type: "tech_bonus", value: 0.004 } },
    { name: "High-Performance Synthesiser", id: 13110, type: AmortizationType.LifeformProductionBuildings, baseCost: { metal: 100000, crystal: 40000, deuterium: 20000 }, multiplier: 1.5, lifeformId: 3, effect: { type: "deuterium", value: 0.02, target: "mine" } },
    { name: "High Energy Smelting", id: 11106, type: AmortizationType.LifeformProductionBuildings, baseCost: { metal: 9000, crystal: 6000, deuterium: 3000 }, multiplier: 1.5, lifeformId: 1, effect: { type: "metal", value: 0.015, target: "mine" } },
    { name: "Fusion-Powered Production", id: 11108, type: AmortizationType.LifeformProductionBuildings, baseCost: { metal: 50000, crystal: 25000, deuterium: 15000 }, multiplier: 1.5, lifeformId: 1, effect: { type: "multiple", values: { metal: 0, crystal: 0.015, deuterium: 0.01 }, target: "mine" } },
    { name: "Metropolis", id: 11111, type: AmortizationType.LifeformResearchBuildings, baseCost: { metal: 80000, crystal: 35000, deuterium: 60000 }, multiplier: 1.5, lifeformId: 1, effect: { type: "tech_bonus", value: 0.005 } },
    { name: "Magma Forge", id: 12106, type: AmortizationType.LifeformProductionBuildings, baseCost: { metal: 10000, crystal: 8000, deuterium: 1000 }, multiplier: 1.4, lifeformId: 2, reduction: "megalith", effect: { type: "metal", value: 0.02, target: "mine" } },
    { name: "Crystal Refinery", id: 12109, type: AmortizationType.LifeformProductionBuildings, baseCost: { metal: 85000, crystal: 44000, deuterium: 25000 }, multiplier: 1.4, lifeformId: 2, reduction: "megalith", effect: { type: "crystal", value: 0.02, target: "mine" } },
    { name: "Deuterium Synthesiser", id: 12110, type: AmortizationType.LifeformProductionBuildings, baseCost: { metal: 120000, crystal: 50000, deuterium: 20000 }, multiplier: 1.4, lifeformId: 2, reduction: "megalith", effect: { type: "deuterium", value: 0.02, target: "mine" } },
    { name: "Mineral Research Centre", id: 12111, type: AmortizationType.LifeformResearchBuildings, baseCost: { metal: 250000, crystal: 150000, deuterium: 100000 }, multiplier: 1.8, lifeformId: 2, reduction: "megalith", effect: { type: "mine_cost_reduction", value: 0.005 } },

    // LF Techs
    { name: "Catalyser Technology", id: 3, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 10000, crystal: 6000, deuterium: 1000 }, multiplier: 1.5, lifeformId: 3, reduction: "research_centers", effect: { type: "deuterium", value: 0.0008, target: "global" } },
    { name: "High-Performance Extractors", id: 5, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 7000, crystal: 10000, deuterium: 5000 }, multiplier: 1.5, lifeformId: 1, reduction: "research_centers", effect: { type: "all", value: 0.0006, target: "global" } },
    { name: "Acoustic Scanning", id: 6, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 7500, crystal: 12500, deuterium: 5000 }, multiplier: 1.5, lifeformId: 2, reduction: "research_centers", effect: { type: "crystal", value: 0.0008, target: "global" } },
    { name: "Sulphide Process", id: 8, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 7500, crystal: 12500, deuterium: 5000 }, multiplier: 1.5, lifeformId: 4, reduction: "research_centers", effect: { type: "deuterium", value: 0.0008, target: "global" } },
    { name: "High Energy Pump Systems", id: 10, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 15000, crystal: 10000, deuterium: 5000 }, multiplier: 1.5, lifeformId: 2, reduction: "research_centers", effect: { type: "deuterium", value: 0.0008, target: "global" } },
    { name: "Telekinetic Tractor Beam", id: 16, type: AmortizationType.LifeformExpeditionResearches, baseCost: { metal: 20000, crystal: 15000, deuterium: 7500 }, multiplier: 1.5, lifeformId: 4, reduction: "research_centers", effect: { type: "expo_si", value: 0.002 } },
    { name: "Magma-Powered Production", id: 18, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 25000, crystal: 20000, deuterium: 10000 }, multiplier: 1.5, lifeformId: 2, reduction: "research_centers", effect: { type: "all", value: 0.0006, target: "global" } },
    { name: "Enhanced Sensor Technology", id: 20, type: AmortizationType.LifeformExpeditionResearches, baseCost: { metal: 25000, crystal: 20000, deuterium: 10000 }, multiplier: 1.5, lifeformId: 4, reduction: "research_centers", effect: { type: "expo_res", value: 0.002 } },
    { name: "Automated Transport Lines", id: 23, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 50000, crystal: 50000, deuterium: 20000 }, multiplier: 1.5, lifeformId: 3, reduction: "research_centers", effect: { type: "all", value: 0.0006, target: "global" } },
    { name: "Depth Sounding", id: 26, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 70000, crystal: 40000, deuterium: 20000 }, multiplier: 1.5, lifeformId: 2, reduction: "research_centers", effect: { type: "metal", value: 0.0008, target: "global" } },
    { name: "Enhanced Production Technologies", id: 29, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 80000, crystal: 50000, deuterium: 20000 }, multiplier: 1.5, lifeformId: 1, reduction: "research_centers", effect: { type: "all", value: 0.0006, target: "global" } },
    { name: "Hardened Diamond Drill Heads", id: 38, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 85000, crystal: 40000, deuterium: 35000 }, multiplier: 1.5, lifeformId: 2, reduction: "research_centers", effect: { type: "metal", value: 0.0008, target: "global" } },
    { name: "Seismic Mining Technology", id: 42, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 120000, crystal: 30000, deuterium: 25000 }, multiplier: 1.5, lifeformId: 2, reduction: "research_centers", effect: { type: "crystal", value: 0.0008, target: "global" } },
    { name: "Sixth Sense", id: 44, type: AmortizationType.LifeformExpeditionResearches, baseCost: { metal: 120000, crystal: 30000, deuterium: 25000 }, multiplier: 1.5, lifeformId: 4, reduction: "research_centers", effect: { type: "expo_res", value: 0.002 } },
    { name: "Magma-Powered Pump Systems", id: 46, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 100000, crystal: 40000, deuterium: 30000 }, multiplier: 1.5, lifeformId: 2, reduction: "research_centers", effect: { type: "deuterium", value: 0.0008, target: "global" } },
    { name: "Psychoharmoniser", id: 48, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 100000, crystal: 40000, deuterium: 30000 }, multiplier: 1.5, lifeformId: 4, reduction: "research_centers", effect: { type: "all", value: 0.0006, target: "global" } },
    { name: "Artificial Swarm Intelligence", id: 51, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 200000, crystal: 100000, deuterium: 100000 }, multiplier: 1.5, lifeformId: 3, reduction: "research_centers", effect: { type: "all", value: 0.0006, target: "global" } },

    // Level * 1.7 scale
    { name: "Rock’tal Collector Enhancement", id: 70, type: AmortizationType.LifeformProductionResearches, baseCost: { metal: 300000, crystal: 180000, deuterium: 120000 }, multiplier: 1.7, lifeformId: 2, reduction: "research_centers", effect: { type: "rocktal_collector_adv", value: 0.002, target: "global" } },
    { name: "Kaelesh Discoverer Enhancement", id: 72, type: AmortizationType.LifeformExpeditionResearches, baseCost: { metal: 300000, crystal: 180000, deuterium: 120000 }, multiplier: 1.7, lifeformId: 4, reduction: "research_centers", effect: { type: "kaelesh_discovery_adv", value: 0.002 } },

    // Plasma
    {
        name: "Plasma Technology",
        id: 122,
        type: AmortizationType.PlasmaTechnology,
        baseCost: { metal: 2000, crystal: 4000, deuterium: 1000 },
        costFormula: (level: number) => ({
            metal: Math.floor(2000 * Math.pow(2, level - 1)),
            crystal: Math.floor(4000 * Math.pow(2, level - 1)),
            deuterium: Math.floor(1000 * Math.pow(2, level - 1))
        }),
        reduction: "improvedStellarator",
        effect: { type: "plasma", value: 1 }
    },

    // Astrophysics (New Colony Expansion)
    {
        name: "Astrophysics (New Colony)",
        id: 124,
        type: AmortizationType.Astrophysics,
        baseCost: { metal: 4000, crystal: 8000, deuterium: 4000 },
        costFormula: (level: number) => getAstrophysicsCost(level),
        effect: { type: "colony_expansion", value: 1 }
    },

    // Anomaly Buildings (Project Orion)
    {
        name: "Interstellar Anomaly Scanner",
        id: 45,
        type: AmortizationType.AnomalyBuildings,
        baseCost: { metal: 90, crystal: 45, deuterium: 15 },
        costFormula: (level: number) => ({
            metal: Math.floor(90 * Math.pow(1.5, level - 1)),
            crystal: Math.floor(45 * Math.pow(1.5, level - 1)),
            deuterium: Math.floor(15 * Math.pow(1.5, level - 1))
        }),
        effect: { type: "lithium", value: 15.36 }
    },
    {
        name: "Intergalactic Recovery Centre",
        id: 4001,
        type: AmortizationType.AnomalyBuildings,
        baseCost: { metal: 75000, crystal: 52500, deuterium: 22500 },
        costFormula: (level: number) => ({
            metal: Math.floor(75000 * Math.pow(1.5, level - 1)),
            crystal: Math.floor(52500 * Math.pow(1.5, level - 1)),
            deuterium: Math.floor(22500 * Math.pow(1.5, level - 1))
        }),
        effect: { type: "anomaly_ships", value: 0.002 }
    },
    {
        name: "Metal Recycling Unit",
        id: 4003,
        type: AmortizationType.AnomalyBuildings,
        baseCost: { metal: 112500, crystal: 37500, deuterium: 18000 },
        costFormula: (level: number) => ({
            metal: Math.floor(112500 * Math.pow(1.5, level - 1)),
            crystal: Math.floor(37500 * Math.pow(1.5, level - 1)),
            deuterium: Math.floor(18000 * Math.pow(1.5, level - 1))
        }),
        effect: { type: "anomaly_metal", value: 0.002 }
    },
    {
        name: "Crystal Finishing Station",
        id: 4004,
        type: AmortizationType.AnomalyBuildings,
        baseCost: { metal: 37500, crystal: 67500, deuterium: 27000 },
        costFormula: (level: number) => ({
            metal: Math.floor(37500 * Math.pow(1.5, level - 1)),
            crystal: Math.floor(67500 * Math.pow(1.5, level - 1)),
            deuterium: Math.floor(27000 * Math.pow(1.5, level - 1))
        }),
        effect: { type: "anomaly_crystal", value: 0.002 }
    },
    {
        name: "High-Pressure Deuterium Tanks",
        id: 4006,
        type: AmortizationType.AnomalyBuildings,
        baseCost: { metal: 30000, crystal: 37500, deuterium: 45000 },
        costFormula: (level: number) => ({
            metal: Math.floor(30000 * Math.pow(1.5, level - 1)),
            crystal: Math.floor(37500 * Math.pow(1.5, level - 1)),
            deuterium: Math.floor(45000 * Math.pow(1.5, level - 1))
        }),
        effect: { type: "anomaly_deuterium", value: 0.002 }
    }
];

export function calculateLithiumProduction(level: number, economySpeed: number = 1): number {
    if (level <= 0) return 0;
    return Math.floor(15.36 * economySpeed * level * Math.pow(1.1, level));
}

export function getAnomalyBuildingLevel(planet: any, id: number): number {
    if (!planet) return 0;
    if (id === 45) {
        if (typeof planet.iaScanner === 'number') return planet.iaScanner;
        const fac = safeArray(planet.facilities).find((f: any) => f && Number(f.id) === 45);
        if (fac && typeof fac.level === 'number') return fac.level;
        const b = planet.buildings;
        if (b) {
            if (typeof b['45'] === 'number') return b['45'];
            if (typeof b['45']?.level === 'number') return b['45'].level;
        }
        return 0;
    }
    const cc = safeArray(planet.controlCenterBuildings).find((b: any) => b && Number(b.id) === id);
    if (cc && typeof cc.level === 'number') return cc.level;
    const fac = safeArray(planet.facilities).find((f: any) => f && Number(f.id) === id);
    if (fac && typeof fac.level === 'number') return fac.level;
    const b = planet.buildings;
    if (b) {
        const key = String(id);
        if (typeof b[key] === 'number') return b[key];
        if (typeof b[key]?.level === 'number') return b[key].level;
    }
    return 0;
}

export function getAstrophysicsCost(level: number): Cost {
    if (level <= 0) return { metal: 0, crystal: 0, deuterium: 0 };
    const factor = Math.pow(1.75, level - 1);
    return {
        metal: Math.round((4000 * factor) / 100) * 100,
        crystal: Math.round((8000 * factor) / 100) * 100,
        deuterium: Math.round((4000 * factor) / 100) * 100
    };
}

export function getCumulativeMineCost(m: number, c: number, d: number): Cost {
    let metal = 0;
    let crystal = 0;
    let deuterium = 0;

    for (let lvl = 1; lvl <= m; lvl++) {
        metal += Math.floor(60 * Math.pow(1.5, lvl - 1));
        crystal += Math.floor(15 * Math.pow(1.5, lvl - 1));
    }
    for (let lvl = 1; lvl <= c; lvl++) {
        metal += Math.floor(48 * Math.pow(1.6, lvl - 1));
        crystal += Math.floor(24 * Math.pow(1.6, lvl - 1));
    }
    for (let lvl = 1; lvl <= d; lvl++) {
        metal += Math.floor(225 * Math.pow(1.5, lvl - 1));
        crystal += Math.floor(75 * Math.pow(1.5, lvl - 1));
    }

    return { metal, crystal, deuterium };
}

export function getItemIcon(item: AmortizationItem): string {
    if (!item) return '';
    if (item.type === AmortizationType.Mines) {
        const lowName = (item.name || '').toLowerCase();
        if (lowName.includes('metal')) return 'icons/resources/metal_mine_large.jpg';
        if (lowName.includes('crystal')) return 'icons/resources/crystal_mine_large.jpg';
        if (lowName.includes('deuterium')) return 'icons/resources/deuterium_mine_large.jpg';
    }
    if (item.type === AmortizationType.PlasmaTechnology) {
        return 'icons/research/plasma-tech-research-large.jpg';
    }
    if (item.type === AmortizationType.Astrophysics || (item.name && item.name.toLowerCase().includes('astrophysics'))) {
        return 'icons/research/expedition-tech-research-large.jpg';
    }
    if (item.type === AmortizationType.AnomalyBuildings) {
        const id = item.techId ?? item.id;
        if (id === 45) return 'icons/facilities/interstellar_anomaly_scanner_large.jpg';
        if (id === 4001) return 'icons/facilities/intergalactic_recovery_centre_large.jpg';
        if (id === 4002) return 'icons/facilities/lithium_electrolysis_lab_large.jpg';
        if (id === 4003) return 'icons/facilities/metal_recycling_unit_large.jpg';
        if (id === 4004) return 'icons/facilities/crystal_finishing_station_large.jpg';
        if (id === 4005) return 'icons/facilities/anomaly_analysis_centre_large.jpg';
        if (id === 4006) return 'icons/facilities/high-pressure_deuterium_tanks_large.jpg';
        if (id === 4007) return 'icons/facilities/catalytic_convertor_large.jpg';
    }

    const staticEntry = AMORTIZATION_TABLE.find(e => e.name === item.name);
    if (staticEntry && staticEntry.lifeformId) {
        const lfNames = ['humans', 'rocktal', 'mechas', 'kaelesh'];
        const lfName = lfNames[staticEntry.lifeformId - 1];

        if (item.type === AmortizationType.LifeformProductionResearches || item.type === AmortizationType.LifeformExpeditionResearches) {
            const slotNum = Math.floor((staticEntry.id! - 1) / 4) + 1;
            return `icons/lifeforms/${lfName}-tech-t${slotNum}-large.jpg`;
        } else {
            const slotNum = staticEntry.id! % 100;
            return `icons/lifeforms/${lfName}-building-${slotNum}-large.jpg`;
        }
    }
    return '';
}

export function getAmortizationTechId(item: { id?: number | null, name?: string, type?: any }): number | undefined {
    if (!item) return undefined;
    const typeStr = String(item.type ?? '');
    if (item.type === AmortizationType.Mines || typeStr === 'Mines' || typeStr === '1' || (item.name && item.name.toLowerCase().includes('mine'))) {
        const low = (item.name || '').toLowerCase();
        if (low.includes('metal')) return 1;
        if (low.includes('crystal')) return 2;
        if (low.includes('deuterium')) return 3;
        return typeof item.id === 'number' ? item.id : undefined;
    }
    if (item.type === AmortizationType.PlasmaTechnology || typeStr === 'PlasmaTechnology' || typeStr === '6' || item.id === 122) {
        return 122;
    }
    if (item.type === AmortizationType.Astrophysics || typeStr === 'Astrophysics' || typeStr === '7' || item.id === 124 || (item.name && item.name.toLowerCase().includes('astrophysics'))) {
        return 124;
    }
    if (item.type === AmortizationType.AnomalyBuildings || typeStr === 'AnomalyBuildings' || typeStr === '8') {
        if (typeof item.id === 'number') return item.id;
        const entry = AMORTIZATION_TABLE.find(e => e.name === item.name);
        if (entry?.id) return entry.id;
        return typeof item.id === 'number' ? item.id : undefined;
    }
    if (
        item.type === AmortizationType.LifeformResearchBuildings ||
        item.type === AmortizationType.LifeformProductionBuildings ||
        typeStr === 'LifeformResearchBuildings' ||
        typeStr === 'LifeformProductionBuildings' ||
        typeStr === '2' ||
        typeStr === '3'
    ) {
        if (typeof item.id === 'number' && item.id > 10000) return item.id;
        const entry = AMORTIZATION_TABLE.find(e => e.name === item.name);
        if (entry?.id) return entry.id;
        return typeof item.id === 'number' ? item.id : undefined;
    }
    if (
        item.type === AmortizationType.LifeformProductionResearches ||
        item.type === AmortizationType.LifeformExpeditionResearches ||
        typeStr === 'LifeformProductionResearches' ||
        typeStr === 'LifeformExpeditionResearches' ||
        typeStr === '4' ||
        typeStr === '5'
    ) {
        let slotId = typeof item.id === 'number' ? item.id : undefined;
        if (!slotId) {
            const entry = AMORTIZATION_TABLE.find(e => e.name === item.name);
            if (entry?.id) slotId = entry.id;
        }
        if (slotId) {
            if (slotId > 10000) return slotId;
            const tech = getLfTech(slotId);
            if (tech?.gkId) return tech.gkId;
            return slotId;
        }
    }
    return typeof item.id === 'number' ? item.id : undefined;
}

export function findMatchingQueueItem(
    item: { techId?: number; id?: number | null; name?: string; type?: any; planetId?: string },
    queueItems: any[],
    planetCoords?: string
): any | undefined {
    if (!queueItems || queueItems.length === 0) return undefined;

    const targetTechId = item.techId ?? getAmortizationTechId(item);
    const cleanItemName = (item.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');

    return queueItems.find((q: any) => {
        // 1. Language-Agnostic Tech ID Matching (Primary)
        let isTechMatch = false;
        if (targetTechId && q.techId) {
            if (targetTechId === q.techId) {
                isTechMatch = true;
            } else if (
                item.type === AmortizationType.LifeformProductionResearches ||
                item.type === AmortizationType.LifeformExpeditionResearches ||
                String(item.type) === 'LifeformProductionResearches' ||
                String(item.type) === 'LifeformExpeditionResearches' ||
                String(item.type) === '4' ||
                String(item.type) === '5'
            ) {
                const tech = getLfTech(item.id);
                if (tech?.gkId === q.techId || tech?.id === q.techId) {
                    isTechMatch = true;
                }
            }
        }

        const cleanQueueName = (q.itemName || '').toLowerCase().replace(/[^a-z0-9]/g, '');

        // 2. Name Matching Fallback
        if (!isTechMatch) {
            if (cleanQueueName && cleanItemName && (cleanQueueName === cleanItemName || cleanQueueName.includes(cleanItemName) || cleanItemName.includes(cleanQueueName))) {
                isTechMatch = true;
            }
        }

        if (!isTechMatch) return false;

        // 3. Global Empire Research (Plasma & Astrophysics)
        if (item.type === AmortizationType.PlasmaTechnology || String(item.type) === 'PlasmaTechnology' || String(item.type) === '6' || targetTechId === 122) {
            return (q.type === 'research' || q.planetId === 'global' || q.techId === 122) && (q.techId === 122 || cleanQueueName.includes('plasma'));
        }
        if (item.type === AmortizationType.Astrophysics || String(item.type) === 'Astrophysics' || String(item.type) === '7' || targetTechId === 124) {
            return (q.type === 'research' || q.planetId === 'global' || q.techId === 124) && (q.techId === 124 || cleanQueueName.includes('astrophysic') || cleanQueueName.includes('astrofizic') || cleanQueueName.includes('astrophysik'));
        }

        // 4. Planet-Specific Items
        if (item.planetId && q.planetId && q.planetId !== 'unknown' && q.planetId !== 'global') {
            const pId1 = String(q.planetId).replace(/\D/g, '');
            const pId2 = String(item.planetId).replace(/\D/g, '');
            if (pId1 && pId2 && pId1 === pId2) return true;
        }

        if (planetCoords && q.coords) {
            const c1 = planetCoords.replace(/[\[\]\s]/g, '');
            const c2 = q.coords.replace(/[\[\]\s]/g, '');
            if (c1 && c2 && c1 === c2) return true;
        }

        return false;
    });
}

export function calculateMSU(cost: Cost, rates: any = DEFAULT_RATES): number {
    const mMultiplier = 1;
    const cMultiplier = rates.metal / rates.crystal;
    const dMultiplier = rates.metal / rates.deuterium;

    return (cost.metal * mMultiplier) +
        (cost.crystal * cMultiplier) +
        (cost.deuterium * dMultiplier);
}

export function calculateDenominatedCost(cost: Cost, target: AmortizationResourceTarget = 'all', rates: any = DEFAULT_RATES): number {
    const msu = calculateMSU(cost, rates);
    if (target === 'all' || target === 'metal') {
        return msu;
    }
    const rM = rates?.metal || DEFAULT_RATES.metal;
    const rC = rates?.crystal || DEFAULT_RATES.crystal;
    const rD = rates?.deuterium || DEFAULT_RATES.deuterium;

    if (target === 'crystal') {
        return msu * (rC / rM);
    }
    if (target === 'deuterium') {
        return msu * (rD / rM);
    }
    return msu;
}

export function formatROI(hours: number): string {
    if (hours === Infinity || isNaN(hours)) return '∞';

    const years = Math.floor(hours / (24 * 365));
    const weeks = Math.floor((hours % (24 * 365)) / (24 * 7));
    const days = Math.floor((hours % (24 * 7)) / 24);
    const h = Math.floor(hours % 24);
    const m = Math.floor((hours * 60) % 60);

    const parts = [];
    if (years > 0) parts.push(`${years}y`);
    if (weeks > 0) parts.push(`${weeks}w`);
    if (days > 0) parts.push(`${days}d`);
    if (h > 0) parts.push(`${h}h`);
    if (m > 0 || parts.length === 0) parts.push(`${m}m`);

    return parts.join(' ');
}

export function safeArray<T = any>(val: any): T[] {
    if (!val) return [];
    if (Array.isArray(val)) return val;
    if (typeof val === 'object') {
        return Object.entries(val).map(([k, v]: [string, any]) => {
            if (typeof v === 'object' && v !== null) {
                return { id: isNaN(Number(k)) ? k : Number(k), ...v };
            }
            return { id: Number(k), level: Number(v) };
        }) as T[];
    }
    return [];
}

export function getResearchLevel(account: any, techId: number): number {
    if (!account || !account.researches) return 0;
    if (Array.isArray(account.researches)) {
        const found = account.researches.find((r: any) => r && r.id === techId);
        return found ? Number(found.level || 0) : 0;
    }
    if (typeof account.researches === 'object') {
        const val = account.researches[techId] ?? account.researches[String(techId)];
        if (val !== undefined) return Number(val);
    }
    return 0;
}

export function getLifeformExpLevel(account: any, speciesId?: number): number {
    if (!account || !account.lifeformExperience) return 0;
    if (Array.isArray(account.lifeformExperience)) {
        const sId = speciesId !== undefined ? Number(speciesId) : undefined;
        const found = account.lifeformExperience.find((e: any) => e && (sId ? (Number(e.id) === sId || Number(e.lifeformId) === sId) : true));
        return found ? Number(found.level || 0) : 0;
    }
    if (typeof account.lifeformExperience === 'object') {
        if (!speciesId) {
            const first = Object.values(account.lifeformExperience)[0] as any;
            return first ? Number(first.level || first.xp || first || 0) : 0;
        }
        const key = speciesId > 700 ? speciesId : 700 + speciesId;
        const val = account.lifeformExperience[key] || account.lifeformExperience[speciesId];
        if (val !== undefined) return typeof val === 'object' ? Number(val.level || 0) : Number(val);
    }
    return 0;
}

export function getLifeformBuildingLevel(planet: any, buildingId: number): number {
    if (!planet || !planet.lifeformBuildings) return 0;
    if (Array.isArray(planet.lifeformBuildings)) {
        const found = planet.lifeformBuildings.find((b: any) => b && (b.id === buildingId || (b as any).buildingId === buildingId));
        return found ? Number(found.level || 0) : 0;
    }
    if (typeof planet.lifeformBuildings === 'object') {
        const val = planet.lifeformBuildings[buildingId] ?? planet.lifeformBuildings[String(buildingId)];
        if (val !== undefined) return Number(val);
    }
    return 0;
}

export function getLifeformTechLevel(planet: any, techId: number): number {
    if (!planet || !planet.lifeformSetup) return 0;
    if (Array.isArray(planet.lifeformSetup)) {
        const found = planet.lifeformSetup.find((t: any) => t && (t.selectedTechId === techId || (t as any).techId === techId));
        return found ? Number(found.level || 0) : 0;
    }
    if (typeof planet.lifeformSetup === 'object') {
        const val = planet.lifeformSetup[techId] ?? planet.lifeformSetup[String(techId)];
        if (val !== undefined) return Number(val);
    }
    return 0;
}

export function getPlanetTechMultiplier(planet: any, account: any): number {
    const lfLevel = getLifeformExpLevel(account, planet?.lifeformId);
    const lfLevelBonus = lfLevel * 0.001; // 0.1% per level

    let buildingBonus = 0;
    const pLfId = planet?.lifeformId ? Number(planet.lifeformId) : 0;
    const safeBuildings = safeArray(planet?.lifeformBuildings);
    safeBuildings.forEach((b: any) => {
        const bId = Number(b?.id);
        const entry = AMORTIZATION_TABLE.find(e => e.id === bId);
        if (entry && entry.effect && (entry.effect as any).type === 'tech_bonus') {
            if (!pLfId || entry.lifeformId === pLfId) {
                buildingBonus += (Number(b.level) || 0) * (entry.effect as any).value;
            }
        }
    });

    return 1 + lfLevelBonus + buildingBonus;
}

function calculateTotalExpeditionBonus(state: EmpireState, type: 'expo_res' | 'expo_si'): number {
    let totalBonus = 0;
    const planets = safeArray(state?.planets);
    planets.forEach((p: any) => {
        const techMult = getPlanetTechMultiplier(p, state?.account);
        const safeSetup = safeArray(p.lifeformSetup);
        safeSetup.forEach((t: any) => {
            const level = t.level || 0;
            const entry = getAmortizationEntry(t);
            if (entry && entry.effect && level > 0) {
                const effect = entry.effect as any;
                if (effect.type === type || effect.type === 'kaelesh_discovery_adv') {
                    totalBonus += (effect.value as number) * level * techMult;
                }
            }
        });
    });
    return totalBonus;
}

export function getCollectorClassBoost(state: EmpireState): number {
    let totalBoost = 0;
    const planets = safeArray(state?.planets);
    planets.forEach((p: any) => {
        const techMult = getPlanetTechMultiplier(p, state?.account);
        const safeSetup = safeArray(p.lifeformSetup);
        safeSetup.forEach((t: any) => {
            const level = t.level || 0;
            const entry = getAmortizationEntry(t);
            if (entry && entry.id === 70 && level > 0) {
                totalBoost += 0.002 * level * techMult; // +0.2% per level * planet tech multiplier
            }
        });
    });
    return totalBoost;
}

export interface EmpireState {
    account: any;
    planets: any[];
}

export interface ProductionResults {
    empireBase: { metal: number; crystal: number; deuterium: number };
    planets: {
        [planetId: string]: {
            base: { metal: number; crystal: number; deuterium: number };
            mult: { metal: number; crystal: number; deuterium: number };
            total: { metal: number; crystal: number; deuterium: number };
            serverTotal?: { metal: number; crystal: number; deuterium: number };
        }
    };
    globalBonuses: { metal: number; crystal: number; deuterium: number };
}

export function calculateEmpireProduction(state: EmpireState): ProductionResults {
    const { account } = state || {};
    const planets = safeArray(state.planets).filter((p: any) => p && p.type !== 'moon');
    const universeSpeed = account?.universeSpeed || 1;
    const playerClass = account?.playerClass || 0; // 1 = Collector

    const collectorClassBoost = playerClass === 1 ? getCollectorClassBoost(state) : 0;
    const effectiveCollectorFactor = playerClass === 1 ? (1.5 + 0.5 * collectorClassBoost) : 1.0;
    const crawlerCapacityMult = (playerClass === 1 && account?.hasGeologist) ? 8.8 : 8.0;

    let globalEuroMetal = 0, globalEuroCrystal = 0, globalEuroDeut = 0;

    planets.forEach((p: any) => {
        const techMult = getPlanetTechMultiplier(p, account);
        const safeSetup = safeArray(p.lifeformSetup);
        safeSetup.forEach((t: any) => {
            const level = t.level || 0;
            const entry = getAmortizationEntry(t);
            if (entry && entry.effect && (entry.effect as any).target === 'global') {
                // Rock'tal Collector Enhancement (id 70) boosts class bonus specifically
                if (entry.id === 70) return;
                const val = (entry.effect as any).value * level * techMult;
                if ((entry.effect as any).type === 'metal') globalEuroMetal += val;
                if ((entry.effect as any).type === 'crystal') globalEuroCrystal += val;
                if ((entry.effect as any).type === 'deuterium') globalEuroDeut += val;
                if ((entry.effect as any).type === 'all') {
                    globalEuroMetal += val;
                    globalEuroCrystal += val;
                    globalEuroDeut += val;
                }
            }
        });
    });

    const results: ProductionResults = {
        empireBase: { metal: 0, crystal: 0, deuterium: 0 },
        planets: {},
        globalBonuses: { metal: globalEuroMetal, crystal: globalEuroCrystal, deuterium: globalEuroDeut }
    };

    planets.forEach((p: any) => {
        const m = p.metalMine || 0;
        const c = p.crystalMine || 0;
        const d = p.deuteriumMine || 0;
        const temp = p.tempMax || 20;

        let slot = 0;
        try { slot = parseInt(p.coords.split(':')[2]); } catch (e) { }
        let metalPosFactor = 1;
        if (slot === 6 || slot === 10) metalPosFactor = 1.17;
        else if (slot === 7 || slot === 9) metalPosFactor = 1.23;
        else if (slot === 8) metalPosFactor = 1.35;

        let crystalPosFactor = 1;
        if (slot === 1) crystalPosFactor = 1.4;
        else if (slot === 2) crystalPosFactor = 1.3;
        else if (slot === 3) crystalPosFactor = 1.2;

        const prodSettings = p.productionSettings || {};
        const metalMineSettingsFactor = (prodSettings.metalMine !== undefined ? prodSettings.metalMine : 100) / 100;
        const crystalMineSettingsFactor = (prodSettings.crystalMine !== undefined ? prodSettings.crystalMine : 100) / 100;
        const deuteriumMineSettingsFactor = (prodSettings.deuteriumMine !== undefined ? prodSettings.deuteriumMine : 100) / 100;
        const fusionReactorSettingsFactor = (prodSettings.fusionReactor !== undefined ? prodSettings.fusionReactor : 100) / 100;
        const crawlersSettingsFactor = (prodSettings.crawlers !== undefined ? prodSettings.crawlers : (playerClass === 1 ? 150 : 100)) / 100;

        const baseMetal = Math.floor(30 * m * Math.pow(1.1, m) * universeSpeed * metalPosFactor * metalMineSettingsFactor);
        const baseCrystal = Math.floor(20 * c * Math.pow(1.1, c) * universeSpeed * crystalPosFactor * crystalMineSettingsFactor);
        const baseDeut = Math.floor(10 * d * Math.pow(1.1, d) * (1.44 - 0.004 * temp) * universeSpeed * deuteriumMineSettingsFactor);

        results.empireBase.metal += baseMetal;
        results.empireBase.crystal += baseCrystal;
        results.empireBase.deuterium += baseDeut;

        const plasmaLevel = getResearchLevel(account, 122);
        const plasmaMetal = plasmaLevel * 0.01;
        const plasmaCrystal = plasmaLevel * (0.66 / 100);
        const plasmaDeut = plasmaLevel * (0.33 / 100);

        let lfbMetal = 0, lfbCrystal = 0, lfbDeut = 0;
        if (p.lifeformBonusOverride) {
            lfbMetal = p.lifeformBonusOverride.metal || 0;
            lfbCrystal = p.lifeformBonusOverride.crystal || 0;
            lfbDeut = p.lifeformBonusOverride.deuterium || 0;
        } else {
            const activePrefix = p.lifeformId ? `1${p.lifeformId}` : null;
            const safeBuildings = safeArray(p.lifeformBuildings);
            safeBuildings.forEach((b: any) => {
                if (!b || !b.id) return;
                if (activePrefix && !b.id.toString().startsWith(activePrefix)) return;
                if (b.id === 12106) lfbMetal += b.level * 0.02;
                if (b.id === 12109) lfbCrystal += b.level * 0.02;
                if (b.id === 12110) lfbDeut += b.level * 0.02;
                if (b.id === 13110) lfbDeut += b.level * 0.02;
                if (b.id === 11106) lfbMetal += b.level * 0.015;
                if (b.id === 11108) { lfbCrystal += b.level * 0.015; lfbDeut += b.level * 0.01; }
            });
        }

        let classMetal = 0, classCrystal = 0, classDeut = 0;
        if (playerClass === 1) {
            const classMineBonus = 0.25 * (1 + collectorClassBoost);
            classMetal = classMineBonus; classCrystal = classMineBonus; classDeut = classMineBonus;
        }

        const geologistBonus = account?.hasGeologist ? 0.1 : 0;
        const staffBonus = (account?.hasCommander && account?.hasAdmiral && account?.hasEngineer && account?.hasGeologist && account?.hasTechnocrat) ? 0.02 : 0;
        const allyTraderBonus = account?.allianceClass === 2 ? 0.05 : 0;

        const bonusPerCrawler = 0.0002 * effectiveCollectorFactor * crawlersSettingsFactor;
        const mineCapacity = Math.floor((m + c + d) * crawlerCapacityMult);
        const capCrawlers = bonusPerCrawler > 0 ? Math.ceil(0.50 / bonusPerCrawler) : mineCapacity;
        const maxUsableCrawlers = Math.min(mineCapacity, capCrawlers);
        const currentCrawlers = p.ships?.[217] ?? (p.ships as any)?.[`217`] ?? p.crawlers ?? 0;
        const activeCrawlers = Math.min(currentCrawlers, maxUsableCrawlers);
        const crawlerBonus = Math.min(0.50, activeCrawlers * bonusPerCrawler);

        const dynamicBoosters = getProductionBoosters(p.activeItems);
        const boosterMetal = dynamicBoosters.metal;
        const boosterCrystal = dynamicBoosters.crystal;
        const boosterDeut = dynamicBoosters.deuterium;

        const multMetal = 1 + plasmaMetal + lfbMetal + globalEuroMetal + classMetal + boosterMetal + geologistBonus + staffBonus + allyTraderBonus + crawlerBonus;
        const multCrystal = 1 + plasmaCrystal + lfbCrystal + globalEuroCrystal + classCrystal + boosterCrystal + geologistBonus + staffBonus + allyTraderBonus + crawlerBonus;
        const multDeut = 1 + plasmaDeut + lfbDeut + globalEuroDeut + classDeut + boosterDeut + geologistBonus + staffBonus + allyTraderBonus + crawlerBonus;

        const fusionLevel = p.fusionReactor || 0;
        const fusionConsumption = Math.floor(10 * universeSpeed * fusionLevel * Math.pow(1.1, fusionLevel) * fusionReactorSettingsFactor);

        const flatMetal = p.baseProduction?.metal ?? Math.floor(30 * universeSpeed * metalPosFactor);
        const flatCrystal = p.baseProduction?.crystal ?? Math.floor(15 * universeSpeed * crystalPosFactor);
        const hasServerProd = p.production && (Number(p.production.metal) > 0 || Number(p.production.crystal) > 0 || Number(p.production.deuterium) > 0);

        results.planets[p.id] = {
            base: { metal: baseMetal, crystal: baseCrystal, deuterium: baseDeut },
            mult: { metal: multMetal, crystal: multCrystal, deuterium: multDeut },
            total: { 
                metal: (baseMetal * multMetal) + flatMetal, 
                crystal: (baseCrystal * multCrystal) + flatCrystal, 
                deuterium: (baseDeut * multDeut) - fusionConsumption
            },
            ...(hasServerProd ? {
                serverTotal: {
                    metal: Number(p.production.metal) || 0,
                    crystal: Number(p.production.crystal) || 0,
                    deuterium: Number(p.production.deuterium) || 0
                }
            } : {})
        };
    });

    return results;
}

export const DEFAULT_LITHIUM_MSU_FALLBACK = 15;
export const DEFAULT_ANOMALY_SAMPLE_SIZE = 50;
export const LITHIUM_VALUATION_STORAGE_KEY = 'nexus_anomaly_lithium_valuation';

export type AnomalySampleSize = 25 | 50 | 100 | 'all';

export interface LithiumAccountAutoCache {
    weighted30dYield: number | null;
    activeDaysCount: number;
    sampleCount?: number;
    spanDays?: number;
    loggedLithiumPerHour?: number;
    hourlyBaseline?: { metal: number; crystal: number; deuterium: number; ships: number };
    rewardMix?: { metal: number; crystal: number; deuterium: number; ships: number };
}

export interface LithiumValuationSettings {
    mode: 'auto' | 'custom';
    customValue: number;
    sampleSize?: AnomalySampleSize;
    lastAuto30dAvg?: number | null;
    lastAutoActiveDays?: number;
    lastLoggedLithiumPerHour?: number;
    lastHourlyBaseline?: { metal: number; crystal: number; deuterium: number; ships: number };
    lastRewardMix?: { metal: number; crystal: number; deuterium: number; ships: number };
    autoByAccount?: Record<string, LithiumAccountAutoCache>;
    updatedAt?: number;
}

export interface AnomalyAverages {
    metal: number;
    crystal: number;
    deuterium: number;
    ships: number; // in MSU/h
    msuPerLithium: number;
    rewardMix: { metal: number; crystal: number; deuterium: number; ships: number };
    /**
     * Calendar-averaged hourly Lithium spend across the last X anomalies (when spanning >= 7 days).
     * Automatically captures Food/Resource -> Lithium conversions and cashback when higher than passive Scanners.
     */
    loggedLithiumPerHour?: number;
}

export function rankAmortizationItems(
    planets: any[],
    account: any,
    filters: { [key in AmortizationType]: boolean },
    rates: any = DEFAULT_RATES,
    limit: number = 25,
    expoAverages?: { resources: Cost, ships: Cost, totals: { resources: Cost, ships: Cost } },
    selectedPlanetIds?: string[],
    targetResource: AmortizationResourceTarget = 'all',
    anomalyAverages?: AnomalyAverages
): AmortizationItem[] {
    // Deep clone only valid planets (moons have no mines or amortization production)
    const cleanPlanets = (planets || []).filter((p: any) => p && p.type !== 'moon');
    const safeAccount = account ? JSON.parse(JSON.stringify(account)) : {};
    if (!Array.isArray(safeAccount.researches)) {
        safeAccount.researches = safeArray(safeAccount.researches);
    }
    const state: EmpireState = {
        planets: JSON.parse(JSON.stringify(cleanPlanets)),
        account: safeAccount
    };
    const resultItems: AmortizationItem[] = [];

    const REDUCTION_IDS = {
        mineralResearchCenter: 12111,
        megalith: 12108,
        researchCentre: 11103,
        runeTechnologium: 12103,
        roboticsResearchCentre: 13103,
        vortexChamber: 14103,
        improvedStellarator: 34
    };

    const getReduction = (type: string, planet: any, state: EmpireState): number => {
        if (!type) return 0;
        if (type === "mineralResearchCenter") {
            const level = (!planet.lifeformId || planet.lifeformId === 2) ? getLifeformBuildingLevel(planet, REDUCTION_IDS.mineralResearchCenter) : 0;
            return Math.min(0.5, level * 0.005);
        }
        if (type === "megalith") {
            const level = (!planet.lifeformId || planet.lifeformId === 2) ? getLifeformBuildingLevel(planet, REDUCTION_IDS.megalith) : 0;
            return Math.min(0.5, level * 0.01);
        }
        if (type === "research_centers") {
            const l1 = (!planet.lifeformId || planet.lifeformId === 1) ? getLifeformBuildingLevel(planet, REDUCTION_IDS.researchCentre) : 0;
            const l2 = (!planet.lifeformId || planet.lifeformId === 2) ? getLifeformBuildingLevel(planet, REDUCTION_IDS.runeTechnologium) : 0;
            const l3 = (!planet.lifeformId || planet.lifeformId === 3) ? getLifeformBuildingLevel(planet, REDUCTION_IDS.roboticsResearchCentre) : 0;
            const l4 = (!planet.lifeformId || planet.lifeformId === 4) ? getLifeformBuildingLevel(planet, REDUCTION_IDS.vortexChamber) : 0;
            return Math.min(0.5, (l1 + l2 + l3 + l4) * 0.0025);
        }
        if (type === "improvedStellarator") {
            let totalBoostedLevel = 0;
            state.planets.forEach((pl: any) => {
                const techLevel = getLifeformTechLevel(pl, REDUCTION_IDS.improvedStellarator);
                if (techLevel > 0) {
                    const techMult = getPlanetTechMultiplier(pl, state.account);
                    totalBoostedLevel += techLevel * techMult;
                }
            });
            // Improved Stellarator reduction is 0.15% per level (boosted)
            const reduction = totalBoostedLevel * 0.0015;
            return Math.min(0.5, reduction); // Cap at 50%
        }
        return 0;
    };

    const getAveragePlanetProfile = (cleanPlanets: any[], empireAccount: any) => {
        const count = Math.max(1, cleanPlanets.length);
        let totalM = 0, totalC = 0, totalD = 0, totalTemp = 0, totalCrawlers = 0;
        let totalLfMetal = 0, totalLfCrystal = 0, totalLfDeut = 0;
        let totalLfCostM = 0, totalLfCostC = 0, totalLfCostD = 0;
        let totalMrcDiscount = 0;

        cleanPlanets.forEach((p: any) => {
            totalM += p.metalMine || 0;
            totalC += p.crystalMine || 0;
            totalD += p.deuteriumMine || 0;
            totalTemp += (p.tempMax !== undefined ? p.tempMax : 20);
            const cr = p.ships?.[217] ?? (p.ships as any)?.[`217`] ?? p.crawlers ?? 0;
            totalCrawlers += cr;

            totalMrcDiscount += getReduction("mineralResearchCenter", p, state);

            let pLfM = 0, pLfC = 0, pLfD = 0;
            if (p.lifeformBonusOverride) {
                pLfM = p.lifeformBonusOverride.metal || 0;
                pLfC = p.lifeformBonusOverride.crystal || 0;
                pLfD = p.lifeformBonusOverride.deuterium || 0;
            } else {
                const activePrefix = p.lifeformId ? `1${p.lifeformId}` : null;
                const safeBuildings = safeArray(p.lifeformBuildings);
                safeBuildings.forEach((b: any) => {
                    if (!b || !b.id) return;
                    if (activePrefix && !b.id.toString().startsWith(activePrefix)) return;
                    if (b.id === 12106) pLfM += b.level * 0.02;
                    if (b.id === 12109) pLfC += b.level * 0.02;
                    if (b.id === 12110) pLfD += b.level * 0.02;
                    if (b.id === 13110) pLfD += b.level * 0.02;
                    if (b.id === 11106) pLfM += b.level * 0.015;
                    if (b.id === 11108) { pLfC += b.level * 0.015; pLfD += b.level * 0.01; }
                });

                const techMult = getPlanetTechMultiplier(p, empireAccount);
                const safeSetup = safeArray(p.lifeformSetup);
                safeSetup.forEach((t: any) => {
                    const level = t.level || 0;
                    const entry = getAmortizationEntry(t);
                    if (entry && entry.effect && (entry.effect as any).target === 'mine' && level > 0) {
                        const val = (entry.effect as any).value * level * techMult;
                        if ((entry.effect as any).type === 'metal') pLfM += val;
                        if ((entry.effect as any).type === 'crystal') pLfC += val;
                        if ((entry.effect as any).type === 'deuterium') pLfD += val;
                    }
                });
            }

            totalLfMetal += pLfM;
            totalLfCrystal += pLfC;
            totalLfDeut += pLfD;

            // LF build-up cost on planet p
            const safeBuildings = safeArray(p.lifeformBuildings);
            safeBuildings.forEach((b: any) => {
                const entry = AMORTIZATION_TABLE.find(e => e.id === b.id);
                if (entry && entry.baseCost && entry.multiplier && b.level > 0) {
                    for (let k = 1; k <= b.level; k++) {
                        const factor = k * Math.pow(entry.multiplier, k - 1);
                        totalLfCostM += Math.floor(entry.baseCost.metal * factor);
                        totalLfCostC += Math.floor(entry.baseCost.crystal * factor);
                        totalLfCostD += Math.floor(entry.baseCost.deuterium * factor);
                    }
                }
            });

            const safeSetup = safeArray(p.lifeformSetup);
            safeSetup.forEach((t: any) => {
                const entry = getAmortizationEntry(t);
                if (entry && entry.baseCost && entry.multiplier && t.level > 0) {
                    for (let k = 1; k <= t.level; k++) {
                        const factor = k * Math.pow(entry.multiplier, k - 1);
                        totalLfCostM += Math.floor(entry.baseCost.metal * factor);
                        totalLfCostC += Math.floor(entry.baseCost.crystal * factor);
                        totalLfCostD += Math.floor(entry.baseCost.deuterium * factor);
                    }
                }
            });
        });

        const avgM = Math.max(1, Math.round(totalM / count));
        const avgC = Math.max(1, Math.round(totalC / count));
        const avgD = Math.max(0, Math.round(totalD / count));
        const avgTemp = Math.round(totalTemp / count);
        const avgCrawlers = Math.round(totalCrawlers / count);
        const avgMrcDiscount = totalMrcDiscount / count;

        const rawMinesCost = getCumulativeMineCost(avgM, avgC, avgD);
        const minesCost = {
            metal: Math.floor(rawMinesCost.metal * (1 - avgMrcDiscount)),
            crystal: Math.floor(rawMinesCost.crystal * (1 - avgMrcDiscount)),
            deuterium: rawMinesCost.deuterium
        };

        const avgLfCost = {
            metal: Math.round(totalLfCostM / count),
            crystal: Math.round(totalLfCostC / count),
            deuterium: Math.round(totalLfCostD / count)
        };

        const avgLfBonuses = {
            metal: totalLfMetal / count,
            crystal: totalLfCrystal / count,
            deuterium: totalLfDeut / count
        };

        // Average Orion anomaly building levels & cumulative build-up cost (for Astrophysics New Colony)
        let totalIas = 0;
        const totalCC: Record<number, number> = { 4001: 0, 4003: 0, 4004: 0, 4006: 0 };
        cleanPlanets.forEach((p: any) => {
            totalIas += getAnomalyBuildingLevel(p, 45);
            totalCC[4001] += getAnomalyBuildingLevel(p, 4001);
            totalCC[4003] += getAnomalyBuildingLevel(p, 4003);
            totalCC[4004] += getAnomalyBuildingLevel(p, 4004);
            totalCC[4006] += getAnomalyBuildingLevel(p, 4006);
        });
        const avgIas = Math.round(totalIas / count);
        const avgCC: Record<number, number> = {
            4001: Math.round(totalCC[4001] / count),
            4003: Math.round(totalCC[4003] / count),
            4004: Math.round(totalCC[4004] / count),
            4006: Math.round(totalCC[4006] / count)
        };
        const avgOrionCost: Cost = { metal: 0, crystal: 0, deuterium: 0 };
        const addOrionBuildUpCost = (bId: number, targetLvl: number) => {
            if (targetLvl <= 0) return;
            const entry = AMORTIZATION_TABLE.find(e => e.id === bId);
            if (!entry || !entry.costFormula) return;
            for (let k = 1; k <= targetLvl; k++) {
                const c = entry.costFormula(k);
                avgOrionCost.metal += c.metal;
                avgOrionCost.crystal += c.crystal;
                avgOrionCost.deuterium += c.deuterium;
            }
        };
        addOrionBuildUpCost(45, avgIas);
        addOrionBuildUpCost(4001, avgCC[4001]);
        addOrionBuildUpCost(4003, avgCC[4003]);
        addOrionBuildUpCost(4004, avgCC[4004]);
        addOrionBuildUpCost(4006, avgCC[4006]);

        return {
            avgM,
            avgC,
            avgD,
            avgTemp,
            avgCrawlers,
            avgMrcDiscount,
            minesCost,
            rawMinesCost,
            avgLfCost,
            avgLfBonuses,
            avgIas,
            avgCC,
            avgOrionCost
        };
    };

    // Pre-calculate initial expedition bonuses to normalize historical baseline (expoAverages)
    const initialResBonus = calculateTotalExpeditionBonus(state, 'expo_res');
    const initialSiBonus = calculateTotalExpeditionBonus(state, 'expo_si');

    // Unified steady-state Orion model: back-solve unboosted base MSU/Lithium per channel
    const sumEmpireCCLevels = (planetsList: any[]) => {
        const totals = { 4003: 0, 4004: 0, 4006: 0, 4001: 0 };
        planetsList.forEach(p => {
            totals[4003] += getAnomalyBuildingLevel(p, 4003);
            totals[4004] += getAnomalyBuildingLevel(p, 4004);
            totals[4006] += getAnomalyBuildingLevel(p, 4006);
            totals[4001] += getAnomalyBuildingLevel(p, 4001);
        });
        return totals;
    };

    const sumEmpireLithiumPerHour = (planetsList: any[], ecoSpeed: number) =>
        planetsList.reduce((sum, p) => sum + calculateLithiumProduction(getAnomalyBuildingLevel(p, 45), ecoSpeed), 0);

    const initialCCTotals = sumEmpireCCLevels(state.planets);
    const initialMsuPerLithium = (anomalyAverages && anomalyAverages.msuPerLithium > 0)
        ? anomalyAverages.msuPerLithium
        : DEFAULT_LITHIUM_MSU_FALLBACK;

    const rawMix = anomalyAverages?.rewardMix;
    const rmM = Math.max(0, rawMix?.metal || 0);
    const rmC = Math.max(0, rawMix?.crystal || 0);
    const rmD = Math.max(0, rawMix?.deuterium || 0);
    const rmS = Math.max(0, rawMix?.ships || 0);
    const rmSum = rmM + rmC + rmD + rmS;
    const orionShares = rmSum > 0
        ? { metal: rmM / rmSum, crystal: rmC / rmSum, deuterium: rmD / rmSum, ships: rmS / rmSum }
        : { metal: 0.45, crystal: 0.25, deuterium: 0.15, ships: 0.15 };

    // True unboosted base MSU/Lithium per channel (normalizing out current empire CC multipliers)
    const baseOrionYieldPerLithium = {
        metal: (initialMsuPerLithium * orionShares.metal) / (1 + 0.002 * initialCCTotals[4003]),
        crystal: (initialMsuPerLithium * orionShares.crystal) / (1 + 0.002 * initialCCTotals[4004]),
        deuterium: (initialMsuPerLithium * orionShares.deuterium) / (1 + 0.002 * initialCCTotals[4006]),
        ships: (initialMsuPerLithium * orionShares.ships) / (1 + 0.002 * initialCCTotals[4001])
    };

    const computeOrionYieldAtCC = (ccTotals: { 4003: number; 4004: number; 4006: number; 4001: number }) => {
        const metal = baseOrionYieldPerLithium.metal * (1 + 0.002 * ccTotals[4003]);
        const crystal = baseOrionYieldPerLithium.crystal * (1 + 0.002 * ccTotals[4004]);
        const deuterium = baseOrionYieldPerLithium.deuterium * (1 + 0.002 * ccTotals[4006]);
        const ships = baseOrionYieldPerLithium.ships * (1 + 0.002 * ccTotals[4001]);
        return { metal, crystal, deuterium, ships, total: metal + crystal + deuterium + ships };
    };

    const msuChannelsToProdDelta = (mMsu: number, cMsu: number, dMsu: number, sMsu: number): Cost => {
        const rM = rates?.metal || DEFAULT_RATES.metal;
        const rC = rates?.crystal || DEFAULT_RATES.crystal;
        const rD = rates?.deuterium || DEFAULT_RATES.deuterium;
        const cMult = rM / rC;
        const dMult = rM / rD;
        return {
            metal: mMsu + sMsu * 0.5,
            crystal: (cMsu + sMsu * 0.33) / cMult,
            deuterium: (dMsu + sMsu * 0.17) / dMult
        };
    };

    const planetsHaveOrionEvidence = state.planets.some((p: any) =>
        p?.iaScanner !== undefined ||
        (Array.isArray(p?.controlCenterBuildings) && p.controlCenterBuildings.length > 0) ||
        getAnomalyBuildingLevel(p, 45) > 0 ||
        getAnomalyBuildingLevel(p, 4001) > 0 ||
        getAnomalyBuildingLevel(p, 4003) > 0 ||
        getAnomalyBuildingLevel(p, 4004) > 0 ||
        getAnomalyBuildingLevel(p, 4006) > 0
    );
    const orionEnabledOnUniverse = planetsHaveOrionEvidence || state.account?.hasAnomalies !== false;

    const initialEmpireLithiumPerHour = sumEmpireLithiumPerHour(state.planets, state.account?.universeSpeed || 1);
    const loggedLiPerHour = (anomalyAverages?.loggedLithiumPerHour && anomalyAverages.loggedLithiumPerHour > 0)
        ? anomalyAverages.loggedLithiumPerHour
        : 0;
    const baseEffectiveLithiumPerHour = Math.max(initialEmpireLithiumPerHour, loggedLiPerHour);

    for (let i = 0; i < limit; i++) {
        const prodData = calculateEmpireProduction(state);
        const collectorClassBoost = state.account?.playerClass === 1 ? getCollectorClassBoost(state) : 0;
        const candidates: AmortizationItem[] = [];

        // Pre-calculate current expedition bonuses & Orion steady-state metrics for simulated state
        const currentResBonus = calculateTotalExpeditionBonus(state, 'expo_res');
        const currentSiBonus = calculateTotalExpeditionBonus(state, 'expo_si');
        const currentCCTotals = sumEmpireCCLevels(state.planets);
        const currentOrionYield = computeOrionYieldAtCC(currentCCTotals);
        const currentScannerLithiumPerHour = sumEmpireLithiumPerHour(state.planets, state.account?.universeSpeed || 1);
        const currentEmpireLithiumPerHour = baseEffectiveLithiumPerHour + Math.max(0, currentScannerLithiumPerHour - initialEmpireLithiumPerHour);

        state.planets.forEach(p => {
            const isSelected = !selectedPlanetIds || selectedPlanetIds.includes(p.id);
            if (DEBUG_AMORTIZATION && i === 0) console.groupCollapsed(`[Amortization Debug] Evaluating Planet: ${p.coords} (${p.name}) [Selected: ${isSelected}]`);
            AMORTIZATION_TABLE.forEach(entry => {
                if (!filters[entry.type]) return;
                if (entry.type === AmortizationType.Astrophysics) return; // Astrophysics is evaluated globally at empire level

                // Only evaluate candidates for selected planets. 
                // Plasma is an exception as it is empire-wide.
                if (!isSelected && entry.type !== AmortizationType.PlasmaTechnology) return;

                const isBuilding = entry.type === AmortizationType.LifeformProductionBuildings || entry.type === AmortizationType.LifeformResearchBuildings;
                if (entry.lifeformId && entry.lifeformId !== p.lifeformId && isBuilding) return;

                let currentLevel = 0;
                if (entry.type === AmortizationType.Mines) {
                    if (entry.name === "Metal Mine") currentLevel = p.metalMine || 0;
                    if (entry.name === "Crystal Mine") currentLevel = p.crystalMine || 0;
                    if (entry.name === "Deuterium Mine") currentLevel = p.deuteriumMine || 0;
                } else if (entry.type === AmortizationType.PlasmaTechnology) {
                    currentLevel = getResearchLevel(state.account, 122);
                } else if (entry.id && (entry.type === AmortizationType.LifeformProductionBuildings || entry.type === AmortizationType.LifeformResearchBuildings)) {
                    currentLevel = getLifeformBuildingLevel(p, entry.id);
                } else if (entry.id && (entry.type === AmortizationType.LifeformProductionResearches || entry.type === AmortizationType.LifeformExpeditionResearches)) {
                    currentLevel = getLifeformTechLevel(p, entry.id);
                    if (currentLevel === 0) return;
                } else if (entry.type === AmortizationType.AnomalyBuildings) {
                    if (!orionEnabledOnUniverse) return;
                    if (entry.id) {
                        currentLevel = getAnomalyBuildingLevel(p, entry.id);
                    }
                }

                const nextLevel = currentLevel + 1;
                const reduction = getReduction(entry.reduction || "", p, state);
                const discountFactor = Math.max(0.01, 1 - reduction);

                let cost: Cost;
                if (entry.costFormula) {
                    cost = entry.costFormula(nextLevel);
                } else {
                    const factor = nextLevel * Math.pow(entry.multiplier!, nextLevel - 1);
                    cost = {
                        metal: Math.floor(entry.baseCost!.metal * factor),
                        crystal: Math.floor(entry.baseCost!.crystal * factor),
                        deuterium: Math.floor(entry.baseCost!.deuterium * factor)
                    };
                }
                cost.metal = Math.floor(cost.metal * discountFactor);
                cost.crystal = Math.floor(cost.crystal * discountFactor);
                cost.deuterium = Math.floor(cost.deuterium * discountFactor);

                let prodIncrease = 0;
                let prodDelta: Cost = { metal: 0, crystal: 0, deuterium: 0 };
                const effect = entry.effect as any;
                const universeSpeed = state.account?.universeSpeed || 1;

                if (entry.type === AmortizationType.Mines) {
                    const temp = p.tempMax || 20;
                    let slot = 0;
                    try { slot = parseInt(p.coords.split(':')[2]); } catch (e) { }
                    let metalPosFactor = 1;
                    if (slot === 6 || slot === 10) metalPosFactor = 1.17;
                    else if (slot === 7 || slot === 9) metalPosFactor = 1.23;
                    else if (slot === 8) metalPosFactor = 1.35;

                    let crystalPosFactor = 1;
                    if (slot === 1) crystalPosFactor = 1.4;
                    else if (slot === 2) crystalPosFactor = 1.3;
                    else if (slot === 3) crystalPosFactor = 1.2;

                    const prodSettings = p.productionSettings || {};
                    const metalMineSettingsFactor = (prodSettings.metalMine !== undefined ? prodSettings.metalMine : 100) / 100;
                    const crystalMineSettingsFactor = (prodSettings.crystalMine !== undefined ? prodSettings.crystalMine : 100) / 100;
                    const deuteriumMineSettingsFactor = (prodSettings.deuteriumMine !== undefined ? prodSettings.deuteriumMine : 100) / 100;

                    const mNext = (entry.name === "Metal Mine" ? nextLevel : (p.metalMine || 0));
                    const cNext = (entry.name === "Crystal Mine" ? nextLevel : (p.crystalMine || 0));
                    const dNext = (entry.name === "Deuterium Mine" ? nextLevel : (p.deuteriumMine || 0));

                    const bM_next = 30 * mNext * Math.pow(1.1, mNext) * universeSpeed * metalPosFactor * metalMineSettingsFactor;
                    const bC_next = 20 * cNext * Math.pow(1.1, cNext) * universeSpeed * crystalPosFactor * crystalMineSettingsFactor;
                    const bD_next = 10 * dNext * Math.pow(1.1, dNext) * (1.44 - 0.004 * temp) * universeSpeed * deuteriumMineSettingsFactor;

                    const pData = prodData.planets[p.id];
                    prodDelta = {
                        metal: (bM_next - pData.base.metal) * pData.mult.metal,
                        crystal: (bC_next - pData.base.crystal) * pData.mult.crystal,
                        deuterium: (bD_next - pData.base.deuterium) * pData.mult.deuterium
                    };
                    prodIncrease = calculateMSU(prodDelta, rates);
                } else if (effect) {
                    if (effect.type === 'plasma') {
                        prodDelta = {
                            metal: prodData.empireBase.metal * 0.01,
                            crystal: prodData.empireBase.crystal * 0.0066,
                            deuterium: prodData.empireBase.deuterium * 0.0033
                        };
                        prodIncrease = calculateMSU(prodDelta, rates);
                    } else if (effect.type === 'lithium') {
                        const curLithium = calculateLithiumProduction(currentLevel, universeSpeed);
                        const nextLithium = calculateLithiumProduction(nextLevel, universeSpeed);
                        const deltaLithium = Math.max(0, nextLithium - curLithium);
                        const deltaMsu = deltaLithium * currentOrionYield.total;

                        prodDelta = msuChannelsToProdDelta(
                            deltaLithium * currentOrionYield.metal,
                            deltaLithium * currentOrionYield.crystal,
                            deltaLithium * currentOrionYield.deuterium,
                            deltaLithium * currentOrionYield.ships
                        );
                        prodIncrease = deltaMsu;
                    } else if (effect.type === 'anomaly_metal') {
                        const dMsu = currentEmpireLithiumPerHour * baseOrionYieldPerLithium.metal * (effect.value || 0.002);
                        prodDelta = { metal: dMsu, crystal: 0, deuterium: 0 };
                        prodIncrease = dMsu;
                    } else if (effect.type === 'anomaly_crystal') {
                        const dMsu = currentEmpireLithiumPerHour * baseOrionYieldPerLithium.crystal * (effect.value || 0.002);
                        const cMult = (rates?.metal || DEFAULT_RATES.metal) / (rates?.crystal || DEFAULT_RATES.crystal);
                        prodDelta = { metal: 0, crystal: dMsu / cMult, deuterium: 0 };
                        prodIncrease = dMsu;
                    } else if (effect.type === 'anomaly_deuterium') {
                        const dMsu = currentEmpireLithiumPerHour * baseOrionYieldPerLithium.deuterium * (effect.value || 0.002);
                        const dMult = (rates?.metal || DEFAULT_RATES.metal) / (rates?.deuterium || DEFAULT_RATES.deuterium);
                        prodDelta = { metal: 0, crystal: 0, deuterium: dMsu / dMult };
                        prodIncrease = dMsu;
                    } else if (effect.type === 'anomaly_ships') {
                        const dShipMsu = currentEmpireLithiumPerHour * baseOrionYieldPerLithium.ships * (effect.value || 0.002);
                        prodDelta = msuChannelsToProdDelta(0, 0, 0, dShipMsu);
                        prodIncrease = dShipMsu;
                    } else if (effect.type === 'tech_bonus') {
                        // ROI for Tech Boosters (Metropolis, Transformer, Chip Mass Production): 
                        // Increase in production for all OTHER techs on this planet.
                        const factor = effect.value; // The incremental tech bonus from 1 level
                        let deltaM = 0, deltaC = 0, deltaD = 0;

                        p.lifeformSetup?.forEach((t: any) => {
                            const level = t.level || 0;
                            const tEntry = getAmortizationEntry(t);
                            if (tEntry && tEntry.effect) {
                                const tEffect = tEntry.effect as any;
                                const tVal = tEffect.value * level * factor;
                                if (tEffect.target === 'global') {
                                    if (tEffect.type === 'metal' || tEffect.type === 'all') deltaM += prodData.empireBase.metal * tVal;
                                    if (tEffect.type === 'crystal' || tEffect.type === 'all') deltaC += prodData.empireBase.crystal * tVal;
                                    if (tEffect.type === 'deuterium' || tEffect.type === 'all') deltaD += prodData.empireBase.deuterium * tVal;
                                } else if (tEffect.target === 'mine') {
                                    if (tEffect.type === 'metal') deltaM += prodData.planets[p.id].base.metal * tVal;
                                    if (tEffect.type === 'crystal') deltaC += prodData.planets[p.id].base.crystal * tVal;
                                    if (tEffect.type === 'deuterium') deltaD += prodData.planets[p.id].base.deuterium * tVal;
                                } else if (tEffect.type === 'expo_res' || tEffect.type === 'kaelesh_discovery_adv') {
                                    const baseline = (expoAverages?.resources?.metal || expoAverages?.resources?.crystal)
                                        ? expoAverages.resources
                                        : { metal: 33333, crystal: 16666, deuterium: 8333 };

                                    const trueM = baseline.metal / (1 + initialResBonus);
                                    const trueC = baseline.crystal / (1 + initialResBonus);
                                    const trueD = baseline.deuterium / (1 + initialResBonus);

                                    deltaM += trueM * tVal;
                                    deltaC += trueC * tVal;
                                    deltaD += trueD * tVal;

                                    if (tEffect.type === 'kaelesh_discovery_adv') {
                                        // Discovery Adv mult boost also affects Slots and Enemies indirectly.
                                        const computerLevel = getResearchLevel(state.account, 108) || 10;
                                        const slts = computerLevel + 3;

                                        // Bonus from Slot gain (0.004 per level) and Enemies (0.00045 per level)
                                        // Each building upgrade boosts the tech mult, which acts as a factor on these bases.
                                        const indirectBasePerLevel = (0.004 / slts) + 0.00045;
                                        const indirectGainFactor = indirectBasePerLevel * level * factor;

                                        const baselineSi = (expoAverages?.ships?.metal || expoAverages?.ships?.crystal) ? expoAverages.ships : { metal: 4166, crystal: 2083, deuterium: 416 };
                                        const totalM = trueM * (1 + currentResBonus) + (baselineSi.metal / (1 + initialSiBonus)) * (1 + currentSiBonus);
                                        const totalC = trueC * (1 + currentResBonus) + (baselineSi.crystal / (1 + initialSiBonus)) * (1 + currentSiBonus);
                                        const totalD = trueD * (1 + currentResBonus) + (baselineSi.deuterium / (1 + initialSiBonus)) * (1 + currentSiBonus);

                                        deltaM += totalM * indirectGainFactor;
                                        deltaC += totalC * indirectGainFactor;
                                        deltaD += totalD * indirectGainFactor;
                                    }
                                } else if (tEffect.type === 'expo_si') {
                                    const baseline = (expoAverages?.ships?.metal || expoAverages?.ships?.crystal)
                                        ? expoAverages.ships
                                        : { metal: 4166, crystal: 2083, deuterium: 416 };

                                    const trueM = baseline.metal / (1 + initialSiBonus);
                                    const trueC = baseline.crystal / (1 + initialSiBonus);
                                    const trueD = baseline.deuterium / (1 + initialSiBonus);

                                    deltaM += trueM * tVal;
                                    deltaC += trueC * tVal;
                                    deltaD += trueD * tVal;
                                }
                            }
                        });
                        prodDelta = { metal: deltaM, crystal: deltaC, deuterium: deltaD };
                        prodIncrease = calculateMSU(prodDelta, rates);
                    } else if (effect.type === 'expo_res' || effect.type === 'expo_si' || effect.type === 'kaelesh_discovery_adv') {
                        const isKaeleshAdv = effect.type === 'kaelesh_discovery_adv';
                        const techMult = getPlanetTechMultiplier(p, state.account);
                        const effectiveValue = effect.value * techMult;

                        const baselineRes = (expoAverages?.resources?.metal || expoAverages?.resources?.crystal) ? expoAverages.resources : { metal: 33333, crystal: 16666, deuterium: 8333 };
                        const baselineSi = (expoAverages?.ships?.metal || expoAverages?.ships?.crystal) ? expoAverages.ships : { metal: 4166, crystal: 2083, deuterium: 416 };

                        const trueM_res = baselineRes.metal / (1 + initialResBonus);
                        const trueC_res = baselineRes.crystal / (1 + initialResBonus);
                        const trueD_res = baselineRes.deuterium / (1 + initialResBonus);

                        const trueM_si = baselineSi.metal / (1 + initialSiBonus);
                        const trueC_si = baselineSi.crystal / (1 + initialSiBonus);
                        const trueD_si = baselineSi.deuterium / (1 + initialSiBonus);

                        if (isKaeleshAdv) {
                            const computerLevel = getResearchLevel(state.account, 108) || 10;
                            const estimatedSlots = computerLevel + 3; // Base 1 + Computer + 2 Discovery bonus

                            // 1. Direct Resource Bonus part (0.2% per level)
                            const directM = trueM_res * effectiveValue;
                            const directC = trueC_res * effectiveValue;
                            const directD = trueD_res * effectiveValue;

                            // 2. Extra Value from Slots and Fewer Enemies
                            const totalMSUYield = calculateMSU({
                                metal: trueM_res * (1 + currentResBonus) + trueM_si * (1 + currentSiBonus),
                                crystal: trueC_res * (1 + currentResBonus) + trueC_si * (1 + currentSiBonus),
                                deuterium: trueD_res * (1 + currentResBonus) + trueD_si * (1 + currentSiBonus)
                            }, rates);

                            // Slot gain: 0.2% of base 2 = 0.004 slots per level
                            const slotMSU = (0.004 * techMult / estimatedSlots) * totalMSUYield;

                            // Fewer Enemies: KDE reduces the post-Discoverer enemy pool by 0.2% per level (relative to the 50% discount).
                            // A 0.2% gain on a ~10-15% hostile pool shifts approx 0.03% absolute missions into the "success" category.
                            // Distributed into the loot pools, this results in a logical ~0.045% gain to total empire yield.
                            const enemyMSU = (0.00045 * techMult) * totalMSUYield;

                            const extraMSU = slotMSU + enemyMSU;

                            // 3. Redistribute extra value back into resources based on yield weight
                            const weightM = (trueM_res * (1 + currentResBonus) + trueM_si * (1 + currentSiBonus)) * rates.metal / (totalMSUYield || 1);
                            const weightC = (trueC_res * (1 + currentResBonus) + trueC_si * (1 + currentSiBonus)) * rates.crystal / (totalMSUYield || 1);
                            const weightD = (trueD_res * (1 + currentResBonus) + trueD_si * (1 + currentSiBonus)) * rates.deuterium / (totalMSUYield || 1);

                            prodDelta = {
                                metal: directM + (extraMSU * weightM / (rates.metal || 1)),
                                crystal: directC + (extraMSU * weightC / (rates.crystal || 1)),
                                deuterium: directD + (extraMSU * weightD / (rates.deuterium || 1))
                            };
                            prodIncrease = calculateMSU(prodDelta, rates);
                        }
                        else {
                            const isRes = effect.type === 'expo_res';
                            const currentGlobalBonus = isRes ? currentResBonus : currentSiBonus;
                            const trueM = isRes ? trueM_res : trueM_si;
                            const trueC = isRes ? trueC_res : trueC_si;
                            const trueD = isRes ? trueD_res : trueD_si;

                            prodDelta = {
                                metal: trueM * effectiveValue,
                                crystal: trueC * effectiveValue,
                                deuterium: trueD * effectiveValue
                            };
                            prodIncrease = calculateMSU(prodDelta, rates);
                        }
                    } else if (effect.type === 'rocktal_collector_adv') {
                        if (state.account?.playerClass === 1) {
                            const techMult = getPlanetTechMultiplier(p, state.account);
                            const boostInc = 0.002 * techMult; // +0.2% * techMult Collector boost increment

                            // 1. Direct Mine Class Bonus Gain across all planets (+25% class bonus boosted)
                            const classDeltaPercent = 0.25 * boostInc;
                            const directM = prodData.empireBase.metal * classDeltaPercent;
                            const directC = prodData.empireBase.crystal * classDeltaPercent;
                            const directD = prodData.empireBase.deuterium * classDeltaPercent;

                            // 2. Crawler efficiency gain across all planets
                            let crawlerDeltaM = 0;
                            let crawlerDeltaC = 0;
                            let crawlerDeltaD = 0;

                            const oldCollectorFactor = 1.5 + collectorClassBoost;
                            const newCollectorFactor = oldCollectorFactor + boostInc;
                            const crawlerCapacityMult = state.account?.hasGeologist ? 8.8 : 8.0;

                            state.planets.forEach((pl: any) => {
                                const pData = prodData.planets[pl.id];
                                if (!pData) return;
                                const mLevel = pl.metalMine || 0;
                                const cLevel = pl.crystalMine || 0;
                                const dLevel = pl.deuteriumMine || 0;
                                const prodStg = pl.productionSettings || {};
                                const crSettingsFactor = (prodStg.crawlers !== undefined ? prodStg.crawlers : 150) / 100;
                                const currentCr = pl.ships?.[217] ?? (pl.ships as any)?.[`217`] ?? pl.crawlers ?? 0;

                                const oldBonusPerCr = 0.0002 * oldCollectorFactor * crSettingsFactor;
                                const newBonusPerCr = 0.0002 * newCollectorFactor * crSettingsFactor;

                                const mineCap = Math.floor((mLevel + cLevel + dLevel) * crawlerCapacityMult);
                                const oldCapCr = oldBonusPerCr > 0 ? Math.ceil(0.50 / oldBonusPerCr) : mineCap;
                                const newCapCr = newBonusPerCr > 0 ? Math.ceil(0.50 / newBonusPerCr) : mineCap;

                                const oldActiveCr = Math.min(currentCr, Math.min(mineCap, oldCapCr));
                                const newActiveCr = Math.min(currentCr, Math.min(mineCap, newCapCr));

                                const oldCrBonus = Math.min(0.50, oldActiveCr * oldBonusPerCr);
                                const newCrBonus = Math.min(0.50, newActiveCr * newBonusPerCr);
                                const deltaCrBonus = Math.max(0, newCrBonus - oldCrBonus);

                                if (deltaCrBonus > 0) {
                                    crawlerDeltaM += pData.base.metal * deltaCrBonus;
                                    crawlerDeltaC += pData.base.crystal * deltaCrBonus;
                                    crawlerDeltaD += pData.base.deuterium * deltaCrBonus;
                                }
                            });

                            prodDelta = {
                                metal: directM + crawlerDeltaM,
                                crystal: directC + crawlerDeltaC,
                                deuterium: directD + crawlerDeltaD
                            };
                            prodIncrease = calculateMSU(prodDelta, rates);
                        } else {
                            prodDelta = { metal: 0, crystal: 0, deuterium: 0 };
                            prodIncrease = 0;
                        }
                    } else if (effect.type === 'mine_cost_reduction') {
                        const temp = p.tempMax || 20;
                        let slot = 0;
                        try { slot = parseInt(p.coords.split(':')[2]); } catch (e) { }
                        let metalPosFactor = 1;
                        if (slot === 6 || slot === 10) metalPosFactor = 1.17;
                        else if (slot === 7 || slot === 9) metalPosFactor = 1.23;
                        else if (slot === 8) metalPosFactor = 1.35;

                        let crystalPosFactor = 1;
                        if (slot === 1) crystalPosFactor = 1.4;
                        else if (slot === 2) crystalPosFactor = 1.3;
                        else if (slot === 3) crystalPosFactor = 1.2;

                        const prodSettings = p.productionSettings || {};
                        const metalMineSettingsFactor = (prodSettings.metalMine !== undefined ? prodSettings.metalMine : 100) / 100;
                        const crystalMineSettingsFactor = (prodSettings.crystalMine !== undefined ? prodSettings.crystalMine : 100) / 100;
                        const deuteriumMineSettingsFactor = (prodSettings.deuteriumMine !== undefined ? prodSettings.deuteriumMine : 100) / 100;

                        const mCurr = p.metalMine || 0;
                        const cCurr = p.crystalMine || 0;
                        const dCurr = p.deuteriumMine || 0;

                        const mNext = mCurr + 1;
                        const cNext = cCurr + 1;
                        const dNext = dCurr + 1;

                        const bM_next = 30 * mNext * Math.pow(1.1, mNext) * universeSpeed * metalPosFactor * metalMineSettingsFactor;
                        const bC_next = 20 * cNext * Math.pow(1.1, cNext) * universeSpeed * crystalPosFactor * crystalMineSettingsFactor;
                        const bD_next = 10 * dNext * Math.pow(1.1, dNext) * (1.44 - 0.004 * temp) * universeSpeed * deuteriumMineSettingsFactor;

                        const pData = prodData.planets[p.id];
                        const dM = (bM_next - pData.base.metal) * pData.mult.metal;
                        const dC = (bC_next - pData.base.crystal) * pData.mult.crystal;
                        const dD = (bD_next - pData.base.deuterium) * pData.mult.deuterium;

                        const factor = effect.value;
                        prodDelta = {
                            metal: dM * factor,
                            crystal: dC * factor,
                            deuterium: dD * factor
                        };
                        prodIncrease = calculateMSU(prodDelta, rates);
                    } else {
                        const target = effect.target;
                        const techMult = (entry.type === AmortizationType.LifeformProductionResearches || entry.type === AmortizationType.LifeformExpeditionResearches)
                            ? getPlanetTechMultiplier(p, state.account)
                            : 1;

                        if (effect.type === 'multiple') {
                            const mInc = (target === 'global' ? prodData.empireBase.metal : prodData.planets[p.id].base.metal) * (effect.values.metal * techMult);
                            const cInc = (target === 'global' ? prodData.empireBase.crystal : prodData.planets[p.id].base.crystal) * (effect.values.crystal * techMult);
                            const dInc = (target === 'global' ? prodData.empireBase.deuterium : prodData.planets[p.id].base.deuterium) * (effect.values.deuterium * techMult);
                            prodDelta = { metal: mInc, crystal: cInc, deuterium: dInc };
                        } else {
                            const effectiveValue = effect.value * techMult;
                            const mInc = (target === 'global' ? prodData.empireBase.metal : prodData.planets[p.id].base.metal) * (effect.type === 'metal' || effect.type === 'all' ? effectiveValue : 0);
                            const cInc = (target === 'global' ? prodData.empireBase.crystal : prodData.planets[p.id].base.crystal) * (effect.type === 'crystal' || effect.type === 'all' || effect.type === 'crystal_deuterium' ? effectiveValue : 0);
                            const dInc = (target === 'global' ? prodData.empireBase.deuterium : prodData.planets[p.id].base.deuterium) * (effect.type === 'deuterium' || effect.type === 'all' || effect.type === 'crystal_deuterium' ? effectiveValue : 0);
                            prodDelta = { metal: mInc, crystal: cInc, deuterium: dInc };
                        }
                        prodIncrease = calculateMSU(prodDelta, rates);
                    }
                }

                let effectiveIncrease = 0;
                let targetCost = 0;
                if (targetResource === 'all') {
                    effectiveIncrease = (entry.type === AmortizationType.AnomalyBuildings && (entry.id === 45 || entry.id === 4001))
                        ? prodIncrease
                        : calculateMSU(prodDelta, rates);
                    targetCost = calculateMSU(cost, rates);
                } else if (targetResource === 'metal') {
                    effectiveIncrease = prodDelta.metal;
                    targetCost = calculateDenominatedCost(cost, 'metal', rates);
                } else if (targetResource === 'crystal') {
                    effectiveIncrease = prodDelta.crystal;
                    targetCost = calculateDenominatedCost(cost, 'crystal', rates);
                } else if (targetResource === 'deuterium') {
                    effectiveIncrease = prodDelta.deuterium;
                    targetCost = calculateDenominatedCost(cost, 'deuterium', rates);
                }

                if (effectiveIncrease > 0.0001) {
                    const msuCost = calculateMSU(cost, rates);
                    const roiHours = targetCost / effectiveIncrease;

                    if (i === 0) {
                        let breakdownStr = "";
                        if (entry.type === AmortizationType.Mines) {
                            const resKey = entry.name === "Metal Mine" ? "metal" : entry.name === "Crystal Mine" ? "crystal" : "deuterium";
                            const m = prodData.planets[p.id].mult[resKey as keyof typeof prodData.planets[typeof p.id]['mult']];
                            const plasmaLevel = getResearchLevel(state.account, 122);
                            const plasmaB = resKey === 'metal' ? plasmaLevel * 0.01 : resKey === 'crystal' ? plasmaLevel * 0.0066 : plasmaLevel * 0.0033;

                            let lfbB = 0;
                            const activePrefix = p.lifeformId ? `1${p.lifeformId}` : null;
                            const safeBuildings = safeArray(p.lifeformBuildings);
                            safeBuildings.forEach((b: any) => {
                                if (!b || !b.id) return;
                                if (activePrefix && !b.id.toString().startsWith(activePrefix)) return;
                                if (resKey === 'metal') {
                                    if (b.id === 12106) lfbB += b.level * 0.02;
                                    if (b.id === 11106) lfbB += b.level * 0.015;
                                } else if (resKey === 'crystal') {
                                    if (b.id === 12109) lfbB += b.level * 0.02;
                                    if (b.id === 11108) lfbB += b.level * 0.015;
                                } else if (resKey === 'deuterium') {
                                    if (b.id === 12110) lfbB += b.level * 0.02;
                                    if (b.id === 13110) lfbB += b.level * 0.02;
                                    if (b.id === 11108) lfbB += b.level * 0.01;
                                }
                            });

                            const techB = prodData.globalBonuses[resKey as keyof typeof prodData.globalBonuses];
                            const classB = (state.account?.playerClass === 1) ? 0.25 * (1 + collectorClassBoost) : 0;

                            const mVal = p.metalMine || 0;
                            const cVal = p.crystalMine || 0;
                            const dVal = p.deuteriumMine || 0;
                            const isColl = state.account?.playerClass === 1;
                            const effCollFactor = isColl ? (1.5 + collectorClassBoost) : 1.0;
                            const pStg = p.productionSettings || {};
                            const crSettings = (pStg.crawlers !== undefined ? pStg.crawlers : (isColl ? 150 : 100)) / 100;
                            const bonusPerCr = 0.0002 * effCollFactor * crSettings;
                            const crCapMult = (isColl && state.account?.hasGeologist) ? 8.8 : 8.0;
                            const mineCap = Math.floor((mVal + cVal + dVal) * crCapMult);
                            const capCr = bonusPerCr > 0 ? Math.ceil(0.50 / bonusPerCr) : mineCap;
                            const maxCr = Math.min(mineCap, capCr);
                            const currentCr = p.ships?.[217] ?? (p.ships as any)?.[`217`] ?? p.crawlers ?? 0;
                            const activeCr = Math.min(currentCr, maxCr);
                            const crawlerB = Math.min(0.50, activeCr * bonusPerCr);

                            breakdownStr = `\n                            - Multiplier Breakdown (${resKey}): ${(m * 100).toFixed(1)}% 
                                [100% Base + ${(plasmaB * 100).toFixed(1)}% Plasma + ${(lfbB * 100).toFixed(1)}% LF Buildings + ${(techB * 100).toFixed(1)}% LF Techs + ${(classB * 100).toFixed(0)}% Class + ${(crawlerB * 100).toFixed(1)}% Crawlers]`;
                        } else if (entry.type === AmortizationType.LifeformProductionResearches || entry.type === AmortizationType.LifeformExpeditionResearches) {
                            const effect = entry.effect as any;
                            const techMult = getPlanetTechMultiplier(p, state.account);
                            const effectiveValue = effect.value * techMult;
                            let details: string[] = [];

                            if (effect.type === 'rocktal_collector_adv') {
                                details.push(`Collector Class Boost: +${(0.002 * techMult * 100).toFixed(4)}% across empire (Mine Class: +${(0.0005 * techMult * 100).toFixed(4)}% & boosted Crawler efficiency)`);
                                details.push(`Total Empire Production Gain: +${prodIncrease.toFixed(2)} MSU/h`);
                            } else if (effect.type === 'expo_res' || effect.type === 'expo_si' || effect.type === 'kaelesh_discovery_adv') {
                                const isKaeleshAdv = effect.type === 'kaelesh_discovery_adv';
                                const isRes = effect.type === 'expo_res' || isKaeleshAdv;
                                const isShips = effect.type === 'expo_si' || isKaeleshAdv;

                                if (isKaeleshAdv) {
                                    const computerLevel = getResearchLevel(state.account, 108) || 10;
                                    const slts = computerLevel + 3;
                                    details.push(`Aggregated Discovery Boost (incl. Slots: +${(0.004 * techMult / slts * 100).toFixed(4)}% yield and Fewer Enemies: +${(0.00016 * techMult * 100).toFixed(4)}% yield)`);
                                    details.push(`Total Gain across both Res & Ships: +${prodIncrease.toFixed(2)} MSU/h`);
                                } else {
                                    const initialGlobalBonus = isRes ? initialResBonus : initialSiBonus;
                                    const baseline = isRes
                                        ? ((expoAverages?.resources?.metal || expoAverages?.resources?.crystal) ? expoAverages.resources : { metal: 33333, crystal: 16666, deuterium: 8333 })
                                        : ((expoAverages?.ships?.metal || expoAverages?.ships?.crystal) ? expoAverages.ships : { metal: 4166, crystal: 2083, deuterium: 416 });

                                    const trueM = baseline.metal / (1 + initialGlobalBonus);
                                    const trueC = baseline.crystal / (1 + initialGlobalBonus);
                                    const trueD = baseline.deuterium / (1 + initialGlobalBonus);

                                    const dM = trueM * effectiveValue;
                                    const dC = trueC * effectiveValue;
                                    const dD = trueD * effectiveValue;
                                    details.push(`Expedition ${isRes ? 'Res' : 'Ships'} Gain: +${calculateMSU({ metal: dM, crystal: dC, deuterium: dD }, rates).toFixed(2)} MSU/h (normalized from ${(initialGlobalBonus * 100).toFixed(1)}% LF bonus)`);
                                }
                            } else {
                                const targetName = effect.target === 'global' ? 'Empire' : `Planet (${p.coords})`;
                                const baseM = effect.target === 'global' ? prodData.empireBase.metal : prodData.planets[p.id].base.metal;
                                const baseC = effect.target === 'global' ? prodData.empireBase.crystal : prodData.planets[p.id].base.crystal;
                                const baseD = effect.target === 'global' ? prodData.empireBase.deuterium : prodData.planets[p.id].base.deuterium;

                                if (effect.type === 'metal' || effect.type === 'all')
                                    details.push(`${targetName} Metal: +${calculateMSU({ metal: baseM * effectiveValue, crystal: 0, deuterium: 0 }, rates).toFixed(2)} MSU/h`);
                                if (effect.type === 'crystal' || effect.type === 'all' || effect.type === 'crystal_deuterium')
                                    details.push(`${targetName} Crystal: +${calculateMSU({ metal: 0, crystal: baseC * effectiveValue, deuterium: 0 }, rates).toFixed(2)} MSU/h`);
                                if (effect.type === 'deuterium' || effect.type === 'all' || effect.type === 'crystal_deuterium')
                                    details.push(`${targetName} Deuterium: +${calculateMSU({ metal: 0, crystal: 0, deuterium: baseD * effectiveValue }, rates).toFixed(2)} MSU/h`);
                            }

                            breakdownStr = `\n                            - Research Bonus: +${(effectiveValue * 100).toFixed(4)}% (incl. ${(techMult > 1 ? '+' + ((techMult - 1) * 100).toFixed(1) + '% building bonus' : 'no building bonus')})
                            - Production Boost Breakdown:${details.map(d => '\n                                * ' + d).join('')}`;
                        } else if (entry.type === AmortizationType.PlasmaTechnology) {
                            const dM = prodData.empireBase.metal * 0.01;
                            const dC = prodData.empireBase.crystal * (0.66 / 100);
                            const dD = prodData.empireBase.deuterium * (0.33 / 100);
                            const reduction = getReduction("improvedStellarator", {}, state);
                            breakdownStr = `\n                            - Research Bonus: +1% Metal, +0.66% Crystal, +0.33% Deuterium
                            - Cost Reduction: -${(reduction * 100).toFixed(2)}% (from Improved Stellarator)
                            - Empire-wide Base Production:
                                * Metal Basis: ${prodData.empireBase.metal.toLocaleString()} /h
                                * Crystal Basis: ${prodData.empireBase.crystal.toLocaleString()} /h
                                * Deuterium Basis: ${prodData.empireBase.deuterium.toLocaleString()} /h
                            - Incremental Production Boost (Lvl ${nextLevel}):
                                * Metal: +${calculateMSU({ metal: dM, crystal: 0, deuterium: 0 }, rates).toFixed(2)} MSU/h (+${dM.toLocaleString()} Metal)
                                * Crystal: +${calculateMSU({ metal: 0, crystal: dC, deuterium: 0 }, rates).toFixed(2)} MSU/h (+${dC.toLocaleString()} Crystal)
                                * Deuterium: +${calculateMSU({ metal: 0, crystal: 0, deuterium: dD }, rates).toFixed(2)} MSU/h (+${dD.toLocaleString()} Deut)`;
                        } else if (entry.effect && (entry.effect as any).type === 'tech_bonus') {
                            const factor = (entry.effect as any).value;
                            let techDetails: string[] = [];

                            const safeSetup = safeArray(p.lifeformSetup);
                            safeSetup.forEach((t: any) => {
                                const level = t.level || 0;
                                const tEntry = getAmortizationEntry(t);
                                if (tEntry && tEntry.effect && level > 0) {
                                    const tEffect = tEntry.effect as any;
                                    const tVal = tEffect.value * level * factor;
                                    let deltaMSU = 0;

                                    if (tEffect.target === 'global') {
                                        const dM = prodData.empireBase.metal * tVal;
                                        const dC = prodData.empireBase.crystal * tVal;
                                        const dD = prodData.empireBase.deuterium * tVal;
                                        deltaMSU = calculateMSU({ metal: dM, crystal: dC, deuterium: dD }, rates);
                                    } else if (tEffect.target === 'mine') {
                                        const dM = prodData.planets[p.id].base.metal * tVal;
                                        const dC = prodData.planets[p.id].base.crystal * tVal;
                                        const dD = prodData.planets[p.id].base.deuterium * tVal;
                                        deltaMSU = calculateMSU({ metal: dM, crystal: dC, deuterium: dD }, rates);
                                    } else if (tEffect.type === 'expo_res') {
                                        const baseline = (expoAverages?.resources?.metal || expoAverages?.resources?.crystal)
                                            ? expoAverages.resources
                                            : { metal: 33333, crystal: 16666, deuterium: 8333 };
                                        const trueM = baseline.metal / (1 + initialResBonus);
                                        const trueC = baseline.crystal / (1 + initialResBonus);
                                        const trueD = baseline.deuterium / (1 + initialResBonus);
                                        deltaMSU = calculateMSU({ metal: trueM * tVal, crystal: trueC * tVal, deuterium: trueD * tVal }, rates);
                                    } else if (tEffect.type === 'expo_si') {
                                        const baseline = (expoAverages?.ships?.metal || expoAverages?.ships?.crystal)
                                            ? expoAverages.ships
                                            : { metal: 4166, crystal: 2083, deuterium: 416 };
                                        const trueM = baseline.metal / (1 + initialSiBonus);
                                        const trueC = baseline.crystal / (1 + initialSiBonus);
                                        const trueD = baseline.deuterium / (1 + initialSiBonus);
                                        deltaMSU = calculateMSU({ metal: trueM * tVal, crystal: trueC * tVal, deuterium: trueD * tVal }, rates);
                                    }

                                    if (deltaMSU > 0.01) {
                                        techDetails.push(`${tEntry.name} (Lvl ${level}): +${deltaMSU.toFixed(2)} MSU/h`);
                                    }
                                }
                            });

                            breakdownStr = `\n                            - Tech Multiplier Bonus: +${(factor * 100).toFixed(2)}% per level
                            - Bonus Breakdown Across Selected Techs:${techDetails.length > 0 ? techDetails.map(d => '\n                                * ' + d).join('') : '\n                                (No production techs active)'}`;
                        } else if (entry.effect && (entry.effect as any).type === 'mine_cost_reduction') {
                            const factor = (entry.effect as any).value;
                            breakdownStr = `\n                            - Mine Cost Reduction Bonus: -${(factor * 100).toFixed(2)}% cost discount on future mine upgrades
                            - Effective Production Boost: +${prodIncrease.toFixed(2)} MSU/h`;
                        } else if (entry.type === AmortizationType.AnomalyBuildings) {
                            if (entry.id === 45) {
                                const dLithium = Math.max(0, calculateLithiumProduction(nextLevel, universeSpeed) - calculateLithiumProduction(currentLevel, universeSpeed));
                                breakdownStr = `\n                            - Interstellar Anomaly Scanner (Lvl ${nextLevel})
                            - Lithium Harvest Increase: +${dLithium.toLocaleString()} Lithium/h
                            - Valuation: ${(anomalyAverages?.msuPerLithium || DEFAULT_LITHIUM_MSU_FALLBACK).toFixed(2)} MSU per Lithium`;
                            } else {
                                breakdownStr = `\n                            - Anomaly Mission Booster (+0.2% per level)
                            - Empire-wide Cumulative Bonus on lowest level planet`;
                            }
                        }

                        if (DEBUG_AMORTIZATION) {
                            console.log(`[Amortization Debug] Candidate: ${entry.name} Lvl:${nextLevel} (${p.coords})
                                - Cost: M:${cost.metal.toLocaleString()} C:${cost.crystal.toLocaleString()} D:${cost.deuterium.toLocaleString()}
                                - Prod Increase: M:${prodDelta.metal.toFixed(2)} C:${prodDelta.crystal.toFixed(2)} D:${prodDelta.deuterium.toFixed(2)}
                                - Prod Increase (MSU): ${prodIncrease.toFixed(2)}${breakdownStr}
                                - ROI: ${roiHours.toFixed(2)}h`);

                            // Log totals for expedition researches to help user verify
                            if (entry.type === AmortizationType.LifeformExpeditionResearches && expoAverages) {
                                const effect = entry.effect as any;
                                const isRes = effect.type === 'expo_res' || effect.type === 'kaelesh_discovery_adv';
                                const isShips = effect.type === 'expo_si' || effect.type === 'kaelesh_discovery_adv';

                                if (isRes) {
                                    const base = expoAverages.resources;
                                    console.log(`[Amortization Debug] -> ${entry.name} Res Baseline (Best 7/60d Hourly): M:${base.metal.toLocaleString()} C:${base.crystal.toLocaleString()} D:${base.deuterium.toLocaleString()}`);
                                    if (expoAverages.totals?.resources) {
                                        const t = expoAverages.totals.resources;
                                        console.log(`[Amortization Debug] -> ${entry.name} Res Context (30d Totals): M:${t.metal.toLocaleString()} C:${t.crystal.toLocaleString()} D:${t.deuterium.toLocaleString()}`);
                                    }
                                }
                                if (isShips) {
                                    const base = expoAverages.ships;
                                    const msu = calculateMSU(base, rates);
                                    console.log(`[Amortization Debug] -> ${entry.name} Ship Baseline (Best 7/60d Hourly): ${msu.toFixed(2)} MSU (M:${base.metal.toLocaleString()} C:${base.crystal.toLocaleString()} D:${base.deuterium.toLocaleString()})`);
                                    if (expoAverages.totals?.ships) {
                                        const t = expoAverages.totals.ships;
                                        const tMsu = calculateMSU(t, rates);
                                        console.log(`[Amortization Debug] -> ${entry.name} Ship Context (30d Totals): ${tMsu.toLocaleString(undefined, { maximumFractionDigits: 0 })} MSU (M:${t.metal.toLocaleString()} C:${t.crystal.toLocaleString()} D:${t.deuterium.toLocaleString()})`);
                                    }
                                }
                            }
                        }
                    }

                    const universalTechId = getAmortizationTechId({ id: entry.id, name: entry.name, type: entry.type });
                    candidates.push({
                        id: entry.id,
                        techId: universalTechId,
                        name: entry.name,
                        type: entry.type,
                        cost: cost,
                        msuCost: msuCost,
                        targetCost: targetCost,
                        productionIncrease: effectiveIncrease,
                        targetResource: targetResource,
                        prodDelta: prodDelta,
                        roiHours: roiHours,
                        planetId: (entry.type === AmortizationType.PlasmaTechnology) ? undefined : p.id,
                        currentLevel: currentLevel
                    });
                } else if (i === 0 && filters[entry.type]) {
                    // console.log(`[Amortization Debug] Skipped ${entry.name} (${p.coords}) - Prod Increase: ${effectiveIncrease}`);
                }
            });
            if (DEBUG_AMORTIZATION && i === 0) console.groupEnd();
        });

        // Evaluate Astrophysics (New Colony Expansion) at Empire Level
        if (filters[AmortizationType.Astrophysics]) {
            const currentAstro = getResearchLevel(state.account, 124);
            const isEven = currentAstro % 2 === 0;
            const targetAstro = isEven ? (currentAstro + 1) : (currentAstro + 2);

            let astroCost: Cost = { metal: 0, crystal: 0, deuterium: 0 };
            if (isEven) {
                const c1 = getAstrophysicsCost(currentAstro + 1);
                astroCost.metal += c1.metal;
                astroCost.crystal += c1.crystal;
                astroCost.deuterium += c1.deuterium;
            } else {
                const c1 = getAstrophysicsCost(currentAstro + 1);
                const c2 = getAstrophysicsCost(currentAstro + 2);
                astroCost.metal += c1.metal + c2.metal;
                astroCost.crystal += c1.crystal + c2.crystal;
                astroCost.deuterium += c1.deuterium + c2.deuterium;
            }

            const colonyShipCost: Cost = { metal: 10000, crystal: 20000, deuterium: 10000 };
            const profile = getAveragePlanetProfile(state.planets, state.account);

            const includeOrionInAstro = Boolean(filters[AmortizationType.AnomalyBuildings] && orionEnabledOnUniverse);
            const orionCostForAstro: Cost = includeOrionInAstro
                ? profile.avgOrionCost
                : { metal: 0, crystal: 0, deuterium: 0 };

            const totalCost: Cost = {
                metal: astroCost.metal + profile.minesCost.metal + profile.avgLfCost.metal + colonyShipCost.metal + orionCostForAstro.metal,
                crystal: astroCost.crystal + profile.minesCost.crystal + profile.avgLfCost.crystal + colonyShipCost.crystal + orionCostForAstro.crystal,
                deuterium: astroCost.deuterium + profile.minesCost.deuterium + profile.avgLfCost.deuterium + colonyShipCost.deuterium + orionCostForAstro.deuterium
            };

            const universeSpeed = state.account?.universeSpeed || 1;
            const playerClass = state.account?.playerClass || 0;
            const collectorClassBoost = playerClass === 1 ? getCollectorClassBoost(state) : 0;
            const effectiveCollectorFactor = playerClass === 1 ? (1.5 + collectorClassBoost) : 1.0;
            const crawlerCapacityMult = (playerClass === 1 && state.account?.hasGeologist) ? 8.8 : 8.0;

            const m = profile.avgM;
            const c = profile.avgC;
            const d = profile.avgD;
            const temp = profile.avgTemp;

            // Slot 8 gives +35% metal bonus
            const metalPosFactor = 1.35;
            const crystalPosFactor = 1.0;

            const baseMetal = 30 * m * Math.pow(1.1, m) * universeSpeed * metalPosFactor;
            const baseCrystal = 20 * c * Math.pow(1.1, c) * universeSpeed * crystalPosFactor;
            const baseDeut = 10 * d * Math.pow(1.1, d) * (1.44 - 0.004 * temp) * universeSpeed;

            const plasmaLevel = getResearchLevel(state.account, 122);
            const plasmaMetal = plasmaLevel * 0.01;
            const plasmaCrystal = plasmaLevel * (0.66 / 100);
            const plasmaDeut = plasmaLevel * (0.33 / 100);

            // Average lifeform research & building bonus on new planet
            const lfbMetal = profile.avgLfBonuses.metal;
            const lfbCrystal = profile.avgLfBonuses.crystal;
            const lfbDeut = profile.avgLfBonuses.deuterium;

            const classMineBonus = playerClass === 1 ? 0.25 * (1 + collectorClassBoost) : 0;
            const geologistBonus = state.account?.hasGeologist ? 0.1 : 0;
            const staffBonus = (state.account?.hasCommander && state.account?.hasAdmiral && state.account?.hasEngineer && state.account?.hasGeologist && state.account?.hasTechnocrat) ? 0.02 : 0;
            const allyTraderBonus = (state.account?.allianceClass === 2 || state.account?.allianceClass === 1) ? 0.05 : 0;

            const crawlersSettingsFactor = (playerClass === 1 ? 150 : 100) / 100;
            const bonusPerCrawler = 0.0002 * effectiveCollectorFactor * crawlersSettingsFactor;
            const mineCapacity = Math.floor((m + c + d) * crawlerCapacityMult);
            const capCrawlers = bonusPerCrawler > 0 ? Math.ceil(0.50 / bonusPerCrawler) : mineCapacity;
            const crawlerBonus = Math.min(0.50, Math.min(profile.avgCrawlers, capCrawlers) * bonusPerCrawler);

            const multMetal = 1 + plasmaMetal + lfbMetal + prodData.globalBonuses.metal + classMineBonus + geologistBonus + staffBonus + allyTraderBonus + crawlerBonus;
            const multCrystal = 1 + plasmaCrystal + lfbCrystal + prodData.globalBonuses.crystal + classMineBonus + geologistBonus + staffBonus + allyTraderBonus + crawlerBonus;
            const multDeut = 1 + plasmaDeut + lfbDeut + prodData.globalBonuses.deuterium + classMineBonus + geologistBonus + staffBonus + allyTraderBonus + crawlerBonus;

            const colonyDeltaMetal = (baseMetal * multMetal) + (30 * universeSpeed);
            const colonyDeltaCrystal = (baseCrystal * multCrystal) + (15 * universeSpeed);
            const colonyDeltaDeut = (baseDeut * multDeut);

            // Expedition Slot Unlock Check (floor(sqrt(level)))
            const oldExpoSlots = Math.floor(Math.sqrt(currentAstro));
            const newExpoSlots = Math.floor(Math.sqrt(targetAstro));
            const deltaExpoSlots = Math.max(0, newExpoSlots - oldExpoSlots);

            let expoDeltaMetal = 0;
            let expoDeltaCrystal = 0;
            let expoDeltaDeut = 0;

            if (deltaExpoSlots > 0) {
                const isDiscoverer = Number(state.account?.playerClass) === 3;
                const currentSlots = Math.max(1, oldExpoSlots + (isDiscoverer ? 2 : 0));

                const baselineRes = (expoAverages?.resources?.metal || expoAverages?.resources?.crystal)
                    ? expoAverages.resources
                    : { metal: 33333, crystal: 16666, deuterium: 8333 };
                const baselineSi = (expoAverages?.ships?.metal || expoAverages?.ships?.crystal)
                    ? expoAverages.ships
                    : { metal: 4166, crystal: 2083, deuterium: 416 };

                const slotResM = baselineRes.metal / currentSlots;
                const slotResC = baselineRes.crystal / currentSlots;
                const slotResD = baselineRes.deuterium / currentSlots;

                const slotSiM = baselineSi.metal / currentSlots;
                const slotSiC = baselineSi.crystal / currentSlots;
                const slotSiD = baselineSi.deuterium / currentSlots;

                expoDeltaMetal = deltaExpoSlots * (slotResM + slotSiM);
                expoDeltaCrystal = deltaExpoSlots * (slotResC + slotSiC);
                expoDeltaDeut = deltaExpoSlots * (slotResD + slotSiD);
            }

            // Orion New Colony Income (average IAS + empire-wide CC lift on existing & new Lithium)
            let orionDelta: Cost = { metal: 0, crystal: 0, deuterium: 0 };
            if (includeOrionInAstro) {
                const newColonyLithium = calculateLithiumProduction(profile.avgIas, universeSpeed);
                const postCCTotals = {
                    4003: currentCCTotals[4003] + profile.avgCC[4003],
                    4004: currentCCTotals[4004] + profile.avgCC[4004],
                    4006: currentCCTotals[4006] + profile.avgCC[4006],
                    4001: currentCCTotals[4001] + profile.avgCC[4001]
                };
                const postOrionYield = computeOrionYieldAtCC(postCCTotals);

                // Exact algebraic delta: (Li + dLi) * Y' - Li * Y = Li * (Y' - Y) + dLi * Y'
                const dM_msu = currentEmpireLithiumPerHour * (postOrionYield.metal - currentOrionYield.metal) + newColonyLithium * postOrionYield.metal;
                const dC_msu = currentEmpireLithiumPerHour * (postOrionYield.crystal - currentOrionYield.crystal) + newColonyLithium * postOrionYield.crystal;
                const dD_msu = currentEmpireLithiumPerHour * (postOrionYield.deuterium - currentOrionYield.deuterium) + newColonyLithium * postOrionYield.deuterium;
                const dS_msu = currentEmpireLithiumPerHour * (postOrionYield.ships - currentOrionYield.ships) + newColonyLithium * postOrionYield.ships;
                orionDelta = msuChannelsToProdDelta(dM_msu, dC_msu, dD_msu, dS_msu);
            }

            const totalProdDelta: Cost = {
                metal: colonyDeltaMetal + expoDeltaMetal + orionDelta.metal,
                crystal: colonyDeltaCrystal + expoDeltaCrystal + orionDelta.crystal,
                deuterium: colonyDeltaDeut + expoDeltaDeut + orionDelta.deuterium
            };

            let effectiveIncrease = 0;
            let targetCost = 0;
            if (targetResource === 'all') {
                effectiveIncrease = calculateMSU(totalProdDelta, rates);
                targetCost = calculateMSU(totalCost, rates);
            } else if (targetResource === 'metal') {
                effectiveIncrease = totalProdDelta.metal;
                targetCost = calculateDenominatedCost(totalCost, 'metal', rates);
            } else if (targetResource === 'crystal') {
                effectiveIncrease = totalProdDelta.crystal;
                targetCost = calculateDenominatedCost(totalCost, 'crystal', rates);
            } else if (targetResource === 'deuterium') {
                effectiveIncrease = totalProdDelta.deuterium;
                targetCost = calculateDenominatedCost(totalCost, 'deuterium', rates);
            }

            if (effectiveIncrease > 0.0001) {
                const msuCost = calculateMSU(totalCost, rates);
                const roiHours = targetCost / effectiveIncrease;

                candidates.push({
                    id: 124,
                    techId: 124,
                    name: "Astrophysics (New Colony)",
                    type: AmortizationType.Astrophysics,
                    cost: totalCost,
                    msuCost: msuCost,
                    targetCost: targetCost,
                    productionIncrease: effectiveIncrease,
                    targetResource: targetResource,
                    prodDelta: totalProdDelta,
                    roiHours: roiHours,
                    planetId: undefined,
                    currentLevel: currentAstro,
                    targetLevel: targetAstro,
                    details: {
                        unlockedColony: true,
                        unlockedExpoSlots: deltaExpoSlots,
                        costBreakdown: {
                            astroCost,
                            minesCost: profile.minesCost,
                            lifeformCost: profile.avgLfCost,
                            colonyShipCost,
                            ...(includeOrionInAstro && (orionCostForAstro.metal > 0 || orionCostForAstro.crystal > 0 || orionCostForAstro.deuterium > 0)
                                ? { orionCost: orionCostForAstro }
                                : {})
                        },
                        avgMineLevels: { metal: m, crystal: c, deuterium: d },
                        expoIncomeDelta: { metal: expoDeltaMetal, crystal: expoDeltaCrystal, deuterium: expoDeltaDeut },
                        colonyProdDelta: { metal: colonyDeltaMetal, crystal: colonyDeltaCrystal, deuterium: colonyDeltaDeut },
                        ...(includeOrionInAstro && (orionDelta.metal > 0 || orionDelta.crystal > 0 || orionDelta.deuterium > 0)
                            ? { orionIncomeDelta: orionDelta }
                            : {})
                    }
                });
            }
        }

        // Sort candidates first so that deduplication keeps the optimal candidate
        candidates.sort((a, b) => a.roiHours - b.roiHours);

        // Deduplicate Plasma, Astrophysics, and Empire-Wide Anomaly Boosters in candidates
        const uniqueCandidates = candidates.filter((item, index, self) => {
            if (item.type === AmortizationType.PlasmaTechnology || item.type === AmortizationType.Astrophysics) {
                return index === self.findIndex(t => t.type === item.type);
            }
            if (item.type === AmortizationType.AnomalyBuildings && item.id && item.id >= 4001 && item.id <= 4007) {
                return index === self.findIndex(t => t.id === item.id);
            }
            return true;
        });

        if (uniqueCandidates.length === 0) break;
        const best = uniqueCandidates[0];
        if (!best || !isFinite(best.roiHours) || best.roiHours <= 0) break;

        if (DEBUG_AMORTIZATION && i === 0) {
            console.log(`[Amortization Debug] STEP 1 WINNER: ${best.name} (ROI: ${best.roiHours.toFixed(2)}h) at ${best.planetId ? planets.find(p => p.id === best.planetId)?.coords : 'GLOBAL'}`);
        }

        // Apply best to state
        if (best.type === AmortizationType.Mines) {
            const pIdx = state.planets.findIndex(pl => pl.id === best.planetId);
            if (pIdx !== -1) {
                if (best.name === "Metal Mine") state.planets[pIdx].metalMine = (state.planets[pIdx].metalMine || 0) + 1;
                else if (best.name === "Crystal Mine") state.planets[pIdx].crystalMine = (state.planets[pIdx].crystalMine || 0) + 1;
                else if (best.name === "Deuterium Mine") state.planets[pIdx].deuteriumMine = (state.planets[pIdx].deuteriumMine || 0) + 1;
            }
        } else if (best.type === AmortizationType.PlasmaTechnology) {
            if (!state.account) state.account = { researches: [] };
            if (!Array.isArray(state.account.researches)) {
                state.account.researches = safeArray(state.account.researches);
            }
            const tech = state.account.researches.find((r: any) => r && r.id === 122);
            if (tech) tech.level++;
            else state.account.researches.push({ id: 122, level: 1 });
        } else if (best.type === AmortizationType.Astrophysics) {
            if (!state.account) state.account = { researches: [] };
            if (!Array.isArray(state.account.researches)) {
                state.account.researches = safeArray(state.account.researches);
            }
            const tech = state.account.researches.find((r: any) => r && r.id === 124);
            const targetLvl = best.targetLevel || (best.currentLevel + 1);
            if (tech) tech.level = targetLvl;
            else state.account.researches.push({ id: 124, level: targetLvl });

            const profile = getAveragePlanetProfile(state.planets, state.account);
            const includeOrionOnNewColony = Boolean(filters[AmortizationType.AnomalyBuildings] && orionEnabledOnUniverse);
            const newColonyIdx = state.planets.length + 1;
            state.planets.push({
                id: `sim_colony_${newColonyIdx}`,
                name: `Colony ${newColonyIdx}`,
                coords: `1:${newColonyIdx}:8`,
                type: 'planet',
                metalMine: profile.avgM,
                crystalMine: profile.avgC,
                deuteriumMine: profile.avgD,
                tempMax: profile.avgTemp,
                iaScanner: includeOrionOnNewColony ? profile.avgIas : 0,
                controlCenterBuildings: includeOrionOnNewColony
                    ? [
                        { id: 4001, name: 'Intergalactic Recovery Centre', level: profile.avgCC[4001] },
                        { id: 4003, name: 'Metal Recycling Unit', level: profile.avgCC[4003] },
                        { id: 4004, name: 'Crystal Finishing Station', level: profile.avgCC[4004] },
                        { id: 4006, name: 'High-Pressure Deuterium Tanks', level: profile.avgCC[4006] }
                    ]
                    : [],
                lifeformBonusOverride: {
                    metal: profile.avgLfBonuses.metal,
                    crystal: profile.avgLfBonuses.crystal,
                    deuterium: profile.avgLfBonuses.deuterium
                },
                crawlers: profile.avgCrawlers,
                productionSettings: {
                    metalMine: 100,
                    crystalMine: 100,
                    deuteriumMine: 100,
                    crawlers: state.account?.playerClass === 1 ? 150 : 100
                }
            });
        } else if (best.type === AmortizationType.LifeformProductionBuildings || best.type === AmortizationType.LifeformResearchBuildings) {
            const pIdx = state.planets.findIndex(pl => pl.id === best.planetId);
            if (pIdx !== -1) {
                if (!Array.isArray(state.planets[pIdx].lifeformBuildings)) {
                    state.planets[pIdx].lifeformBuildings = safeArray(state.planets[pIdx].lifeformBuildings);
                }
                const bIdx = state.planets[pIdx].lifeformBuildings.findIndex((b: any) => b.id === best.id);
                if (bIdx !== -1) {
                    state.planets[pIdx].lifeformBuildings[bIdx].level++;
                } else {
                    const entry = AMORTIZATION_TABLE.find(e => e.id === best.id);
                    state.planets[pIdx].lifeformBuildings.push({
                        id: best.id,
                        level: 1,
                        name: entry?.name || best.name
                    });
                }
            }
        } else if (best.type === AmortizationType.LifeformProductionResearches || best.type === AmortizationType.LifeformExpeditionResearches) {
            const pIdx = state.planets.findIndex(pl => pl.id === best.planetId);
            if (pIdx !== -1) {
                if (!Array.isArray(state.planets[pIdx].lifeformSetup)) {
                    state.planets[pIdx].lifeformSetup = safeArray(state.planets[pIdx].lifeformSetup);
                }
                const tech = state.planets[pIdx].lifeformSetup.find((t: any) => t.selectedTechId === best.id || t.id === best.id);
                if (tech) {
                    tech.level++;
                } else {
                    state.planets[pIdx].lifeformSetup.push({
                        selectedTechId: best.id,
                        level: 1,
                        slotNumber: 0
                    });
                }
            }
        } else if (best.type === AmortizationType.AnomalyBuildings) {
            const pIdx = state.planets.findIndex(pl => pl.id === best.planetId);
            if (pIdx !== -1) {
                const newLvl = (best.currentLevel || 0) + 1;
                if (best.id === 45) {
                    state.planets[pIdx].iaScanner = newLvl;
                    if (!Array.isArray(state.planets[pIdx].facilities)) {
                        state.planets[pIdx].facilities = safeArray(state.planets[pIdx].facilities);
                    }
                    const fIdx = state.planets[pIdx].facilities.findIndex((f: any) => f && Number(f.id) === 45);
                    if (fIdx !== -1) {
                        state.planets[pIdx].facilities[fIdx].level = newLvl;
                    } else {
                        state.planets[pIdx].facilities.push({ id: 45, level: newLvl });
                    }
                } else if (best.id && best.id >= 4001 && best.id <= 4007) {
                    if (!Array.isArray(state.planets[pIdx].controlCenterBuildings)) {
                        state.planets[pIdx].controlCenterBuildings = safeArray(state.planets[pIdx].controlCenterBuildings);
                    }
                    const bIdx = state.planets[pIdx].controlCenterBuildings.findIndex((b: any) => b && Number(b.id) === best.id);
                    if (bIdx !== -1) {
                        state.planets[pIdx].controlCenterBuildings[bIdx].level = newLvl;
                    } else {
                        state.planets[pIdx].controlCenterBuildings.push({
                            id: best.id,
                            name: best.name,
                            level: newLvl
                        });
                    }
                }
            }
        }

        resultItems.push(best);
    }

    // Attach final state to window if possible (this runs in UI thread)
    try { (window as any).amortizationFullEmpire = state; } catch (e) { }

    return resultItems;
}
