import { db, CombatReport, AnomalyMission } from '../db';
import { SHIP_DATA, DEFENCE_DATA } from '../db/staticData';
import { isSameUniverse } from './universe';

export interface CombatLossesBreakdown {
    playerLossesMsu: number;
    playerLossesRaw: number;
    playerLossesMetal: number;
    playerLossesCrystal: number;
    playerLossesDeuterium: number;
    enemyDestroyedMsu: number;
    enemyDestroyedRaw: number;
    playerLostShips: Record<string, number>;
    isPlayerAttacker: boolean;
    isPlayerDefender: boolean;
    opponentName: string;
    isWin: boolean;
    isLoss: boolean;
    isDraw: boolean;
}

export interface PlayerCombatEvaluation extends CombatLossesBreakdown {
    playerSide: 'attacker' | 'defender' | 'both' | 'unknown';
    isPrimaryDefender: boolean;
    playerOutcome: 'win' | 'loss' | 'draw' | 'unknown';
    signedLootMetal: number;
    signedLootCrystal: number;
    signedLootDeuterium: number;
    signedLootMsu: number;
    netMetal: number;
    netCrystal: number;
    netDeuterium: number;
    netMsu: number;
}

export const DEFENCE_COSTS: Record<number, { metal: number; crystal: number; deuterium: number }> = {
    401: { metal: 2000, crystal: 0, deuterium: 0 },       // Rocket Launcher
    402: { metal: 1500, crystal: 500, deuterium: 0 },     // Light Laser
    403: { metal: 6000, crystal: 2000, deuterium: 0 },    // Heavy Laser
    404: { metal: 20000, crystal: 15000, deuterium: 2000 }, // Gauss Cannon
    405: { metal: 5000, crystal: 3000, deuterium: 0 },    // Ion Cannon
    406: { metal: 50000, crystal: 50000, deuterium: 30000 }, // Plasma Turret
    407: { metal: 10000, crystal: 10000, deuterium: 0 },  // Small Shield Dome
    408: { metal: 50000, crystal: 50000, deuterium: 0 },  // Large Shield Dome
    502: { metal: 8000, crystal: 0, deuterium: 2000 },    // Anti-Ballistic Missiles
    503: { metal: 12500, crystal: 2500, deuterium: 10000 }, // Interplanetary Missiles
};

export const TECH_ID_TO_COST: Record<number, { name: string; metal: number; crystal: number; deuterium: number; msu: number; isDefence?: boolean }> = {};

SHIP_DATA.forEach((s) => {
    const m = s.metadata?.cost?.metal || 0;
    const c = s.metadata?.cost?.crystal || 0;
    const d = s.metadata?.cost?.deuterium || 0;
    const msu = m * 1.0 + c * 1.5 + d * 3.0;
    TECH_ID_TO_COST[s.id] = { name: s.name, metal: m, crystal: c, deuterium: d, msu, isDefence: false };
});

DEFENCE_DATA.forEach((def) => {
    const dc = DEFENCE_COSTS[def.id];
    if (dc) {
        const msu = dc.metal * 1.0 + dc.crystal * 1.5 + dc.deuterium * 3.0;
        TECH_ID_TO_COST[def.id] = { name: def.name, metal: dc.metal, crystal: dc.crystal, deuterium: dc.deuterium, msu, isDefence: true };
    }
});

/**
 * Calculates the exact player and enemy casualties for any combat report,
 * correctly accounting for whether the player was attacker or defender.
 */
export function getCombatPlayerAndEnemyLosses(
    combat: CombatReport | any,
    playerId?: string,
    playerName?: string
): CombatLossesBreakdown {
    const pIdStr = playerId ? String(playerId).trim() : '';
    const pNameLower = playerName ? playerName.toLowerCase().trim() : '';

    let isPlayerAttacker = false;
    let isPlayerDefender = false;
    const playerFleetIds = new Set<number>();
    let opponentName = '';

    if (combat.rawFleets && Array.isArray(combat.rawFleets)) {
        combat.rawFleets.forEach((f: any) => {
            const rawPid = f.player?.id ?? f.playerId;
            const fPlayerId = rawPid !== undefined && rawPid !== null ? String(rawPid).trim() : '';
            const rawPname = f.player?.name ?? f.name ?? f.playerName;
            const fPlayerName = rawPname ? String(rawPname).toLowerCase().trim() : '';
            const isMatch = (pIdStr && fPlayerId === pIdStr) || (pNameLower && fPlayerName === pNameLower);

            if (isMatch) {
                if (f.side === 'attacker' || f.isAttacker) isPlayerAttacker = true;
                if (f.side === 'defender' || f.isDefender) isPlayerDefender = true;
                if (f.fleetId) playerFleetIds.add(Number(f.fleetId));
            } else {
                if (!opponentName && f.player?.name) {
                    opponentName = f.player.name;
                }
            }
        });
    }

    // Fallback: check attackerName / defenderName
    if (!isPlayerAttacker && !isPlayerDefender) {
        if (pNameLower && combat.attackerName && combat.attackerName.toLowerCase().trim() === pNameLower) {
            isPlayerAttacker = true;
            opponentName = combat.defenderName || '';
        } else if (pNameLower && combat.defenderName && combat.defenderName.toLowerCase().trim() === pNameLower) {
            isPlayerDefender = true;
            opponentName = combat.attackerName || '';
        } else {
            const cleanCoords = combat.coords ? String(combat.coords).replace(/[\[\]]/g, '').trim() : '';
            const isExpedition = Boolean(combat.isExpedition || cleanCoords.endsWith(':16'));
            const isNpcAttacker = combat.attackerName?.toLowerCase().includes('deep space') ||
                                  combat.attackerName?.toLowerCase().includes('pirate') ||
                                  combat.attackerName?.toLowerCase().includes('alien');
            if (isExpedition) {
                isPlayerDefender = true;
                opponentName = combat.attackerName || 'Expedition Hostiles';
            } else if (isNpcAttacker) {
                isPlayerDefender = true;
                opponentName = combat.attackerName || 'Deep space';
            } else {
                isPlayerDefender = true;
                opponentName = combat.attackerName || 'Enemy';
            }
        }
    }

    if (!opponentName) {
        opponentName = isPlayerAttacker ? (combat.defenderName || 'Defender') : (combat.attackerName || 'Attacker');
    }

    const rawWinner = combat.winner || combat.rawResult?.winner || 'none';
    const isWin = (rawWinner === 'attacker' && isPlayerAttacker) || (rawWinner === 'defender' && isPlayerDefender);
    const isLoss = (rawWinner === 'attacker' && isPlayerDefender) || (rawWinner === 'defender' && isPlayerAttacker);
    const isDraw = rawWinner === 'none' || rawWinner === 'draw';

    let playerLossesMsu = 0;
    let playerLossesRaw = 0;
    let playerLossesMetal = 0;
    let playerLossesCrystal = 0;
    let playerLossesDeuterium = 0;
    let enemyDestroyedMsu = 0;
    let enemyDestroyedRaw = 0;
    const playerLostShips: Record<string, number> = {};
    let calculatedFromRounds = false;

    // Check last combat round for precise technology-level destroyed counts
    const rounds = combat.rawCombatRounds || combat.rawResult?.combatRounds;
    if (Array.isArray(rounds) && rounds.length > 0) {
        const lastRound = rounds[rounds.length - 1];
        if (lastRound && Array.isArray(lastRound.fleets)) {
            lastRound.fleets.forEach((rf: any) => {
                const rfId = Number(rf.fleetId);
                const isPlayerFleet = playerFleetIds.size > 0 
                    ? playerFleetIds.has(rfId)
                    : (isPlayerAttacker ? rf.side === 'attacker' : rf.side === 'defender');

                if (Array.isArray(rf.technologies)) {
                    rf.technologies.forEach((tech: any) => {
                        const count = Number(tech.destroyedTotal || tech.destroyed || 0);
                        if (count <= 0) return;

                        const costInfo = TECH_ID_TO_COST[tech.technologyId];
                        const unitMsu = costInfo ? costInfo.msu : 0;
                        const unitRaw = costInfo ? (costInfo.metal + costInfo.crystal + costInfo.deuterium) : 0;

                        if (isPlayerFleet) {
                            calculatedFromRounds = true;
                            // Estimate 30% permanent loss for planetary defenses (approx. 70% auto-rebuilt)
                            const lossFactor = costInfo?.isDefence ? 0.3 : 1.0;
                            playerLossesMsu += unitMsu * count * lossFactor;
                            playerLossesRaw += unitRaw * count * lossFactor;
                            if (costInfo) {
                                playerLossesMetal += costInfo.metal * count * lossFactor;
                                playerLossesCrystal += costInfo.crystal * count * lossFactor;
                                playerLossesDeuterium += costInfo.deuterium * count * lossFactor;
                            }
                            const shipName = costInfo ? costInfo.name : `Ship ${tech.technologyId}`;
                            playerLostShips[shipName] = (playerLostShips[shipName] || 0) + count;
                        } else {
                            enemyDestroyedMsu += unitMsu * count;
                            enemyDestroyedRaw += unitRaw * count;
                        }
                    });
                }
            });
        }
    }

    // Fallback if combat rounds were not available
    if (!calculatedFromRounds || playerLossesMsu === 0) {
        const attLosses = Number(combat.attackerLosses || 0);
        const defLosses = Number(combat.defenderLosses || 0);

        if (isPlayerAttacker) {
            playerLossesRaw = attLosses;
            enemyDestroyedRaw = defLosses;
        } else {
            playerLossesRaw = defLosses;
            enemyDestroyedRaw = attLosses;
        }

        // Try to reconstruct exact ship losses from rawFleets if fleet was completely destroyed
        let reconstructedFromFleets = false;
        if (combat.rawFleets && Array.isArray(combat.rawFleets)) {
            const playerFleets = combat.rawFleets.filter((f: any) => {
                const fId = Number(f.fleetId);
                return playerFleetIds.size > 0 ? playerFleetIds.has(fId) : (isPlayerAttacker ? (f.side === 'attacker' || f.isAttacker) : (f.side === 'defender' || f.isDefender));
            });

            let fleetTotalRaw = 0;
            let fleetPermanentRaw = 0;
            let fleetTotalMsu = 0;
            let fleetTotalMetal = 0;
            let fleetTotalCrystal = 0;
            let fleetTotalDeuterium = 0;
            const tempLostShips: Record<string, number> = {};

            playerFleets.forEach((pf: any) => {
                if (Array.isArray(pf.combatTechnologies)) {
                    pf.combatTechnologies.forEach((ct: any) => {
                        const count = Number(ct.amount || 0);
                        const costInfo = TECH_ID_TO_COST[ct.technologyId];
                        if (costInfo && count > 0) {
                            const rawFull = (costInfo.metal + costInfo.crystal + costInfo.deuterium) * count;
                            const lossFactor = costInfo.isDefence ? 0.3 : 1.0;
                            fleetTotalRaw += rawFull;
                            fleetPermanentRaw += rawFull * lossFactor;
                            fleetTotalMsu += costInfo.msu * count * lossFactor;
                            fleetTotalMetal += costInfo.metal * count * lossFactor;
                            fleetTotalCrystal += costInfo.crystal * count * lossFactor;
                            fleetTotalDeuterium += costInfo.deuterium * count * lossFactor;
                            tempLostShips[costInfo.name] = (tempLostShips[costInfo.name] || 0) + count;
                        }
                    });
                }
            });

            // If player lost the battle or all ships were wiped
            if (fleetTotalRaw > 0 && (isLoss || Math.abs(fleetTotalRaw - playerLossesRaw) < 1000)) {
                playerLossesMsu = fleetTotalMsu;
                playerLossesRaw = fleetPermanentRaw;
                playerLossesMetal = fleetTotalMetal;
                playerLossesCrystal = fleetTotalCrystal;
                playerLossesDeuterium = fleetTotalDeuterium;
                Object.assign(playerLostShips, tempLostShips);
                reconstructedFromFleets = true;
            }
        }

        if (!reconstructedFromFleets) {
            playerLossesMsu = playerLossesMsu > 0 ? playerLossesMsu : Math.round(playerLossesRaw * 1.35);
        }
        enemyDestroyedMsu = enemyDestroyedMsu > 0 ? enemyDestroyedMsu : Math.round(enemyDestroyedRaw * 1.35);
    }

    return {
        playerLossesMsu: Math.round(playerLossesMsu),
        playerLossesRaw: Math.round(playerLossesRaw),
        playerLossesMetal: Math.round(playerLossesMetal),
        playerLossesCrystal: Math.round(playerLossesCrystal),
        playerLossesDeuterium: Math.round(playerLossesDeuterium),
        enemyDestroyedMsu: Math.round(enemyDestroyedMsu),
        enemyDestroyedRaw: Math.round(enemyDestroyedRaw),
        playerLostShips,
        isPlayerAttacker,
        isPlayerDefender,
        opponentName,
        isWin,
        isLoss,
        isDraw
    };
}

/**
 * Evaluates a combat report strictly from the active player's perspective:
 * - Resolves attacker vs defender vs ACS ally defender vs PvE (Anomaly / Expedition)
 * - Signs loot (+ when attacker raids, - when primary planet defender loses loot, 0 on ACS ally defense / PvE)
 * - Uses permanent unit losses (100% ships, 30% rebuilt defenses)
 */
export function evaluatePlayerCombatOutcome(
    combat: CombatReport | any,
    playerId?: string,
    playerName?: string,
    ownedPlanetCoords?: Set<string> | string[],
    rates?: { metal?: number; crystal?: number; deuterium?: number }
): PlayerCombatEvaluation {
    const pIdStr = playerId ? String(playerId).trim() : '';
    const pNameLower = playerName ? playerName.toLowerCase().trim() : '';
    const ownedSet = ownedPlanetCoords instanceof Set
        ? ownedPlanetCoords
        : new Set((ownedPlanetCoords || []).map((c) => String(c || '').replace(/[\[\]]/g, '').trim()).filter(Boolean));

    let matchedAttacker = false;
    let matchedDefender = false;
    let firstDefenderMatched = false;

    if (combat.rawFleets && Array.isArray(combat.rawFleets) && combat.rawFleets.length > 0) {
        let seenDefenderSlot = false;
        combat.rawFleets.forEach((f: any) => {
            const rawPid = f.player?.id ?? f.playerId;
            const fPlayerId = rawPid !== undefined && rawPid !== null ? String(rawPid).trim() : '';
            const rawPname = f.player?.name ?? f.name ?? f.playerName;
            const fPlayerName = rawPname ? String(rawPname).toLowerCase().trim() : '';
            const isMatch = (pIdStr && fPlayerId === pIdStr) || (pNameLower && fPlayerName === pNameLower);
            const isAtt = Boolean(f.side === 'attacker' || f.isAttacker);
            const isDef = Boolean(f.side === 'defender' || f.isDefender);

            if (isDef && !seenDefenderSlot) {
                seenDefenderSlot = true;
                if (isMatch) firstDefenderMatched = true;
            }
            if (isMatch) {
                if (isAtt) matchedAttacker = true;
                if (isDef) matchedDefender = true;
            }
        });
    }

    if (!matchedAttacker && !matchedDefender && pNameLower) {
        if (combat.attackerName && combat.attackerName.toLowerCase().trim() === pNameLower) {
            matchedAttacker = true;
        }
        if (combat.defenderName && combat.defenderName.toLowerCase().trim() === pNameLower) {
            matchedDefender = true;
            firstDefenderMatched = true;
        }
    }

    const cleanCoords = combat.coords ? String(combat.coords).replace(/[\[\]]/g, '').trim() : '';
    const isExpedition = Boolean(combat.isExpedition || cleanCoords.endsWith(':16'));
    const isAnomaly = Boolean(combat.isAnomaly || combat.anomalyId);
    const isPvE = isExpedition || isAnomaly;

    if (!matchedAttacker && !matchedDefender) {
        if (isExpedition || isAnomaly) {
            matchedDefender = true;
        } else if (cleanCoords && ownedSet.has(cleanCoords)) {
            matchedDefender = true;
            firstDefenderMatched = true;
        }
    }

    let playerSide: PlayerCombatEvaluation['playerSide'] = 'unknown';
    if (matchedAttacker && matchedDefender) playerSide = 'both';
    else if (matchedAttacker) playerSide = 'attacker';
    else if (matchedDefender) playerSide = 'defender';

    if (playerSide === 'unknown') {
        return {
            playerLossesMsu: 0,
            playerLossesRaw: 0,
            playerLossesMetal: 0,
            playerLossesCrystal: 0,
            playerLossesDeuterium: 0,
            enemyDestroyedMsu: 0,
            enemyDestroyedRaw: 0,
            playerLostShips: {},
            isPlayerAttacker: false,
            isPlayerDefender: false,
            opponentName: combat.attackerName || combat.defenderName || 'Unknown',
            isWin: false,
            isLoss: false,
            isDraw: false,
            playerSide: 'unknown',
            isPrimaryDefender: false,
            playerOutcome: 'unknown',
            signedLootMetal: 0,
            signedLootCrystal: 0,
            signedLootDeuterium: 0,
            signedLootMsu: 0,
            netMetal: 0,
            netCrystal: 0,
            netDeuterium: 0,
            netMsu: 0,
        };
    }

    const breakdown = getCombatPlayerAndEnemyLosses(combat, playerId, playerName);

    const rawWinner = String(combat.winner || combat.rawResult?.winner || 'none').toLowerCase();
    let playerOutcome: PlayerCombatEvaluation['playerOutcome'] = 'draw';
    if (rawWinner === 'none' || rawWinner === 'draw') {
        playerOutcome = 'draw';
    } else if (
        (rawWinner === 'attacker' && playerSide === 'attacker') ||
        (rawWinner === 'defender' && playerSide === 'defender')
    ) {
        playerOutcome = 'win';
    } else if (
        (rawWinner === 'attacker' && playerSide === 'defender') ||
        (rawWinner === 'defender' && playerSide === 'attacker')
    ) {
        playerOutcome = 'loss';
    }

    const defNameMatch = Boolean(pNameLower && combat.defenderName && combat.defenderName.toLowerCase().trim() === pNameLower);
    const planetOwnerMatch = Boolean(cleanCoords && ownedSet.has(cleanCoords));
    const isPrimaryDefender = playerSide === 'defender' && !isPvE && (firstDefenderMatched || defNameMatch || planetOwnerMatch);

    const rawLootM = Number(combat.loot?.metal) || 0;
    const rawLootC = Number(combat.loot?.crystal) || 0;
    const rawLootD = Number(combat.loot?.deuterium) || 0;

    let signedLootMetal = 0;
    let signedLootCrystal = 0;
    let signedLootDeuterium = 0;
    if (!isPvE) {
        if (playerSide === 'attacker') {
            signedLootMetal = rawLootM;
            signedLootCrystal = rawLootC;
            signedLootDeuterium = rawLootD;
        } else if (playerSide === 'defender' && isPrimaryDefender) {
            signedLootMetal = -rawLootM;
            signedLootCrystal = -rawLootC;
            signedLootDeuterium = -rawLootD;
        }
    }

    const rMetal = rates?.metal && rates.metal > 0 ? rates.metal : 3;
    const rCrystal = rates?.crystal && rates.crystal > 0 ? rates.crystal : 2;
    const rDeut = rates?.deuterium && rates.deuterium > 0 ? rates.deuterium : 1;
    const cMult = rMetal / rCrystal;
    const dMult = rMetal / rDeut;

    const signedLootMsu = Math.round(signedLootMetal + signedLootCrystal * cMult + signedLootDeuterium * dMult);
    const hasSplitLosses = (breakdown.playerLossesMetal + breakdown.playerLossesCrystal + breakdown.playerLossesDeuterium) > 0;
    const computedLossesMsu = hasSplitLosses
        ? Math.round(breakdown.playerLossesMetal + breakdown.playerLossesCrystal * cMult + breakdown.playerLossesDeuterium * dMult)
        : breakdown.playerLossesMsu;

    const netMetal = signedLootMetal - breakdown.playerLossesMetal;
    const netCrystal = signedLootCrystal - breakdown.playerLossesCrystal;
    const netDeuterium = signedLootDeuterium - breakdown.playerLossesDeuterium;
    const netMsu = signedLootMsu - computedLossesMsu;

    return {
        ...breakdown,
        playerLossesMsu: computedLossesMsu,
        isWin: playerOutcome === 'win',
        isLoss: playerOutcome === 'loss',
        isDraw: playerOutcome === 'draw',
        playerSide,
        isPrimaryDefender,
        playerOutcome,
        signedLootMetal,
        signedLootCrystal,
        signedLootDeuterium,
        signedLootMsu,
        netMetal,
        netCrystal,
        netDeuterium,
        netMsu,
    };
}

/**
 * Recalculates the true player casualties and net balance of an anomaly mission
 * based on all linked combat reports in Dexie DB.
 */
export async function recalculateAnomalyMissionLosses(
    missionId: string,
    playerId?: string
): Promise<AnomalyMission | null> {
    const mission = await db.anomalyMissions.get(missionId);
    if (!mission) return null;

    const account = playerId
        ? await db.accounts.get(String(playerId))
        : (mission.playerId ? await db.accounts.get(String(mission.playerId)) : (await db.accounts.toArray())[0]);

    // Gather all linked combat report IDs + any combats in DB matching this anomalyId
    const reportIdsSet = new Set<string>(mission.combatReportIds || []);
    try {
        const numId = Number(missionId);
        if (!isNaN(numId)) {
            const matchingAnomalyCombats = await db.combatReports.where('anomalyId').equals(numId).toArray();
            matchingAnomalyCombats.forEach((c) => {
                if (c.messageId) reportIdsSet.add(c.messageId);
            });
        }
        const strMatches = await db.combatReports.where('anomalyId').equals(missionId as any).toArray();
        strMatches.forEach((c) => {
            if (c.messageId) reportIdsSet.add(c.messageId);
        });
    } catch (e) {
        try {
            const allCombats = await db.combatReports.filter(c => String(c.anomalyId) === String(missionId)).toArray();
            allCombats.forEach(c => {
                if (c.messageId) reportIdsSet.add(c.messageId);
            });
        } catch (inner) {}
    }

    const reportIds = Array.from(reportIdsSet);
    let totalPlayerLossesMsu = 0;
    let totalEnemyDestroyedMsu = 0;

    if (reportIds.length > 0) {
        const rawCombats = await db.combatReports.bulkGet(reportIds);
        const combats = rawCombats.filter(
            (c): c is CombatReport => Boolean(c && (!mission.universe || !c.universe || isSameUniverse(c.universe, mission.universe)))
        );
        for (const combat of combats) {
            const b = getCombatPlayerAndEnemyLosses(combat, account?.playerId || playerId, account?.playerName);
            totalPlayerLossesMsu += b.playerLossesMsu;
            totalEnemyDestroyedMsu += b.enemyDestroyedMsu;
        }
    }

    const uniqueWaves = mission.waves || [];
    const waveGross = uniqueWaves.reduce((sum, w) => sum + (w.msuValue || 0), 0);
    const totalClaimedMsu = waveGross > 0 ? waveGross : (mission.totalClaimedMsu || 0);

    const debrisMsu = mission.totalDebrisHarvestedMsu || (mission.debrisHarvests || []).reduce((sum, d) => sum + (d.msuValue || 0), 0);
    const grossTotal = totalClaimedMsu + debrisMsu;
    const netProfitMsu = grossTotal - totalPlayerLossesMsu;
    const totalClaimedLithium = mission.totalClaimedLithium || 0;
    const msuPerLithium = totalClaimedLithium > 0 ? grossTotal / totalClaimedLithium : 0;

    const totalWaves = Math.max(mission.totalWaves || 1, uniqueWaves.length, reportIds.length);
    let status = mission.status;
    const nowSec = Math.floor(Date.now() / 1000);
    if (status === 'in_progress') {
        const isPastDespawn = mission.despawnTimestamp ? nowSec >= mission.despawnTimestamp : false;
        const isAllWavesCollected = (uniqueWaves.length > 0 && totalWaves > 0 && uniqueWaves.length >= totalWaves);
        const isOld = (Date.now() - (mission.updatedAt || mission.createdAt || 0)) > 24 * 3600 * 1000;
        if (isPastDespawn || isAllWavesCollected || isOld) {
            status = 'completed';
        }
    }

    const currentWave = status === 'completed' ? totalWaves : Math.max(mission.currentWave || 1, uniqueWaves.length, reportIds.length);
    const nextCategory = (totalPlayerLossesMsu > 0 || reportIds.length > 0) ? 'combat' : mission.category;

    const prevReportIds = mission.combatReportIds || [];
    const reportsChanged =
        prevReportIds.length !== reportIds.length ||
        reportIds.some((id, idx) => prevReportIds[idx] !== id);

    const hasChanges =
        reportsChanged ||
        mission.status !== status ||
        (mission.totalWaves || 0) !== totalWaves ||
        (mission.currentWave || 0) !== currentWave ||
        (mission.totalClaimedMsu || 0) !== totalClaimedMsu ||
        (mission.fleetLossesMsu || 0) !== totalPlayerLossesMsu ||
        (mission.enemyDestroyedMsu || 0) !== totalEnemyDestroyedMsu ||
        (mission.netProfitMsu || 0) !== netProfitMsu ||
        Math.abs((mission.msuPerLithium || 0) - msuPerLithium) > 1e-6 ||
        mission.category !== nextCategory;

    if (!hasChanges) {
        return mission;
    }

    const updated: AnomalyMission = {
        ...mission,
        status,
        combatReportIds: reportIds,
        totalWaves,
        currentWave,
        totalClaimedMsu,
        fleetLossesMsu: totalPlayerLossesMsu,
        enemyDestroyedMsu: totalEnemyDestroyedMsu,
        netProfitMsu,
        msuPerLithium,
        category: nextCategory,
        // Preserve existing mission timestamp so background recalculation never pulls historical missions into today
        updatedAt: mission.updatedAt || mission.createdAt || Date.now()
    };

    await db.anomalyMissions.put(updated);
    return updated;
}

/**
 * Self-healing pass over all anomaly missions to fix any previously inverted
 * or missing combat casualties.
 */
export async function recalculateAllAnomalyMissionLosses(): Promise<void> {
    try {
        const missions = await db.anomalyMissions.toArray();
        for (const m of missions) {
            if ((m.combatReportIds && m.combatReportIds.length > 0) || m.id) {
                await recalculateAnomalyMissionLosses(m.id, m.playerId);
            }
        }
    } catch (err) {
        console.warn('OGame Nexus: Error recalculating all anomaly mission losses', err);
    }
}
