import { useState, useEffect } from 'react';
import { SHIP_DATA } from '../db/staticData';
import { calculateEmpireProduction } from './amortizationCalc';
import { evaluatePlayerCombatOutcome } from './anomalyCombat';
import { stripLegacyBakedShipCosts } from './orionShipResolver';

export interface EmpireYieldConfig {
    includeMines: boolean;
    includeExpeditions: boolean;
    includeAnomalies: boolean;
    includeSalvagedFleet: boolean;
    includeCombatProfits: boolean;
    includeDebrisFields: boolean;
    scrapMerchantRatio: number; // e.g. 0.75 for 75%
}

export const DEFAULT_EMPIRE_YIELD_CONFIG: EmpireYieldConfig = {
    includeMines: true,
    includeExpeditions: true,
    includeAnomalies: true,
    includeSalvagedFleet: true,
    includeCombatProfits: true,
    includeDebrisFields: true,
    scrapMerchantRatio: 0.75
};

export const YIELD_CONFIG_STORAGE_KEY = 'og_nexus_empire_yield_config';

export function getEmpireYieldConfig(): EmpireYieldConfig {
    try {
        const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(YIELD_CONFIG_STORAGE_KEY) : null;
        if (stored) {
            const parsed = JSON.parse(stored);
            return {
                includeMines: parsed.includeMines !== undefined ? Boolean(parsed.includeMines) : true,
                includeExpeditions: parsed.includeExpeditions !== undefined ? Boolean(parsed.includeExpeditions) : true,
                includeAnomalies: parsed.includeAnomalies !== undefined ? Boolean(parsed.includeAnomalies) : true,
                includeSalvagedFleet: parsed.includeSalvagedFleet !== undefined ? Boolean(parsed.includeSalvagedFleet) : true,
                includeCombatProfits: parsed.includeCombatProfits !== undefined ? Boolean(parsed.includeCombatProfits) : true,
                includeDebrisFields: parsed.includeDebrisFields !== undefined ? Boolean(parsed.includeDebrisFields) : true,
                scrapMerchantRatio: typeof parsed.scrapMerchantRatio === 'number' && parsed.scrapMerchantRatio >= 0 && parsed.scrapMerchantRatio <= 1
                    ? parsed.scrapMerchantRatio
                    : 0.75
            };
        }
    } catch (e) {
        console.warn('OGame Nexus: Failed to parse empire yield config from storage', e);
    }
    return { ...DEFAULT_EMPIRE_YIELD_CONFIG };
}

export function saveEmpireYieldConfig(config: Partial<EmpireYieldConfig>): EmpireYieldConfig {
    const current = getEmpireYieldConfig();
    const updated: EmpireYieldConfig = {
        ...current,
        ...config
    };
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(YIELD_CONFIG_STORAGE_KEY, JSON.stringify(updated));
        }
        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
            chrome.storage.local.set({ [YIELD_CONFIG_STORAGE_KEY]: updated });
        }
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('nexus_yield_config_changed', { detail: updated }));
        }
    } catch (e) {
        console.warn('OGame Nexus: Failed to save empire yield config', e);
    }
    return updated;
}

export function useEmpireYieldConfig(): [EmpireYieldConfig, (newConfig: Partial<EmpireYieldConfig>) => void] {
    const [config, setConfig] = useState<EmpireYieldConfig>(getEmpireYieldConfig);

    useEffect(() => {
        const handler = (e: Event) => {
            const detail = (e as CustomEvent<EmpireYieldConfig>).detail;
            if (detail) {
                setConfig(detail);
            } else {
                setConfig(getEmpireYieldConfig());
            }
        };

        if (typeof window !== 'undefined') {
            window.addEventListener('nexus_yield_config_changed', handler);
            window.addEventListener('storage', handler);
        }

        if (typeof chrome !== 'undefined' && chrome.storage?.local) {
            chrome.storage.local.get(YIELD_CONFIG_STORAGE_KEY, (res) => {
                if (res && res[YIELD_CONFIG_STORAGE_KEY]) {
                    setConfig(res[YIELD_CONFIG_STORAGE_KEY]);
                    try {
                        localStorage.setItem(YIELD_CONFIG_STORAGE_KEY, JSON.stringify(res[YIELD_CONFIG_STORAGE_KEY]));
                    } catch {}
                }
            });
            const handleStorageChange = (changes: { [key: string]: chrome.storage.StorageChange }, areaName: string) => {
                if (areaName === 'local' && changes[YIELD_CONFIG_STORAGE_KEY]) {
                    setConfig(changes[YIELD_CONFIG_STORAGE_KEY].newValue);
                }
            };
            chrome.storage.onChanged.addListener(handleStorageChange);
            return () => {
                if (typeof window !== 'undefined') {
                    window.removeEventListener('nexus_yield_config_changed', handler);
                    window.removeEventListener('storage', handler);
                }
                chrome.storage.onChanged.removeListener(handleStorageChange);
            };
        }

        return () => {
            if (typeof window !== 'undefined') {
                window.removeEventListener('nexus_yield_config_changed', handler);
                window.removeEventListener('storage', handler);
            }
        };
    }, []);

    const updateConfig = (newConfig: Partial<EmpireYieldConfig>) => {
        const updated = saveEmpireYieldConfig(newConfig);
        setConfig(updated);
    };

    return [config, updateConfig];
}

export interface EmpireDailyYieldBreakdown {
    // Effective values (factoring in checkboxes & scrap merchant ratio)
    mineHourlyMSU: number;
    mineDailyMSU: number;
    expResDailyMSU: number;
    anomalyDailyMSU: number;
    expShipDailyMSU: number;
    combatDailyMSU: number;
    debrisDailyMSU: number;
    totalDailyYieldMSU: number;

    // Raw unscaled values (for display/inspection in UI slats & modals)
    rawMineDailyMSU: number;
    rawExpResDailyMSU: number;
    rawAnomalyDailyMSU: number;
    rawExpShipDailyMSU: number;
    rawCombatDailyMSU: number;
    rawDebrisDailyMSU: number;
    rawTotalDailyMSU: number;

    // Scrap settings & config
    scrapMerchantRatio: number;
    config: EmpireYieldConfig;

    daysTracked: number;
    rates: { metal: number; crystal: number; deuterium: number };

    // Per-resource breakdown
    mineDailyMetal: number;
    mineDailyCrystal: number;
    mineDailyDeut: number;
    expDailyMetal: number;
    expDailyCrystal: number;
    expDailyDeut: number;
    anomalyDailyMetal: number;
    anomalyDailyCrystal: number;
    anomalyDailyDeut: number;
    combatDailyMetal: number;
    combatDailyCrystal: number;
    combatDailyDeut: number;
    debrisDailyMetal: number;
    debrisDailyCrystal: number;
    debrisDailyDeut: number;
    dailyMetal: number;
    dailyCrystal: number;
    dailyDeuterium: number;
}

export function calculateTotalEmpireDailyYield(params: {
    activeAccount: any;
    planets: any[];
    expeditions?: any[];
    combatReports?: any[];
    debrisHarvests?: any[];
    anomalyMissions?: any[];
    rates?: { metal: number; crystal: number; deuterium: number };
    yieldConfig?: EmpireYieldConfig;
}): EmpireDailyYieldBreakdown {
    const { activeAccount, planets, expeditions = [], combatReports = [], debrisHarvests = [], anomalyMissions = [] } = params;
    const rates = params.rates || { metal: 3, crystal: 2, deuterium: 1 };
    const config = params.yieldConfig || getEmpireYieldConfig();
    const scrapRatio = typeof config.scrapMerchantRatio === 'number' && !isNaN(config.scrapMerchantRatio) ? config.scrapMerchantRatio : 0.75;
    const mMultiplier = 1;
    const cMultiplier = rates.metal / rates.crystal;
    const dMultiplier = rates.metal / rates.deuterium;
    const ownedPlanetCoords = (planets || [])
        .map((p: any) => String(p?.coords || '').replace(/[\[\]]/g, '').trim())
        .filter(Boolean);

    // 1. Mine production (24h)
    let totalMetalHourly = 0;
    let totalCrystalHourly = 0;
    let totalDeutHourly = 0;

    if (activeAccount && planets && planets.length > 0) {
        const calcResults = calculateEmpireProduction({ account: activeAccount, planets });
        if (calcResults) {
            planets.forEach(p => {
                if (!p || p.type === 'moon') return;
                const planetRes = calcResults.planets[p.id];
                // Prefer OGame's exact server-computed hourly production (full float precision;
                // OGame's Resource Packs sum full floats * 24 and floor the empire total)
                if (planetRes?.serverTotal) {
                    totalMetalHourly += planetRes.serverTotal.metal;
                    totalCrystalHourly += planetRes.serverTotal.crystal;
                    totalDeutHourly += planetRes.serverTotal.deuterium;
                } else if (planetRes?.total) {
                    totalMetalHourly += planetRes.total.metal || 0;
                    totalCrystalHourly += planetRes.total.crystal || 0;
                    totalDeutHourly += planetRes.total.deuterium || 0;
                }
            });
        }
    }

    const mineHourlyMSU = (totalMetalHourly * mMultiplier) + (totalCrystalHourly * cMultiplier) + (totalDeutHourly * dMultiplier);
    const mineDailyMSU = Math.floor(mineHourlyMSU * 24);
    const mineDailyMetal = Math.floor(totalMetalHourly * 24);
    const mineDailyCrystal = Math.floor(totalCrystalHourly * 24);
    const mineDailyDeut = Math.floor(totalDeutHourly * 24);

    const nowSec = Date.now() / 1000;
    const last7Days = nowSec - (7 * 24 * 60 * 60);

    // 2. Expeditions (Last 7 Days)
    let expRes7dMSU = 0;
    let expRes7dMetal = 0;
    let expRes7dCrystal = 0;
    let expRes7dDeut = 0;
    let expShip7dMSU = 0;
    let expDaysTracked = 7;

    if (expeditions.length > 0) {
        const validTimestamps = expeditions.map(e => e.timestamp).filter(t => typeof t === 'number' && !isNaN(t) && t > 0);
        const minTimestamp = validTimestamps.length > 0 ? Math.min(...validTimestamps) : nowSec;
        expDaysTracked = Math.min(7, Math.max(1, Math.ceil((nowSec - minTimestamp) / 86400)));

        const recentExps = expeditions.filter(e => e.timestamp >= last7Days);
        const shipCostMap: Record<number, any> = {};
        SHIP_DATA.forEach(s => { shipCostMap[s.id] = s.metadata?.cost || { metal: 0, crystal: 0, deuterium: 0 }; });

        recentExps.forEach(e => {
            const res = (e.result || '').toLowerCase();
            if (e.resultDetails) {
                const m = Number(e.resultDetails.metal) || 0;
                const c = Number(e.resultDetails.crystal) || 0;
                const d = Number(e.resultDetails.deuterium) || 0;
                expRes7dMetal += m;
                expRes7dCrystal += c;
                expRes7dDeut += d;
                expRes7dMSU += (m * mMultiplier) + (c * cMultiplier) + (d * dMultiplier);

                if (res.includes('ship') || res.includes('wreck')) {
                    Object.entries(e.resultDetails).forEach(([id, data]: [string, any]) => {
                        const sid = parseInt(id);
                        const cost = shipCostMap[sid];
                        if (cost) {
                            const amount = data.amount || data;
                            const amt = typeof amount === 'number' ? amount : amount.amount || 0;
                            const sm = (cost.metal || 0) * amt;
                            const sc = (cost.crystal || 0) * amt;
                            const sd = (cost.deuterium || 0) * amt;
                            expShip7dMSU += (sm * mMultiplier) + (sc * cMultiplier) + (sd * dMultiplier);
                        }
                    });
                }
            }
        });

        combatReports.forEach(c => {
            if (!c?.isAnomaly && !c?.anomalyId && (c?.isExpedition || String(c?.coords || '').trim().endsWith(':16')) && c.timestamp >= last7Days) {
                const ev = evaluatePlayerCombatOutcome(
                    c,
                    activeAccount?.playerId,
                    activeAccount?.playerName,
                    ownedPlanetCoords,
                    rates
                );
                expRes7dMetal -= ev.playerLossesMetal;
                expRes7dCrystal -= ev.playerLossesCrystal;
                expRes7dDeut -= ev.playerLossesDeuterium;
                expRes7dMSU -= ev.playerLossesMsu;
            }
        });
    }

    const expResDailyMSU = Math.max(0, expRes7dMSU / expDaysTracked);
    const expShipDailyMSU = Math.max(0, expShip7dMSU / expDaysTracked);
    const expDailyMetal = Math.max(0, expRes7dMetal / expDaysTracked);
    const expDailyCrystal = Math.max(0, expRes7dCrystal / expDaysTracked);
    const expDailyDeut = Math.max(0, expRes7dDeut / expDaysTracked);

    // 3. Anomaly Resources & Missions (Last 7 Days)
    let anomaly7dMSU = 0;
    let anomaly7dMetal = 0;
    let anomaly7dCrystal = 0;
    let anomaly7dDeut = 0;
    let anomalyDaysTracked = 7;

    if (anomalyMissions.length > 0) {
        const validTimestamps = anomalyMissions.map(m => {
            const ts = m.createdAt || m.spawnedTimestamp || 0;
            return ts > 1e11 ? ts / 1000 : ts;
        }).filter(t => typeof t === 'number' && !isNaN(t) && t > 0);
        const minTimestamp = validTimestamps.length > 0 ? Math.min(...validTimestamps) : nowSec;
        anomalyDaysTracked = Math.min(7, Math.max(1, Math.ceil((nowSec - minTimestamp) / 86400)));

        const shipCostMap: Record<number, any> = {};
        SHIP_DATA.forEach(s => { shipCostMap[s.id] = s.metadata?.cost || { metal: 0, crystal: 0, deuterium: 0 }; });

        anomalyMissions.forEach(m => {
            const mTs = (m.createdAt || m.spawnedTimestamp || 0) > 1e11 ? (m.createdAt || m.spawnedTimestamp) / 1000 : (m.createdAt || m.spawnedTimestamp || 0);

            // Deduplicate waves: preference to modal_confirmation
            const uniqueWavesMap = new Map<number, any>();
            (m.waves || []).forEach((w: any) => {
                const cur = uniqueWavesMap.get(w.waveNumber);
                if (!cur || (w.claimMethod === 'modal_confirmation' && cur.claimMethod !== 'modal_confirmation')) {
                    uniqueWavesMap.set(w.waveNumber, w);
                }
            });
            const uniqueWaves = Array.from(uniqueWavesMap.values());

            if (uniqueWaves.length > 0) {
                uniqueWaves.forEach(w => {
                    const waveTs = w.claimedAt ? (w.claimedAt > 1e11 ? w.claimedAt / 1000 : w.claimedAt) : mTs;
                    if (waveTs >= last7Days) {
                        const cleanRes = stripLegacyBakedShipCosts(
                            Number(w.metal) || 0,
                            Number(w.crystal) || 0,
                            Number(w.deuterium) || 0,
                            Number(w.msuValue) || 0,
                            w.ships,
                            w.claimMethod === 'server_reconciliation'
                        );
                        anomaly7dMetal += cleanRes.metal;
                        anomaly7dCrystal += cleanRes.crystal;
                        anomaly7dDeut += cleanRes.deuterium;
                        anomaly7dMSU += (cleanRes.metal * mMultiplier) + (cleanRes.crystal * cMultiplier) + (cleanRes.deuterium * dMultiplier);

                        if (w.ships && typeof w.ships === 'object') {
                            Object.entries(w.ships).forEach(([shipKey, count]: [string, any]) => {
                                const amt = Number(count) || 0;
                                if (amt <= 0) return;
                                const shipObj = SHIP_DATA.find(s => s.name.toLowerCase() === shipKey.toLowerCase() || String(s.id) === shipKey);
                                const cost = shipObj?.metadata?.cost;
                                if (cost) {
                                    const sm = (cost.metal || 0) * amt;
                                    const sc = (cost.crystal || 0) * amt;
                                    const sd = (cost.deuterium || 0) * amt;
                                    anomaly7dMetal += sm;
                                    anomaly7dCrystal += sc;
                                    anomaly7dDeut += sd;
                                    anomaly7dMSU += (sm * mMultiplier) + (sc * cMultiplier) + (sd * dMultiplier);
                                }
                            });
                        }
                    }
                });
            } else if (m.cumulativeRewards && mTs >= last7Days) {
                const cleanRes = stripLegacyBakedShipCosts(
                    Number(m.cumulativeRewards.metal) || 0,
                    Number(m.cumulativeRewards.crystal) || 0,
                    Number(m.cumulativeRewards.deuterium) || 0,
                    Number(m.cumulativeRewards.msu) || Number(m.totalClaimedMsu) || 0,
                    m.cumulativeRewards.ships,
                    true
                );
                anomaly7dMetal += cleanRes.metal;
                anomaly7dCrystal += cleanRes.crystal;
                anomaly7dDeut += cleanRes.deuterium;
                anomaly7dMSU += (cleanRes.metal * mMultiplier) + (cleanRes.crystal * cMultiplier) + (cleanRes.deuterium * dMultiplier);

                if (m.cumulativeRewards.ships && typeof m.cumulativeRewards.ships === 'object') {
                    Object.entries(m.cumulativeRewards.ships).forEach(([shipKey, count]: [string, any]) => {
                        const amt = Number(count) || 0;
                        if (amt <= 0) return;
                        const shipObj = SHIP_DATA.find(s => s.name.toLowerCase() === shipKey.toLowerCase() || String(s.id) === shipKey);
                        const cost = shipObj?.metadata?.cost;
                        if (cost) {
                            const sm = (cost.metal || 0) * amt;
                            const sc = (cost.crystal || 0) * amt;
                            const sd = (cost.deuterium || 0) * amt;
                            anomaly7dMetal += sm;
                            anomaly7dCrystal += sc;
                            anomaly7dDeut += sd;
                            anomaly7dMSU += (sm * mMultiplier) + (sc * cMultiplier) + (sd * dMultiplier);
                        }
                    });
                }
            }

            // Debris harvests linked to anomaly missions
            if (m.debrisHarvests && Array.isArray(m.debrisHarvests)) {
                m.debrisHarvests.forEach((dh: any) => {
                    const dhTs = dh.timestamp ? (dh.timestamp > 1e11 ? dh.timestamp / 1000 : dh.timestamp) : mTs;
                    if (dhTs >= last7Days) {
                        const met = Number(dh.metal) || 0;
                        const cry = Number(dh.crystal) || 0;
                        const deut = Number(dh.deuterium) || 0;
                        anomaly7dMetal += met;
                        anomaly7dCrystal += cry;
                        anomaly7dDeut += deut;
                        anomaly7dMSU += (met * mMultiplier) + (cry * cMultiplier) + (deut * dMultiplier);
                    }
                });
            }
        });

        combatReports.forEach(c => {
            if ((c?.isAnomaly || c?.anomalyId) && c.timestamp >= last7Days) {
                const ev = evaluatePlayerCombatOutcome(
                    c,
                    activeAccount?.playerId,
                    activeAccount?.playerName,
                    ownedPlanetCoords,
                    rates
                );
                anomaly7dMetal -= ev.playerLossesMetal;
                anomaly7dCrystal -= ev.playerLossesCrystal;
                anomaly7dDeut -= ev.playerLossesDeuterium;
                anomaly7dMSU -= ev.playerLossesMsu;
            }
        });
    }

    const anomalyDailyMSU = Math.max(0, anomaly7dMSU / anomalyDaysTracked);
    const anomalyDailyMetal = Math.max(0, anomaly7dMetal / anomalyDaysTracked);
    const anomalyDailyCrystal = Math.max(0, anomaly7dCrystal / anomalyDaysTracked);
    const anomalyDailyDeut = Math.max(0, anomaly7dDeut / anomalyDaysTracked);

    // 4. Combat Profits (Last 7 Days - won player attacks only, net of attacker losses, floored at 0)
    let combat7dMSU = 0;
    let combat7dMetal = 0;
    let combat7dCrystal = 0;
    let combat7dDeut = 0;
    let combatDaysTracked = 7;
    const regularCombats = combatReports.filter(
        c => c && !c.isAnomaly && !c.anomalyId && !c.isExpedition && !String(c.coords || '').trim().endsWith(':16')
    );
    if (regularCombats.length > 0) {
        const validTimestamps = regularCombats.map(c => c.timestamp).filter(t => typeof t === 'number' && !isNaN(t) && t > 0);
        const minTimestamp = validTimestamps.length > 0 ? Math.min(...validTimestamps) : nowSec;
        combatDaysTracked = Math.min(7, Math.max(1, Math.ceil((nowSec - minTimestamp) / 86400)));

        const recentCombats = regularCombats.filter(c => c.timestamp >= last7Days);
        recentCombats.forEach(c => {
            const ev = evaluatePlayerCombatOutcome(
                c,
                activeAccount?.playerId,
                activeAccount?.playerName,
                ownedPlanetCoords,
                rates
            );
            if (ev.playerSide === 'attacker' && ev.playerOutcome === 'win' && ev.netMsu > 0) {
                combat7dMetal += ev.netMetal;
                combat7dCrystal += ev.netCrystal;
                combat7dDeut += ev.netDeuterium;
                combat7dMSU += ev.netMsu;
            }
        });
    }
    const combatDailyMSU = Math.max(0, combat7dMSU / combatDaysTracked);
    const combatDailyMetal = Math.max(0, combat7dMetal / combatDaysTracked);
    const combatDailyCrystal = Math.max(0, combat7dCrystal / combatDaysTracked);
    const combatDailyDeut = Math.max(0, combat7dDeut / combatDaysTracked);

    // 5. Debris Harvests (Last 7 Days)
    let debris7dMSU = 0;
    let debris7dMetal = 0;
    let debris7dCrystal = 0;
    let debris7dDeut = 0;
    let debrisDaysTracked = 7;
    if (debrisHarvests.length > 0) {
        const validTimestamps = debrisHarvests.map(d => d.timestamp).filter(t => typeof t === 'number' && !isNaN(t) && t > 0);
        const minTimestamp = validTimestamps.length > 0 ? Math.min(...validTimestamps) : nowSec;
        debrisDaysTracked = Math.min(7, Math.max(1, Math.ceil((nowSec - minTimestamp) / 86400)));

        const recentDebris = debrisHarvests.filter(d => d.timestamp >= last7Days && d.recycledResources);
        recentDebris.forEach(d => {
            const m = d.recycledResources?.metal || 0;
            const cr = d.recycledResources?.crystal || 0;
            const det = d.recycledResources?.deuterium || 0;
            debris7dMetal += m;
            debris7dCrystal += cr;
            debris7dDeut += det;
            debris7dMSU += (m * mMultiplier) + (cr * cMultiplier) + (det * dMultiplier);
        });
    }
    const debrisDailyMSU = debris7dMSU / debrisDaysTracked;
    const debrisDailyMetal = debris7dMetal / debrisDaysTracked;
    const debrisDailyCrystal = debris7dCrystal / debrisDaysTracked;
    const debrisDailyDeut = debris7dDeut / debrisDaysTracked;

    // Raw calculated values (unscaled, 100%)
    const rawMineDailyMSU = mineDailyMSU;
    const rawExpResDailyMSU = expResDailyMSU;
    const rawAnomalyDailyMSU = anomalyDailyMSU;
    const rawExpShipDailyMSU = expShipDailyMSU;
    const rawCombatDailyMSU = combatDailyMSU;
    const rawDebrisDailyMSU = debrisDailyMSU;
    const rawTotalDailyMSU = rawMineDailyMSU + rawExpResDailyMSU + rawAnomalyDailyMSU + rawExpShipDailyMSU + rawCombatDailyMSU + rawDebrisDailyMSU;

    // Effective values factoring in global category toggles & scrap merchant ratio
    const effectiveMineDailyMSU = config.includeMines ? rawMineDailyMSU : 0;
    const effectiveExpResDailyMSU = config.includeExpeditions ? rawExpResDailyMSU : 0;
    const effectiveAnomalyDailyMSU = config.includeAnomalies ? rawAnomalyDailyMSU : 0;
    const effectiveExpShipDailyMSU = config.includeSalvagedFleet ? (rawExpShipDailyMSU * scrapRatio) : 0;
    const effectiveCombatDailyMSU = config.includeCombatProfits ? rawCombatDailyMSU : 0;
    const effectiveDebrisDailyMSU = config.includeDebrisFields ? rawDebrisDailyMSU : 0;

    const totalDailyYieldMSU = effectiveMineDailyMSU + effectiveExpResDailyMSU + effectiveAnomalyDailyMSU + effectiveExpShipDailyMSU + effectiveCombatDailyMSU + effectiveDebrisDailyMSU;

    // Per-resource totals factoring in included categories
    const dailyMetal = (config.includeMines ? mineDailyMetal : 0)
        + (config.includeExpeditions ? expDailyMetal : 0)
        + (config.includeAnomalies ? anomalyDailyMetal : 0)
        + (config.includeCombatProfits ? combatDailyMetal : 0)
        + (config.includeDebrisFields ? debrisDailyMetal : 0);
    const dailyCrystal = (config.includeMines ? mineDailyCrystal : 0)
        + (config.includeExpeditions ? expDailyCrystal : 0)
        + (config.includeAnomalies ? anomalyDailyCrystal : 0)
        + (config.includeCombatProfits ? combatDailyCrystal : 0)
        + (config.includeDebrisFields ? debrisDailyCrystal : 0);
    const dailyDeuterium = (config.includeMines ? mineDailyDeut : 0)
        + (config.includeExpeditions ? expDailyDeut : 0)
        + (config.includeAnomalies ? anomalyDailyDeut : 0)
        + (config.includeCombatProfits ? combatDailyDeut : 0)
        + (config.includeDebrisFields ? debrisDailyDeut : 0);

    return {
        mineHourlyMSU: config.includeMines ? mineHourlyMSU : 0,
        mineDailyMSU: effectiveMineDailyMSU,
        expResDailyMSU: effectiveExpResDailyMSU,
        anomalyDailyMSU: effectiveAnomalyDailyMSU,
        expShipDailyMSU: effectiveExpShipDailyMSU,
        combatDailyMSU: effectiveCombatDailyMSU,
        debrisDailyMSU: effectiveDebrisDailyMSU,
        totalDailyYieldMSU,

        rawMineDailyMSU,
        rawExpResDailyMSU,
        rawAnomalyDailyMSU,
        rawExpShipDailyMSU,
        rawCombatDailyMSU,
        rawDebrisDailyMSU,
        rawTotalDailyMSU,

        scrapMerchantRatio: scrapRatio,
        config,

        daysTracked: expDaysTracked,
        rates,
        mineDailyMetal,
        mineDailyCrystal,
        mineDailyDeut,
        expDailyMetal,
        expDailyCrystal,
        expDailyDeut,
        anomalyDailyMetal,
        anomalyDailyCrystal,
        anomalyDailyDeut,
        combatDailyMetal,
        combatDailyCrystal,
        combatDailyDeut,
        debrisDailyMetal,
        debrisDailyCrystal,
        debrisDailyDeut,
        dailyMetal,
        dailyCrystal,
        dailyDeuterium
    };
}

export function formatGatherTime(days: number): string {
    if (days === null || days === undefined || isNaN(days) || !isFinite(days)) return 'N/A';
    if (days <= 0) return 'Instant';

    let remainingMinutes = Math.round(days * 24 * 60);
    if (remainingMinutes <= 0) return 'Instant';

    const minutesInYear = 365 * 24 * 60;
    const minutesInMonth = 30 * 24 * 60;
    const minutesInDay = 24 * 60;
    const minutesInHour = 60;

    const years = Math.floor(remainingMinutes / minutesInYear);
    remainingMinutes %= minutesInYear;

    const months = Math.floor(remainingMinutes / minutesInMonth);
    remainingMinutes %= minutesInMonth;

    const targetDays = Math.floor(remainingMinutes / minutesInDay);
    remainingMinutes %= minutesInDay;

    const hours = Math.floor(remainingMinutes / minutesInHour);
    const minutes = remainingMinutes % minutesInHour;

    const parts: string[] = [];
    if (years > 0) parts.push(`${years}y`);
    if (months > 0) parts.push(`${months}mo`);
    if (targetDays > 0 || (months > 0 && targetDays === 0 && years === 0)) parts.push(`${targetDays}d`);
    if (hours > 0 || parts.length === 0) parts.push(`${hours}h`);
    if (years === 0 && months === 0 && (minutes > 0 || parts.length <= 1)) parts.push(`${minutes}m`);

    return parts.slice(0, 3).join(' ');
}
