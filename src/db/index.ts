import Dexie, { Table } from 'dexie';
import { cleanUniverseId, isSameUniverse } from '../utils/universe';
import { SHIP_DATA, LIFEFORM_SPECIES_DATA, RESEARCH_DATA, DEFENCE_DATA, BUILDING_DATA, LIFEFORM_RESEARCH_DATA, LIFEFORM_BUILDING_DATA } from './staticData';
import { LIFEFORM_TECH_DATA } from './lifeformTechData';
import { LIFEFORM_BONUS_BREAKDOWN_DATA } from './lifeformBonusData';

export interface Account {
    playerId: string;
    playerName: string;
    universe: string;
    universeName: string;
    allianceId?: string;
    allianceName?: string;
    allianceTag?: string;
    avatarUrl?: string;
    serverUrl?: string;
    playerClass?: number; // 1: Collector, 2: Warrior, 3: Discoverer
    sandboxPlayerClass?: number; // 1: Collector, 2: General, 3: Discoverer (sandbox override)
    allianceClass?: number; // 0: None/Other, 1: Trader, 2: Researcher, 3: Warrior
    hasAnomalies?: boolean; // Whether the universe supports Project Orion / Anomaly update
    hasCommander?: boolean;
    hasAdmiral?: boolean;
    hasEngineer?: boolean;
    hasGeologist?: boolean;
    hasTechnocrat?: boolean;
    officersDetails?: Record<string, { active: boolean; hoursRemaining?: number; rawText?: string }>;
    artifacts?: number;
    artifactsLastUpdated?: number;
    activeItems?: ActiveItem[];
    lastSeen: number;
    // Current / Total (Type 0)
    score?: number;
    rank?: number;
    totalPlayers?: number;
    honorPoints?: number;
    honorRank?: number; // Type 7

    // Extended Stats from XML API
    economyScore?: number; // Type 1
    economyRank?: number;
    researchScore?: number; // Type 2
    researchRank?: number;
    militaryScore?: number; // Type 3
    militaryRank?: number;
    shipCount?: number;
    militaryLostScore?: number; // Type 4
    militaryLostRank?: number;
    militaryBuiltScore?: number; // Type 5
    militaryBuiltRank?: number;
    militaryDestroyedScore?: number; // Type 6
    militaryDestroyedRank?: number;
    lifeformScore?: number; // Type 8
    lifeformRank?: number;
    lifeformEconomyScore?: number; // Type 9
    lifeformEconomyRank?: number;
    lifeformTechScore?: number; // Type 10
    lifeformTechRank?: number;
    lifeformDiscoveryScore?: number; // Type 11
    lifeformDiscoveryRank?: number;

    // Server Data from /api/serverData.xml
    universeSpeed?: number;
    serverDataUpdatedAt?: number;
    topScore?: number;
    speedFleetPeaceful?: number;
    speedFleetWar?: number;
    speedFleetHolding?: number;
    donutGalaxy?: number;
    donutSystem?: number;
    galaxies?: number;
    systems?: number;
    bonusFields?: number;
    cargoHyperspaceTechMultiplier?: number;
    researchDurationDivisor?: number;
    explorerBonusIncreasedResearchSpeed?: number;
    debrisFactor?: number;
    debrisInDeuterium?: boolean;
    globalDeuteriumSaveFactor?: number;

    lastApiUpdate?: number;
    researches?: { id: number, level: number }[];
    activeResearch?: ActiveResearchInfo | null;
    lifeformExperience?: {
        lifeformId: number,
        level: number,
        currentExp: number,
        nextLevelExp: number
    }[];
    flyingResources?: {
        metal: number;
        crystal: number;
        deuterium: number;
        food: number;
        lastUpdated: number;
    };
    importExport?: ImportExportInfo;
    inventory?: InventoryItem[];
    inventoryLastUpdated?: number;
    productionQueue?: EmpireProductionQueueData;
}

export type ProductionQueueType = 'building' | 'research' | 'shipyard' | 'lifeform_building' | 'lifeform_research' | 'mecha_shipyard';

export interface ProductionQueueItem {
    type: ProductionQueueType;
    typeLabel: string;
    planetId: string;
    planetName?: string;
    coords?: string;
    itemName: string;
    level?: number;
    levelText?: string;
    endTimestamp: number;
    techId?: number;
}

export interface EmpireProductionQueueData {
    items: ProductionQueueItem[];
    lastUpdated: number;
    hasActiveResearch: boolean;
    serverTimeOffset?: number;
}

export interface ActiveResearchInfo {
    techId: number;
    techName?: string;
    targetLevel: number;
    completeTimestamp?: number;
    lastUpdated: number;
}

export interface InventoryItem {
    ref: string;
    name: string;
    amount: number;
    rarity: 'common' | 'uncommon' | 'rare' | 'epic' | string;
    category: 'building_speedup' | 'research_speedup' | 'shipyard_speedup' | 'metal_booster' | 'crystal_booster' | 'deut_booster' | 'energy_booster' | 'fields' | 'class_token' | 'resource_pack' | 'other' | string;
    duration?: string;
    priceDm?: number;
    description?: string;
    iconUrl?: string;
    imageLargeUrl?: string;
    images?: string[];
    lastUpdated: number;
}

export interface ImportExportInfo {
    playerId?: string;
    universe?: string;
    name?: string;
    rarity?: string;
    itemText?: string;
    bargainText?: string;
    hasBought?: boolean;
    gotItem?: boolean;
    offersLeft?: number;
    price?: number;
    newAjaxToken?: string;
    lastUpdated?: number;
    nextResetAt?: number;
}

export interface Planet {
    id: string;
    playerId: string;
    name: string;
    coords: string;
    type: string;
    parentPlanetId?: string;
    imgUrl?: string;
    diameter?: number;
    fieldsUsed?: number;
    fieldsTotal?: number;
    tempMin?: number;
    tempMax?: number;
    metal?: number;
    crystal?: number;
    deuterium?: number;
    energy?: number;
    population?: number;
    food?: number;
    resources?: {
        metal: number;
        crystal: number;
        deuterium: number;
        energy: number;
        population?: number;
        food?: number;
    };
    // Resource Buildings
    metalMine?: number;
    crystalMine?: number;
    deuteriumMine?: number;
    solarPlant?: number;
    fusionReactor?: number;
    solarSatellites?: number;
    metalStorage?: number;
    crystalStorage?: number;
    deuteriumStorage?: number;
    metalCapacity?: number;
    crystalCapacity?: number;
    deuteriumCapacity?: number;
    crawlers?: number;
    production?: {
        metal: number;
        crystal: number;
        deuterium: number;
        lastUpdated: number;
    };
    baseProduction?: {
        metal: number;
        crystal: number;
        deuterium: number;
    };
    productionSettings?: {
        metalMine?: number;
        crystalMine?: number;
        deuteriumMine?: number;
        solarPlant?: number;
        fusionReactor?: number;
        solarSatellites?: number;
        crawlers?: number;
    };
    lifeformId?: number; // 1-4
    sandboxLifeformId?: number; // 1-4 (sandbox override)
    sandboxSetup?: { slotNumber: number, selectedTechId: number | null, level: number }[];
    lifeformSetup?: { slotNumber: number, selectedTechId: number | null, level: number }[];
    lifeformBuildings?: { id: number, name?: string, level: number }[];
    // Facilities
    roboticsFactory?: number;
    shipyard?: number;
    researchLab?: number;
    allianceDepot?: number;
    missileSilo?: number;
    naniteFactory?: number;
    terraformer?: number;
    spaceDock?: number;
    iaScanner?: number;
    facilities?: { id: number, name?: string, level: number }[];
    controlCenterBuildings?: { id: number, name?: string, level: number }[];
    // Moon Facilities
    lunarBase?: number;
    sensorPhalanx?: number;
    jumpGate?: number;
    ships?: Record<number, number>;
    defenses?: Record<number, number>;
    lastUpdated: number;
    activeItems?: ActiveItem[];
}

export interface ActiveItem {
    id?: string | number;
    itemUuid?: string;
    ref?: string;
    iconUrl?: string;
    rarityClass?: string;
    name: string;
    title: string;
    rarity?: string;
    timeRemaining?: string;
    expiryTimestamp?: number;
    duration?: string;
    isPermanent: boolean;
    bonus?: number;
    type: 'metal' | 'crystal' | 'deuterium' | 'resource' | 'expedition_res' | 'expedition_slots' | 'fleet_slots' | 'fields' | 'other';
}

export interface Expedition {
    messageId: string; // Unique ID from data-msg-id
    playerId: string; // Link to account
    timestamp: number; // Unix timestamp from data-raw-timestamp
    coords: string; // Coordinates from data-raw-coords
    depletion: number; // Depletion level from data-raw-depletion
    size: number; // Fleet size from data-raw-size
    result: string; // Result type from data-raw-expeditionresult (e.g., "shipwrecks", "darkmatter", "resources")
    resultDetails?: any; // JSON data specific to the result type (navigation, resources, ships, etc.)
    tracked: boolean; // Whether this has been marked as tracked in UI
}

export interface LifeformDiscovery {
    messageId: string; // Unique ID from data-msg-id
    playerId: string; // Link to account
    timestamp: number; // Unix timestamp from data-raw-timestamp
    coords: string;
    lifeform?: number; // data-raw-lifeform (1-4)
    discoveryType: string; // data-raw-discoverytype (lifeform-xp, ship-lost, artifacts)
    lifeformGainedExperience?: number; // data-raw-lifeformgainedexperience
    artifactsFound?: number; // data-raw-artifactsfound
    artifactSize?: string; // data-raw-artifactssize (normal, big, huge)
    tracked: boolean;
}

export interface DebrisHarvest {
    harvestKey: string;
    messageId: string;
    playerId: string;
    timestamp: number;
    coords: string;
    recycledResources?: {
        metal: number;
        crystal: number;
        deuterium: number;
    };
    recyclerAmount?: number;
    totalCapacity?: number;
    tracked: boolean;
    universe: string;
}

export interface CombatReport {
    messageId: string; // Unique ID from data-msg-id
    playerId: string; // Link to account
    universe?: string; // Universe ID (e.g. "s283-en") for multi-universe scoping
    timestamp: number; // Unix timestamp from data-raw-timestamp
    coords: string; // From data-raw-coords
    winner: string; // "attacker", "defender", "none"
    loot?: {
        metal: number;
        crystal: number;
        deuterium: number;
        food: number;
    };
    debris?: {
        metal: number;
        crystal: number;
        deuterium: number;
    };
    attackerLosses: number;
    defenderLosses: number;
    attackerName?: string;
    defenderName?: string;
    myLosses?: number; // Total MSU losses for the player
    honor?: number;
    moonChance?: number;
    isAcs: boolean;
    isExpedition: boolean;
    expeditionAttackType?: number | "pirates" | "aliens" | null;
    isAnomaly?: boolean;
    anomalyId?: number;
    anomalyName?: string;
    isNew?: boolean; // temporary flag for UI animations
    tracked: boolean;
    rawFleets?: any; // Full participants JSON for detailed view
    rawCombatRounds?: any; // Full combat rounds JSON for detailed ship loss breakdown
    rawResult?: any; // Full combat result JSON for detailed view
}

export interface AnomalyWaveReceipt {
    waveNumber: number;
    metal: number;
    crystal: number;
    deuterium: number;
    ships: Record<string, number>;
    artifacts: number;
    lifeformXp: number;
    lithiumCost: number;
    msuValue: number;
    claimedAt: number;
    claimMethod: 'modal_confirmation' | 'server_reconciliation';
}

export interface AnomalyDebrisReceipt {
    messageId: string;
    timestamp: number;
    combatReportId?: string;
    waveNumber?: number;
    reaperCount: number;
    cargoCapacity: number;
    metal: number;
    crystal: number;
    deuterium: number;
    msuValue: number;
}

export interface AnomalyMission {
    id: string; // Primary Key: spaceObjectId (e.g. "33851563" or "33852313")
    playerId: string;
    universe: string;
    name: string;
    level: number;
    stars: number;
    category: 'combat' | 'delivery' | 'other';
    environment: 'pvp' | 'pve';
    coords: string;
    originCoords?: string;
    originName?: string;
    originImgUrl?: string;
    totalWaves: number;
    currentWave: number;
    spawnedTimestamp: number;
    despawnTimestamp?: number;
    waveArrivalTimes?: Record<number, number>; // Map of waveNumber -> server-local hit timestamp (seconds)
    totalLithiumBudget: number;
    completionLithiumCost?: number;
    status: 'in_progress' | 'completed' | 'expired' | 'abandoned';
    createdAt: number;
    updatedAt: number;

    waves: AnomalyWaveReceipt[];
    totalClaimedLithium: number;
    cashbackLithium?: number;
    totalClaimedMsu: number;

    debrisHarvests?: AnomalyDebrisReceipt[];
    totalDebrisHarvestedMsu?: number;

    cumulativeRewards?: {
        metal: number;
        crystal: number;
        deuterium: number;
        ships: Record<string, number>;
        artifacts: number;
        lifeformXp: number;
        msu: number;
    };

    combatReportIds: string[];
    fleetLossesMsu: number;
    enemyDestroyedMsu: number;

    netProfitMsu: number;
    msuPerLithium: number;
}

export interface ScannedAnomalyRecord {
    id?: number;
    anomalyId: string;
    universe: string;
    playerId: string;
    scannedAt: number;
    name: string;
    stars: number;
    level: number;
    category: 'combat' | 'delivery' | 'other';
    environment: 'pvp' | 'pve';
    targetCoords: string;
    originCoords?: string;
    distance: number;
    durationSeconds: number;
    durationText: string;
    waves: number;
    lithiumCost: number;
    scanCostLithium?: number;
    scanLevelSetting?: number;
    scanRangeSystems?: number;
    metal: number;
    crystal: number;
    deuterium: number;
    totalPossibleMsu: number;
    yieldRatio: number;
    hourlyMsu: number;
    hourlyLithium: number;
    isPureResource: boolean;
    hasShips: boolean;
    shipsText?: string;
    shipsMsu?: number;
    hasArtifacts: boolean;
    artifactsAmount?: string;
    hasExperience: boolean;
    experienceAmount?: string;
    items?: string;
    economySpeed?: number;
    playerClass?: string;
    generalT18BonusPct?: number;
    metalBonusPct?: number;
    crystalBonusPct?: number;
    deutBonusPct?: number;
    shipsBonusPct?: number;
}

export interface OrionScanLog {
    id?: number;
    universe: string;
    playerId: string;
    timestamp: number;
    scanLevel: number;
    scanRange: number;
    scanCostLithium: number;
    resultsCount: number;
    source?: 'indicator' | 'backfill';
}

export interface GameKnowledge {
    id: number;
    category: string; // 'ships', 'buildings', etc.
    name: string;
    icon?: string;
    description?: string;
    metadata?: any;
}

export interface LifeformSpecies {
    lifeformId: number;
    lifeformName: string;
    lifeformLevel: number;
    lifeformXP: number;
    iconPath: string;
}

export interface LifeformTechnology {
    id: number;
    lifeformId: number;
    gkId?: number;
    name: string;
    description: string;
    shortDesc: string;
    metalBaseCost: number;
    crystalBaseCost: number;
    deutBaseCost: number;
    energyBaseCost: number;
    metalIncreaseFactor: number;
    crystalIncreaseFactor: number;
    deutIncreaseFactor: number;
    energyIncreaseFactor: number;
    bonus1BaseValue?: number;
    bonus1IncreaseFactor?: number;
    bonus1Max?: string | null;
    bonus2BaseValue?: number;
    bonus2IncreaseFactor?: number;
    bonus2Max?: string | null;
    bonus3BaseValue?: number;
    bonus3IncreaseFactor?: number;
    bonus3Max?: string | null;
    durationFactor: number;
    durationBase: number;
    target?: any[];
}

export interface ResourceRate {
    id: string;
    metal: number;
    crystal: number;
    deuterium: number;
}

export interface LifeformBonusBreakdown {
    id: number;
    bonusName: string;
    maxBoostPercentage: number | null;
    boostDetails?: {
        name: string;
        defaultValue: string;
        icon: string;
    }[];
}

export interface TodoProject {
    id?: number;
    projectKey: string; // identifier: planetId_type_name_targetLevel
    playerId?: string;  // Add playerId for multi-universe isolation
    name: string;
    type: string;
    icon?: string;
    targetLevel: number;
    planetId?: string;
    planetName?: string;
    coords?: string;
    cost: {
        metal: number;
        crystal: number;
        deuterium: number;
    };
    msuCost: number;
    prodDelta: {
        metal: number;
        crystal: number;
        deuterium: number;
    };
    productionIncrease: number;
    roiHours: number;
    timestamp: number;
}

export interface LifeformSavedSetup {
    id?: number;
    playerId?: string;  // Add playerId for multi-universe isolation
    name: string;
    setup: { slotNumber: number, selectedTechId: number | null, level: number }[];
    lastUpdated: number;
}

export interface SpiedPlanet {
    planetKey: string; // Primary key: `${universe}_${userPlayerId}_${planetId}`
    planetId: string;
    playerId: string; // target player ID
    userPlayerId: string; // active account player ID who spied it
    universe: string; // active account universe
    playerName: string;
    coords: string; // "5:27:5"
    metalPerHour: number; // Running maximum metal growth rate
    crystalPerHour: number; // Running maximum crystal growth rate
    deuteriumPerHour: number; // Running maximum deuterium growth rate
    lastSpiedMetal: number; // Resources from latest report
    lastSpiedCrystal: number;
    lastSpiedDeuterium: number;
    lastSpiedTimestamp: number; // Unix epoch (seconds)
    playerStatus: string[]; // e.g. ["longinactive"]
    lastHashCode: string; // The combat simulator/report API key (starts with "sr-")
    spyCount: number; // Incrementing counter of spy reports spied
    confidence: number; // 0 to 100 based on spyCount
    lootPercentage?: number; // Loot percentage (e.g. 50 or 75)
    metalStorageLevel?: number;
    crystalStorageLevel?: number;
    deuteriumStorageLevel?: number;
    metalCapacity?: number;
    crystalCapacity?: number;
    deuteriumCapacity?: number;
    hasTraderClass?: boolean;
}

export interface UniverseBaselineSlot {
    slot: number;
    planetId: string;
    planetName: string;
    playerId: string;
    playerName: string;
    playerStatus: string;
    allianceTag?: string;
    hasMoon: boolean;
    moonId?: string;
    moonSize?: number;
}

export interface UniverseBaselineSystem {
    universe: string;
    galaxy: number;
    system: number;
    slots: UniverseBaselineSlot[];
    lastUpdated: number;
}

export type TacticalNoteTag = 'threat' | 'farm' | 'ally' | 'moonkill' | 'intel' | 'custom' | '';

export interface TacticalNoteEntry {
    id: string;
    text: string;
    tag?: TacticalNoteTag;
    timestamp: number;
    coords?: string;
}

export interface TacticalNote {
    noteKey: string; // e.g. "coord:s267-en:3:38:4" or "player:s267-en:101067"
    universe: string;
    targetType: 'coordinate' | 'player';
    targetId: string; // "3:38:4" or playerId / playerName
    coords?: string;
    playerId?: string;
    playerName?: string;
    allianceTag?: string;
    tag: TacticalNoteTag;
    tagLabel?: string;
    text: string;
    entries?: TacticalNoteEntry[];
    updatedAt: number;
    createdAt: number;
}

export class OGNexusDB extends Dexie {
    accounts!: Table<Account>;
    planets!: Table<Planet>;
    expeditions!: Table<Expedition>;
    lifeformDiscoveries!: Table<LifeformDiscovery>;
    lifeformSpecies!: Table<LifeformSpecies>;
    gameKnowledge!: Table<GameKnowledge>;
    settings!: Table<ResourceRate>;
    lifeformTechnologies!: Table<LifeformTechnology>;
    lifeformBonusBreakdown!: Table<LifeformBonusBreakdown>;
    lifeformSavedSetups!: Table<LifeformSavedSetup>;
    todoProjects!: Table<TodoProject>;
    debrisHarvests!: Table<DebrisHarvest>;
    combatReports!: Table<CombatReport>;
    spiedPlanets!: Table<SpiedPlanet>;
    universeBaseline!: Table<UniverseBaselineSystem>;
    tacticalNotes!: Table<TacticalNote, string>;
    anomalyMissions!: Table<AnomalyMission, string>;
    scannedAnomalies!: Table<ScannedAnomalyRecord, number>;
    orionScans!: Table<OrionScanLog, number>;

    constructor() {
        super('OGNexusDB');
        this.version(34).stores({
            accounts: 'playerId, playerName, universe, lastSeen',
            planets: 'id, playerId, coords, lifeformId',
            expeditions: 'messageId, playerId, timestamp, coords, result',
            lifeformDiscoveries: 'messageId, playerId, timestamp, coords, discoveryType',
            lifeformSpecies: 'lifeformId, lifeformName',
            gameKnowledge: 'id, category, name',
            settings: 'id',
            lifeformTechnologies: 'id, lifeformId, name',
            lifeformBonusBreakdown: 'id, bonusName',
            lifeformSavedSetups: '++id, playerId, name',
            todoProjects: '++id, projectKey, playerId, planetId, type',
            debrisHarvests: 'messageId, playerId, timestamp, coords',
            combatReports: 'messageId, playerId, timestamp, coords, winner',
            spiedPlanets: 'planetId, playerId, coords, lastSpiedTimestamp'
        });

        // Version 35 schema drops the old 'spiedPlanets' store (to allow keyPath modification from planetId to planetKey)
        // and creates 'spiedPlanetsTemp' as a temporary holder to preserve the user's spy cache.
        this.version(35).stores({
            accounts: 'playerId, playerName, universe, lastSeen',
            planets: 'id, playerId, coords, lifeformId',
            expeditions: 'messageId, playerId, timestamp, coords, result',
            lifeformDiscoveries: 'messageId, playerId, timestamp, coords, discoveryType',
            lifeformSpecies: 'lifeformId, lifeformName',
            gameKnowledge: 'id, category, name',
            settings: 'id',
            lifeformTechnologies: 'id, lifeformId, name',
            lifeformBonusBreakdown: 'id, bonusName',
            lifeformSavedSetups: '++id, playerId, name',
            todoProjects: '++id, projectKey, playerId, planetId, type',
            debrisHarvests: 'messageId, playerId, timestamp, coords',
            combatReports: 'messageId, playerId, timestamp, coords, winner',
            spiedPlanets: null, // Drop the table
            spiedPlanetsTemp: 'planetId' // Create temp table
        }).upgrade(async (tx) => {
            try {
                // Copy version 34 spied planets to the temporary table before the store is dropped
                const oldPlanets = await tx.table('spiedPlanets').toArray();
                if (oldPlanets.length > 0) {
                    await tx.table('spiedPlanetsTemp').bulkAdd(oldPlanets);
                }
            } catch (err) {
                console.error('OGame Nexus: Error in schema migration v35', err);
            }
        });

        // Version 36 schema recreates the 'spiedPlanets' store with the new primary key 'planetKey' and indexes,
        // migrates data from 'spiedPlanetsTemp' (adding userPlayerId and universe), and drops 'spiedPlanetsTemp'.
        this.version(36).stores({
            accounts: 'playerId, playerName, universe, lastSeen',
            planets: 'id, playerId, coords, lifeformId',
            expeditions: 'messageId, playerId, timestamp, coords, result',
            lifeformDiscoveries: 'messageId, playerId, timestamp, coords, discoveryType',
            lifeformSpecies: 'lifeformId, lifeformName',
            gameKnowledge: 'id, category, name',
            settings: 'id',
            lifeformTechnologies: 'id, lifeformId, name',
            lifeformBonusBreakdown: 'id, bonusName',
            lifeformSavedSetups: '++id, playerId, name',
            todoProjects: '++id, projectKey, playerId, planetId, type',
            debrisHarvests: 'messageId, playerId, timestamp, coords',
            combatReports: 'messageId, playerId, timestamp, coords, winner',
            spiedPlanets: 'planetKey, planetId, playerId, coords, lastSpiedTimestamp, universe, userPlayerId', // Recreated
            spiedPlanetsTemp: null // Drop temp table
        }).upgrade(async (tx) => {
            try {
                const accounts = await tx.table('accounts').toArray();
                const defaultAccount = accounts.sort((a: any, b: any) => b.lastSeen - a.lastSeen)[0];
                const defaultUniverse = defaultAccount?.universe || 'unknown';
                const defaultUserPlayerId = defaultAccount?.playerId || 'unknown';

                let tempPlanets: any[] = [];
                try {
                    tempPlanets = await tx.table('spiedPlanetsTemp').toArray();
                } catch (e) {
                    // spiedPlanetsTemp does not exist (expected if upgrading from the broken v35 schema)
                    console.log('OGame Nexus: spiedPlanetsTemp table not present, skipping migration restore.');
                }

                if (tempPlanets.length > 0) {
                    const migrated = tempPlanets.map(r => {
                        const uni = r.universe || defaultUniverse;
                        const userPid = r.userPlayerId || defaultUserPlayerId;
                        return {
                            ...r,
                            universe: uni,
                            userPlayerId: userPid,
                            planetKey: `${uni}_${r.planetId}`
                        };
                    });
                    await tx.table('spiedPlanets').bulkPut(migrated);
                }
            } catch (err) {
                console.error('OGame Nexus: Error in schema migration v36', err);
            }
        });

        // Version 37 schema drops 'debrisHarvests' to change keyPath to 'harvestKey' (two-step migration)
        this.version(37).stores({
            accounts: 'playerId, playerName, universe, lastSeen',
            planets: 'id, playerId, coords, lifeformId',
            expeditions: 'messageId, playerId, timestamp, coords, result',
            lifeformDiscoveries: 'messageId, playerId, timestamp, coords, discoveryType',
            lifeformSpecies: 'lifeformId, lifeformName',
            gameKnowledge: 'id, category, name',
            settings: 'id',
            lifeformTechnologies: 'id, lifeformId, name',
            lifeformBonusBreakdown: 'id, bonusName',
            lifeformSavedSetups: '++id, playerId, name',
            todoProjects: '++id, projectKey, playerId, planetId, type',
            debrisHarvests: null, // Drop table
            debrisHarvestsTemp: 'messageId', // Temp table
            combatReports: 'messageId, playerId, timestamp, coords, winner',
            spiedPlanets: 'planetKey, planetId, playerId, coords, lastSpiedTimestamp, universe, userPlayerId'
        }).upgrade(async (tx) => {
            try {
                // Copy existing debris harvests to temp table before store is dropped
                const oldHarvests = await tx.table('debrisHarvests').toArray();
                if (oldHarvests.length > 0) {
                    await tx.table('debrisHarvestsTemp').bulkAdd(oldHarvests);
                }
            } catch (err) {
                console.error('OGame Nexus: Error in schema migration v37', err);
            }
        });

        // Version 38 schema recreates 'debrisHarvests' with 'harvestKey' as primary key
        // and populates it from 'debrisHarvestsTemp' (mapping to universe) before dropping temp table.
        this.version(38).stores({
            accounts: 'playerId, playerName, universe, lastSeen',
            planets: 'id, playerId, coords, lifeformId',
            expeditions: 'messageId, playerId, timestamp, coords, result',
            lifeformDiscoveries: 'messageId, playerId, timestamp, coords, discoveryType',
            lifeformSpecies: 'lifeformId, lifeformName',
            gameKnowledge: 'id, category, name',
            settings: 'id',
            lifeformTechnologies: 'id, lifeformId, name',
            lifeformBonusBreakdown: 'id, bonusName',
            lifeformSavedSetups: '++id, playerId, name',
            todoProjects: '++id, projectKey, playerId, planetId, type',
            debrisHarvests: 'harvestKey, messageId, playerId, timestamp, coords, universe', // Recreated
            debrisHarvestsTemp: null, // Drop temp table
            combatReports: 'messageId, playerId, timestamp, coords, winner',
            spiedPlanets: 'planetKey, planetId, playerId, coords, lastSpiedTimestamp, universe, userPlayerId'
        }).upgrade(async (tx) => {
            try {
                const accounts = await tx.table('accounts').toArray();
                const accountMap = new Map<string, string>();
                accounts.forEach((acc: any) => {
                    accountMap.set(acc.playerId, acc.universe);
                });

                const defaultAccount = accounts.sort((a: any, b: any) => b.lastSeen - a.lastSeen)[0];
                const defaultUniverse = defaultAccount?.universe || 'unknown';

                let tempHarvests: any[] = [];
                try {
                    tempHarvests = await tx.table('debrisHarvestsTemp').toArray();
                } catch (e) {
                    console.log('OGame Nexus: debrisHarvestsTemp table not present, skipping migration restore.');
                }

                if (tempHarvests.length > 0) {
                    const migrated = tempHarvests.map(r => {
                        const uni = r.universe || accountMap.get(r.playerId) || defaultUniverse;
                        return {
                            ...r,
                            universe: uni,
                            harvestKey: r.harvestKey || `${uni}_${r.messageId}`
                        };
                    });
                    await tx.table('debrisHarvests').bulkPut(migrated);
                }
            } catch (err) {
                console.error('OGame Nexus: Error in schema migration v38', err);
            }
        });


        // Version 39 adds 'universeBaseline' table for fast 0ms offline Universe Map navigation
        this.version(39).stores({
            accounts: 'playerId, playerName, universe, lastSeen',
            planets: 'id, playerId, coords, lifeformId',
            expeditions: 'messageId, playerId, timestamp, coords, result',
            lifeformDiscoveries: 'messageId, playerId, timestamp, coords, discoveryType',
            lifeformSpecies: 'lifeformId, lifeformName',
            gameKnowledge: 'id, category, name',
            settings: 'id',
            lifeformTechnologies: 'id, lifeformId, name',
            lifeformBonusBreakdown: 'id, bonusName',
            lifeformSavedSetups: '++id, playerId, name',
            todoProjects: '++id, projectKey, playerId, planetId, type',
            debrisHarvests: 'harvestKey, messageId, playerId, timestamp, coords, universe',
            combatReports: 'messageId, playerId, timestamp, coords, winner',
            spiedPlanets: 'planetKey, planetId, playerId, coords, lastSpiedTimestamp, universe, userPlayerId',
            universeBaseline: '[universe+galaxy+system], universe'
        });

        // Version 40 adds 'tacticalNotes' table for tactical dossiers and galaxy view slot notes
        this.version(40).stores({
            accounts: 'playerId, playerName, universe, lastSeen',
            planets: 'id, playerId, coords, lifeformId',
            expeditions: 'messageId, playerId, timestamp, coords, result',
            lifeformDiscoveries: 'messageId, playerId, timestamp, coords, discoveryType',
            lifeformSpecies: 'lifeformId, lifeformName',
            gameKnowledge: 'id, category, name',
            settings: 'id',
            lifeformTechnologies: 'id, lifeformId, name',
            lifeformBonusBreakdown: 'id, bonusName',
            lifeformSavedSetups: '++id, playerId, name',
            todoProjects: '++id, projectKey, playerId, planetId, type',
            debrisHarvests: 'harvestKey, messageId, playerId, timestamp, coords, universe',
            combatReports: 'messageId, playerId, timestamp, coords, winner',
            spiedPlanets: 'planetKey, planetId, playerId, coords, lastSpiedTimestamp, universe, userPlayerId',
            universeBaseline: '[universe+galaxy+system], universe',
            tacticalNotes: 'noteKey, universe, targetType, targetId, tag, updatedAt'
        });

        // Version 41 adds 'anomalyMissions' table and indexes 'anomalyId' in 'combatReports'
        this.version(41).stores({
            accounts: 'playerId, playerName, universe, lastSeen',
            planets: 'id, playerId, coords, lifeformId',
            expeditions: 'messageId, playerId, timestamp, coords, result',
            lifeformDiscoveries: 'messageId, playerId, timestamp, coords, discoveryType',
            lifeformSpecies: 'lifeformId, lifeformName',
            gameKnowledge: 'id, category, name',
            settings: 'id',
            lifeformTechnologies: 'id, lifeformId, name',
            lifeformBonusBreakdown: 'id, bonusName',
            lifeformSavedSetups: '++id, playerId, name',
            todoProjects: '++id, projectKey, playerId, planetId, type',
            debrisHarvests: 'harvestKey, messageId, playerId, timestamp, coords, universe',
            combatReports: 'messageId, playerId, timestamp, coords, winner, anomalyId',
            spiedPlanets: 'planetKey, planetId, playerId, coords, lastSpiedTimestamp, universe, userPlayerId',
            universeBaseline: '[universe+galaxy+system], universe',
            tacticalNotes: 'noteKey, universe, targetType, targetId, tag, updatedAt',
            anomalyMissions: 'id, playerId, universe, status, category, environment, createdAt, updatedAt'
        });

        // Version 42 adds 'scannedAnomalies' table for reverse-engineering Orion reward calculations
        this.version(42).stores({
            accounts: 'playerId, playerName, universe, lastSeen',
            planets: 'id, playerId, coords, lifeformId',
            expeditions: 'messageId, playerId, timestamp, coords, result',
            lifeformDiscoveries: 'messageId, playerId, timestamp, coords, discoveryType',
            lifeformSpecies: 'lifeformId, lifeformName',
            gameKnowledge: 'id, category, name',
            settings: 'id',
            lifeformTechnologies: 'id, lifeformId, name',
            lifeformBonusBreakdown: 'id, bonusName',
            lifeformSavedSetups: '++id, playerId, name',
            todoProjects: '++id, projectKey, playerId, planetId, type',
            debrisHarvests: 'harvestKey, messageId, playerId, timestamp, coords, universe',
            combatReports: 'messageId, playerId, timestamp, coords, winner, anomalyId',
            spiedPlanets: 'planetKey, planetId, playerId, coords, lastSpiedTimestamp, universe, userPlayerId',
            universeBaseline: '[universe+galaxy+system], universe',
            tacticalNotes: 'noteKey, universe, targetType, targetId, tag, updatedAt',
            anomalyMissions: 'id, playerId, universe, status, category, environment, createdAt, updatedAt',
            scannedAnomalies: '++id, [universe+anomalyId], universe, playerId, scannedAt, name, level, stars, category, environment, waves, distance, lithiumCost, totalPossibleMsu, yieldRatio'
        });

        // Version 43 adds isPureResource index to scannedAnomalies for instant dataset filtering
        this.version(43).stores({
            scannedAnomalies: '++id, [universe+anomalyId], universe, playerId, scannedAt, name, level, stars, category, environment, waves, distance, lithiumCost, totalPossibleMsu, yieldRatio, isPureResource'
        });

        // Version 44 adds orionScans table for exact Scan Lithium cost tracking & Effective MSU/Li
        this.version(44).stores({
            orionScans: '++id, universe, playerId, timestamp, [universe+playerId], scanLevel'
        });

        // Version 45 adds universe and [universe+playerId] indexes to combatReports (zero-copy, keeps messageId PK)
        this.version(45).stores({
            combatReports: 'messageId, playerId, universe, [universe+playerId], timestamp, coords, winner, anomalyId'
        });

        // Allow open tabs/workers to yield cleanly when an extension update bumps the schema
        this.on('versionchange', () => {
            this.close();
        });

        // Seed data for new database installations
        this.on('populate', () => {
            this.seedKnowledge();
            this.seedSettings();
        });

        // Always sync static knowledge on startup to ensure icons and metadata stay up to date
        this.on('ready', () => {
            this.seedKnowledge();
            this.seedSettings();
            this.migrateSpiedPlanets();
            this.cleanPoisonedProductionSettings();
            this.migrateScannedAnomaliesPureStatus();
            this.backfillOrionScansFromHistory();
            this.normalizePlanets();
        });
    }

    private async migrateScannedAnomaliesPureStatus() {
        await migrateScannedAnomaliesPureStatus();
    }

    private async backfillOrionScansFromHistory() {
        await backfillOrionScansFromScannedAnomalies();
    }

    private async seedSettings() {
        try {
            const rates = await this.settings.get('conversion_rates');
            if (!rates) {
                await this.settings.add({
                    id: 'conversion_rates',
                    metal: 3,
                    crystal: 2,
                    deuterium: 1
                });
            }
        } catch (error) {
            console.error('OGame Nexus: Failed to seed settings', error);
        }
    }

    private async seedKnowledge() {
        try {
            await this.gameKnowledge.bulkPut(SHIP_DATA);
            await this.gameKnowledge.bulkPut(RESEARCH_DATA);
            await this.gameKnowledge.bulkPut(DEFENCE_DATA);
            await this.gameKnowledge.bulkPut(BUILDING_DATA);
            await this.gameKnowledge.bulkPut(LIFEFORM_RESEARCH_DATA);
            await this.gameKnowledge.bulkPut(LIFEFORM_BUILDING_DATA);

            // Seed Lifeform Species only if empty to preserve user progress later
            const speciesCount = await this.lifeformSpecies.count();
            if (speciesCount === 0) {
                await this.lifeformSpecies.bulkAdd(LIFEFORM_SPECIES_DATA);
            }

            // Seed Static Lifeform Technologies
            await this.lifeformTechnologies.bulkPut(LIFEFORM_TECH_DATA as any);

            // Seed Lifeform Bonus Breakdown
            await this.lifeformBonusBreakdown.bulkPut(LIFEFORM_BONUS_BREAKDOWN_DATA);
        } catch (error) {
            console.error('OGame Nexus: Failed to seed knowledge data', error);
        }
    }

    private calculateStorageCapacity(level: number, hasTraderClass?: boolean): number {
        const lvl = Math.max(0, level || 0);
        const baseCapacity = 5000 * Math.floor(2.5 * Math.exp((20 / 33) * lvl));
        if (hasTraderClass && lvl > 0) {
            return Math.floor(baseCapacity * 1.10);
        }
        return baseCapacity;
    }

    private async migrateSpiedPlanets() {
        try {
            const planets = await this.spiedPlanets.toArray();
            if (planets.length === 0) return;
            const accounts = await this.accounts.toArray();
            const universeAccountMap = new Map<string, Account[]>();
            accounts.forEach(acc => {
                const u = cleanUniverseId(acc.universe || '');
                if (!universeAccountMap.has(u)) universeAccountMap.set(u, []);
                universeAccountMap.get(u)!.push(acc);
            });
            const updates: any[] = [];
            const keysToDelete: string[] = [];

            for (const p of planets) {
                const hasTraderClass = p.hasTraderClass ?? false;
                const metalStorageLevel = p.metalStorageLevel ?? 0;
                const crystalStorageLevel = p.crystalStorageLevel ?? 0;
                const deuteriumStorageLevel = p.deuteriumStorageLevel ?? 0;

                const correctMetalCapacity = this.calculateStorageCapacity(metalStorageLevel, hasTraderClass);
                const correctCrystalCapacity = this.calculateStorageCapacity(crystalStorageLevel, hasTraderClass);
                const correctDeuteriumCapacity = this.calculateStorageCapacity(deuteriumStorageLevel, hasTraderClass);

                const cleanUni = cleanUniverseId(p.universe || '');
                const candidates = universeAccountMap.get(cleanUni) || [];
                let resolvedPid = p.userPlayerId;
                if (!resolvedPid || resolvedPid === 'unknown') {
                    if (candidates.length === 1) {
                        resolvedPid = candidates[0].playerId;
                    } else if (candidates.length > 1) {
                        const sorted = candidates.slice().sort((a, b) => {
                            const numA = Number(a.playerId);
                            const numB = Number(b.playerId);
                            if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
                            return (a.lastSeen || 0) - (b.lastSeen || 0);
                        });
                        resolvedPid = sorted[0].playerId;
                    }
                }
                const targetKey = resolvedPid
                    ? `${cleanUni}_${resolvedPid}_${p.planetId || p.coords}`
                    : (p.planetId ? `${cleanUni}_${p.planetId}` : (p.planetKey || `${cleanUni}_${p.coords}`));
                const needsKeyUpdate = p.planetKey && p.planetKey !== targetKey;
                const needsUniUpdate = p.universe !== cleanUni;
                const needsPidUpdate = p.userPlayerId !== resolvedPid && Boolean(resolvedPid);

                const needsCapacityUpdate =
                    p.metalCapacity !== correctMetalCapacity ||
                    p.crystalCapacity !== correctCrystalCapacity ||
                    p.deuteriumCapacity !== correctDeuteriumCapacity ||
                    p.metalStorageLevel === undefined;

                if (needsKeyUpdate || needsUniUpdate || needsPidUpdate || needsCapacityUpdate) {
                    if (needsKeyUpdate && p.planetKey) {
                        keysToDelete.push(p.planetKey);
                    }
                    updates.push({
                        ...p,
                        planetKey: targetKey,
                        userPlayerId: resolvedPid || p.userPlayerId,
                        universe: cleanUni,
                        metalStorageLevel,
                        crystalStorageLevel,
                        deuteriumStorageLevel,
                        metalCapacity: correctMetalCapacity,
                        crystalCapacity: correctCrystalCapacity,
                        deuteriumCapacity: correctDeuteriumCapacity,
                        hasTraderClass
                    });
                }
            }

            if (keysToDelete.length > 0) {
                await this.spiedPlanets.bulkDelete(keysToDelete);
            }
            if (updates.length > 0) {
                console.log(`OGame Nexus: Correcting and migrating ${updates.length} spied planets.`);
                await this.spiedPlanets.bulkPut(updates);
            }
        } catch (error) {
            console.error('OGame Nexus: Failed to migrate spied planets capacities', error);
        }
    }

    private async cleanPoisonedProductionSettings() {
        try {
            const planets = await this.planets.toArray();
            const updates: any[] = [];
            for (const p of planets) {
                if (p.productionSettings) {
                    let changed = false;
                    const settings = { ...p.productionSettings };
                    
                    // If a mine is > 0 level, but settings say 0, it was likely poisoned by the old scraper. Reset to 100.
                    if ((p.metalMine || 0) > 0 && settings.metalMine === 0) {
                        settings.metalMine = 100;
                        changed = true;
                    }
                    if ((p.crystalMine || 0) > 0 && settings.crystalMine === 0) {
                        settings.crystalMine = 100;
                        changed = true;
                    }
                    if ((p.deuteriumMine || 0) > 0 && settings.deuteriumMine === 0) {
                        settings.deuteriumMine = 100;
                        changed = true;
                    }
                    if ((p.crawlers || 0) > 0 && settings.crawlers === 0) {
                        settings.crawlers = 100;
                        changed = true;
                    }
                    
                    if (changed) {
                        updates.push({
                            ...p,
                            productionSettings: settings
                        });
                    }
                }
            }
            if (updates.length > 0) {
                console.log(`OGame Nexus: Cleaning up poisoned productionSettings for ${updates.length} planets.`);
                await this.planets.bulkPut(updates);
            }
        } catch (error) {
            console.error('OGame Nexus: Failed to clean poisoned production settings', error);
        }
    }

    private async normalizePlanets() {
        try {
            const allPlanets = await this.planets.toArray();
            if (!allPlanets || allPlanets.length === 0) return;

            // Group all planets by string ID
            const groups = new Map<string, any[]>();
            for (const p of allPlanets) {
                const key = String(p.id);
                if (!groups.has(key)) groups.set(key, []);
                groups.get(key)!.push(p);
            }

            const toDelete: any[] = [];
            const toPut: any[] = [];

            for (const [key, records] of groups.entries()) {
                const hasNonStringKey = records.some(r => typeof r.id !== 'string');
                const hasDuplicates = records.length > 1;

                if (hasNonStringKey || hasDuplicates) {
                    records.forEach(r => toDelete.push(r.id));

                    // Merge all records, taking the highest building levels and latest info
                    let merged = { ...records[0] };
                    for (let i = 1; i < records.length; i++) {
                        const r = records[i];
                        const rUpdated = r.lastUpdated || 0;
                        const mUpdated = merged.lastUpdated || 0;
                        const baseRecord = rUpdated >= mUpdated ? r : merged;
                        const olderRecord = rUpdated >= mUpdated ? merged : r;

                        merged = {
                            ...olderRecord,
                            ...baseRecord,
                            metalMine: Math.max(merged.metalMine || 0, r.metalMine || 0),
                            crystalMine: Math.max(merged.crystalMine || 0, r.crystalMine || 0),
                            deuteriumMine: Math.max(merged.deuteriumMine || 0, r.deuteriumMine || 0),
                            solarPlant: Math.max(merged.solarPlant || 0, r.solarPlant || 0),
                            fusionReactor: Math.max(merged.fusionReactor || 0, r.fusionReactor || 0),
                            solarSatellites: Math.max(merged.solarSatellites || 0, r.solarSatellites || 0),
                            metalStorage: Math.max(merged.metalStorage || 0, r.metalStorage || 0),
                            crystalStorage: Math.max(merged.crystalStorage || 0, r.crystalStorage || 0),
                            deuteriumStorage: Math.max(merged.deuteriumStorage || 0, r.deuteriumStorage || 0),
                            roboticsFactory: Math.max(merged.roboticsFactory || 0, r.roboticsFactory || 0),
                            shipyard: Math.max(merged.shipyard || 0, r.shipyard || 0),
                            researchLab: Math.max(merged.researchLab || 0, r.researchLab || 0),
                            allianceDepot: Math.max(merged.allianceDepot || 0, r.allianceDepot || 0),
                            missileSilo: Math.max(merged.missileSilo || 0, r.missileSilo || 0),
                            naniteFactory: Math.max(merged.naniteFactory || 0, r.naniteFactory || 0),
                            terraformer: Math.max(merged.terraformer || 0, r.terraformer || 0),
                            spaceDock: Math.max(merged.spaceDock || 0, r.spaceDock || 0),
                            lunarBase: Math.max(merged.lunarBase || 0, r.lunarBase || 0),
                            sensorPhalanx: Math.max(merged.sensorPhalanx || 0, r.sensorPhalanx || 0),
                            jumpGate: Math.max(merged.jumpGate || 0, r.jumpGate || 0),
                            iaScanner: Math.max(merged.iaScanner || 0, r.iaScanner || 0),
                        };
                    }

                    merged.id = key;
                    if (merged.playerId) merged.playerId = String(merged.playerId);
                    toPut.push(merged);
                }
            }

            if (toDelete.length > 0) {
                console.log(`OGame Nexus: Purging ${toDelete.length} legacy/duplicate planet keys from IndexedDB:`, toDelete);
                await this.planets.bulkDelete(toDelete);
            }
            if (toPut.length > 0) {
                console.log(`OGame Nexus: Saving ${toPut.length} normalized planets:`, toPut.map(p => ({ id: p.id, name: p.name, coords: p.coords, deutStorage: p.deuteriumStorage })));
                await this.planets.bulkPut(toPut);
            }
        } catch (error) {
            console.error('OGame Nexus: Failed to normalize planets in IndexedDB', error);
        }
    }
}

export const db = new OGNexusDB();

export async function getTacticalNotesForUniverse(universe: string): Promise<TacticalNote[]> {
    try {
        const cleanUni = cleanUniverseId(universe);
        const notes = await db.tacticalNotes.where('universe').equals(cleanUni).toArray();
        if (notes.length === 0) {
            const all = await db.tacticalNotes.toArray();
            return all.filter(n => n.universe === cleanUni || n.universe === universe ||
                (n.universe && cleanUni && (cleanUni.includes(n.universe) || n.universe.includes(cleanUni))));
        }
        return notes;
    } catch (err) {
        console.error('OGame Nexus: Error reading tactical notes from DB', err);
        return [];
    }
}

export async function saveTacticalNoteToDB(note: TacticalNote): Promise<string> {
    const cleanUni = cleanUniverseId(note.universe);
    const cleanedNote: TacticalNote = {
        ...note,
        universe: cleanUni,
        updatedAt: Date.now()
    };
    await db.tacticalNotes.put(cleanedNote);
    return cleanedNote.noteKey;
}

export async function deleteTacticalNoteFromDB(noteKey: string): Promise<void> {
    await db.tacticalNotes.delete(noteKey);
}

export async function saveScannedAnomalyToDB(record: ScannedAnomalyRecord): Promise<boolean> {
    try {
        const cleanUni = cleanUniverseId(record.universe);
        const cleanedRecord: ScannedAnomalyRecord = {
            ...record,
            universe: cleanUni
        };
        const existing = await db.scannedAnomalies
            .where('[universe+anomalyId]')
            .equals([cleanUni, record.anomalyId])
            .first();

        if (existing && existing.id) {
            const sameCore =
                existing.name === cleanedRecord.name &&
                existing.level === cleanedRecord.level &&
                existing.stars === cleanedRecord.stars &&
                existing.category === cleanedRecord.category &&
                existing.environment === cleanedRecord.environment &&
                existing.targetCoords === cleanedRecord.targetCoords &&
                existing.waves === cleanedRecord.waves &&
                existing.lithiumCost === cleanedRecord.lithiumCost &&
                existing.metal === cleanedRecord.metal &&
                existing.crystal === cleanedRecord.crystal &&
                existing.deuterium === cleanedRecord.deuterium &&
                existing.totalPossibleMsu === cleanedRecord.totalPossibleMsu &&
                (existing.shipsMsu || 0) === (cleanedRecord.shipsMsu || 0) &&
                (existing.originCoords || '') === (cleanedRecord.originCoords || '') &&
                (existing.playerId || '') === (cleanedRecord.playerId || '') &&
                (existing.items?.length || 0) === (cleanedRecord.items?.length || 0) &&
                (existing.economySpeed ?? '') === (cleanedRecord.economySpeed ?? '') &&
                (existing.playerClass || '') === (cleanedRecord.playerClass || '') &&
                (existing.generalT18BonusPct ?? '') === (cleanedRecord.generalT18BonusPct ?? '') &&
                (existing.metalBonusPct ?? '') === (cleanedRecord.metalBonusPct ?? '') &&
                (existing.crystalBonusPct ?? '') === (cleanedRecord.crystalBonusPct ?? '') &&
                (existing.deutBonusPct ?? '') === (cleanedRecord.deutBonusPct ?? '') &&
                (existing.shipsBonusPct ?? '') === (cleanedRecord.shipsBonusPct ?? '');

            if (sameCore && Math.abs((existing.scannedAt || 0) - (cleanedRecord.scannedAt || 0)) < 300_000) {
                return false;
            }
            await db.scannedAnomalies.update(existing.id, cleanedRecord);
            return true;
        } else {
            await db.scannedAnomalies.add(cleanedRecord);
            return true;
        }
    } catch (err) {
        console.error('OGame Nexus: Error saving scanned anomaly to DB', err);
        return false;
    }
}

export async function getScannedAnomalies(universe?: string): Promise<ScannedAnomalyRecord[]> {
    try {
        if (universe) {
            const cleanUni = cleanUniverseId(universe);
            return await db.scannedAnomalies.where('universe').equals(cleanUni).toArray();
        }
        return await db.scannedAnomalies.toArray();
    } catch (err) {
        console.error('OGame Nexus: Error reading scanned anomalies from DB', err);
        return [];
    }
}

export async function saveOrionScanToDB(record: Omit<OrionScanLog, 'id'>): Promise<boolean> {
    try {
        const cleanUni = cleanUniverseId(record.universe);
        const cleanPid = String(record.playerId || '').trim();
        const cost = Math.round(Number(record.scanCostLithium) || 0);
        if (!cleanUni || cost <= 0) return false;

        const ts = Number(record.timestamp) || Date.now();
        // Dedupe: ignore duplicate log within 2.5s for same (universe, playerId, scanCostLithium)
        const recent = await db.orionScans
            .where('timestamp')
            .between(ts - 2500, ts + 2500, true, true)
            .toArray();
        const isDup = recent.some(
            (r) =>
                cleanUniverseId(r.universe) === cleanUni &&
                String(r.playerId || '').trim() === cleanPid &&
                Math.abs((r.scanCostLithium || 0) - cost) <= 2
        );
        if (isDup) return false;

        await db.orionScans.add({
            universe: cleanUni,
            playerId: cleanPid,
            timestamp: ts,
            scanLevel: Math.max(0, Math.round(Number(record.scanLevel) || 0)),
            scanRange: Math.max(0, Math.round(Number(record.scanRange) || 0)),
            scanCostLithium: cost,
            resultsCount: Math.max(0, Math.round(Number(record.resultsCount) || 0)),
            source: record.source || 'indicator',
        });
        return true;
    } catch (err) {
        console.error('OGame Nexus: Error saving Orion scan log to DB', err);
        return false;
    }
}

/**
 * One-time passive backfill: groups historical scannedAnomalies bursts (within 5s sharing
 * scanCostLithium > 0) into initial orionScans entries so existing users immediately have
 * historical Scan Cost data.
 */
export async function backfillOrionScansFromScannedAnomalies(force = false): Promise<number> {
    try {
        if (!force) {
            const flag = await db.settings.get('orion_scans_backfilled_v1');
            if (flag) return 0;
        }

        const existingScans = await db.orionScans.toArray();
        if (!force && existingScans.length > 0) {
            await db.settings.put({ id: 'orion_scans_backfilled_v1', doneAt: Date.now() } as any);
            return 0;
        }

        const all = await db.scannedAnomalies.toArray();
        const withCost = all
            .filter((r) => (Number(r.scanCostLithium) || 0) > 0 && (Number(r.scannedAt) || 0) > 0)
            .sort((a, b) => (a.scannedAt || 0) - (b.scannedAt || 0));

        if (withCost.length === 0) {
            if (!force) {
                await db.settings.put({ id: 'orion_scans_backfilled_v1', doneAt: Date.now() } as any);
            }
            return 0;
        }

        const bursts: Omit<OrionScanLog, 'id'>[] = [];
        for (const r of withCost) {
            const uni = cleanUniverseId(r.universe);
            const pid = String(r.playerId || '').trim();
            const cost = Math.round(Number(r.scanCostLithium) || 0);
            const ts = Number(r.scannedAt) || 0;
            const last = bursts[bursts.length - 1];
            if (
                last &&
                last.universe === uni &&
                last.playerId === pid &&
                Math.abs(last.scanCostLithium - cost) <= 2 &&
                ts - last.timestamp <= 5000
            ) {
                last.resultsCount += 1;
            } else {
                bursts.push({
                    universe: uni,
                    playerId: pid,
                    timestamp: ts,
                    scanLevel: Math.max(0, Math.round(Number(r.scanLevelSetting) || 0)),
                    scanRange: Math.max(0, Math.round(Number(r.scanRangeSystems) || 0)),
                    scanCostLithium: cost,
                    resultsCount: 1,
                    source: 'backfill',
                });
            }
        }

        // Skip any burst that already matches an existing scan log within 5s
        const newBursts = bursts.filter((b) => !existingScans.some(
            (ex) =>
                cleanUniverseId(ex.universe) === b.universe &&
                String(ex.playerId || '').trim() === b.playerId &&
                Math.abs((ex.scanCostLithium || 0) - b.scanCostLithium) <= 2 &&
                Math.abs((ex.timestamp || 0) - b.timestamp) <= 5000
        ));

        if (newBursts.length > 0) {
            await db.orionScans.bulkAdd(newBursts);
            console.log(`[OGame Nexus] Backfilled ${newBursts.length} historical Orion scans from ${withCost.length} scanned anomalies.`);
        }
        await db.settings.put({ id: 'orion_scans_backfilled_v1', doneAt: Date.now(), count: newBursts.length } as any);
        return newBursts.length;
    } catch (err) {
        console.warn('OGame Nexus: Error backfilling Orion scans', err);
        return 0;
    }
}

/**
 * One-time migration for previously logged scanned anomalies:
 * Sets isPureResource to true for all existing entries that contain
 * exclusively Metal, Crystal, and Deuterium (no ships, artifacts, or lifeform experience).
 */
export async function migrateScannedAnomaliesPureStatus(): Promise<number> {
    try {
        const allRecords = await db.scannedAnomalies.toArray();
        if (allRecords.length === 0) return 0;

        const updates: ScannedAnomalyRecord[] = [];
        for (const r of allRecords) {
            const hasDrops = Boolean(
                r.hasShips ||
                r.hasArtifacts ||
                r.hasExperience ||
                (r.shipsMsu && r.shipsMsu > 0) ||
                (r.artifactsAmount && r.artifactsAmount.trim() !== '') ||
                (r.experienceAmount && r.experienceAmount.trim() !== '') ||
                (r.shipsText && r.shipsText.trim() !== '')
            );
            const hasResources = (r.metal > 0 || r.crystal > 0 || r.deuterium > 0);
            const shouldBePure = !hasDrops && hasResources;

            if (r.isPureResource !== shouldBePure && r.id) {
                updates.push({
                    ...r,
                    isPureResource: shouldBePure
                });
            }
        }

        if (updates.length > 0) {
            await db.scannedAnomalies.bulkPut(updates);
            console.log(`[OGame Nexus] Migrated isPureResource for ${updates.length} scanned anomalies.`);
        }
        return updates.length;
    } catch (err) {
        console.error('OGame Nexus: Error migrating scanned anomalies pure status', err);
        return 0;
    }
}

/**
 * Normalizes Unicode non-breaking spaces and dash ranges (en-dash, em-dash) to clean ASCII,
 * and repairs already-corrupted Windows-1252/ANSI mojibake artifacts like "Â â€“Â ".
 */
export function cleanRewardString(str: string | null | undefined): string {
    if (!str) return '';
    return str
        .replace(/\u00C2\s*/g, ' ')
        .replace(/\u00E2\u20AC\u201C|\u00E2\u20AC\u201D/g, '-')
        .replace(/[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ')
        .replace(/[\u2010-\u2015\u2212]/g, '-')
        .replace(/\s*-\s*/g, ' - ')
        .replace(/\s+/g, ' ')
        .trim();
}

export async function exportScannedAnomaliesAsCsv(universe?: string): Promise<string> {
    const list = await getScannedAnomalies(universe);
    if (list.length === 0) return '';
    const headers = [
        'id', 'anomalyId', 'universe', 'playerId', 'scannedAt', 'scannedAtIso',
        'name', 'stars', 'level', 'category', 'environment', 'waves',
        'distance', 'durationSeconds', 'durationText', 'targetCoords', 'originCoords',
        'lithiumCost', 'scanCostLithium', 'scanLevelSetting', 'scanRangeSystems',
        'metal', 'crystal', 'deuterium', 'totalPossibleMsu', 'yieldRatio',
        'hourlyMsu', 'hourlyLithium',
        'isPureResource', 'hasShips', 'shipsText', 'shipsMsu',
        'hasArtifacts', 'artifactsAmount', 'hasExperience', 'experienceAmount', 'items',
        'economySpeed', 'playerClass', 'generalT18BonusPct',
        'metalBonusPct', 'crystalBonusPct', 'deutBonusPct', 'shipsBonusPct'
    ];
    const rows = list.map(r => {
        const hasDrops = Boolean(
            r.hasShips ||
            r.hasArtifacts ||
            r.hasExperience ||
            (r.shipsMsu && r.shipsMsu > 0) ||
            (r.artifactsAmount && r.artifactsAmount.trim() !== '') ||
            (r.experienceAmount && r.experienceAmount.trim() !== '') ||
            (r.shipsText && r.shipsText.trim() !== '')
        );
        const hasResources = (r.metal > 0 || r.crystal > 0 || r.deuterium > 0);
        const isPure = r.isPureResource !== undefined
            ? Boolean(r.isPureResource)
            : (!hasDrops && hasResources);

        return [
            r.id ?? '',
            r.anomalyId,
            r.universe,
            r.playerId,
            r.scannedAt,
            new Date(r.scannedAt).toISOString(),
            `"${(cleanRewardString(r.name) || '').replace(/"/g, '""')}"`,
            r.stars,
            r.level,
            r.category,
            r.environment,
            r.waves,
            r.distance,
            r.durationSeconds,
            `"${cleanRewardString(r.durationText)}"`,
            `"${r.targetCoords}"`,
            `"${r.originCoords || ''}"`,
            r.lithiumCost,
            r.scanCostLithium ?? '',
            r.scanLevelSetting ?? '',
            r.scanRangeSystems ?? '',
            r.metal,
            r.crystal,
            r.deuterium,
            r.totalPossibleMsu,
            r.yieldRatio,
            r.hourlyMsu,
            r.hourlyLithium,
            isPure ? 1 : 0,
            r.hasShips ? 1 : 0,
            `"${cleanRewardString(r.shipsText).replace(/"/g, '""')}"`,
            r.shipsMsu ?? 0,
            r.hasArtifacts ? 1 : 0,
            `"${cleanRewardString(r.artifactsAmount).replace(/"/g, '""')}"`,
            r.hasExperience ? 1 : 0,
            `"${cleanRewardString(r.experienceAmount).replace(/"/g, '""')}"`,
            `"${cleanRewardString(r.items).replace(/"/g, '""')}"`,
            r.economySpeed ?? '',
            `"${(r.playerClass || '').replace(/"/g, '""')}"`,
            r.generalT18BonusPct ?? '',
            r.metalBonusPct ?? '',
            r.crystalBonusPct ?? '',
            r.deutBonusPct ?? '',
            r.shipsBonusPct ?? ''
        ].join(',');
    });
    // Prepend UTF-8 BOM so Microsoft Excel automatically recognizes UTF-8 encoding
    return '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
}

export async function exportScannedAnomaliesAsJson(universe?: string): Promise<string> {
    const list = await getScannedAnomalies(universe);
    const sanitized = list.map(r => {
        const hasDrops = Boolean(
            r.hasShips ||
            r.hasArtifacts ||
            r.hasExperience ||
            (r.shipsMsu && r.shipsMsu > 0) ||
            (r.artifactsAmount && r.artifactsAmount.trim() !== '') ||
            (r.experienceAmount && r.experienceAmount.trim() !== '') ||
            (r.shipsText && r.shipsText.trim() !== '')
        );
        const hasResources = (r.metal > 0 || r.crystal > 0 || r.deuterium > 0);
        const isPure = r.isPureResource !== undefined
            ? Boolean(r.isPureResource)
            : (!hasDrops && hasResources);

        return {
            ...r,
            isPureResource: isPure,
            name: cleanRewardString(r.name),
            durationText: cleanRewardString(r.durationText),
            shipsText: r.shipsText ? cleanRewardString(r.shipsText) : undefined,
            artifactsAmount: r.artifactsAmount ? cleanRewardString(r.artifactsAmount) : undefined,
            experienceAmount: r.experienceAmount ? cleanRewardString(r.experienceAmount) : undefined,
            items: r.items ? cleanRewardString(r.items) : undefined
        };
    });
    return JSON.stringify(sanitized, null, 2);
}
