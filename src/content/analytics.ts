import { SHIP_DATA } from '../db/staticData';
import { formatNumber, formatExactNumber } from './harvests';
import { evaluatePlayerCombatOutcome } from '../utils/anomalyCombat';
import { stripLegacyBakedShipCosts } from '../utils/orionShipResolver';

// Define the timeline ranges
type Timeframe = 'D' | 'W' | 'M' | 'ALL';
type AvgWindow = '7D' | '30D' | 'ALL';
type DonutTab = 'expo' | 'anomaly';
type ShipTab = 'all' | 'expo' | 'anomaly';

let currentTimeframe: Timeframe = 'D';
let currentReferenceDate: Date = new Date();
let currentAvgWindow: AvgWindow = '30D';
let donutTabOverride: DonutTab | null = null; // null = auto-pick whichever has higher Gross Yield
let currentShipTab: ShipTab = 'all';
let showZeroShips = false;
let hideEmptyRows = false;
const expandedGroups: { expo: boolean; anomaly: boolean } = { expo: false, anomaly: false };

interface AnalyticsUiPrefs {
    avgWindow?: AvgWindow;
    hideEmptyRows?: boolean;
    expandExpo?: boolean;
    expandAnomaly?: boolean;
    showZeroShips?: boolean;
    hiddenGroups?: string[];
}

let cachedPrefs: AnalyticsUiPrefs = {};
let isPrefsLoaded = false;

const CATEGORY_COLORS: Record<string, string> = {
    Resources: '#38bdf8',
    Nothing: '#64748b',
    Ships: '#34d399',
    'Dark Matter': '#a855f7',
    Duration: '#f87171',
    Battle: '#facc15',
    Trader: '#fb923c',
    Item: '#f59e0b',
    'Black hole': '#334155',
    'Aliens/Pirates': '#eab308',
};

const ANOMALY_CAT_COLORS: Record<string, string> = {
    Delivery: '#a855f7',
    Combat: '#c084fc',
    Other: '#818cf8',
};

const CATEGORY_ICONS: Record<string, string> = {
    Resources: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>',
    Nothing: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>',
    Ships: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h14M12 5l7 7-7 7"></path></svg>',
    'Dark Matter': '<img src="' + chrome.runtime.getURL('icons/resources/dark-matter-icon-medium.jpg') + '" style="width: 13px; height: 13px; border-radius: 2px; object-fit: cover;">',
    Duration: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>',
    Battle: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.5 17.5L3 6V3h3l11.5 11.5"></path><path d="M13 19l6-6"></path><path d="M16 16l4 4"></path></svg>',
    Trader: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path><line x1="7" y1="7" x2="7.01" y2="7"></line></svg>',
    Item: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5"></path></svg>',
    Artifacts: '<img src="' + chrome.runtime.getURL('icons/lifeforms/artifact-icon-large.png') + '" style="width: 13px; height: 13px; border-radius: 2px; object-fit: cover;">',
    'Black hole': '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="4"></circle></svg>',
};

const ANOMALY_CAT_ICONS: Record<string, string> = {
    Delivery: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline></svg>',
    Combat: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14.5 17.5L3 6V3h3l11.5 11.5"></path><path d="M13 19l6-6"></path><path d="M16 16l4 4"></path></svg>',
    Other: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"></circle><path d="M12 8v4l3 2"></path></svg>',
};

interface AnomalyWaveEvent {
    timestamp: number; // unix seconds
    category: 'Delivery' | 'Combat' | 'Other';
    metal: number;
    crystal: number;
    deuterium: number;
    resMsu: number;
    shipMetal: number;
    shipCrystal: number;
    shipDeuterium: number;
    shipMsu: number;
    shipCounts: Record<number, number>;
    artifacts: number;
    lithiumCost: number;
    hasResources: boolean;
    hasShips: boolean;
}

interface AnalyticsDataAggregate {
    totalExpeditions: number;
    totalCombats: number;
    totalDebris: number;
    totalAnomalies: number;
    anomalyResEvents: number;
    anomalyShipEvents: number;
    anomalyLithiumSpent: number;
    categories: Record<string, number>;
    anomalyCategories: Record<string, number>;
    expeditionsResources: { metal: number; crystal: number; deuterium: number; msu: number; darkMatter: number; artifacts: number };
    combatsResources: { metal: number; crystal: number; deuterium: number; msu: number; darkMatter: number; artifacts: number };
    debrisResources: { metal: number; crystal: number; deuterium: number; msu: number; darkMatter: number; artifacts: number };
    anomalyResources: { metal: number; crystal: number; deuterium: number; msu: number; artifacts: number };
    anomalyShips: { metal: number; crystal: number; deuterium: number; msu: number };
    anomalyCombatLosses: { events: number; metal: number; crystal: number; deuterium: number; msu: number };
    expeditionCombatLosses: { events: number; metal: number; crystal: number; deuterium: number; msu: number };
    shipsMap: Record<number, number>;
    anomalyShipsMap: Record<number, number>;
    timeline: { expeditions: number; combats: number; debris: number; anomalies: number; total: number }[];
    trackingDays: number;
    rates: { metal: number; crystal: number; deuterium: number };
}

function getMsuMultipliers(rates?: { metal?: number; crystal?: number; deuterium?: number }) {
    const rMetal = rates?.metal && rates.metal > 0 ? rates.metal : 3;
    const rCrystal = rates?.crystal && rates.crystal > 0 ? rates.crystal : 2;
    const rDeut = rates?.deuterium && rates.deuterium > 0 ? rates.deuterium : 1;
    return {
        rates: { metal: rMetal, crystal: rCrystal, deuterium: rDeut },
        cMult: rMetal / rCrystal,
        dMult: rMetal / rDeut,
    };
}

const SHIP_COSTS: Record<number, { metal: number; crystal: number; deuterium: number }> = {};
const SHIP_ID_BY_NAME: Record<string, number> = {};
SHIP_DATA.forEach(s => {
    if (s.metadata?.cost) {
        SHIP_COSTS[s.id] = {
            metal: s.metadata.cost.metal || 0,
            crystal: s.metadata.cost.crystal || 0,
            deuterium: s.metadata.cost.deuterium || 0,
        };
    }
    if (s.name) {
        SHIP_ID_BY_NAME[s.name.toLowerCase()] = s.id;
    }
});

const SHIP_ORDER = [
    202, // Small Cargo
    203, // Large Cargo
    204, // Light Fighter
    205, // Heavy Fighter
    206, // Cruiser
    207, // Battleship
    208, // Colony Ship
    209, // Recycler
    210, // Espionage Probe
    211, // Bomber
    213, // Destroyer
    214, // Deathstar
    215, // Battlecruiser
    218, // Reaper
    219, // Pathfinder
];

function extractAnomalyWaveEvents(
    anomalyMissions: any[],
    rates?: { metal?: number; crystal?: number; deuterium?: number }
): AnomalyWaveEvent[] {
    if (!Array.isArray(anomalyMissions) || anomalyMissions.length === 0) return [];
    const { cMult, dMult } = getMsuMultipliers(rates);
    const events: AnomalyWaveEvent[] = [];

    const toSec = (v: any): number => {
        const n = Number(v) || 0;
        if (n <= 0) return 0;
        return n > 1e11 ? Math.floor(n / 1000) : Math.floor(n);
    };

    const normalizeCategory = (raw: any): 'Delivery' | 'Combat' | 'Other' => {
        const s = String(raw || '').toLowerCase();
        if (s === 'delivery') return 'Delivery';
        if (s === 'combat') return 'Combat';
        return 'Other';
    };

    const sumShips = (shipsObj: any) => {
        let shipMetal = 0;
        let shipCrystal = 0;
        let shipDeuterium = 0;
        const shipCounts: Record<number, number> = {};
        if (shipsObj && typeof shipsObj === 'object') {
            Object.entries(shipsObj).forEach(([key, rawCnt]) => {
                const cnt = Number(rawCnt) || 0;
                if (cnt <= 0) return;
                const parsed = parseInt(key, 10);
                const sid = !isNaN(parsed) && SHIP_COSTS[parsed] ? parsed : SHIP_ID_BY_NAME[key.toLowerCase()];
                if (sid && SHIP_COSTS[sid]) {
                    const cost = SHIP_COSTS[sid];
                    shipMetal += cost.metal * cnt;
                    shipCrystal += cost.crystal * cnt;
                    shipDeuterium += cost.deuterium * cnt;
                    shipCounts[sid] = (shipCounts[sid] || 0) + cnt;
                }
            });
        }
        const shipMsu321 = shipMetal + shipCrystal * 1.5 + shipDeuterium * 3;
        const shipMsu = shipMetal + shipCrystal * cMult + shipDeuterium * dMult;
        return { shipMetal, shipCrystal, shipDeuterium, shipMsu, shipMsu321, shipCounts };
    };

    anomalyMissions.forEach((m) => {
        if (!m) return;
        // Anchor mission fallback date on creation/spawn time — never updatedAt, which advances during background maintenance
        const missionTsSec = toSec(m.createdAt || m.spawnedTimestamp || m.updatedAt);
        const effectiveCategory =
            (m.category === 'combat' ||
             (m.fleetLossesMsu || 0) > 0 ||
             (Array.isArray(m.combatReportIds) && m.combatReportIds.length > 0))
                ? 'combat'
                : m.category;
        const category = normalizeCategory(effectiveCategory);
        const rawWaves = Array.isArray(m.waves) ? m.waves : [];

        const toCleanRes = (
            rawM: number,
            rawC: number,
            rawD: number,
            expectedMsu: number,
            shipsObj: any,
            allowStrip: boolean
        ) => {
            const clean = stripLegacyBakedShipCosts(rawM, rawC, rawD, expectedMsu, shipsObj, allowStrip);
            return {
                metal: clean.metal,
                crystal: clean.crystal,
                deuterium: clean.deuterium,
                resMsu: clean.metal + clean.crystal * cMult + clean.deuterium * dMult
            };
        };

        if (rawWaves.length > 0) {
            const uniqueMap = new Map<number, any>();
            rawWaves.forEach((w: any) => {
                const wn = Number(w?.waveNumber) || 0;
                const cur = uniqueMap.get(wn);
                if (!cur || (w.claimMethod === 'modal_confirmation' && cur.claimMethod !== 'modal_confirmation')) {
                    uniqueMap.set(wn, w);
                }
            });
            uniqueMap.forEach((w) => {
                const ts = toSec(w.claimedAt) || missionTsSec;
                if (ts <= 0) return;
                const rawMetalVal = Number(w.metal) || 0;
                const rawCrystalVal = Number(w.crystal) || 0;
                const rawDeutVal = Number(w.deuterium) || 0;
                const artifacts = Number(w.artifacts) || 0;
                const lithiumCost = Number(w.lithiumCost) || 0;
                const ships = sumShips(w.ships);
                const expectedMsu = Number(w.msuValue) || 0;
                const cleanRes = toCleanRes(
                    rawMetalVal,
                    rawCrystalVal,
                    rawDeutVal,
                    expectedMsu,
                    w.ships,
                    w.claimMethod === 'server_reconciliation'
                );
                const hasResources = cleanRes.resMsu > 0 || artifacts > 0;
                const hasShips = ships.shipMsu > 0;
                if (hasResources || hasShips) {
                    events.push({
                        timestamp: ts,
                        category,
                        metal: cleanRes.metal,
                        crystal: cleanRes.crystal,
                        deuterium: cleanRes.deuterium,
                        resMsu: cleanRes.resMsu,
                        ...ships,
                        artifacts,
                        lithiumCost,
                        hasResources,
                        hasShips,
                    });
                }
            });
        } else if (m.cumulativeRewards && missionTsSec > 0) {
            const cr = m.cumulativeRewards;
            const rawMetalVal = Number(cr.metal) || 0;
            const rawCrystalVal = Number(cr.crystal) || 0;
            const rawDeutVal = Number(cr.deuterium) || 0;
            const artifacts = Number(cr.artifacts) || 0;
            const lithiumCost = Number(m.totalClaimedLithium) || 0;
            const ships = sumShips(cr.ships);
            const expectedMsu = Number(cr.msu) || Number(m.totalClaimedMsu) || 0;
            const cleanRes = toCleanRes(rawMetalVal, rawCrystalVal, rawDeutVal, expectedMsu, cr.ships, true);
            const hasResources = cleanRes.resMsu > 0 || artifacts > 0;
            const hasShips = ships.shipMsu > 0;
            if (hasResources || hasShips) {
                events.push({
                    timestamp: missionTsSec,
                    category,
                    metal: cleanRes.metal,
                    crystal: cleanRes.crystal,
                    deuterium: cleanRes.deuterium,
                    resMsu: cleanRes.resMsu,
                    ...ships,
                    artifacts,
                    lithiumCost,
                    hasResources,
                    hasShips,
                });
            }
        }
    });

    return events;
}

function getExpeditionShipsResources(
    shipsMap: Record<number, number>,
    rates?: { metal?: number; crystal?: number; deuterium?: number }
) {
    let metal = 0;
    let crystal = 0;
    let deuterium = 0;

    Object.keys(shipsMap).forEach(k => {
        const id = parseInt(k, 10);
        const amount = shipsMap[id] || 0;
        const cost = SHIP_COSTS[id];
        if (cost && amount > 0) {
            metal += cost.metal * amount;
            crystal += cost.crystal * amount;
            deuterium += cost.deuterium * amount;
        }
    });

    const { cMult, dMult } = getMsuMultipliers(rates);
    const msu = metal + crystal * cMult + deuterium * dMult;
    return { metal, crystal, deuterium, msu };
}

function saveUiPrefs() {
    cachedPrefs = {
        avgWindow: currentAvgWindow,
        hideEmptyRows,
        expandExpo: expandedGroups.expo,
        expandAnomaly: expandedGroups.anomaly,
        showZeroShips,
        hiddenGroups: cachedPrefs.hiddenGroups || [],
    };
    try {
        chrome.storage.local.set({ nexusAtAGlancePrefsV2: cachedPrefs });
    } catch {
        // Ignore storage errors outside extension context
    }
}

function ensureAnalyticsStyles() {
    if (document.getElementById('og-nexus-analytics-v2-styles')) return;
    const style = document.createElement('style');
    style.id = 'og-nexus-analytics-v2-styles';
    style.textContent = `
        .nag-root {
            width: 100%;
            color: #e2e8f0;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
            font-variant-numeric: tabular-nums;
            -webkit-font-smoothing: antialiased;
        }
        .nag-root * { box-sizing: border-box; }

        .nag-topbar {
            display: flex;
            flex-wrap: wrap;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            padding-bottom: 14px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.06);
        }
        .nag-topbar-left {
            display: flex;
            align-items: center;
            gap: 12px;
            flex-wrap: wrap;
        }
        .nag-seg-group {
            display: inline-flex;
            align-items: center;
            background: rgba(2, 6, 15, 0.55);
            border: 1px solid rgba(255, 255, 255, 0.065);
            border-radius: 7px;
            padding: 2px;
            gap: 1px;
        }
        .nag-seg-btn {
            padding: 4px 10px;
            border-radius: 5px;
            font-size: 12px;
            font-weight: 600;
            color: #64748b;
            background: transparent;
            border: none;
            cursor: pointer;
            transition: color 0.15s ease, background 0.15s ease;
            white-space: nowrap;
            line-height: 1.3;
        }
        .nag-seg-btn:hover { color: #cbd5e1; }
        .nag-seg-btn.active { background: rgba(255, 255, 255, 0.09); color: #f8fafc; }
        .nag-seg-btn.active-cyan { background: rgba(56, 189, 248, 0.16); color: #38bdf8; }

        .nag-date-nav {
            display: flex;
            align-items: center;
            gap: 6px;
        }
        .nag-nav-btn {
            width: 26px;
            height: 26px;
            border-radius: 5px;
            border: 1px solid rgba(255, 255, 255, 0.07);
            background: rgba(255, 255, 255, 0.03);
            color: #94a3b8;
            font-size: 12px;
            font-weight: 700;
            cursor: pointer;
            display: inline-flex;
            align-items: center;
            justify-content: center;
            transition: all 0.15s ease;
        }
        .nag-nav-btn:hover { background: rgba(255, 255, 255, 0.09); color: #f8fafc; }
        .nag-date-label {
            font-size: 13px;
            font-weight: 600;
            color: #f1f5f9;
            min-width: 124px;
            text-align: center;
            letter-spacing: 0.01em;
        }
        .nag-today-btn {
            padding: 3px 8px;
            border-radius: 5px;
            font-size: 11px;
            font-weight: 600;
            color: #fbbf24;
            background: rgba(251, 191, 36, 0.1);
            border: 1px solid rgba(251, 191, 36, 0.22);
            cursor: pointer;
            transition: background 0.15s ease;
        }
        .nag-today-btn:hover { background: rgba(251, 191, 36, 0.2); }

        .nag-legend {
            display: flex;
            align-items: center;
            gap: 14px;
            flex-wrap: wrap;
            font-size: 11.5px;
            color: #94a3b8;
        }
        .nag-legend-item {
            display: inline-flex;
            align-items: center;
            gap: 6px;
        }
        .nag-dot {
            width: 7px;
            height: 7px;
            border-radius: 50%;
            flex-shrink: 0;
            display: inline-block;
        }

        /* Integrated Timeline Strip */
        .nag-timeline {
            display: flex;
            align-items: flex-end;
            gap: 3px;
            padding: 14px 0 14px;
            margin-bottom: 18px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.06);
        }
        .nag-t-slot {
            flex: 1;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: flex-end;
            min-width: 0;
            cursor: pointer;
        }
        .nag-t-track {
            width: 100%;
            height: 44px;
            border-radius: 3px;
            background: rgba(255, 255, 255, 0.025);
            display: flex;
            align-items: flex-end;
            padding: 1px;
            transition: background 0.15s ease;
        }
        .nag-t-slot:hover .nag-t-track { background: rgba(255, 255, 255, 0.075); }
        .nag-t-slot.selected .nag-t-track {
            background: rgba(251, 191, 36, 0.1);
            box-shadow: inset 0 0 0 1px rgba(251, 191, 36, 0.65);
        }
        .nag-t-day {
            font-size: 10px;
            font-weight: 600;
            color: #475569;
            margin-top: 5px;
            line-height: 1;
        }
        .nag-t-slot:hover .nag-t-day { color: #94a3b8; }
        .nag-t-slot.selected .nag-t-day { color: #fbbf24; }

        /* 3-Card Bento Grid */
        .nag-bento {
            display: grid;
            grid-template-columns: minmax(210px, 3fr) minmax(300px, 5fr) minmax(260px, 4fr);
            gap: 14px;
            margin-bottom: 18px;
            align-items: stretch;
        }
        @media (max-width: 960px) {
            .nag-bento {
                grid-template-columns: 1fr;
            }
        }
        .nag-panel {
            background: rgba(15, 23, 42, 0.38);
            border: 1px solid rgba(255, 255, 255, 0.055);
            border-radius: 12px;
            padding: 16px;
            display: flex;
            flex-direction: column;
            justify-content: space-between;
            min-width: 0;
        }

        /* Text Tabs inside cards */
        .nag-card-hdr {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            padding-bottom: 8px;
            margin-bottom: 12px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.05);
        }
        .nag-text-tabs {
            display: inline-flex;
            align-items: center;
            gap: 14px;
        }
        .nag-text-tab {
            position: relative;
            padding: 2px 0 6px;
            margin-bottom: -9px;
            font-size: 12px;
            font-weight: 600;
            color: #64748b;
            background: transparent;
            border: none;
            cursor: pointer;
            transition: color 0.15s ease;
            white-space: nowrap;
        }
        .nag-text-tab:hover { color: #cbd5e1; }
        .nag-text-tab.active { color: #f8fafc; }
        .nag-text-tab.active::after {
            content: "";
            position: absolute;
            left: 0; right: 0; bottom: 0;
            height: 1.5px;
            border-radius: 2px;
            background: var(--nag-tab-accent, #38bdf8);
        }

        /* Profit Mix Card */
        .nag-mix-total {
            font-size: 22px;
            font-weight: 800;
            color: #f8fafc;
            letter-spacing: -0.02em;
            line-height: 1.15;
            margin: 4px 0 12px;
        }
        .nag-mix-bar {
            width: 100%;
            height: 7px;
            border-radius: 999px;
            background: rgba(255, 255, 255, 0.05);
            overflow: hidden;
            display: flex;
            gap: 2px;
            margin-bottom: 14px;
        }
        .nag-mix-rows {
            display: flex;
            flex-direction: column;
            gap: 7px;
        }
        .nag-mix-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            font-size: 12px;
        }

        /* Donut Card */
        .nag-donut-body {
            display: flex;
            align-items: center;
            gap: 20px;
            flex: 1;
        }
        .nag-donut-ring {
            width: 122px;
            height: 122px;
            border-radius: 50%;
            display: flex;
            align-items: center;
            justify-content: center;
            flex-shrink: 0;
        }
        .nag-donut-hole {
            width: 92px;
            height: 92px;
            border-radius: 50%;
            background: #0c1424;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            box-shadow: inset 0 2px 6px rgba(0, 0, 0, 0.55);
        }
        .nag-donut-legend {
            flex: 1;
            min-width: 0;
            display: flex;
            flex-direction: column;
            gap: 5px;
        }
        .nag-donut-footer {
            margin-top: 12px;
            padding-top: 10px;
            border-top: 1px solid rgba(255, 255, 255, 0.05);
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 8px;
            font-size: 11.5px;
            color: #94a3b8;
        }

        /* Ships Card */
        .nag-ships-grid {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 6px;
            flex: 1;
            align-content: start;
        }
        .nag-ship-chip {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 6px;
            padding: 4px 7px;
            border-radius: 6px;
            background: rgba(255, 255, 255, 0.025);
            border: 1px solid rgba(255, 255, 255, 0.045);
            height: 32px;
            transition: background 0.15s ease, border-color 0.15s ease;
            cursor: default;
            min-width: 0;
        }
        .nag-ship-chip:hover {
            background: rgba(255, 255, 255, 0.06);
            border-color: rgba(255, 255, 255, 0.12);
        }
        .nag-ship-chip.is-zero { opacity: 0.28; }
        .nag-ship-img {
            width: 22px;
            height: 22px;
            border-radius: 3px;
            object-fit: cover;
            border: 1px solid rgba(255, 255, 255, 0.08);
            flex-shrink: 0;
        }
        .nag-ships-footer {
            margin-top: 10px;
            padding-top: 8px;
            border-top: 1px solid rgba(255, 255, 255, 0.04);
            display: flex;
            justify-content: flex-end;
        }
        .nag-quiet-link {
            background: none;
            border: none;
            padding: 0;
            font-size: 11px;
            font-weight: 500;
            color: #64748b;
            cursor: pointer;
            transition: color 0.15s ease;
        }
        .nag-quiet-link:hover { color: #cbd5e1; }
        .nag-quiet-link.active { color: #38bdf8; }

        /* Financial-Grade Profit Table */
        .nag-table-wrap {
            overflow-x: auto;
            border-radius: 12px;
            border: 1px solid rgba(255, 255, 255, 0.055);
            background: rgba(2, 6, 15, 0.26);
        }
        .nag-table {
            width: 100%;
            border-collapse: collapse;
            font-size: 12.5px;
        }
        .nag-table th {
            padding: 10px 13px;
            font-size: 11px;
            font-weight: 600;
            letter-spacing: 0.05em;
            text-transform: uppercase;
            color: #64748b;
            border-bottom: 1px solid rgba(255, 255, 255, 0.07);
            text-align: right;
            white-space: nowrap;
        }
        .nag-table th:first-child { text-align: left; padding-left: 16px; }
        .nag-th-inner {
            display: inline-flex;
            align-items: center;
            justify-content: flex-end;
            gap: 5px;
        }
        .nag-th-icon {
            width: 16px;
            height: 16px;
            border-radius: 3px;
            object-fit: cover;
            opacity: 0.9;
        }
        .nag-table td {
            padding: 10px 13px;
            text-align: right;
            border-bottom: 1px solid rgba(255, 255, 255, 0.035);
            white-space: nowrap;
            font-weight: 500;
        }
        .nag-table td:first-child {
            text-align: left;
            padding-left: 16px;
            color: #e2e8f0;
            font-weight: 600;
        }
        .nag-table tr.nag-row-main:hover td { background: rgba(255, 255, 255, 0.025); }
        .nag-table tr.nag-row-sub td {
            padding-top: 7px;
            padding-bottom: 7px;
            font-size: 12px;
            background: rgba(2, 6, 15, 0.28);
            color: #94a3b8;
        }
        .nag-table tr.nag-row-sub td:first-child {
            padding-left: 40px;
            font-weight: 500;
            color: #94a3b8;
        }
        .nag-table tr.nag-row-grand td {
            padding-top: 12px;
            padding-bottom: 12px;
            background: rgba(255, 255, 255, 0.035);
            border-top: 1px solid rgba(255, 255, 255, 0.11);
            border-bottom: 1px solid rgba(255, 255, 255, 0.11);
            font-size: 13px;
            font-weight: 700;
        }
        .nag-table tr.nag-row-divider td {
            padding: 13px 16px 8px;
            border-bottom: 1px solid rgba(255, 255, 255, 0.05);
            background: transparent;
        }
        .nag-val-muted { color: rgba(148, 163, 184, 0.24) !important; font-weight: 400 !important; }
        .nag-msu-col { color: #f8fafc; font-weight: 700; }
        .nag-chevron {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            width: 14px;
            height: 14px;
            color: #64748b;
            transition: transform 0.16s ease, color 0.15s ease;
            flex-shrink: 0;
        }
        .nag-chevron.open { transform: rotate(90deg); color: #cbd5e1; }

        /* Floating Timeline Tooltip */
        #og-nexus-nag-tooltip {
            position: fixed;
            z-index: 999999;
            pointer-events: none;
            background: rgba(8, 13, 24, 0.96);
            border: 1px solid rgba(148, 163, 184, 0.22);
            border-radius: 9px;
            padding: 9px 12px;
            font-size: 12px;
            color: #e2e8f0;
            box-shadow: 0 14px 32px rgba(0, 0, 0, 0.72);
            min-width: 172px;
            display: none;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
            font-variant-numeric: tabular-nums;
        }
    `;
    document.head.appendChild(style);
}

function getOrCreateFloatingTooltip(): HTMLElement {
    let tip = document.getElementById('og-nexus-nag-tooltip');
    if (!tip) {
        tip = document.createElement('div');
        tip.id = 'og-nexus-nag-tooltip';
        document.body.appendChild(tip);
    }
    return tip;
}

function formatSignedNumber(n: number, decimals: number = 0): string {
    if (n < 0) return `-${formatNumber(Math.abs(n), decimals)}`;
    return formatNumber(n, decimals);
}

function formatCellValue(n: number | null | undefined, color: string): string {
    if (n === null || n === undefined) return '<span class="nag-val-muted">—</span>';
    const rounded = Math.round(n);
    if (rounded === 0) return '<span class="nag-val-muted">0</span>';
    return `<span style="color:${rounded < 0 ? '#f87171' : color};">${formatSignedNumber(rounded, 0)}</span>`;
}

export interface AnalyticsPlayerContext {
    playerId?: string;
    playerName?: string;
    ownedPlanetCoords?: string[];
    rates?: { metal?: number; crystal?: number; deuterium?: number };
}

export function renderAnalyticsTab(
    container: HTMLElement,
    expeditions: any[],
    lifeforms: any[] = [],
    combats: any[] = [],
    debrisHarvests: any[] = [],
    anomalyMissions: any[] = [],
    playerCtx?: AnalyticsPlayerContext
) {
    ensureAnalyticsStyles();
    container.innerHTML = '';

    if (!isPrefsLoaded) {
        isPrefsLoaded = true;
        try {
            chrome.storage.local.get(['nexusAtAGlancePrefsV2'], (res) => {
                const p = res?.nexusAtAGlancePrefsV2 as AnalyticsUiPrefs | undefined;
                if (p) {
                    cachedPrefs = p;
                    if (p.avgWindow) currentAvgWindow = p.avgWindow;
                    if (typeof p.hideEmptyRows === 'boolean') hideEmptyRows = p.hideEmptyRows;
                    if (typeof p.expandExpo === 'boolean') expandedGroups.expo = p.expandExpo;
                    if (typeof p.expandAnomaly === 'boolean') expandedGroups.anomaly = p.expandAnomaly;
                    if (typeof p.showZeroShips === 'boolean') showZeroShips = p.showZeroShips;
                    renderAnalyticsTab(container, expeditions, lifeforms, combats, debrisHarvests, anomalyMissions, playerCtx);
                }
            });
        } catch {
            // Non-extension context fallback
        }
    }

    const rerender = () => renderAnalyticsTab(container, expeditions, lifeforms, combats, debrisHarvests, anomalyMissions, playerCtx);
    const anomalyEvents = extractAnomalyWaveEvents(anomalyMissions, playerCtx?.rates);
    const isAnomalyCombatReport = (c: any) => Boolean(c && (c.isAnomaly || c.anomalyId));
    const isExpeditionCombatReport = (c: any) => Boolean(
        c && !isAnomalyCombatReport(c) && (
            c.isExpedition ||
            String(c.coords || '').trim().endsWith(':16')
        )
    );
    const anomalyCombats = combats.filter(isAnomalyCombatReport);
    const expeditionCombats = combats.filter(isExpeditionCombatReport);
    const regularCombats = combats.filter(c => !isAnomalyCombatReport(c) && !isExpeditionCombatReport(c));

    // 1. Month bounds for the timeline bars
    const mBounds = getMonthBounds(currentReferenceDate);
    const filterByMonth = (items: any[]) => items.filter(item => {
        const tsMs = (Number(item.timestamp) || 0) * 1000;
        return tsMs >= mBounds.startMs && tsMs <= mBounds.endMs;
    });

    const monthExpeditions = filterByMonth(expeditions);
    const monthCombats = filterByMonth(regularCombats);
    const monthDebris = filterByMonth(debrisHarvests);
    const monthAnomalies = filterByMonth(anomalyEvents);

    // 2. Timeframe bounds for active period
    const bounds = getTimeframeBounds(currentTimeframe, currentReferenceDate);
    const startMs = bounds ? bounds.startMs : 0;
    const endMs = bounds ? bounds.endMs : 0;
    const periodLabel = bounds ? bounds.label : 'All Recorded History';

    const filterByTimeframe = (items: any[]) => items.filter(item => {
        if (currentTimeframe === 'ALL') return true;
        const tsMs = (Number(item.timestamp) || 0) * 1000;
        return tsMs >= startMs && tsMs <= endMs;
    });

    const tfExpeditions = filterByTimeframe(expeditions);
    const tfLifeforms = filterByTimeframe(lifeforms);
    const tfCombats = filterByTimeframe(regularCombats);
    const tfAnomalyCombats = filterByTimeframe(anomalyCombats);
    const tfExpeditionCombats = filterByTimeframe(expeditionCombats);
    const tfDebris = filterByTimeframe(debrisHarvests);
    const tfAnomalies = filterByTimeframe(anomalyEvents);

    let earliestTs = Date.now();
    const checkEarliest = (arr: any[]) => {
        arr.forEach(a => {
            if (a.timestamp && a.timestamp * 1000 < earliestTs) earliestTs = a.timestamp * 1000;
        });
    };
    checkEarliest(expeditions);
    checkEarliest(combats);
    checkEarliest(debrisHarvests);
    checkEarliest(anomalyEvents);
    const trackingDays = Math.max(1, Math.ceil((Date.now() - earliestTs) / (1000 * 3600 * 24)));

    const aggregate = processAnalyticsData(
        tfExpeditions,
        monthExpeditions,
        currentReferenceDate,
        trackingDays,
        tfLifeforms,
        tfCombats,
        tfDebris,
        monthCombats,
        monthDebris,
        tfAnomalies,
        monthAnomalies,
        tfAnomalyCombats,
        tfExpeditionCombats,
        playerCtx
    );
    const globalAggregate = processAnalyticsData(
        expeditions,
        expeditions,
        currentReferenceDate,
        trackingDays,
        lifeforms,
        regularCombats,
        debrisHarvests,
        regularCombats,
        debrisHarvests,
        anomalyEvents,
        anomalyEvents,
        anomalyCombats,
        expeditionCombats,
        playerCtx
    );

    const root = document.createElement('div');
    root.className = 'nag-root';

    // =========================================================================
    // ZONE 1: UNIFIED CONTROL, ACTIVE DATE & LEGEND STRIP
    // =========================================================================
    const topBar = document.createElement('div');
    topBar.className = 'nag-topbar';

    const leftCluster = document.createElement('div');
    leftCluster.className = 'nag-topbar-left';

    const tfGroup = document.createElement('div');
    tfGroup.className = 'nag-seg-group';
    (['D', 'W', 'M', 'ALL'] as Timeframe[]).forEach(tf => {
        const btn = document.createElement('button');
        btn.className = `nag-seg-btn ${currentTimeframe === tf ? 'active-cyan' : ''}`;
        btn.textContent = tf;
        btn.onclick = () => {
            currentTimeframe = tf;
            donutTabOverride = null;
            rerender();
        };
        tfGroup.appendChild(btn);
    });
    leftCluster.appendChild(tfGroup);

    const dateNav = document.createElement('div');
    dateNav.className = 'nag-date-nav';

    if (currentTimeframe !== 'ALL') {
        const getStepTitle = (tf: Timeframe, dir: -1 | 1): string => {
            const prefix = dir < 0 ? 'Previous' : 'Next';
            if (tf === 'D') return `${prefix} day`;
            if (tf === 'W') return `${prefix} week`;
            if (tf === 'M') return `${prefix} month`;
            return `${prefix} period`;
        };
        const stepReferenceDate = (dir: -1 | 1) => {
            if (currentTimeframe === 'D') {
                currentReferenceDate.setDate(currentReferenceDate.getDate() + dir);
            } else if (currentTimeframe === 'W') {
                currentReferenceDate.setDate(currentReferenceDate.getDate() + dir * 7);
            } else if (currentTimeframe === 'M') {
                currentReferenceDate = new Date(
                    currentReferenceDate.getFullYear(),
                    currentReferenceDate.getMonth() + dir,
                    1
                );
            }
            donutTabOverride = null;
            rerender();
        };

        const prevBtn = document.createElement('button');
        prevBtn.className = 'nag-nav-btn';
        prevBtn.innerHTML = '&lt;';
        prevBtn.title = getStepTitle(currentTimeframe, -1);
        prevBtn.onclick = () => stepReferenceDate(-1);
        dateNav.appendChild(prevBtn);

        const dateLbl = document.createElement('div');
        dateLbl.className = 'nag-date-label';
        dateLbl.textContent = periodLabel;
        dateNav.appendChild(dateLbl);

        const nextBtn = document.createElement('button');
        nextBtn.className = 'nag-nav-btn';
        nextBtn.innerHTML = '&gt;';
        nextBtn.title = getStepTitle(currentTimeframe, 1);
        nextBtn.onclick = () => stepReferenceDate(1);
        dateNav.appendChild(nextBtn);
    } else {
        const dateLbl = document.createElement('div');
        dateLbl.className = 'nag-date-label';
        dateLbl.textContent = periodLabel;
        dateNav.appendChild(dateLbl);
    }

    const today = new Date();
    const isViewingToday =
        currentTimeframe === 'D' &&
        currentReferenceDate.getFullYear() === today.getFullYear() &&
        currentReferenceDate.getMonth() === today.getMonth() &&
        currentReferenceDate.getDate() === today.getDate();

    if (!isViewingToday) {
        const todayBtn = document.createElement('button');
        todayBtn.className = 'nag-today-btn';
        todayBtn.textContent = 'Today';
        todayBtn.onclick = () => {
            currentTimeframe = 'D';
            currentReferenceDate = new Date();
            donutTabOverride = null;
            rerender();
        };
        dateNav.appendChild(todayBtn);
    }

    leftCluster.appendChild(dateNav);
    topBar.appendChild(leftCluster);

    // Quiet inline timeline legend
    const legend = document.createElement('div');
    legend.className = 'nag-legend';
    legend.innerHTML = `
        <span class="nag-legend-item"><span class="nag-dot" style="background:#38bdf8;"></span>Expeditions</span>
        <span class="nag-legend-item"><span class="nag-dot" style="background:#a855f7;"></span>Anomalies</span>
        <span class="nag-legend-item"><span class="nag-dot" style="background:#f87171;"></span>Combats</span>
        <span class="nag-legend-item"><span class="nag-dot" style="background:#34d399;"></span>Debris</span>
    `;
    topBar.appendChild(legend);
    root.appendChild(topBar);

    // =========================================================================
    // INTEGRATED TIMELINE BAR STRIP
    // =========================================================================
    if (currentTimeframe !== 'ALL') {
        root.appendChild(renderTimelineStrip(aggregate.timeline, rerender));
    } else {
        const spacer = document.createElement('div');
        spacer.style.height = '18px';
        root.appendChild(spacer);
    }

    // =========================================================================
    // ZONE 2: POLISHED 3-CARD BENTO (Profit Mix | Outcome Donut | Ships)
    // =========================================================================
    const bento = document.createElement('div');
    bento.className = 'nag-bento';
    bento.appendChild(renderProfitMixCard(aggregate));
    bento.appendChild(renderOutcomeDonutCard(aggregate, rerender));
    bento.appendChild(renderShipsCard(aggregate, rerender));
    root.appendChild(bento);

    // =========================================================================
    // ZONE 3: FINANCIAL-GRADE COLLAPSIBLE PROFIT TABLE + UNIFIED AVERAGES
    // =========================================================================
    root.appendChild(
        renderTotalsTable(
            aggregate,
            globalAggregate,
            expeditions,
            lifeforms,
            regularCombats,
            anomalyCombats,
            expeditionCombats,
            debrisHarvests,
            anomalyEvents,
            playerCtx,
            rerender
        )
    );

    container.appendChild(root);
}

function classifyResultType(res: string, detail: any): string {
    const rs = res.toLowerCase();
    if (rs.includes('delay') || rs.includes('speedup') || rs.includes('navigation') || rs === 'duration') return 'Duration';
    if (rs.includes('ressources') || rs.includes('resources')) return 'Resources';
    if (rs.includes('shipwrecks') || rs.includes('ships')) return 'Ships';
    if (rs.includes('darkmatter')) return 'Dark Matter';
    if (rs.includes('trader')) return 'Trader';
    if (rs.includes('fleetloss') || rs.includes('fleetlost') || rs.includes('blackhole')) return 'Black hole';
    if (rs.includes('aliens') || rs.includes('pirates') || rs.includes('battle')) return 'Battle';
    if (rs.includes('item')) return 'Item';
    if (rs.includes('nothing') || rs.includes('none')) return 'Nothing';

    if (detail) {
        if (detail.shipsFound || detail.shipswrecks || detail.technologiesgained) return 'Ships';
        if (detail.metal || detail.crystal || detail.deuterium) return 'Resources';
    }

    return 'Nothing';
}

function processAnalyticsData(
    tfExp: any[],
    monthExp: any[],
    refDate: Date,
    trackingDays: number,
    tfLf: any[] = [],
    tfCombats: any[] = [],
    tfDebris: any[] = [],
    monthCombats: any[] = [],
    monthDebris: any[] = [],
    tfAnomalies: AnomalyWaveEvent[] = [],
    monthAnomalies: AnomalyWaveEvent[] = [],
    tfAnomalyCombats: any[] = [],
    tfExpeditionCombats: any[] = [],
    playerCtx?: AnalyticsPlayerContext
): AnalyticsDataAggregate {
    const { rates: resolvedRates, cMult, dMult } = getMsuMultipliers(playerCtx?.rates);
    const aggregate: AnalyticsDataAggregate = {
        totalExpeditions: tfExp.length,
        totalCombats: tfCombats.length,
        totalDebris: tfDebris.length,
        totalAnomalies: tfAnomalies.length,
        anomalyResEvents: 0,
        anomalyShipEvents: 0,
        anomalyLithiumSpent: 0,
        categories: {},
        anomalyCategories: {},
        expeditionsResources: { metal: 0, crystal: 0, deuterium: 0, msu: 0, darkMatter: 0, artifacts: 0 },
        combatsResources: { metal: 0, crystal: 0, deuterium: 0, msu: 0, darkMatter: 0, artifacts: 0 },
        debrisResources: { metal: 0, crystal: 0, deuterium: 0, msu: 0, darkMatter: 0, artifacts: 0 },
        anomalyResources: { metal: 0, crystal: 0, deuterium: 0, msu: 0, artifacts: 0 },
        anomalyShips: { metal: 0, crystal: 0, deuterium: 0, msu: 0 },
        anomalyCombatLosses: { events: 0, metal: 0, crystal: 0, deuterium: 0, msu: 0 },
        expeditionCombatLosses: { events: 0, metal: 0, crystal: 0, deuterium: 0, msu: 0 },
        shipsMap: {},
        anomalyShipsMap: {},
        timeline: [],
        trackingDays,
        rates: resolvedRates,
    };

    const daysInMonth = new Date(refDate.getFullYear(), refDate.getMonth() + 1, 0).getDate();
    aggregate.timeline = Array.from({ length: daysInMonth }, () => ({
        expeditions: 0,
        combats: 0,
        debris: 0,
        anomalies: 0,
        total: 0,
    }));

    const processMonthTimeline = (items: any[], type: 'expeditions' | 'combats' | 'debris' | 'anomalies') => {
        items.forEach(item => {
            const date = new Date(item.timestamp * 1000);
            const idx = date.getDate() - 1;
            if (idx >= 0 && idx < daysInMonth) {
                aggregate.timeline[idx][type]++;
                aggregate.timeline[idx].total++;
            }
        });
    };

    processMonthTimeline(monthExp, 'expeditions');
    processMonthTimeline(monthCombats, 'combats');
    processMonthTimeline(monthDebris, 'debris');
    processMonthTimeline(monthAnomalies, 'anomalies');

    tfExp.forEach(exp => {
        const type = classifyResultType(exp.result || '', exp.resultDetails);
        aggregate.categories[type] = (aggregate.categories[type] || 0) + 1;

        const det = exp.resultDetails;
        if (det && typeof det === 'object') {
            if (type === 'Resources') {
                aggregate.expeditionsResources.metal += det.metal || 0;
                aggregate.expeditionsResources.crystal += det.crystal || 0;
                aggregate.expeditionsResources.deuterium += det.deuterium || 0;
                aggregate.expeditionsResources.msu += (det.metal || 0) + (det.crystal || 0) * cMult + (det.deuterium || 0) * dMult;
            }
            if (type === 'Dark Matter' || det.darkMatter) {
                aggregate.expeditionsResources.darkMatter += det.darkmatter || det.darkMatter || 0;
            }
            if (det.artifacts) {
                aggregate.expeditionsResources.artifacts += det.artifacts;
            }

            if (type === 'Ships') {
                Object.keys(det).forEach(k => {
                    const id = parseInt(k, 10);
                    if (!isNaN(id) && id >= 200 && id <= 220) {
                        const amount = typeof det[k] === 'object' && det[k] !== null && 'amount' in det[k]
                            ? parseInt(det[k].amount, 10)
                            : parseInt(det[k], 10);
                        if (!isNaN(amount) && amount > 0) {
                            aggregate.shipsMap[id] = (aggregate.shipsMap[id] || 0) + amount;
                        }
                    }
                });
            }
        }
    });

    tfLf.forEach(disc => {
        if (disc.discoveryType === 'artifacts') {
            aggregate.expeditionsResources.artifacts += disc.artifactsFound || 0;
        }
    });

    tfCombats.forEach(combat => {
        const ev = evaluatePlayerCombatOutcome(
            combat,
            playerCtx?.playerId,
            playerCtx?.playerName,
            playerCtx?.ownedPlanetCoords,
            resolvedRates
        );
        aggregate.combatsResources.metal += ev.netMetal;
        aggregate.combatsResources.crystal += ev.netCrystal;
        aggregate.combatsResources.deuterium += ev.netDeuterium;
        aggregate.combatsResources.msu += ev.netMsu;
    });

    tfDebris.forEach(harvest => {
        const res = harvest.recycledResources || {};
        aggregate.debrisResources.metal += res.metal || 0;
        aggregate.debrisResources.crystal += res.crystal || 0;
        aggregate.debrisResources.deuterium += res.deuterium || 0;
        aggregate.debrisResources.msu += (res.metal || 0) + (res.crystal || 0) * cMult + (res.deuterium || 0) * dMult;
    });

    tfAnomalies.forEach(ev => {
        if (ev.hasResources) aggregate.anomalyResEvents++;
        if (ev.hasShips) aggregate.anomalyShipEvents++;
        aggregate.anomalyLithiumSpent += ev.lithiumCost || 0;
        aggregate.anomalyCategories[ev.category] = (aggregate.anomalyCategories[ev.category] || 0) + 1;

        aggregate.anomalyResources.metal += ev.metal;
        aggregate.anomalyResources.crystal += ev.crystal;
        aggregate.anomalyResources.deuterium += ev.deuterium;
        aggregate.anomalyResources.msu += ev.resMsu;
        aggregate.anomalyResources.artifacts += ev.artifacts;

        aggregate.anomalyShips.metal += ev.shipMetal;
        aggregate.anomalyShips.crystal += ev.shipCrystal;
        aggregate.anomalyShips.deuterium += ev.shipDeuterium;
        aggregate.anomalyShips.msu += ev.shipMsu;

        Object.entries(ev.shipCounts).forEach(([sidStr, cnt]) => {
            const sid = parseInt(sidStr, 10);
            if (!isNaN(sid) && cnt > 0) {
                aggregate.anomalyShipsMap[sid] = (aggregate.anomalyShipsMap[sid] || 0) + cnt;
            }
        });
    });

    tfAnomalyCombats.forEach(combat => {
        const b = evaluatePlayerCombatOutcome(
            combat,
            playerCtx?.playerId,
            playerCtx?.playerName,
            playerCtx?.ownedPlanetCoords,
            resolvedRates
        );
        aggregate.anomalyCombatLosses.events += 1;
        aggregate.anomalyCombatLosses.metal += b.playerLossesMetal;
        aggregate.anomalyCombatLosses.crystal += b.playerLossesCrystal;
        aggregate.anomalyCombatLosses.deuterium += b.playerLossesDeuterium;
        aggregate.anomalyCombatLosses.msu += b.playerLossesMsu;
    });

    tfExpeditionCombats.forEach(combat => {
        const ev = evaluatePlayerCombatOutcome(
            combat,
            playerCtx?.playerId,
            playerCtx?.playerName,
            playerCtx?.ownedPlanetCoords,
            resolvedRates
        );
        aggregate.expeditionCombatLosses.events += 1;
        aggregate.expeditionCombatLosses.metal += ev.playerLossesMetal;
        aggregate.expeditionCombatLosses.crystal += ev.playerLossesCrystal;
        aggregate.expeditionCombatLosses.deuterium += ev.playerLossesDeuterium;
        aggregate.expeditionCombatLosses.msu += ev.playerLossesMsu;
    });

    return aggregate;
}

function getMonthBounds(refDate: Date) {
    const start = new Date(refDate.getFullYear(), refDate.getMonth(), 1, 0, 0, 0, 0);
    const end = new Date(refDate.getFullYear(), refDate.getMonth() + 1, 0, 23, 59, 59, 999);
    return { startMs: start.getTime(), endMs: end.getTime() };
}

function getTimeframeBounds(tf: Timeframe, refDate: Date) {
    const d = new Date(refDate.getTime());
    const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    if (tf === 'M') {
        d.setDate(1);
        d.setHours(0, 0, 0, 0);
        const startMs = d.getTime();
        const end = new Date(d.getFullYear(), d.getMonth() + 1, 0, 23, 59, 59, 999);
        return { startMs, endMs: end.getTime(), label: `${monthNames[d.getMonth()]} ${d.getFullYear()}` };
    }
    if (tf === 'W') {
        const day = d.getDay() || 7;
        if (day !== 1) d.setHours(-24 * (day - 1));
        d.setHours(0, 0, 0, 0);
        const startMs = d.getTime();
        const end = new Date(d.getTime() + 6 * 24 * 60 * 60 * 1000);
        end.setHours(23, 59, 59, 999);
        return {
            startMs,
            endMs: end.getTime(),
            label: `${shortMonths[d.getMonth()]} ${d.getDate()} – ${shortMonths[end.getMonth()]} ${end.getDate()}, ${end.getFullYear()}`,
        };
    }
    if (tf === 'D') {
        d.setHours(0, 0, 0, 0);
        const startMs = d.getTime();
        d.setHours(23, 59, 59, 999);
        return { startMs, endMs: d.getTime(), label: `${monthNames[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}` };
    }
    return null;
}

function renderTimelineStrip(
    timeline: AnalyticsDataAggregate['timeline'],
    rerender: () => void
): HTMLElement {
    const maxVal = Math.max(...timeline.map(t => t.total), 1);
    const bounds = getTimeframeBounds(currentTimeframe, currentReferenceDate);
    const tip = getOrCreateFloatingTooltip();
    const shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const mName = shortMonths[currentReferenceDate.getMonth()];
    const year = currentReferenceDate.getFullYear();

    const strip = document.createElement('div');
    strip.className = 'nag-timeline';

    timeline.forEach((val, idx) => {
        const dayNum = idx + 1;
        const barDate = new Date(year, currentReferenceDate.getMonth(), dayNum);
        const barTs = barDate.getTime();

        let inBounds = false;
        if (bounds && currentTimeframe !== 'ALL') {
            const s = new Date(bounds.startMs);
            s.setHours(0, 0, 0, 0);
            const e = new Date(bounds.endMs);
            e.setHours(23, 59, 59, 999);
            inBounds = barTs >= s.getTime() && barTs <= e.getTime();
        }

        const pct = (val.total / maxVal) * 100;
        const slot = document.createElement('div');
        slot.className = `nag-t-slot ${inBounds ? 'selected' : ''}`;

        let segs = '';
        if (val.total > 0) {
            [
                { c: val.expeditions, bg: '#38bdf8' },
                { c: val.anomalies || 0, bg: '#a855f7' },
                { c: val.combats, bg: '#f87171' },
                { c: val.debris, bg: '#34d399' },
            ].forEach(seg => {
                if (seg.c > 0) {
                    segs += `<div style="width:100%; height:${(seg.c / val.total) * 100}%; background:${seg.bg};"></div>`;
                }
            });
        }

        slot.innerHTML = `
            <div class="nag-t-track">
                <div style="width:100%; height:${pct}%; display:flex; flex-direction:column-reverse; border-radius:2px; overflow:hidden; transition:height 0.25s;">${segs}</div>
            </div>
            <div class="nag-t-day">${dayNum}</div>
        `;

        slot.addEventListener('mouseenter', (e) => {
            tip.innerHTML = `
                <div style="font-weight:600; color:#f1f5f9; margin-bottom:6px; padding-bottom:5px; border-bottom:1px solid rgba(255,255,255,0.09);">
                    ${mName} ${dayNum}, ${year} · <span style="color:#94a3b8;">${val.total} events</span>
                </div>
                <div style="display:flex; flex-direction:column; gap:4px; font-size:11.5px;">
                    <div style="display:flex; justify-content:space-between; gap:18px;">
                        <span style="color:#94a3b8; display:flex; align-items:center; gap:6px;"><span class="nag-dot" style="background:#38bdf8;"></span>Expeditions</span>
                        <strong style="color:#f8fafc;">${val.expeditions}</strong>
                    </div>
                    <div style="display:flex; justify-content:space-between; gap:18px;">
                        <span style="color:#94a3b8; display:flex; align-items:center; gap:6px;"><span class="nag-dot" style="background:#a855f7;"></span>Anomalies</span>
                        <strong style="color:#f8fafc;">${val.anomalies || 0}</strong>
                    </div>
                    <div style="display:flex; justify-content:space-between; gap:18px;">
                        <span style="color:#94a3b8; display:flex; align-items:center; gap:6px;"><span class="nag-dot" style="background:#f87171;"></span>Combats</span>
                        <strong style="color:#f8fafc;">${val.combats}</strong>
                    </div>
                    <div style="display:flex; justify-content:space-between; gap:18px;">
                        <span style="color:#94a3b8; display:flex; align-items:center; gap:6px;"><span class="nag-dot" style="background:#34d399;"></span>Debris</span>
                        <strong style="color:#f8fafc;">${val.debris}</strong>
                    </div>
                </div>
            `;
            tip.style.display = 'block';
            tip.style.left = Math.min(window.innerWidth - 195, e.clientX + 14) + 'px';
            tip.style.top = Math.max(12, e.clientY - 118) + 'px';
        });
        slot.addEventListener('mousemove', (e) => {
            tip.style.left = Math.min(window.innerWidth - 195, e.clientX + 14) + 'px';
            tip.style.top = Math.max(12, e.clientY - 118) + 'px';
        });
        slot.addEventListener('mouseleave', () => {
            tip.style.display = 'none';
        });
        slot.onclick = () => {
            tip.style.display = 'none';
            currentTimeframe = 'D';
            currentReferenceDate = new Date(year, currentReferenceDate.getMonth(), dayNum);
            donutTabOverride = null;
            rerender();
        };

        strip.appendChild(slot);
    });

    return strip;
}

function renderProfitMixCard(ag: AnalyticsDataAggregate): HTMLElement {
    const card = document.createElement('div');
    card.className = 'nag-panel';

    const shipRes = getExpeditionShipsResources(ag.shipsMap, ag.rates);
    const expoMsu = ag.expeditionsResources.msu + shipRes.msu - ag.expeditionCombatLosses.msu;
    const anomMsu = ag.anomalyResources.msu + ag.anomalyShips.msu - ag.anomalyCombatLosses.msu;
    const combMsu = ag.combatsResources.msu;
    const debMsu = ag.debrisResources.msu;
    const totalMsu = expoMsu + anomMsu + combMsu + debMsu;
    const sources = [
        { label: 'Expeditions (Net)', msu: expoMsu, color: '#38bdf8' },
        { label: 'Anomalies (Net)', msu: anomMsu, color: '#a855f7' },
        { label: 'Combats', msu: combMsu, color: '#f87171' },
        { label: 'Debris Fields', msu: debMsu, color: '#34d399' },
    ];
    const positiveSum = Math.max(1, sources.reduce((sum, s) => sum + Math.max(0, s.msu), 0));
    const totalEvents = ag.totalExpeditions + ag.totalAnomalies + ag.totalCombats + ag.totalDebris;

    const barSegs = sources
        .filter(s => s.msu > 0)
        .map(s => `<div style="width:${(s.msu / positiveSum) * 100}%; background:${s.color}; height:100%;"></div>`)
        .join('');

    card.innerHTML = `
        <div>
            <div style="display:flex; align-items:baseline; justify-content:space-between; gap:8px;">
                <span style="font-size:12px; font-weight:600; color:#94a3b8;">Profit Mix</span>
                <span style="font-size:11px; color:#64748b;">${formatExactNumber(totalEvents)} events</span>
            </div>
            <div class="nag-mix-total" style="color:${totalMsu < 0 ? '#f87171' : '#f8fafc'};">
                ${Math.round(totalMsu) !== 0 ? formatSignedNumber(Math.round(totalMsu), 0) : '0'}
                <span style="font-size:11.5px; font-weight:600; color:#64748b; margin-left:3px;">MSU</span>
            </div>
            <div class="nag-mix-bar">
                ${barSegs || '<div style="width:100%; height:100%; background:rgba(255,255,255,0.04);"></div>'}
            </div>
        </div>
        <div class="nag-mix-rows">
            ${sources.map(s => {
                const pct = s.msu > 0 ? Math.round((s.msu / positiveSum) * 100) : 0;
                const isZero = Math.round(s.msu) === 0;
                const valColor = s.msu < 0 ? '#f87171' : '#f1f5f9';
                return `
                    <div class="nag-mix-row" style="${isZero ? 'opacity:0.35;' : ''}">
                        <span style="display:inline-flex; align-items:center; gap:7px; color:#cbd5e1;">
                            <span class="nag-dot" style="background:${s.color};"></span>
                            ${s.label}
                        </span>
                        <span style="display:inline-flex; align-items:baseline; gap:8px;">
                            <strong style="color:${valColor};">${isZero ? '0' : formatSignedNumber(Math.round(s.msu), 0)}</strong>
                            <span style="font-size:11px; color:#64748b; width:30px; text-align:right;">${pct}%</span>
                        </span>
                    </div>
                `;
            }).join('')}
        </div>
    `;

    return card;
}

function renderOutcomeDonutCard(ag: AnalyticsDataAggregate, rerender: () => void): HTMLElement {
    const card = document.createElement('div');
    card.className = 'nag-panel';

    const shipRes = getExpeditionShipsResources(ag.shipsMap, ag.rates);
    const expoMsu = ag.expeditionsResources.msu + shipRes.msu - ag.expeditionCombatLosses.msu;
    const anomMsu = ag.anomalyResources.msu + ag.anomalyShips.msu - ag.anomalyCombatLosses.msu;

    // Auto-select whichever source has higher Gross Yield unless user explicitly clicked a tab
    const activeTab: DonutTab = donutTabOverride ?? (anomMsu > expoMsu ? 'anomaly' : 'expo');
    const isAnom = activeTab === 'anomaly';

    const total = isAnom ? ag.totalAnomalies : ag.totalExpeditions;
    const subLabel = isAnom ? 'Waves' : 'Expeditions';
    const sortedEntries = Object.entries(isAnom ? ag.anomalyCategories : ag.categories).sort((a, b) => b[1] - a[1]);

    let conicGradients = '';
    let currPct = 0;
    sortedEntries.forEach(([cat, val]) => {
        const pct = (val / Math.max(total, 1)) * 100;
        const color = isAnom ? (ANOMALY_CAT_COLORS[cat] || '#a855f7') : (CATEGORY_COLORS[cat] || '#94a3b8');
        if (conicGradients.length > 0) conicGradients += ', ';
        conicGradients += `${color} ${currPct}% ${currPct + pct}%`;
        currPct += pct;
    });
    if (!conicGradients) conicGradients = 'rgba(255,255,255,0.06) 0% 100%';

    const legendHTML = total === 0
        ? `<div style="font-size:12px; color:#64748b; padding:12px 0;">No ${isAnom ? 'anomaly waves' : 'expeditions'} recorded for this period.</div>`
        : sortedEntries.map(([cat, val]) => {
            const pctl = ((val / Math.max(total, 1)) * 100).toFixed(1);
            const color = isAnom ? (ANOMALY_CAT_COLORS[cat] || '#a855f7') : (CATEGORY_COLORS[cat] || '#94a3b8');
            const iconRaw = isAnom ? (ANOMALY_CAT_ICONS[cat] || '') : (CATEGORY_ICONS[cat] || '');
            return `
                <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:12px;">
                    <span style="display:inline-flex; align-items:center; gap:7px; color:#cbd5e1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                        <span style="color:${color}; display:inline-flex; flex-shrink:0;">${iconRaw}</span>
                        <span style="overflow:hidden; text-overflow:ellipsis;">${cat}</span>
                    </span>
                    <span style="display:inline-flex; align-items:baseline; gap:10px; flex-shrink:0;">
                        <strong style="color:#f8fafc;">${formatExactNumber(val)}</strong>
                        <span style="font-size:11px; color:#64748b; width:38px; text-align:right;">${pctl}%</span>
                    </span>
                </div>
            `;
        }).join('');

    let footerHTML = '';
    if (total > 0) {
        if (isAnom) {
            const effText = ag.anomalyLithiumSpent > 0
                ? `${(anomMsu / ag.anomalyLithiumSpent).toFixed(1)} MSU/Li`
                : `${formatSignedNumber(Math.round(anomMsu / Math.max(1, total)), 0)} MSU/wave`;
            footerHTML = `
                <div class="nag-donut-footer">
                    <span>Net Yield <strong style="color:${anomMsu < 0 ? '#f87171' : '#f8fafc'}; margin-left:4px;">${formatSignedNumber(Math.round(anomMsu), 0)} MSU</strong></span>
                    <span>Efficiency <strong style="color:#d8b4fe; margin-left:4px;">${effText}</strong></span>
                </div>
            `;
        } else {
            const effPerWave = formatSignedNumber(Math.round(expoMsu / Math.max(1, total)), 0);
            footerHTML = `
                <div class="nag-donut-footer">
                    <span>Net Yield <strong style="color:${expoMsu < 0 ? '#f87171' : '#f8fafc'}; margin-left:4px;">${formatSignedNumber(Math.round(expoMsu), 0)} MSU</strong></span>
                    <span>Efficiency <strong style="color:${expoMsu < 0 ? '#f87171' : '#38bdf8'}; margin-left:4px;">${effPerWave} MSU/wave</strong></span>
                </div>
            `;
        }
    }

    card.innerHTML = `
        <div class="nag-card-hdr">
            <div class="nag-text-tabs">
                <button class="nag-text-tab ${!isAnom ? 'active' : ''}" style="--nag-tab-accent:#38bdf8;" data-dtab="expo">
                    Expeditions <span style="color:#64748b; font-weight:500; margin-left:2px;">${formatExactNumber(ag.totalExpeditions)}</span>
                </button>
                <button class="nag-text-tab ${isAnom ? 'active' : ''}" style="--nag-tab-accent:#a855f7;" data-dtab="anomaly">
                    Anomalies <span style="color:#64748b; font-weight:500; margin-left:2px;">${formatExactNumber(ag.totalAnomalies)}</span>
                </button>
            </div>
            <span style="font-size:11px; color:#64748b;">Outcomes</span>
        </div>
        <div class="nag-donut-body">
            <div class="nag-donut-ring" style="background:conic-gradient(${conicGradients});">
                <div class="nag-donut-hole">
                    <div style="font-size:18px; font-weight:800; color:#f8fafc; line-height:1.1;">${formatExactNumber(total)}</div>
                    <div style="font-size:10.5px; color:#64748b; margin-top:2px;">${subLabel}</div>
                </div>
            </div>
            <div class="nag-donut-legend">${legendHTML}</div>
        </div>
        ${footerHTML}
    `;

    card.querySelectorAll('[data-dtab]').forEach(btn => {
        (btn as HTMLButtonElement).onclick = () => {
            donutTabOverride = (btn as HTMLElement).dataset.dtab as DonutTab;
            rerender();
        };
    });

    return card;
}

function renderShipsCard(ag: AnalyticsDataAggregate, rerender: () => void): HTMLElement {
    const card = document.createElement('div');
    card.className = 'nag-panel';

    const expoShipRes = getExpeditionShipsResources(ag.shipsMap, ag.rates);
    const shipMsu = currentShipTab === 'expo'
        ? expoShipRes.msu
        : currentShipTab === 'anomaly'
            ? ag.anomalyShips.msu
            : (expoShipRes.msu + ag.anomalyShips.msu);

    const counts: Record<number, number> = {};
    SHIP_ORDER.forEach(id => {
        const e = ag.shipsMap[id] || 0;
        const a = ag.anomalyShipsMap[id] || 0;
        counts[id] = currentShipTab === 'expo' ? e : currentShipTab === 'anomaly' ? a : (e + a);
    });

    const nonZeroIds = SHIP_ORDER.filter(id => counts[id] > 0);
    const zeroCount = SHIP_ORDER.length - nonZeroIds.length;
    const displayIds = showZeroShips ? SHIP_ORDER : nonZeroIds;

    const getShipDotColor = (shipId: number): string => {
        if (shipId === 202 || shipId === 203 || shipId === 210 || shipId === 219 || shipId === 208 || shipId === 209) return '#38bdf8';
        if (shipId === 204 || shipId === 205 || shipId === 206) return '#fbbf24';
        return '#f87171';
    };

    const gridHTML = displayIds.length === 0
        ? `<div style="grid-column:1/-1; font-size:12px; color:#64748b; text-align:center; padding:26px 0;">No reward ships for this source.</div>`
        : displayIds.map(shipId => {
            const count = counts[shipId] || 0;
            const eCnt = ag.shipsMap[shipId] || 0;
            const aCnt = ag.anomalyShipsMap[shipId] || 0;
            const isZero = count === 0;
            const shipInfo = SHIP_DATA.find(s => s.id === shipId);
            const sName = shipInfo ? shipInfo.name : `Ship ${shipId}`;
            const sIcon = shipInfo?.icon ? chrome.runtime.getURL(shipInfo.icon) : '';
            const dotColor = getShipDotColor(shipId);
            const tooltip = currentShipTab === 'all' && aCnt > 0
                ? `${sName}: ${count.toLocaleString()} (Expo: ${eCnt.toLocaleString()} · Anomaly: ${aCnt.toLocaleString()})`
                : `${sName}: ${count.toLocaleString()}`;

            return `
                <div class="nag-ship-chip ${isZero ? 'is-zero' : ''}" title="${tooltip}">
                    <div style="display:flex; align-items:center; gap:6px; min-width:0;">
                        ${sIcon
                            ? `<img class="nag-ship-img" src="${sIcon}" alt="${sName}" style="${isZero ? 'filter:grayscale(0.85);' : ''}" />`
                            : `<span class="nag-dot" style="background:${dotColor};"></span>`}
                    </div>
                    <div style="display:flex; align-items:center; gap:5px; min-width:0;">
                        ${currentShipTab === 'all' && aCnt > 0 ? '<span class="nag-dot" style="width:5px; height:5px; background:#a855f7;" title="Includes Anomaly reward ships"></span>' : ''}
                        <span style="font-size:12px; font-weight:700; color:${isZero ? '#64748b' : '#f1f5f9'}; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                            ${formatNumber(count)}
                        </span>
                    </div>
                </div>
            `;
        }).join('');

    card.innerHTML = `
        <div class="nag-card-hdr">
            <div class="nag-text-tabs">
                <button class="nag-text-tab ${currentShipTab === 'all' ? 'active' : ''}" style="--nag-tab-accent:#38bdf8;" data-stab="all">Ships</button>
                <button class="nag-text-tab ${currentShipTab === 'expo' ? 'active' : ''}" style="--nag-tab-accent:#38bdf8;" data-stab="expo">Expo</button>
                <button class="nag-text-tab ${currentShipTab === 'anomaly' ? 'active' : ''}" style="--nag-tab-accent:#a855f7;" data-stab="anomaly">Anom</button>
            </div>
            <span style="font-size:12px; font-weight:600; color:#cbd5e1;">
                ${shipMsu > 0 ? formatNumber(Math.round(shipMsu), 0) : '0'} <span style="font-size:10.5px; color:#64748b; font-weight:500;">MSU</span>
            </span>
        </div>
        <div class="nag-ships-grid">${gridHTML}</div>
        ${zeroCount > 0 ? `
            <div class="nag-ships-footer">
                <button class="nag-quiet-link" data-role="toggle-zeros">
                    ${showZeroShips ? 'Hide empty ships' : `Show ${zeroCount} empty ship types`}
                </button>
            </div>
        ` : ''}
    `;

    card.querySelectorAll('[data-stab]').forEach(btn => {
        (btn as HTMLButtonElement).onclick = () => {
            currentShipTab = (btn as HTMLElement).dataset.stab as ShipTab;
            rerender();
        };
    });
    const tz = card.querySelector('[data-role="toggle-zeros"]') as HTMLButtonElement | null;
    if (tz) {
        tz.onclick = () => {
            showZeroShips = !showZeroShips;
            saveUiPrefs();
            rerender();
        };
    }

    return card;
}

interface ProfitRowSpec {
    title: string;
    dot?: string;
    tier?: 'main' | 'sub' | 'grand';
    expandKey?: 'expo' | 'anomaly';
    events: number;
    metal: number;
    crystal: number;
    deuterium: number;
    msu: number;
    dm: number | null;
    artifacts: number | null;
}

function renderTotalsTable(
    ag: AnalyticsDataAggregate,
    globalAg: AnalyticsDataAggregate,
    expeditions: any[],
    lifeforms: any[],
    combats: any[],
    anomalyCombats: any[],
    expeditionCombats: any[],
    debrisHarvests: any[],
    anomalyEvents: AnomalyWaveEvent[],
    playerCtx: AnalyticsPlayerContext | undefined,
    rerender: () => void
): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'nag-table-wrap';

    // Calm high-contrast resource colors
    const C_METAL = '#e2a366';
    const C_CRYSTAL = '#7cc4eb';
    const C_DEUT = '#6dd18a';
    const C_DM = '#c4a1f5';
    const C_ART = '#e6c56c';

    // Current period aggregates
    const expoShipRes = getExpeditionShipsResources(ag.shipsMap, ag.rates);
    const expoTot = {
        events: (ag.categories['Resources'] || 0) + (ag.categories['Ships'] || 0),
        metal: ag.expeditionsResources.metal + expoShipRes.metal - ag.expeditionCombatLosses.metal,
        crystal: ag.expeditionsResources.crystal + expoShipRes.crystal - ag.expeditionCombatLosses.crystal,
        deuterium: ag.expeditionsResources.deuterium + expoShipRes.deuterium - ag.expeditionCombatLosses.deuterium,
        msu: ag.expeditionsResources.msu + expoShipRes.msu - ag.expeditionCombatLosses.msu,
        dm: ag.expeditionsResources.darkMatter,
        artifacts: ag.expeditionsResources.artifacts,
    };
    const anomTot = {
        events: ag.totalAnomalies,
        metal: ag.anomalyResources.metal + ag.anomalyShips.metal - ag.anomalyCombatLosses.metal,
        crystal: ag.anomalyResources.crystal + ag.anomalyShips.crystal - ag.anomalyCombatLosses.crystal,
        deuterium: ag.anomalyResources.deuterium + ag.anomalyShips.deuterium - ag.anomalyCombatLosses.deuterium,
        msu: ag.anomalyResources.msu + ag.anomalyShips.msu - ag.anomalyCombatLosses.msu,
        dm: null as number | null,
        artifacts: ag.anomalyResources.artifacts,
    };
    const grand = {
        events: ag.totalExpeditions + ag.totalAnomalies + ag.totalCombats + ag.totalDebris,
        metal: expoTot.metal + anomTot.metal + ag.combatsResources.metal + ag.debrisResources.metal,
        crystal: expoTot.crystal + anomTot.crystal + ag.combatsResources.crystal + ag.debrisResources.crystal,
        deuterium: expoTot.deuterium + anomTot.deuterium + ag.combatsResources.deuterium + ag.debrisResources.deuterium,
        msu: expoTot.msu + anomTot.msu + ag.combatsResources.msu + ag.debrisResources.msu,
        dm: expoTot.dm,
        artifacts: expoTot.artifacts + anomTot.artifacts,
    };

    // Averages computation for selected window (7D | 30D | ALL)
    const nowSec = Date.now() / 1000;
    const buildWindowAvg = (win: AvgWindow) => {
        if (win === 'ALL') {
            const d = Math.max(1, globalAg.trackingDays);
            const gShip = getExpeditionShipsResources(globalAg.shipsMap, globalAg.rates);
            return {
                expo: {
                    events: globalAg.totalExpeditions / d,
                    metal: (globalAg.expeditionsResources.metal + gShip.metal - globalAg.expeditionCombatLosses.metal) / d,
                    crystal: (globalAg.expeditionsResources.crystal + gShip.crystal - globalAg.expeditionCombatLosses.crystal) / d,
                    deuterium: (globalAg.expeditionsResources.deuterium + gShip.deuterium - globalAg.expeditionCombatLosses.deuterium) / d,
                    msu: (globalAg.expeditionsResources.msu + gShip.msu - globalAg.expeditionCombatLosses.msu) / d,
                    dm: globalAg.expeditionsResources.darkMatter / d,
                    artifacts: globalAg.expeditionsResources.artifacts / d,
                },
                anomaly: {
                    events: globalAg.totalAnomalies / d,
                    metal: (globalAg.anomalyResources.metal + globalAg.anomalyShips.metal - globalAg.anomalyCombatLosses.metal) / d,
                    crystal: (globalAg.anomalyResources.crystal + globalAg.anomalyShips.crystal - globalAg.anomalyCombatLosses.crystal) / d,
                    deuterium: (globalAg.anomalyResources.deuterium + globalAg.anomalyShips.deuterium - globalAg.anomalyCombatLosses.deuterium) / d,
                    msu: (globalAg.anomalyResources.msu + globalAg.anomalyShips.msu - globalAg.anomalyCombatLosses.msu) / d,
                    dm: null as number | null,
                    artifacts: globalAg.anomalyResources.artifacts / d,
                },
                combat: {
                    events: globalAg.totalCombats / d,
                    metal: globalAg.combatsResources.metal / d,
                    crystal: globalAg.combatsResources.crystal / d,
                    deuterium: globalAg.combatsResources.deuterium / d,
                    msu: globalAg.combatsResources.msu / d,
                    dm: null as number | null,
                    artifacts: null as number | null,
                },
                all: {
                    events: (globalAg.totalExpeditions + globalAg.totalAnomalies + globalAg.totalCombats + globalAg.totalDebris) / d,
                    metal: (globalAg.expeditionsResources.metal + gShip.metal - globalAg.expeditionCombatLosses.metal + globalAg.anomalyResources.metal + globalAg.anomalyShips.metal - globalAg.anomalyCombatLosses.metal + globalAg.combatsResources.metal + globalAg.debrisResources.metal) / d,
                    crystal: (globalAg.expeditionsResources.crystal + gShip.crystal - globalAg.expeditionCombatLosses.crystal + globalAg.anomalyResources.crystal + globalAg.anomalyShips.crystal - globalAg.anomalyCombatLosses.crystal + globalAg.combatsResources.crystal + globalAg.debrisResources.crystal) / d,
                    deuterium: (globalAg.expeditionsResources.deuterium + gShip.deuterium - globalAg.expeditionCombatLosses.deuterium + globalAg.anomalyResources.deuterium + globalAg.anomalyShips.deuterium - globalAg.anomalyCombatLosses.deuterium + globalAg.combatsResources.deuterium + globalAg.debrisResources.deuterium) / d,
                    msu: (globalAg.expeditionsResources.msu + gShip.msu - globalAg.expeditionCombatLosses.msu + globalAg.anomalyResources.msu + globalAg.anomalyShips.msu - globalAg.anomalyCombatLosses.msu + globalAg.combatsResources.msu + globalAg.debrisResources.msu) / d,
                    dm: globalAg.expeditionsResources.darkMatter / d,
                    artifacts: (globalAg.expeditionsResources.artifacts + globalAg.anomalyResources.artifacts) / d,
                },
            };
        }
        const days = win === '7D' ? 7 : 30;
        const cutoff = nowSec - days * 24 * 3600;
        const wDays = Math.max(1, Math.min(days, globalAg.trackingDays));
        const wAg = processAnalyticsData(
            expeditions.filter(e => e.timestamp >= cutoff),
            [],
            currentReferenceDate,
            wDays,
            lifeforms.filter(l => l.timestamp >= cutoff),
            combats.filter(c => c.timestamp >= cutoff),
            debrisHarvests.filter(db => db.timestamp >= cutoff),
            [],
            [],
            anomalyEvents.filter(a => a.timestamp >= cutoff),
            [],
            anomalyCombats.filter(c => c.timestamp >= cutoff),
            expeditionCombats.filter(c => c.timestamp >= cutoff),
            playerCtx
        );
        const wShip = getExpeditionShipsResources(wAg.shipsMap, wAg.rates);
        return {
            expo: {
                events: wAg.totalExpeditions / wDays,
                metal: (wAg.expeditionsResources.metal + wShip.metal - wAg.expeditionCombatLosses.metal) / wDays,
                crystal: (wAg.expeditionsResources.crystal + wShip.crystal - wAg.expeditionCombatLosses.crystal) / wDays,
                deuterium: (wAg.expeditionsResources.deuterium + wShip.deuterium - wAg.expeditionCombatLosses.deuterium) / wDays,
                msu: (wAg.expeditionsResources.msu + wShip.msu - wAg.expeditionCombatLosses.msu) / wDays,
                dm: wAg.expeditionsResources.darkMatter / wDays,
                artifacts: wAg.expeditionsResources.artifacts / wDays,
            },
            anomaly: {
                events: wAg.totalAnomalies / wDays,
                metal: (wAg.anomalyResources.metal + wAg.anomalyShips.metal - wAg.anomalyCombatLosses.metal) / wDays,
                crystal: (wAg.anomalyResources.crystal + wAg.anomalyShips.crystal - wAg.anomalyCombatLosses.crystal) / wDays,
                deuterium: (wAg.anomalyResources.deuterium + wAg.anomalyShips.deuterium - wAg.anomalyCombatLosses.deuterium) / wDays,
                msu: (wAg.anomalyResources.msu + wAg.anomalyShips.msu - wAg.anomalyCombatLosses.msu) / wDays,
                dm: null as number | null,
                artifacts: wAg.anomalyResources.artifacts / wDays,
            },
            combat: {
                events: wAg.totalCombats / wDays,
                metal: wAg.combatsResources.metal / wDays,
                crystal: wAg.combatsResources.crystal / wDays,
                deuterium: wAg.combatsResources.deuterium / wDays,
                msu: wAg.combatsResources.msu / wDays,
                dm: null as number | null,
                artifacts: null as number | null,
            },
            all: {
                events: (wAg.totalExpeditions + wAg.totalAnomalies + wAg.totalCombats + wAg.totalDebris) / wDays,
                metal: (wAg.expeditionsResources.metal + wShip.metal - wAg.expeditionCombatLosses.metal + wAg.anomalyResources.metal + wAg.anomalyShips.metal - wAg.anomalyCombatLosses.metal + wAg.combatsResources.metal + wAg.debrisResources.metal) / wDays,
                crystal: (wAg.expeditionsResources.crystal + wShip.crystal - wAg.expeditionCombatLosses.crystal + wAg.anomalyResources.crystal + wAg.anomalyShips.crystal - wAg.anomalyCombatLosses.crystal + wAg.combatsResources.crystal + wAg.debrisResources.crystal) / wDays,
                deuterium: (wAg.expeditionsResources.deuterium + wShip.deuterium - wAg.expeditionCombatLosses.deuterium + wAg.anomalyResources.deuterium + wAg.anomalyShips.deuterium - wAg.anomalyCombatLosses.deuterium + wAg.combatsResources.deuterium + wAg.debrisResources.deuterium) / wDays,
                msu: (wAg.expeditionsResources.msu + wShip.msu - wAg.expeditionCombatLosses.msu + wAg.anomalyResources.msu + wAg.anomalyShips.msu - wAg.anomalyCombatLosses.msu + wAg.combatsResources.msu + wAg.debrisResources.msu) / wDays,
                dm: wAg.expeditionsResources.darkMatter / wDays,
                artifacts: (wAg.expeditionsResources.artifacts + wAg.anomalyResources.artifacts) / wDays,
            },
        };
    };

    const av = buildWindowAvg(currentAvgWindow);
    const tfTotalLabel =
        currentTimeframe === 'D' ? 'Σ Day Total' :
        currentTimeframe === 'W' ? 'Σ Week Total' :
        currentTimeframe === 'M' ? 'Σ Month Total' :
        'Σ All-Time Total';

    const renderRow = (r: ProfitRowSpec): string => {
        const cls = r.tier === 'grand' ? 'nag-row-grand' : r.tier === 'sub' ? 'nag-row-sub' : 'nag-row-main';
        const clickAttr = r.expandKey ? `data-expand="${r.expandKey}" style="cursor:pointer;"` : '';
        const prefix = r.expandKey
            ? `<span class="nag-chevron ${expandedGroups[r.expandKey] ? 'open' : ''}">
                   <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="9 18 15 12 9 6"/></svg>
               </span>`
            : (r.tier === 'sub' ? '' : '<span style="display:inline-block; width:14px;"></span>');
        const dot = r.dot ? `<span class="nag-dot" style="background:${r.dot};"></span>` : '';
        const msuRounded = Math.round(r.msu);

        return `
            <tr class="${cls}" ${clickAttr}>
                <td>
                    <div style="display:flex; align-items:center; gap:8px;">
                        ${prefix}${dot}
                        <span>${r.title}</span>
                    </div>
                </td>
                <td>${formatCellValue(r.events, '#cbd5e1')}</td>
                <td>${formatCellValue(r.metal, C_METAL)}</td>
                <td>${formatCellValue(r.crystal, C_CRYSTAL)}</td>
                <td>${formatCellValue(r.deuterium, C_DEUT)}</td>
                <td class="nag-msu-col" style="${msuRounded < 0 ? 'color:#f87171;' : ''}">${msuRounded === 0 ? '<span class="nag-val-muted">0</span>' : formatSignedNumber(msuRounded, 0)}</td>
                <td>${formatCellValue(r.dm, C_DM)}</td>
                <td>${formatCellValue(r.artifacts, C_ART)}</td>
            </tr>
        `;
    };

    let bodyHTML = '';
    const addGroup = (mainRow: ProfitRowSpec, subRows: ProfitRowSpec[]) => {
        if (hideEmptyRows && Math.round(mainRow.events) === 0 && Math.round(mainRow.msu) === 0) return;
        bodyHTML += renderRow(mainRow);
        if (mainRow.expandKey && expandedGroups[mainRow.expandKey]) {
            subRows.forEach(sr => {
                bodyHTML += renderRow({ ...sr, tier: 'sub' });
            });
        }
    };

    addGroup(
        { title: 'Expeditions (Net)', dot: '#38bdf8', expandKey: 'expo', ...expoTot },
        [
            {
                title: 'Resources',
                events: ag.categories['Resources'] || 0,
                metal: ag.expeditionsResources.metal,
                crystal: ag.expeditionsResources.crystal,
                deuterium: ag.expeditionsResources.deuterium,
                msu: ag.expeditionsResources.msu,
                dm: ag.expeditionsResources.darkMatter,
                artifacts: ag.expeditionsResources.artifacts,
            },
            {
                title: 'Ships',
                events: ag.categories['Ships'] || 0,
                metal: expoShipRes.metal,
                crystal: expoShipRes.crystal,
                deuterium: expoShipRes.deuterium,
                msu: expoShipRes.msu,
                dm: null,
                artifacts: null,
            },
            {
                title: 'Expedition Combats',
                events: ag.expeditionCombatLosses.events,
                metal: -ag.expeditionCombatLosses.metal,
                crystal: -ag.expeditionCombatLosses.crystal,
                deuterium: -ag.expeditionCombatLosses.deuterium,
                msu: -ag.expeditionCombatLosses.msu,
                dm: null,
                artifacts: null,
            },
        ]
    );

    addGroup(
        { title: 'Anomalies (Net)', dot: '#a855f7', expandKey: 'anomaly', ...anomTot },
        [
            {
                title: 'Resources',
                events: ag.anomalyResEvents,
                metal: ag.anomalyResources.metal,
                crystal: ag.anomalyResources.crystal,
                deuterium: ag.anomalyResources.deuterium,
                msu: ag.anomalyResources.msu,
                dm: null,
                artifacts: ag.anomalyResources.artifacts,
            },
            {
                title: 'Ships',
                events: ag.anomalyShipEvents,
                metal: ag.anomalyShips.metal,
                crystal: ag.anomalyShips.crystal,
                deuterium: ag.anomalyShips.deuterium,
                msu: ag.anomalyShips.msu,
                dm: null,
                artifacts: null,
            },
            {
                title: 'Anomaly Combats',
                events: ag.anomalyCombatLosses.events,
                metal: -ag.anomalyCombatLosses.metal,
                crystal: -ag.anomalyCombatLosses.crystal,
                deuterium: -ag.anomalyCombatLosses.deuterium,
                msu: -ag.anomalyCombatLosses.msu,
                dm: null,
                artifacts: null,
            },
        ]
    );

    addGroup(
        {
            title: 'Combats',
            dot: '#f87171',
            events: ag.totalCombats,
            metal: ag.combatsResources.metal,
            crystal: ag.combatsResources.crystal,
            deuterium: ag.combatsResources.deuterium,
            msu: ag.combatsResources.msu,
            dm: null,
            artifacts: null,
        },
        []
    );

    addGroup(
        {
            title: 'Debris Fields',
            dot: '#34d399',
            events: ag.totalDebris,
            metal: ag.debrisResources.metal,
            crystal: ag.debrisResources.crystal,
            deuterium: ag.debrisResources.deuterium,
            msu: ag.debrisResources.msu,
            dm: null,
            artifacts: null,
        },
        []
    );

    const allExpanded = expandedGroups.expo && expandedGroups.anomaly;

    const metalIcon = chrome.runtime.getURL('icons/resources/metal-icon-medium.jpg');
    const crystalIcon = chrome.runtime.getURL('icons/resources/crystal-icon-medium.jpg');
    const deutIcon = chrome.runtime.getURL('icons/resources/deuterium-icon-medium.jpg');
    const dmIcon = chrome.runtime.getURL('icons/resources/dark-matter-icon-medium.jpg');
    const artIcon = chrome.runtime.getURL('icons/lifeforms/artifact-icon-large.png');

    const table = document.createElement('table');
    table.className = 'nag-table';
    table.innerHTML = `
        <thead>
            <tr>
                <th style="min-width:240px;">
                    <div style="display:flex; align-items:center; justify-content:space-between; gap:10px;">
                        <span>Source</span>
                        <span style="display:inline-flex; align-items:center; gap:8px; text-transform:none; letter-spacing:normal;">
                            <button class="nag-quiet-link" data-role="expand-all">${allExpanded ? 'Collapse' : 'Expand all'}</button>
                            <span style="color:#334155;">·</span>
                            <button class="nag-quiet-link ${hideEmptyRows ? 'active' : ''}" data-role="hide-empty">${hideEmptyRows ? 'Empty hidden' : 'Hide empty'}</button>
                        </span>
                    </div>
                </th>
                <th>
                    <span class="nag-th-inner">
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="#64748b" stroke-width="2"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>
                        <span>Events</span>
                    </span>
                </th>
                <th style="color:${C_METAL};"><span class="nag-th-inner"><img class="nag-th-icon" src="${metalIcon}" alt="Metal"/>Metal</span></th>
                <th style="color:${C_CRYSTAL};"><span class="nag-th-inner"><img class="nag-th-icon" src="${crystalIcon}" alt="Crystal"/>Crystal</span></th>
                <th style="color:${C_DEUT};"><span class="nag-th-inner"><img class="nag-th-icon" src="${deutIcon}" alt="Deuterium"/>Deut</span></th>
                <th style="color:#e2e8f0;">MSU</th>
                <th style="color:${C_DM};"><span class="nag-th-inner"><img class="nag-th-icon" src="${dmIcon}" alt="DM"/>DM</span></th>
                <th style="color:${C_ART};"><span class="nag-th-inner"><img class="nag-th-icon" src="${artIcon}" alt="Artifacts"/>Art</span></th>
            </tr>
        </thead>
        <tbody>
            ${bodyHTML}
            ${renderRow({ title: tfTotalLabel, dot: '#f472b6', tier: 'grand', ...grand })}

            <tr class="nag-row-divider">
                <td colspan="8">
                    <div style="display:flex; align-items:center; justify-content:space-between; gap:12px;">
                        <span style="font-size:11px; font-weight:600; text-transform:uppercase; letter-spacing:0.08em; color:#64748b;">Daily Averages</span>
                        <div class="nag-seg-group" data-role="avg-pills">
                            <button class="nag-seg-btn ${currentAvgWindow === '7D' ? 'active' : ''}" data-aw="7D">7D</button>
                            <button class="nag-seg-btn ${currentAvgWindow === '30D' ? 'active' : ''}" data-aw="30D">30D</button>
                            <button class="nag-seg-btn ${currentAvgWindow === 'ALL' ? 'active' : ''}" data-aw="ALL">ALL</button>
                        </div>
                    </div>
                </td>
            </tr>
            ${renderRow({ title: 'Expeditions (Net)', dot: '#38bdf8', ...av.expo })}
            ${renderRow({ title: 'Anomalies (Net)', dot: '#a855f7', ...av.anomaly })}
            ${renderRow({ title: 'Combats', dot: '#f87171', ...av.combat })}
            ${renderRow({ title: 'All Events', dot: '#eab308', tier: 'grand', ...av.all })}
        </tbody>
    `;

    table.querySelectorAll('tr[data-expand]').forEach(tr => {
        (tr as HTMLTableRowElement).onclick = () => {
            const key = (tr as HTMLElement).dataset.expand as 'expo' | 'anomaly';
            expandedGroups[key] = !expandedGroups[key];
            saveUiPrefs();
            rerender();
        };
    });

    table.querySelectorAll('[data-role="avg-pills"] button').forEach(btn => {
        (btn as HTMLButtonElement).onclick = () => {
            currentAvgWindow = (btn as HTMLElement).dataset.aw as AvgWindow;
            saveUiPrefs();
            rerender();
        };
    });

    const expandBtn = table.querySelector('[data-role="expand-all"]') as HTMLButtonElement | null;
    if (expandBtn) {
        expandBtn.onclick = () => {
            const next = !allExpanded;
            expandedGroups.expo = next;
            expandedGroups.anomaly = next;
            saveUiPrefs();
            rerender();
        };
    }

    const hideBtn = table.querySelector('[data-role="hide-empty"]') as HTMLButtonElement | null;
    if (hideBtn) {
        hideBtn.onclick = () => {
            hideEmptyRows = !hideEmptyRows;
            saveUiPrefs();
            rerender();
        };
    }

    wrap.appendChild(table);
    return wrap;
}
