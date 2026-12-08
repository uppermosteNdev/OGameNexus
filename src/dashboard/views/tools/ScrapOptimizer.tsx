import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Trash2, Globe, X, Maximize2, ChevronDown, Rocket, Layers, MapPin, SlidersHorizontal, AlertTriangle, ArrowRight, Info } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db, Planet } from '../../../db';

import { calculateMSU, DEFAULT_RATES } from '../../../utils/amortizationCalc';
import { cleanUniverseId, isSameUniverse } from '../../../utils/universe';
import { getShipNameMapStorageKey, resolveCanonicalShipName, SHIP_ID_TO_CANONICAL_NAME } from '../../../utils/shipNameResolver';
import { useTranslation } from '../../../i18n';

export type FleetMode = 'all' | 'stationary' | 'manual';

export interface StorageOverflowInfo {
    res: 'm' | 'c' | 'd';
    name: string;
    buildingName: string;
    icon: string;
    color: string;
    currentCap: number;
    neededCap: number;
    overflowAmount: number;
    currentLevel: number;
    requiredLevel: number;
    levelsNeeded: number;
    newCap: number;
    cost: { metal: number; crystal: number; deuterium: number };
    msuCost: number;
}

// OGame base storage capacity: 5000 * floor(2.5 * e^(20/33 * level))
export function getBaseStorageCap(level: number): number {
    const lvl = Math.max(0, level || 0);
    return 5000 * Math.floor(2.5 * Math.exp((20 / 33) * lvl));
}

export function calculateStorageCapWithMultiplier(level: number, multiplier: number = 1.0): number {
    const base = getBaseStorageCap(level);
    return Math.floor(base * Math.max(1.0, multiplier));
}

export function inferStorageLevel(capacity: number, multiplier: number = 1.0): number {
    if (capacity <= 10000) return 0;
    for (let lvl = 0; lvl <= 50; lvl++) {
        const nextCap = calculateStorageCapWithMultiplier(lvl + 1, multiplier);
        if (capacity < nextCap) {
            return lvl;
        }
    }
    return 0;
}

export function getRequiredStorageLevel(neededCap: number, currentLevel: number, multiplier: number = 1.0): { reqLevel: number, newCap: number } {
    let lvl = Math.max(0, currentLevel);
    while (lvl <= 60) {
        const cap = calculateStorageCapWithMultiplier(lvl, multiplier);
        if (cap >= neededCap) {
            return { reqLevel: lvl, newCap: cap };
        }
        lvl++;
    }
    return { reqLevel: lvl, newCap: calculateStorageCapWithMultiplier(lvl, multiplier) };
}

export function calculateStorageUpgradeCost(
    res: 'm' | 'c' | 'd',
    fromLevel: number,
    toLevel: number
): { metal: number; crystal: number; deuterium: number } {
    const fromLvl = Math.max(0, fromLevel);
    const toLvl = Math.max(fromLvl, toLevel);

    let totalM = 0;
    let totalC = 0;
    let totalD = 0;

    for (let lvl = fromLvl + 1; lvl <= toLvl; lvl++) {
        const factor = Math.pow(2, lvl - 1);
        if (res === 'm') {
            totalM += 1000 * factor;
        } else if (res === 'c') {
            totalM += 1000 * factor;
            totalC += 500 * factor;
        } else if (res === 'd') {
            totalM += 1000 * factor;
            totalC += 1000 * factor;
        }
    }

    return { metal: totalM, crystal: totalC, deuterium: totalD };
}

export function formatCompact(num: number): string {
    if (num >= 1e12) return (num / 1e12).toFixed(2).replace(/\.00$/, '') + 'T';
    if (num >= 1e9) return (num / 1e9).toFixed(2).replace(/\.00$/, '') + 'B';
    if (num >= 1e6) return (num / 1e6).toFixed(2).replace(/\.00$/, '') + 'M';
    if (num >= 1e3) return (num / 1e3).toFixed(1).replace(/\.0$/, '') + 'k';
    return Math.floor(num).toLocaleString();
}

const SHIP_RESOURCES: Record<string, { m: number, c: number, d: number, id: number, icon: string }> = {
    "Small Cargo": { id: 202, m: 2000, c: 2000, d: 0, icon: "icons/ships/small-cargo-large.jpg" },
    "Large Cargo": { id: 203, m: 6000, c: 6000, d: 0, icon: "icons/ships/large-cargo-large.jpg" },
    "Light Fighter": { id: 204, m: 3000, c: 1000, d: 0, icon: "icons/ships/light-fighter-large.jpg" },
    "Heavy Fighter": { id: 205, m: 6000, c: 4000, d: 0, icon: "icons/ships/heavy-fighter-large.jpg" },
    "Cruiser": { id: 206, m: 20000, c: 7000, d: 2000, icon: "icons/ships/cruiser-large.jpg" },
    "Battleship": { id: 207, m: 45000, c: 15000, d: 0, icon: "icons/ships/battleship-large.jpg" },
    "Colony Ship": { id: 208, m: 10000, c: 20000, d: 10000, icon: "icons/ships/colony-ship-large.jpg" },
    "Recycler": { id: 209, m: 10000, c: 6000, d: 2000, icon: "icons/ships/recycler-large.jpg" },
    "Espionage Probe": { id: 210, m: 0, c: 1000, d: 0, icon: "icons/ships/espionage-probe-large.jpg" },
    "Bomber": { id: 211, m: 50000, c: 25000, d: 15000, icon: "icons/ships/bomber-large.jpg" },
    "Destroyer": { id: 213, m: 60000, c: 50000, d: 15000, icon: "icons/ships/destroyer-large.jpg" },
    "Deathstar": { id: 214, m: 5000000, c: 4000000, d: 1000000, icon: "icons/ships/deathstar-large.jpg" },
    "Battlecruiser": { id: 215, m: 30000, c: 40000, d: 15000, icon: "icons/ships/battlecruiser-large.jpg" },
    "Reaper": { id: 218, m: 85000, c: 55000, d: 20000, icon: "icons/ships/reaper-large.jpg" },
    "Pathfinder": { id: 219, m: 8000, c: 15000, d: 8000, icon: "icons/ships/pathfinder-large.jpg" }
};

const DEFENCE_RESOURCES: Record<string, { m: number, c: number, d: number, id: number, icon: string }> = {
    "Rocket Launcher": { id: 401, m: 2000, c: 0, d: 0, icon: "icons/ships/rocket-launcher-large.jpg" },
    "Light Laser": { id: 402, m: 1500, c: 500, d: 0, icon: "icons/ships/light-laser-large.jpg" },
    "Heavy Laser": { id: 403, m: 6000, c: 2000, d: 0, icon: "icons/ships/heavy-laser-large.jpg" },
    "Gauss Cannon": { id: 404, m: 20000, c: 15000, d: 2000, icon: "icons/ships/gauss-cannon-large.jpg" },
    "Ion Cannon": { id: 405, m: 5000, c: 3000, d: 0, icon: "icons/ships/ion-cannon-large.jpg" },
    "Plasma Turret": { id: 406, m: 30000, c: 50000, d: 30000, icon: "icons/ships/plasma-turret-large.jpg" },
    "Small Shield Dome": { id: 407, m: 10000, c: 10000, d: 0, icon: "icons/ships/small-shield-dome-large.jpg" },
    "Large Shield Dome": { id: 408, m: 50000, c: 50000, d: 0, icon: "icons/ships/large-shield-dome-large.jpg" }
};

/**
 * Client-side expiry check matching fleetMovement.ts `pruneExpiredFleetMovements`:
 * Round-trip missions stay active until `returnTime`; one-way/returning missions stay active until `arrivalTime`.
 */
export function isFleetStillActive(fleet: any, nowMs: number = Date.now()): boolean {
    if (!fleet || typeof fleet !== 'object') return false;
    const arrivalMs = typeof fleet.arrivalTime === 'number'
        ? fleet.arrivalTime
        : (typeof fleet.arrivalTimeMs === 'number' ? fleet.arrivalTimeMs : undefined);
    const returnMs = typeof fleet.returnTime === 'number'
        ? fleet.returnTime
        : (typeof fleet.returnTimeMs === 'number' ? fleet.returnTimeMs : undefined);
    const isRet = fleet.isReturn === true || fleet.flight === 'Return';
    const finalEndTime = (!isRet && returnMs && arrivalMs && returnMs > arrivalMs)
        ? returnMs
        : arrivalMs;

    if (finalEndTime && finalEndTime <= nowMs - 3000) {
        return false;
    }
    return true;
}

export function filterActiveOwnFleets(
    rawFleets: any[],
    targetPlayerId?: string,
    targetUniverse?: string,
    validCoords?: Set<string>,
    nowMs: number = Date.now()
): any[] {
    if (!Array.isArray(rawFleets) || rawFleets.length === 0) return [];
    const cleanTargetUni = targetUniverse ? cleanUniverseId(targetUniverse) : null;

    return rawFleets.filter(fleet => {
        if (!fleet || typeof fleet !== 'object') return false;

        // 1. Account / Player ID verification
        if (targetPlayerId && fleet.playerId && String(fleet.playerId) !== String(targetPlayerId)) {
            return false;
        }

        // 2. Universe verification
        if (cleanTargetUni && fleet.universe && !isSameUniverse(fleet.universe, cleanTargetUni)) {
            return false;
        }

        // 3. Expiry pruning (pure client-side Date.now() check)
        if (!isFleetStillActive(fleet, nowMs)) {
            return false;
        }

        // 4. Planet / Moon Coordinates verification
        if (validCoords && validCoords.size > 0) {
            const originStr = fleet.originCoords
                || (fleet.origin && typeof fleet.origin === 'object' ? fleet.origin.coords : null)
                || (typeof fleet.origin === 'string' ? fleet.origin.match(/\d+:\d+:\d+/)?.[0] : null);
            const destStr = fleet.destCoords
                || (fleet.destination && typeof fleet.destination === 'object' ? fleet.destination.coords : null)
                || (typeof fleet.destination === 'string' ? fleet.destination.match(/\d+:\d+:\d+/)?.[0] : null);

            const hasMatchingCoord = (originStr && validCoords.has(originStr)) || (destStr && validCoords.has(destStr));
            if (!hasMatchingCoord) {
                return false;
            }
        }

        // 5. Own non-hostile fleet verification
        const isOwn = fleet.isOwn !== undefined
            ? Boolean(fleet.isOwn)
            : Boolean(fleet.origin?.isOwn && !fleet.isHostile);
        return isOwn;
    });
}

export const computeFlyingTotals = (
    rawFleets: any[],
    targetPlayerId?: string,
    targetUniverse?: string,
    validCoords?: Set<string>,
    nowMs: number = Date.now(),
    learnedShipNameMap?: Record<string, number> | null
): Record<string, number> => {
    const totals: Record<string, number> = {};
    Object.keys(SHIP_RESOURCES).forEach(k => { totals[k] = 0; });

    const activeFleets = filterActiveOwnFleets(rawFleets, targetPlayerId, targetUniverse, validCoords, nowMs);

    activeFleets.forEach(fleet => {
        // Prefer canonical language-independent numeric ship IDs (`shipsById`) when present
        const shipsById = fleet.shipsById;
        if (shipsById && typeof shipsById === 'object' && Object.keys(shipsById).length > 0) {
            Object.entries(shipsById).forEach(([idStr, count]) => {
                const num = typeof count === 'number' ? count : (parseInt(String(count).replace(/\D/g, ''), 10) || 0);
                if (num <= 0) return;
                const canonical = SHIP_ID_TO_CANONICAL_NAME[Number(idStr)];
                if (canonical && SHIP_RESOURCES[canonical]) {
                    totals[canonical] = (totals[canonical] || 0) + num;
                }
            });
            return;
        }

        // Fallback: resolve localized ship names across all 12 bundled + DOM-learned OGame languages
        const ships = fleet.ships;
        if (ships && typeof ships === 'object') {
            Object.entries(ships).forEach(([rawName, count]) => {
                const num = typeof count === 'number' ? count : (parseInt(String(count).replace(/\D/g, ''), 10) || 0);
                if (num <= 0) return;
                const matchedKey = resolveCanonicalShipName(rawName, learnedShipNameMap);
                if (matchedKey && SHIP_RESOURCES[matchedKey]) {
                    totals[matchedKey] = (totals[matchedKey] || 0) + num;
                }
            });
        }
    });

    return totals;
};

const ScrapOptimizer: React.FC = () => {
    const { getEntityName, getResource, t } = useTranslation();
    const activeAccount = useLiveQuery(() => db.accounts.orderBy('lastSeen').reverse().first());
    const rates: any = useLiveQuery(() => db.settings.get('conversion_rates')) || DEFAULT_RATES;
    const [refreshTrigger, setRefreshTrigger] = useState(0);

    // Listen for background empire data update broadcast
    useEffect(() => {
        const handleMsg = (msg: any) => {
            if (msg && msg.type === 'EMPIRE_DATA_UPDATED') {
                setRefreshTrigger(n => n + 1);
            }
        };
        chrome.runtime?.onMessage?.addListener(handleMsg);
        return () => {
            chrome.runtime?.onMessage?.removeListener(handleMsg);
        };
    }, []);

    const allLocations = useLiveQuery(
        () => {
            if (!activeAccount) return [];
            const pidVariants = [activeAccount.playerId, String(activeAccount.playerId), Number(activeAccount.playerId)].filter(v => v !== undefined && v !== null && !isNaN(v as any));
            return db.planets.where('playerId').anyOf(pidVariants).toArray();
        },
        [activeAccount, refreshTrigger]
    ) || [];

    // Strictly deduplicate ALL celestial locations (planets + moons) by String(id),
    // keeping the freshest record so duplicate legacy rows can never double-count ships.
    const dedupedLocations = useMemo(() => {
        const map = new Map<string, Planet>();
        const isValidCoord = (c?: string) => Boolean(c && c !== "0:0:0" && !c.includes("0:0:0") && /^\d+:\d+:\d+$/.test(String(c).trim()));

        allLocations.forEach(loc => {
            const k = String(loc.id);
            const prev = map.get(k);
            if (!prev) {
                map.set(k, loc);
            } else {
                const prevUpdated = prev.lastUpdated || 0;
                const currUpdated = loc.lastUpdated || 0;
                const base = currUpdated >= prevUpdated ? loc : prev;
                const older = currUpdated >= prevUpdated ? prev : loc;
                const resolvedCoords = isValidCoord(base.coords) ? base.coords : (isValidCoord(older.coords) ? older.coords : (base.coords || older.coords || "0:0:0"));

                map.set(k, {
                    ...older,
                    ...base,
                    id: k,
                    coords: resolvedCoords,
                    name: (base.name && base.name !== 'Planet' && base.name !== 'Moon') ? base.name : (older.name || base.name),
                });
            }
        });
        return Array.from(map.values());
    }, [allLocations]);

    const planetsOnly = useMemo(() => {
        const isTrader = Number(activeAccount?.allianceClass) === 2 || Number(activeAccount?.allianceClass) === 1;
        const calcCap = (lvl: number) => {
            const l = Math.max(0, lvl || 0);
            const b = 5000 * Math.floor(2.5 * Math.exp((20 / 33) * l));
            return isTrader && l > 0 ? Math.floor(b * 1.10) : b;
        };

        return dedupedLocations
            .filter(p => p.type === 'planet')
            .map(p => ({
                ...p,
                metalCapacity: Math.max(p.metalCapacity || 0, calcCap(p.metalStorage || 0)),
                crystalCapacity: Math.max(p.crystalCapacity || 0, calcCap(p.crystalStorage || 0)),
                deuteriumCapacity: Math.max(p.deuteriumCapacity || 0, calcCap(p.deuteriumStorage || 0)),
            }));
    }, [dedupedLocations, activeAccount]);

    const stationaryTotals = useMemo(() => {
        const totals: Record<string, number> = {};
        Object.keys(SHIP_RESOURCES).forEach(name => {
            const shipId = SHIP_RESOURCES[name].id;
            let sum = 0;
            dedupedLocations.forEach(loc => {
                const cnt = loc.ships?.[shipId] ?? (loc.ships as any)?.[String(shipId)] ?? 0;
                if (cnt > 0) {
                    sum += Number(cnt) || 0;
                }
            });
            totals[name] = sum;
        });
        return totals;
    }, [dedupedLocations]);

    const planetCoordsSet = useMemo(() => {
        const set = new Set<string>();
        dedupedLocations.forEach(p => {
            if (p.coords) set.add(p.coords);
        });
        return set;
    }, [dedupedLocations]);

    const [fleetMode, setFleetMode] = useState<FleetMode>('all');
    const [rawFlyingFleets, setRawFlyingFleets] = useState<any[]>([]);
    const [learnedShipNameMap, setLearnedShipNameMap] = useState<Record<string, number>>({});
    const [nowTick, setNowTick] = useState<number>(() => Date.now());
    const [hoveredShipTooltip, setHoveredShipTooltip] = useState<{
        name: string;
        icon: string;
        sitting: number;
        flying: number;
        x: number;
        y: number;
    } | null>(null);

    const activeOwnFleets = useMemo(() => {
        if (!activeAccount) return [];
        const pId = activeAccount.playerId;
        const uni = cleanUniverseId(activeAccount.universe);
        return filterActiveOwnFleets(rawFlyingFleets, pId, uni, planetCoordsSet, nowTick);
    }, [rawFlyingFleets, activeAccount?.playerId, activeAccount?.universe, planetCoordsSet, nowTick]);

    const flyingTotals = useMemo(() => {
        if (!activeAccount) return {};
        const pId = activeAccount.playerId;
        const uni = cleanUniverseId(activeAccount.universe);
        return computeFlyingTotals(rawFlyingFleets, pId, uni, planetCoordsSet, nowTick, learnedShipNameMap);
    }, [rawFlyingFleets, activeAccount?.playerId, activeAccount?.universe, planetCoordsSet, nowTick, learnedShipNameMap]);

    const effectiveMaxTotals = useMemo(() => {
        const totals: Record<string, number> = {};
        Object.keys(SHIP_RESOURCES).forEach(name => {
            const stat = stationaryTotals[name] || 0;
            const fly = flyingTotals[name] || 0;
            if (fleetMode === 'all') {
                totals[name] = stat + fly;
            } else if (fleetMode === 'stationary') {
                totals[name] = stat;
            } else {
                // In manual mode, effectiveMaxTotals represents baseline owned for display and MAX fill
                totals[name] = stat + fly;
            }
        });
        return totals;
    }, [stationaryTotals, flyingTotals, fleetMode]);

    const [scrapPercent, setScrapPercent] = useState(35);
    const [limits, setLimits] = useState({ m: 0, c: 0, d: 0 });
    const [selectedPlanetId, setSelectedPlanetId] = useState<string | null>(null);
    const [priorities, setPriorities] = useState({ m: true, c: true, d: true });
    const [fleet, setFleet] = useState<Record<string, number>>(
        {
            ...Object.keys(SHIP_RESOURCES).reduce((acc, name) => ({ ...acc, [name]: 0 }), {}),
            ...Object.keys(DEFENCE_RESOURCES).reduce((acc, name) => ({ ...acc, [name]: 0 }), {})
        }
    );
    const [results, setResults] = useState<{ ships: Record<string, number>, totals: { m: number, c: number, d: number } } | null>(null);

    const [isDropdownOpen, setIsDropdownOpen] = useState(false);
    const dropdownRef = useRef<HTMLDivElement>(null);

    const handlePlanetSelect = (planetId: string) => {
        setIsDropdownOpen(false);
        setSelectedPlanetId(planetId);
        const planet = planetsOnly.find(p => p.id === planetId);
        if (planet) {
            setLimits({
                m: planet.metalCapacity || 0,
                c: planet.crystalCapacity || 0,
                d: planet.deuteriumCapacity || 0
            });
        }
    };

    useEffect(() => {
        const handleClickOutside = (event: MouseEvent) => {
            if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
                setIsDropdownOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => document.removeEventListener('mousedown', handleClickOutside);
    }, []);

    // Pure client-side loader from chrome.storage.local (0 network requests)
    const reloadLocalFlyingData = useCallback(async () => {
        if (!activeAccount) {
            setRawFlyingFleets([]);
            return;
        }
        const pId = activeAccount.playerId;
        const uni = cleanUniverseId(activeAccount.universe);
        const scopedMovementKey1 = `nexus_fleet_movements_${uni}_${pId}`;
        const scopedMovementKey2 = `nexus_fleet_movements_${pId}`;
        const scopedFlyingKey1 = `nexus_flying_fleets_${uni}_${pId}`;
        const scopedFlyingKey2 = `nexus_flying_fleets_${pId}`;
        const shipNameKey = getShipNameMapStorageKey(uni);

        try {
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                const keys = [
                    scopedMovementKey1,
                    scopedMovementKey2,
                    'nexus_fleet_movements',
                    scopedFlyingKey1,
                    scopedFlyingKey2,
                    'nexus_flying_fleets',
                    shipNameKey,
                    'nexus_ship_name_map'
                ];
                const res = await chrome.storage.local.get(keys);

                const matchesActive = (obj: any): boolean => {
                    if (!obj || typeof obj !== 'object') return false;
                    const pidOk = !obj.playerId || String(obj.playerId) === String(pId);
                    const uniOk = !obj.universe || !uni || isSameUniverse(obj.universe, uni);
                    return pidOk && uniOk;
                };

                // Prefer strictly scoped universe+playerId FleetMovementsData; only accept legacy keys if they match this account
                const movementObj = res[scopedMovementKey1]
                    || (matchesActive(res[scopedMovementKey2]) ? res[scopedMovementKey2] : null)
                    || (matchesActive(res?.nexus_fleet_movements) ? res.nexus_fleet_movements : null);

                if (movementObj && Array.isArray(movementObj.fleets)) {
                    setRawFlyingFleets(movementObj.fleets);
                } else {
                    const fallbackFleets = res[scopedFlyingKey1]
                        || res[scopedFlyingKey2]
                        || res?.nexus_flying_fleets
                        || [];
                    setRawFlyingFleets(Array.isArray(fallbackFleets) ? fallbackFleets : []);
                }

                const learned = res[shipNameKey] || res?.nexus_ship_name_map;
                if (learned && typeof learned === 'object') {
                    setLearnedShipNameMap(learned);
                }
                setNowTick(Date.now());
            }
        } catch (e) {
            console.error("Failed to load flying fleets in ScrapOptimizer", e);
        }
    }, [activeAccount?.playerId, activeAccount?.universe]);

    // Subscribe to real-time local storage updates + tab focus/visibility (0 network requests)
    useEffect(() => {
        let isMounted = true;
        if (!activeAccount) {
            setRawFlyingFleets([]);
            return;
        }

        const pId = activeAccount.playerId;
        const uni = cleanUniverseId(activeAccount.universe);
        const scopedMovementKey1 = `nexus_fleet_movements_${uni}_${pId}`;
        const scopedFlyingKey1 = `nexus_flying_fleets_${uni}_${pId}`;
        const shipNameKey = getShipNameMapStorageKey(uni);

        reloadLocalFlyingData();

        const handleStorageChange = (changes: { [key: string]: chrome.storage.StorageChange }, areaName: string) => {
            if (areaName !== 'local' || !isMounted) return;

            if (changes[shipNameKey]) {
                const nextMap = changes[shipNameKey]?.newValue;
                if (nextMap && typeof nextMap === 'object') {
                    setLearnedShipNameMap(nextMap);
                }
            }

            // Strictly listen ONLY to this universe+playerId scoped key so other open accounts never interfere
            if (changes[scopedMovementKey1]) {
                const val = changes[scopedMovementKey1].newValue;
                setRawFlyingFleets(Array.isArray(val?.fleets) ? val.fleets : []);
                setNowTick(Date.now());
            } else if (changes[scopedFlyingKey1]) {
                reloadLocalFlyingData();
            }
        };

        const handleVisibilityOrFocus = () => {
            if (document.visibilityState === 'visible' && isMounted) {
                setRefreshTrigger(n => n + 1);
                reloadLocalFlyingData();
            }
        };

        document.addEventListener('visibilitychange', handleVisibilityOrFocus);
        window.addEventListener('focus', handleVisibilityOrFocus);

        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
            chrome.storage.onChanged.addListener(handleStorageChange);
        }

        return () => {
            isMounted = false;
            document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
            window.removeEventListener('focus', handleVisibilityOrFocus);
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
                chrome.storage.onChanged.removeListener(handleStorageChange);
            }
        };
    }, [activeAccount?.playerId, activeAccount?.universe, reloadLocalFlyingData]);

    // Pure client-side UI expiry timer: only runs while at least 1 active flight exists,
    // automatically pruning landed fleets against Date.now() with 0 network requests.
    useEffect(() => {
        if (activeOwnFleets.length === 0) return;
        const id = window.setInterval(() => {
            setNowTick(Date.now());
        }, 15_000);
        return () => window.clearInterval(id);
    }, [activeOwnFleets.length]);

    useEffect(() => {
        let globalScrapPercent = 35;
        try {
            const globalSettings = localStorage.getItem('og-nexus-global-settings');
            if (globalSettings) {
                const parsed = JSON.parse(globalSettings);
                if (parsed.defaultScrapPercent) globalScrapPercent = parsed.defaultScrapPercent;
            }
        } catch (e) {
            console.error(e);
        }

        const saved = localStorage.getItem('og-nexus-scrap-optimizer');
        if (saved) {
            try {
                const data = JSON.parse(saved);
                setScrapPercent(data.scrapPercent || globalScrapPercent);
                setLimits(data.limits || { m: 0, c: 0, d: 0 });
                setPriorities(data.priorities || { m: true, c: true, d: true });
                setFleet(data.fleet || {});
                setSelectedPlanetId(data.selectedPlanetId || null);
                if (data.fleetMode && ['all', 'stationary', 'manual'].includes(data.fleetMode)) {
                    setFleetMode(data.fleetMode);
                }
            } catch (e) {
                console.error("Failed to load scrap optimizer profile", e);
            }
        } else {
            setScrapPercent(globalScrapPercent);
        }
    }, []);

    useEffect(() => {
        if (selectedPlanetId && planetsOnly.length > 0) {
            const planet = planetsOnly.find(p => p.id === selectedPlanetId);
            if (planet) {
                const newLimits = {
                    m: planet.metalCapacity || 0,
                    c: planet.crystalCapacity || 0,
                    d: planet.deuteriumCapacity || 0
                };
                if (newLimits.m !== limits.m || newLimits.c !== limits.c || newLimits.d !== limits.d) {
                    setLimits(newLimits);
                }
            }
        }
    }, [planetsOnly, selectedPlanetId]);

    useEffect(() => {
        if (!selectedPlanetId && planetsOnly.length > 0 && (limits.m > 0 || limits.c > 0 || limits.d > 0)) {
            const matched = planetsOnly.find(p =>
                p.metalCapacity === limits.m &&
                p.crystalCapacity === limits.c &&
                p.deuteriumCapacity === limits.d
            );
            if (matched) {
                setSelectedPlanetId(matched.id);
            }
        }
    }, [planetsOnly, limits, selectedPlanetId]);

    useEffect(() => {
        const data = { scrapPercent, limits, priorities, fleet, selectedPlanetId, fleetMode };
        localStorage.setItem('og-nexus-scrap-optimizer', JSON.stringify(data));
    }, [scrapPercent, limits, priorities, fleet, selectedPlanetId, fleetMode]);

    const activePlanet = useMemo(() => {
        if (selectedPlanetId) {
            return planetsOnly.find(p => p.id === selectedPlanetId);
        }
        return planetsOnly.find(p => p.metalCapacity === limits.m && p.crystalCapacity === limits.c && p.deuteriumCapacity === limits.d);
    }, [planetsOnly, selectedPlanetId, limits]);

    // Clamping effect: clamps ships when NOT in manual mode, and always clamps defenses to active target planet
    useEffect(() => {
        if (!dedupedLocations || dedupedLocations.length === 0) return;

        setFleet(prev => {
            let changed = false;
            const updated = { ...prev };

            if (fleetMode !== 'manual') {
                Object.keys(SHIP_RESOURCES).forEach(name => {
                    const max = effectiveMaxTotals[name] || 0;
                    if ((updated[name] || 0) > max) {
                        updated[name] = max;
                        changed = true;
                    }
                });
            }

            if (activePlanet) {
                Object.keys(DEFENCE_RESOURCES).forEach(name => {
                    const defId = DEFENCE_RESOURCES[name].id;
                    const maxDef = activePlanet.defenses?.[defId] ?? (activePlanet.defenses as any)?.[String(defId)] ?? 0;
                    if ((updated[name] || 0) > maxDef) {
                        updated[name] = maxDef;
                        changed = true;
                    }
                });
            }

            return changed ? updated : prev;
        });
    }, [effectiveMaxTotals, dedupedLocations, fleetMode, activePlanet]);

    useEffect(() => {
        const ratio = scrapPercent / 100;
        const ALL_RESOURCES = { ...SHIP_RESOURCES, ...DEFENCE_RESOURCES };
        const items = Object.keys(ALL_RESOURCES).map(name => {
            const data = ALL_RESOURCES[name];
            const mReturn = data.m * ratio;
            const cReturn = data.c * ratio;
            const dReturn = data.d * ratio;

            let targetValue = 0;
            let nonTargetValue = 1;

            if (priorities.m) targetValue += mReturn; else nonTargetValue += mReturn;
            if (priorities.c) targetValue += cReturn; else nonTargetValue += cReturn;
            if (priorities.d) targetValue += dReturn; else nonTargetValue += dReturn;

            return {
                name,
                m: mReturn,
                c: cReturn,
                d: dReturn,
                inventory: fleet[name] || 0,
                efficiency: targetValue / nonTargetValue
            };
        }).sort((a, b) => b.efficiency - a.efficiency);

        let toScrap: Record<string, number> = {};
        let currentTotals = { m: 0, c: 0, d: 0 };

        items.forEach(item => {
            if (item.inventory <= 0) return;
            const maxM = item.m > 0 ? (limits.m - currentTotals.m) / item.m : Infinity;
            const maxC = item.c > 0 ? (limits.c - currentTotals.c) / item.c : Infinity;
            const maxD = item.d > 0 ? (limits.d - currentTotals.d) / item.d : Infinity;
            const count = Math.floor(Math.max(0, Math.min(maxM, maxC, maxD, item.inventory)));

            if (count > 0) {
                toScrap[item.name] = count;
                currentTotals.m += count * item.m;
                currentTotals.c += count * item.c;
                currentTotals.d += count * item.d;
            }
        });

        setResults({ ships: toScrap, totals: currentTotals });
    }, [fleet, limits, scrapPercent, priorities]);

    const handleFleetChange = (name: string, value: string | number, isDefence: boolean = false) => {
        const val = typeof value === 'string' ? (parseInt(value.replace(/\D/g, '')) || 0) : value;
        if (isDefence) {
            const max = defenseTotals[name] || 0;
            const safeVal = Math.max(0, Math.min(val, max));
            setFleet(prev => ({ ...prev, [name]: safeVal }));
            return;
        }

        if (fleetMode === 'manual') {
            // Manual mode allows player to exceed owned limits without capping
            const safeVal = Math.max(0, val);
            setFleet(prev => ({ ...prev, [name]: safeVal }));
        } else {
            const max = effectiveMaxTotals[name] || 0;
            const safeVal = Math.max(0, Math.min(val, max));
            setFleet(prev => ({ ...prev, [name]: safeVal }));
        }
    };

    const handleLimitChange = (key: keyof typeof limits, value: string) => {
        const num = parseInt(value.replace(/\D/g, '')) || 0;
        setLimits(prev => ({ ...prev, [key]: num }));
        setSelectedPlanetId(null);
    };

    const fillAllShips = () => {
        setFleet({
            ...effectiveMaxTotals,
            ...Object.keys(DEFENCE_RESOURCES).reduce((acc, name) => ({ ...acc, [name]: 0 }), {})
        });
    };

    const clearFleet = () => {
        setFleet({
            ...Object.keys(SHIP_RESOURCES).reduce((acc, name) => ({ ...acc, [name]: 0 }), {}),
            ...Object.keys(DEFENCE_RESOURCES).reduce((acc, name) => ({ ...acc, [name]: 0 }), {})
        });
    };

    const togglePriority = (res: keyof typeof priorities) => {
        setPriorities(prev => ({ ...prev, [res]: !prev[res] }));
    };

    const getFillPercent = (recovered: number, cap: number) => {
        if (cap <= 0) return 0;
        return Math.min(100, (recovered / cap) * 100);
    };

    const defenseTotals = useMemo(() => {
        const totals: Record<string, number> = {};
        if (!activePlanet) return totals;

        Object.keys(DEFENCE_RESOURCES).forEach(name => {
            const defId = DEFENCE_RESOURCES[name].id;
            totals[name] = activePlanet.defenses?.[defId] ?? (activePlanet.defenses as any)?.[String(defId)] ?? 0;
        });
        return totals;
    }, [activePlanet]);

    const totalSelectedReturn = useMemo(() => {
        const ratio = scrapPercent / 100;
        const ALL_RESOURCES = { ...SHIP_RESOURCES, ...DEFENCE_RESOURCES };
        let m = 0;
        let c = 0;
        let d = 0;

        Object.entries(fleet).forEach(([name, count]) => {
            const data = ALL_RESOURCES[name];
            if (data && count > 0) {
                m += count * data.m * ratio;
                c += count * data.c * ratio;
                d += count * data.d * ratio;
            }
        });

        return { m, c, d };
    }, [fleet, scrapPercent]);

    const storageOverflows = useMemo((): StorageOverflowInfo[] => {
        const overflows: StorageOverflowInfo[] = [];

        const checkResource = (
            res: 'm' | 'c' | 'd',
            name: string,
            buildingName: string,
            icon: string,
            color: string,
            currentCap: number,
            neededCap: number,
            planetStorageLevel?: number
        ) => {
            if (currentCap <= 0 || neededCap <= currentCap) return;

            let currentLevel = planetStorageLevel || 0;
            let base = getBaseStorageCap(currentLevel);
            let multiplier = 1.0;

            if (currentLevel > 0 && base > 0) {
                multiplier = currentCap / base;
            } else {
                currentLevel = inferStorageLevel(currentCap, 1.0);
                base = getBaseStorageCap(currentLevel);
                multiplier = base > 0 ? currentCap / base : 1.0;
            }

            const { reqLevel, newCap } = getRequiredStorageLevel(neededCap, currentLevel, multiplier);
            const levelsNeeded = Math.max(1, reqLevel - currentLevel);
            const cost = calculateStorageUpgradeCost(res, currentLevel, reqLevel);
            const msuCost = calculateMSU(cost, rates);

            overflows.push({
                res,
                name,
                buildingName,
                icon,
                color,
                currentCap,
                neededCap,
                overflowAmount: neededCap - currentCap,
                currentLevel,
                requiredLevel: reqLevel,
                levelsNeeded,
                newCap,
                cost,
                msuCost
            });
        };

        checkResource(
            'm',
            getResource('metal'),
            getEntityName(22),
            'icons/resources/metal_storage_large.jpg',
            'var(--color-metal)',
            limits.m,
            totalSelectedReturn.m,
            activePlanet?.metalStorage ?? (activePlanet as any)?.metalStorageLevel
        );

        checkResource(
            'c',
            getResource('crystal'),
            getEntityName(23),
            'icons/resources/crystal_storage_large.jpg',
            'var(--color-crystal)',
            limits.c,
            totalSelectedReturn.c,
            activePlanet?.crystalStorage ?? (activePlanet as any)?.crystalStorageLevel
        );

        checkResource(
            'd',
            getResource('deuterium'),
            getEntityName(24),
            'icons/resources/deuterium_storage_large.jpg',
            'var(--color-deuterium)',
            limits.d,
            totalSelectedReturn.d,
            activePlanet?.deuteriumStorage ?? (activePlanet as any)?.deuteriumStorageLevel
        );

        return overflows;
    }, [totalSelectedReturn, limits, activePlanet, rates]);

    return (
        <div className="scrap-optimizer-container">
            <div className="scrap-optimizer-layout">
                <div className="main-deck">
                    <div className="config-grid">
                        <div className="config-card target-planet" ref={dropdownRef}>
                            <label><Globe size={10} style={{ verticalAlign: 'middle', marginRight: '4px', color: '#ff9800' }} /> Scrap Target Planet</label>
                            <div className="custom-select-container" onClick={() => setIsDropdownOpen(!isDropdownOpen)}>
                                <div className="custom-select-trigger">
                                    {activePlanet ? (
                                        <>
                                            <img src={activePlanet.imgUrl} style={{ width: '20px', height: '20px', borderRadius: '50%' }} alt="" />
                                            <span style={{ color: '#ff9800' }}>{activePlanet.name} [{activePlanet.coords}]</span>
                                        </>
                                    ) : (
                                        <span style={{ opacity: 0.5 }}>Choose target...</span>
                                    )}
                                    <ChevronDown size={14} style={{ marginLeft: 'auto', opacity: 0.5 }} />
                                </div>
                                {isDropdownOpen && (
                                    <div className="custom-select-options">
                                        {planetsOnly.map(p => (
                                            <div key={p.id} className="custom-select-option" onClick={(e) => { e.stopPropagation(); handlePlanetSelect(p.id); }}>
                                                <img src={p.imgUrl} style={{ width: '28px', height: '28px', borderRadius: '50%' }} alt="" />
                                                <div style={{ display: 'flex', flexDirection: 'column' }}>
                                                    <span style={{ fontSize: '0.85rem', fontWeight: 600 }}>{p.name}</span>
                                                    <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>{p.coords}</span>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className="config-card merchant">
                            <label>Scrap Merchant %</label>
                            <input
                                type="number"
                                value={scrapPercent}
                                onChange={e => setScrapPercent(parseInt(e.target.value) || 35)}
                                min="35" max="100"
                            />
                        </div>

                        <div className="config-card metal">
                            <div className="config-card-fill" style={{ width: `${getFillPercent(results?.totals.m || 0, limits.m)}%`, background: 'var(--color-metal)' }}></div>
                            <label>Metal Storage Cap</label>
                            <input
                                type="text"
                                value={limits.m.toLocaleString()}
                                onChange={e => handleLimitChange('m', e.target.value)}
                            />
                        </div>
                        <div className="config-card crystal">
                            <div className="config-card-fill" style={{ width: `${getFillPercent(results?.totals.c || 0, limits.c)}%`, background: 'var(--color-crystal)' }}></div>
                            <label>Crystal Storage Cap</label>
                            <input
                                type="text"
                                value={limits.c.toLocaleString()}
                                onChange={e => handleLimitChange('c', e.target.value)}
                            />
                        </div>
                        <div className="config-card deut">
                            <div className="config-card-fill" style={{ width: `${getFillPercent(results?.totals.d || 0, limits.d)}%`, background: 'var(--color-deuterium)' }}></div>
                            <label>Deuterium Storage Cap</label>
                            <input
                                type="text"
                                value={limits.d.toLocaleString()}
                                onChange={e => handleLimitChange('d', e.target.value)}
                            />
                        </div>

                        <div className="action-priority-row">
                            <div className="priority-toggles">
                                <label style={{ fontSize: '0.55rem', opacity: 0.6, fontWeight: 900, textTransform: 'uppercase', marginRight: '6px', whiteSpace: 'nowrap' }}>
                                    {t('scrap.returnPriorities', 'Return Priorities')}
                                </label>
                                <div className={`res-priority-btn ${priorities.m ? 'active m' : 'inactive'}`} onClick={() => togglePriority('m')}>
                                    <img src="icons/resources/metal-icon-medium.jpg" alt="M" />
                                </div>
                                <div className={`res-priority-btn ${priorities.c ? 'active c' : 'inactive'}`} onClick={() => togglePriority('c')}>
                                    <img src="icons/resources/crystal-icon-medium.jpg" alt="C" />
                                </div>
                                <div className={`res-priority-btn ${priorities.d ? 'active d' : 'inactive'}`} onClick={() => togglePriority('d')}>
                                    <img src="icons/resources/deuterium-icon-medium.jpg" alt="D" />
                                </div>
                            </div>

                            <div className="fleet-mode-selector">
                                <label style={{ fontSize: '0.55rem', opacity: 0.6, fontWeight: 900, textTransform: 'uppercase', marginRight: '6px', whiteSpace: 'nowrap' }}>
                                    {t('scrap.shipSource', 'Ship Source')}
                                </label>
                                <div className="fleet-mode-toggle-group">
                                    <button
                                        type="button"
                                        className={`mode-toggle-btn ${fleetMode === 'all' ? 'active all' : ''}`}
                                        onClick={() => setFleetMode('all')}
                                        title={t('scrap.modeAllDesc', 'Considers stationary ships + all flying fleet missions')}
                                    >
                                        <Layers size={13} />
                                        <span>{t('scrap.modeAll', 'All Empire')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        className={`mode-toggle-btn ${fleetMode === 'stationary' ? 'active stationary' : ''}`}
                                        onClick={() => setFleetMode('stationary')}
                                        title={t('scrap.modeStationaryDesc', 'Only considers stationary ships on planets and moons')}
                                    >
                                        <MapPin size={13} />
                                        <span>{t('scrap.modeStationary', 'Stationary')}</span>
                                    </button>
                                    <button
                                        type="button"
                                        className={`mode-toggle-btn ${fleetMode === 'manual' ? 'active manual' : ''}`}
                                        onClick={() => setFleetMode('manual')}
                                        title={t('scrap.modeManualDesc', 'Manual mode: player can type numbers exceeding owned limits')}
                                    >
                                        <SlidersHorizontal size={13} />
                                        <span>{t('scrap.modeManual', 'Manual')}</span>
                                    </button>
                                </div>
                            </div>

                            <div className="fleet-action-group">
                                <button className="btn-fleet-tool" onClick={fillAllShips} title={fleetMode === 'stationary' ? 'Fill all sitting ships' : 'Fill all available ships'}>
                                    <Rocket size={12} /> {t('scrap.fillAll', 'All Available')}
                                </button>
                                <button className="btn-fleet-tool danger" onClick={clearFleet}>
                                    <Trash2 size={12} /> {t('scrap.clearAll', 'Reset')}
                                </button>
                            </div>
                        </div>
                    </div>

                    <div style={{ margin: '30px 0', display: 'flex', alignItems: 'center', gap: '15px' }}>
                        <div style={{ height: '1px', flex: 1, background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.1))' }}></div>
                        <span style={{ fontSize: '0.65rem', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.2em', color: 'rgba(255,255,255,0.3)' }}>
                            {fleetMode === 'all'
                                ? `${t('scrap.shipsToScrap', 'Ships on Empire')} (Sitting + ${t('common.flying', 'Flying')})`
                                : fleetMode === 'stationary'
                                    ? `${t('scrap.shipsToScrap', 'Ships on Empire')} (Sitting)`
                                    : `${t('scrap.shipsToScrap', 'Ships on Empire')} (${t('common.manual', 'Manual')})`}
                        </span>
                        <div style={{ height: '1px', flex: 1, background: 'linear-gradient(270deg, transparent, rgba(255,255,255,0.1))' }}></div>
                    </div>

                    <div className="ship-grid">
                        {Object.entries(SHIP_RESOURCES).map(([name, data]) => {
                            const stationaryCount = stationaryTotals[name] || 0;
                            const flyingCount = flyingTotals[name] || 0;
                            const totalCount = stationaryCount + flyingCount;
                            const maxCount = effectiveMaxTotals[name] || 0;
                            const curValue = fleet[name] || 0;
                            const sliderMax = fleetMode === 'manual' ? Math.max(maxCount, curValue, 100) : maxCount;

                            const handleInfoEnter = (e: React.MouseEvent<HTMLSpanElement>) => {
                                const rect = e.currentTarget.getBoundingClientRect();
                                setHoveredShipTooltip({
                                    name: getEntityName(data.id),
                                    icon: data.icon,
                                    sitting: stationaryCount,
                                    flying: flyingCount,
                                    x: rect.left + rect.width / 2,
                                    y: rect.top
                                });
                            };

                            return (
                                <div key={name} className={`ship-pill ${fleetMode === 'manual' && curValue > maxCount ? 'over-max' : ''}`}>
                                    <div className="ship-pill-top">
                                        <div className="ship-pill-info">
                                            <img src={data.icon} className="ship-pill-icon" alt="" />
                                            <div className="ship-pill-name-wrap">
                                                <span className="ship-pill-name">{getEntityName(data.id)}</span>
                                                <span className="ship-pill-owned">
                                                    {fleetMode === 'stationary' ? (
                                                        <>
                                                            <span>Sitting: {stationaryCount.toLocaleString()}</span>
                                                            <span
                                                                className="ship-breakdown-info-trigger"
                                                                onMouseEnter={handleInfoEnter}
                                                                onMouseLeave={() => setHoveredShipTooltip(null)}
                                                            >
                                                                <Info size={11} />
                                                            </span>
                                                        </>
                                                    ) : fleetMode === 'manual' ? (
                                                        <>
                                                            <span>Total: {totalCount.toLocaleString()}</span>
                                                            <span
                                                                className="ship-breakdown-info-trigger"
                                                                onMouseEnter={handleInfoEnter}
                                                                onMouseLeave={() => setHoveredShipTooltip(null)}
                                                            >
                                                                <Info size={11} />
                                                            </span>
                                                            <span className="manual-badge">Manual</span>
                                                        </>
                                                    ) : (
                                                        <>
                                                            <span>Total: {totalCount.toLocaleString()}</span>
                                                            <span
                                                                className="ship-breakdown-info-trigger"
                                                                onMouseEnter={handleInfoEnter}
                                                                onMouseLeave={() => setHoveredShipTooltip(null)}
                                                            >
                                                                <Info size={11} />
                                                            </span>
                                                        </>
                                                    )}
                                                </span>
                                            </div>
                                        </div>
                                        <div className="ship-pill-input-wrap">
                                            <input
                                                type="text"
                                                value={curValue.toLocaleString()}
                                                onChange={e => handleFleetChange(name, e.target.value)}
                                            />
                                        </div>
                                    </div>

                                    <div className="ship-pill-controls">
                                        <input
                                            type="range"
                                            className="ship-pill-slider"
                                            min="0"
                                            max={sliderMax}
                                            value={curValue}
                                            onChange={e => handleFleetChange(name, parseInt(e.target.value) || 0)}
                                        />
                                        <div className="ship-pill-btns">
                                            <button className="btn-pill-action clear" onClick={() => handleFleetChange(name, 0)}>0</button>
                                            <button
                                                className="btn-pill-action"
                                                onClick={() => handleFleetChange(name, maxCount)}
                                                title={fleetMode === 'manual' ? 'Fill owned count' : 'Fill max'}
                                            >
                                                MAX
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>

                    <div style={{ margin: '30px 0', display: 'flex', alignItems: 'center', gap: '15px' }}>
                        <div style={{ height: '1px', flex: 1, background: 'linear-gradient(90deg, transparent, rgba(255,255,255,0.1))' }}></div>
                        <span style={{ fontSize: '0.65rem', fontWeight: 900, textTransform: 'uppercase', letterSpacing: '0.2em', color: 'rgba(255,255,255,0.3)' }}>Defence on Target {activeAccount && activePlanet ? `[${activePlanet.coords}]` : ''}</span>
                        <div style={{ height: '1px', flex: 1, background: 'linear-gradient(270deg, transparent, rgba(255,255,255,0.1))' }}></div>
                    </div>

                    <div className="ship-grid" style={{ opacity: activePlanet ? 1 : 0.4 }}>
                        {Object.entries(DEFENCE_RESOURCES).map(([name, data]) => {
                            const maxCount = defenseTotals[name] || 0;
                            const curValue = fleet[name] || 0;

                            return (
                                <div key={name} className="ship-pill" style={{ borderColor: 'rgba(255, 152, 0, 0.1)' }}>
                                    <div className="ship-pill-top">
                                        <div className="ship-pill-info">
                                            <img src={data.icon} className="ship-pill-icon" alt="" />
                                            <div className="ship-pill-name-wrap">
                                                <span className="ship-pill-name">{getEntityName(data.id)}</span>
                                                <span className="ship-pill-owned">Available: {maxCount.toLocaleString()}</span>
                                            </div>
                                        </div>
                                        <div className="ship-pill-input-wrap">
                                            <input
                                                type="text"
                                                value={curValue.toLocaleString()}
                                                onChange={e => handleFleetChange(name, e.target.value, true)}
                                                disabled={!activePlanet}
                                            />
                                        </div>
                                    </div>

                                    <div className="ship-pill-controls">
                                        <input
                                            type="range"
                                            className="ship-pill-slider"
                                            min="0" max={maxCount} value={curValue}
                                            onChange={e => handleFleetChange(name, parseInt(e.target.value), true)}
                                            disabled={!activePlanet}
                                        />
                                        <div className="ship-pill-btns">
                                            <button className="btn-pill-action clear" onClick={() => handleFleetChange(name, 0, true)} disabled={!activePlanet}>0</button>
                                            <button className="btn-pill-action" onClick={() => handleFleetChange(name, maxCount, true)} disabled={!activePlanet}>MAX</button>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>

                <aside className="results-sidebar">
                    {storageOverflows.length > 0 && (
                        <div className="storage-overflow-shell">
                            <div className="storage-overflow-header">
                                <div className="storage-overflow-eyebrow">
                                    <span className="pulse-dot"></span>
                                    <span>{t('scrap.overflowAlertTitle', 'Storage Capacity Warning')}</span>
                                </div>
                                <div className="storage-overflow-title">
                                    <AlertTriangle size={14} className="warning-icon" />
                                    <span>Storage Level Suggestions</span>
                                </div>
                                <p className="storage-overflow-desc">
                                    {t('scrap.overflowAlertDesc', 'Total scrap yields exceed current planet capacity. Upgrade storages to prevent resource loss:')}
                                </p>
                            </div>

                            <div className="storage-overflow-list">
                                {storageOverflows.map(item => (
                                    <div key={item.res} className="storage-overflow-item" style={{ '--res-accent': item.color } as React.CSSProperties}>
                                        <div className="overflow-item-main">
                                            <div className="overflow-thumb-wrap">
                                                <img src={item.icon} alt={item.buildingName} className="overflow-building-thumb" />
                                            </div>
                                            <div className="overflow-details">
                                                <div className="overflow-title-row">
                                                    <span className="overflow-building-name">{item.buildingName}</span>
                                                    <div 
                                                        className="overflow-upgrade-pill" 
                                                        title={`Current capacity: ${item.currentCap.toLocaleString()} -> Needed: ${item.neededCap.toLocaleString()} -> Next capacity: ${item.newCap.toLocaleString()}`}
                                                    >
                                                        <span className="lvl-from">Lv {item.currentLevel}</span>
                                                        <ArrowRight size={10} className="lvl-arrow" />
                                                        <span className="lvl-to">Lv {item.requiredLevel}</span>
                                                        <span className="lvl-diff">+{item.levelsNeeded}</span>
                                                    </div>
                                                </div>

                                                <div className="overflow-meta-row">
                                                    <span className="overflow-amount-tag">+{formatCompact(item.overflowAmount)} overflow</span>
                                                    <div 
                                                        className="overflow-msu-badge" 
                                                        title={`Upgrade Cost: ${Math.floor(item.cost.metal).toLocaleString()} Metal${item.cost.crystal > 0 ? `, ${Math.floor(item.cost.crystal).toLocaleString()} Crystal` : ''}${item.cost.deuterium > 0 ? `, ${Math.floor(item.cost.deuterium).toLocaleString()} Deut` : ''} (${Math.floor(item.msuCost).toLocaleString()} MSU)`}
                                                    >
                                                        <span className="msu-label">Upgrade:</span>
                                                        <span className="msu-val">{formatCompact(item.msuCost)} MSU</span>
                                                    </div>
                                                </div>
                                            </div>
                                        </div>

                                        <div className="overflow-sub-metrics">
                                            <div className="metric-chip">
                                                <span className="chip-label">Current:</span>
                                                <span className="chip-val">{formatCompact(item.currentCap)}</span>
                                            </div>
                                            <ArrowRight size={10} style={{ opacity: 0.35, color: 'var(--text-muted)' }} />
                                            <div className="metric-chip">
                                                <span className="chip-label">New Cap:</span>
                                                <span className="chip-val highlight">{formatCompact(item.newCap)}</span>
                                            </div>
                                            <div className="metric-chip right">
                                                <span className="chip-label">Needed:</span>
                                                <span className="chip-val warning">{formatCompact(item.neededCap)}</span>
                                            </div>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className="sidebar-title">
                        <Maximize2 size={16} /> {t('scrap.shipsToScrap', 'Ships to be scrapped')}
                    </div>

                    <div className="scrapped-ships-list">
                        {results && Object.keys(results.ships).length > 0 ? (
                            Object.entries(results.ships).map(([name, count]) => {
                                const entityId = SHIP_RESOURCES[name]?.id || DEFENCE_RESOURCES[name]?.id;
                                return (
                                    <div key={name} className="scrapped-ship-item">
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                            <img src={SHIP_RESOURCES[name]?.icon || DEFENCE_RESOURCES[name]?.icon} alt="" />
                                            <span style={{ fontSize: '0.8rem', fontWeight: 600 }}>{getEntityName(entityId || name)}</span>
                                        </div>
                                        <b style={{ color: 'var(--primary)', fontSize: '0.85rem' }}>{count.toLocaleString()}</b>
                                    </div>
                                );
                            })
                        ) : (
                            <div style={{ textAlign: 'center', padding: '40px 20px', opacity: 0.3, border: '1px dashed' }}>
                                <X size={24} style={{ marginBottom: '8px' }} />
                                <div style={{ fontSize: '0.7rem' }}>No logistics data.</div>
                            </div>
                        )}
                    </div>

                    <div className="res-summary-box">
                        <div className="res-sidebar-box" style={{ borderBottomColor: 'var(--color-metal)' }}>
                            <span>{getResource('metal')} Recovery</span>
                            <b style={{ color: 'var(--color-metal)' }}>{results ? Math.floor(results.totals.m).toLocaleString() : '0'}</b>
                        </div>
                        <div className="res-sidebar-box" style={{ borderBottomColor: 'var(--color-crystal)' }}>
                            <span>{getResource('crystal')} Recovery</span>
                            <b style={{ color: 'var(--color-crystal)' }}>{results ? Math.floor(results.totals.c).toLocaleString() : '0'}</b>
                        </div>
                        <div className="res-sidebar-box" style={{ borderBottomColor: 'var(--color-deuterium)' }}>
                            <span>{getResource('deuterium')} Recovery</span>
                            <b style={{ color: 'var(--color-deuterium)' }}>{results ? Math.floor(results.totals.d).toLocaleString() : '0'}</b>
                        </div>
                        <div className="res-sidebar-box" style={{ borderBottomColor: '#a855f7' }}>
                            <span>MSU Total</span>
                            <b style={{ color: '#c084fc' }}>
                                {results
                                    ? Math.floor(
                                        calculateMSU(
                                            { metal: results.totals.m, crystal: results.totals.c, deuterium: results.totals.d },
                                            rates
                                        )
                                    ).toLocaleString()
                                    : '0'}
                            </b>
                        </div>
                    </div>
                </aside>
            </div>

            {hoveredShipTooltip && createPortal(
                <div
                    className="ship-breakdown-tooltip"
                    style={{
                        left: `${hoveredShipTooltip.x}px`,
                        top: `${hoveredShipTooltip.y}px`,
                    }}
                >
                    <div className="ship-breakdown-tooltip-row">
                        <span className="ship-breakdown-dot sitting" />
                        <span className="ship-breakdown-label">Sitting</span>
                        <span className="ship-breakdown-val">{hoveredShipTooltip.sitting.toLocaleString()}</span>
                        <img src={hoveredShipTooltip.icon} alt="" className="ship-breakdown-icon" />
                    </div>
                    <div className="ship-breakdown-tooltip-row">
                        <span className="ship-breakdown-dot flying" />
                        <span className="ship-breakdown-label">Flying</span>
                        <span className="ship-breakdown-val flying">{hoveredShipTooltip.flying.toLocaleString()}</span>
                        <img src={hoveredShipTooltip.icon} alt="" className="ship-breakdown-icon" />
                    </div>
                </div>,
                document.body
            )}
        </div>
    );
};

export default ScrapOptimizer;
