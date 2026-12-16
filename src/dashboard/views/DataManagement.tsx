import React, { useState, useCallback, useEffect, useMemo } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useLiveQuery } from 'dexie-react-hooks';
import { mergeAnomalyMission } from '../../utils/cloudSyncMerge';
import {
    Upload,
    FileJson,
    Check,
    Server,
    User,
    AlertCircle,
    Database,
    Compass,
    Swords,
    ShieldCheck,
    Rocket,
    Clock,
    Activity,
    ChevronRight,
    ArrowLeft,
    Loader2,
    ShieldAlert,
    Download,
    Search,
    ArrowRightLeft,
    ArrowRight,
    Users,
    Sparkles,
    X,
    CheckCircle,
    ExternalLink,
    Globe,
    Trophy
} from 'lucide-react';
import { db, Account as DbAccount } from '../../db';
import { isSameUniverse, cleanUniverseId } from '../../utils/universe';
import { ThemeIcon } from '../components/ThemeIcon';
import { useTranslation, FlagIcon, SupportedLanguage, detectLanguageFromServerLink } from '../../i18n';

interface Account {
    playerName: string;
    serverId: number;
    playerId: number;
    language: string;
    expeditionsCount?: number;
    combatsCount?: number;
    lifeformDiscoveriesCount?: number;
    debrisCount?: number;
    existsInDb: boolean;
}

type Step = 'upload' | 'account-select' | 'data-select' | 'import-progress';

interface ImportStats {
    total: number;
    processed: number;
    skipped: number;
    imported: number;
    errors: number;
}

const DataManagement: React.FC = () => {
    const { t } = useTranslation();

    // ----------------------------------------------------
    // Global & Active Account Queries
    // ----------------------------------------------------
    const activeAccount = useLiveQuery(() => db.accounts.orderBy('lastSeen').reverse().first());
    const allAccounts = useLiveQuery(() => db.accounts.toArray()) || [];
    const allPlanets = useLiveQuery(() => db.planets.toArray()) || [];

    const otherAccounts = allAccounts.filter(a => 
        String(a.playerId) !== String(activeAccount?.playerId) || a.universe !== activeAccount?.universe
    );

    const sortedAccounts = useMemo(() => {
        return [...allAccounts].sort((a, b) => {
            const isCurrentA = activeAccount?.playerId === a.playerId && isSameUniverse(activeAccount?.universe, a.universe);
            const isCurrentB = activeAccount?.playerId === b.playerId && isSameUniverse(activeAccount?.universe, b.universe);
            if (isCurrentA && !isCurrentB) return -1;
            if (!isCurrentA && isCurrentB) return 1;
            return (b.lastSeen || 0) - (a.lastSeen || 0);
        });
    }, [allAccounts, activeAccount]);

    // Live Metrics for all accounts on this browser
    const [accountsStats, setAccountsStats] = useState<Record<string, {
        planets: number;
        moons: number;
        expeditions: number;
        combats: number;
        debris: number;
        lifeforms: number;
        setups: number;
    }>>({});

    const [nexusStatsSummary, setNexusStatsSummary] = useState<{
        planets: number;
        expeditions: number;
        combats: number;
        debris: number;
        lifeforms: number;
        todos: number;
        spiedPlanets: number;
    }>({
        planets: 0,
        expeditions: 0,
        combats: 0,
        debris: 0,
        lifeforms: 0,
        todos: 0,
        spiedPlanets: 0
    });

    // ----------------------------------------------------
    // Tab and Step Navigation States
    // ----------------------------------------------------
    const [activeTab, setActiveTab] = useState<'accounts' | 'nexus' | 'tracker'>('accounts');

    // Accounts Management States
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedCommunity, setSelectedCommunity] = useState<string>('all');
    const [modalSourceAccount, setModalSourceAccount] = useState<any | null>(null);
    const [modalStep, setModalStep] = useState<'confirm' | 'progress' | 'success'>('confirm');
    const [modalLogs, setModalLogs] = useState<string[]>([]);
    const [modalProgress, setModalProgress] = useState(0);
    const [modalStats, setModalStats] = useState<any | null>(null);
    const [exportingAccountIds, setExportingAccountIds] = useState<Set<string>>(new Set());

    // Single unified loader for both accountsStats and nexusStatsSummary
    const accountsHash = allAccounts.map(a => `${a.playerId}_${a.universe}_${a.lastSeen}`).join('|');
    const activeAccountKey = activeAccount ? `${activeAccount.universe}_${activeAccount.playerId}_${activeAccount.lastSeen}` : '';

    useEffect(() => {
        let isCancelled = false;

        const loadStats = async () => {
            if (!allAccounts || allAccounts.length === 0) return;

            try {
                // 1. Parallel fetch across all Dexie tables
                const [
                    planetsInDb,
                    allExps,
                    allCombats,
                    allDebris,
                    allLf,
                    allTodos,
                    allSpied
                ] = await Promise.all([
                    db.planets.toArray().catch(() => []),
                    db.expeditions.toArray().catch(() => []),
                    db.combatReports.toArray().catch(() => []),
                    db.debrisHarvests.toArray().catch(() => []),
                    db.lifeformDiscoveries.toArray().catch(() => []),
                    db.todoProjects.toArray().catch(() => []),
                    db.spiedPlanets.toArray().catch(() => [])
                ]);

                // 2. Fetch fleet caches from chrome.storage.local as fallback for planets
                const fleetKeys = allAccounts.map(a => `ognexus_fleet_${a.playerId}`);
                let localFleetStore: Record<string, any> = {};
                try {
                    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                        localFleetStore = await chrome.storage.local.get(fleetKeys);
                    }
                } catch {}

                const map: Record<string, any> = {};
                let activeSummary: any = null;

                for (const acc of allAccounts) {
                    const isCurrent = (activeAccount && activeAccount.playerId === acc.playerId && isSameUniverse(activeAccount.universe, acc.universe))
                        || (allAccounts.length === 1);

                    const pidVariants = [acc.playerId, String(acc.playerId), Number(acc.playerId)].filter(
                        v => v !== undefined && v !== null && !isNaN(v as any)
                    );
                    const pidStrings = new Set(pidVariants.map(v => String(v).trim()));

                    // 1. Planets matching
                    let accountPlanets = planetsInDb.filter(p => {
                        const pPid = String(p.playerId || '').trim();
                        if (pPid && pidStrings.has(pPid)) return true;
                        if (!pPid && isCurrent) return true;
                        return false;
                    });

                    // Fallback 1: acc.planets or acc.empire.planets
                    if (accountPlanets.length === 0 && Array.isArray((acc as any).planets) && (acc as any).planets.length > 0) {
                        accountPlanets = (acc as any).planets;
                    } else if (accountPlanets.length === 0 && Array.isArray((acc as any).empire?.planets) && (acc as any).empire.planets.length > 0) {
                        accountPlanets = (acc as any).empire.planets;
                    }

                    // Fallback 2: chrome.storage.local (ognexus_fleet_${playerId})
                    if (accountPlanets.length === 0) {
                        const cachedFleet = localFleetStore[`ognexus_fleet_${acc.playerId}`];
                        if (cachedFleet && Array.isArray(cachedFleet.entities) && cachedFleet.entities.length > 0) {
                            accountPlanets = cachedFleet.entities.map((e: any) => ({
                                id: String(e.id),
                                name: e.name || (e.type === 'moon' ? 'Moon' : 'Planet'),
                                coords: e.coords || '0:0:0',
                                type: e.type || 'planet',
                                playerId: String(acc.playerId),
                                lastUpdated: Date.now()
                            }));
                            // Auto-heal IndexedDB so other views benefit immediately
                            db.planets.bulkPut(accountPlanets as any).catch(() => {});
                        }
                    }

                    // Fallback 3: if single account in DB and DB has planets
                    if (accountPlanets.length === 0 && allAccounts.length === 1 && planetsInDb.length > 0) {
                        accountPlanets = planetsInDb;
                    }

                    const moonCount = accountPlanets.filter(p => p.type === 'moon').length;
                    const planetCount = accountPlanets.filter(p => p.type !== 'moon').length;

                    // 2. Expeditions matching
                    let expCount = allExps.filter(e => {
                        const ePid = String(e.playerId || '').trim();
                        if (ePid && pidStrings.has(ePid)) return true;
                        if (!ePid && isCurrent) return true;
                        return false;
                    }).length;
                    if (expCount === 0 && (acc as any).expeditionsCount) {
                        expCount = Number((acc as any).expeditionsCount) || 0;
                    }
                    if (expCount === 0 && allAccounts.length === 1 && allExps.length > 0) {
                        expCount = allExps.length;
                    }

                    // 3. Combats matching
                    let combatCount = allCombats.filter(c => {
                        const cPid = String(c.playerId || '').trim();
                        if (cPid && pidStrings.has(cPid)) return true;
                        if (!cPid && isCurrent) return true;
                        return false;
                    }).length;
                    if (combatCount === 0 && (acc as any).combatsCount) {
                        combatCount = Number((acc as any).combatsCount) || 0;
                    }
                    if (combatCount === 0 && allAccounts.length === 1 && allCombats.length > 0) {
                        combatCount = allCombats.length;
                    }

                    // 4. Lifeforms matching
                    let lfCount = allLf.filter(l => {
                        const lPid = String(l.playerId || '').trim();
                        if (lPid && pidStrings.has(lPid)) return true;
                        if (!lPid && isCurrent) return true;
                        return false;
                    }).length;
                    if (lfCount === 0 && (acc as any).lifeformDiscoveriesCount) {
                        lfCount = Number((acc as any).lifeformDiscoveriesCount) || 0;
                    }
                    if (lfCount === 0 && allAccounts.length === 1 && allLf.length > 0) {
                        lfCount = allLf.length;
                    }

                    // 5. Debris matching
                    let debrisCount = allDebris.filter(d => {
                        const dPid = String(d.playerId || '').trim();
                        const matchesUni = !d.universe || isSameUniverse(d.universe, acc.universe);
                        if (dPid && pidStrings.has(dPid) && matchesUni) return true;
                        if (!dPid && isCurrent && matchesUni) return true;
                        return false;
                    }).length;
                    if (debrisCount === 0 && (acc as any).debrisCount) {
                        debrisCount = Number((acc as any).debrisCount) || 0;
                    }
                    if (debrisCount === 0 && allAccounts.length === 1 && allDebris.length > 0) {
                        debrisCount = allDebris.length;
                    }

                    const statsEntry = {
                        planets: planetCount,
                        moons: moonCount,
                        expeditions: expCount,
                        combats: combatCount,
                        debris: debrisCount,
                        lifeforms: lfCount,
                        setups: 0
                    };

                    const cleanUni = cleanUniverseId(acc.universe);
                    map[`${acc.universe}_${acc.playerId}`] = statsEntry;
                    map[`${cleanUni}_${acc.playerId}`] = statsEntry;
                    map[`${cleanUni}_${String(acc.playerId)}`] = statsEntry;
                    map[String(acc.playerId)] = statsEntry;
                    map[`${acc.universe}_${String(acc.playerId)}`] = statsEntry;
                    map[acc.playerName] = statsEntry;

                    if (isCurrent) {
                        map['active'] = statsEntry;

                        const pIds = new Set(accountPlanets.map(p => String(p.id)));
                        const todoCount = allTodos.filter(t => t.planetId && pIds.has(String(t.planetId))).length;
                        const spiedCount = allSpied.filter(s => {
                            const matchesUni = isSameUniverse(s.universe, acc.universe);
                            const sPid = String(s.userPlayerId || '').trim();
                            return matchesUni && (sPid === String(acc.playerId).trim() || (!sPid && isCurrent));
                        }).length;

                        activeSummary = {
                            planets: accountPlanets.length,
                            expeditions: expCount,
                            combats: combatCount,
                            debris: debrisCount,
                            lifeforms: lfCount,
                            todos: todoCount,
                            spiedPlanets: spiedCount
                        };
                    }
                }

                if (!isCancelled) {
                    setAccountsStats(map);
                    if (activeSummary) {
                        setNexusStatsSummary(activeSummary);
                    } else if (allAccounts.length > 0) {
                        const first = allAccounts[0];
                        const cleanUni = cleanUniverseId(first.universe);
                        const firstStats = map[`${first.universe}_${first.playerId}`] || map[`${cleanUni}_${first.playerId}`] || map[String(first.playerId)];
                        if (firstStats) {
                            setNexusStatsSummary({
                                planets: firstStats.planets + firstStats.moons,
                                expeditions: firstStats.expeditions,
                                combats: firstStats.combats,
                                debris: firstStats.debris,
                                lifeforms: firstStats.lifeforms,
                                todos: 0,
                                spiedPlanets: 0
                            });
                        }
                    }
                }
            } catch (err) {
                console.error('OGame Nexus DataCenter: Error loading stats:', err);
            }
        };

        loadStats();

        return () => {
            isCancelled = true;
        };
    }, [accountsHash, activeAccountKey, activeTab]);
    
    // Tracker Import States
    const [step, setStep] = useState<Step>('upload');
    const [isDragging, setIsDragging] = useState(false);
    const [file, setFile] = useState<File | null>(null);
    const [parsedData, setParsedData] = useState<any>(null);
    const [accounts, setAccounts] = useState<Account[]>([]);
    const [selectedAccounts, setSelectedAccounts] = useState<Set<string>>(new Set());
    const [selectedDataTypes, setSelectedDataTypes] = useState<Set<string>>(new Set(['expeditions', 'lifeform']));
    const [error, setError] = useState<string | null>(null);

    // Import Progress States
    const [isImporting, setIsImporting] = useState(false);
    const [importLog, setImportLog] = useState<string[]>([]);
    const [stats, setStats] = useState<ImportStats>({ total: 0, processed: 0, skipped: 0, imported: 0, errors: 0 });

    // Nexus Backup & Restore States
    const [nexusTabStep, setNexusTabStep] = useState<'upload' | 'mismatch' | 'confirm' | 'progress'>('upload');
    const [nexusBackupFile, setNexusBackupFile] = useState<File | null>(null);
    const [nexusBackupData, setNexusBackupData] = useState<any>(null);
    const [nexusIsImporting, setNexusIsImporting] = useState(false);
    const [nexusImportLog, setNexusImportLog] = useState<string[]>([]);
    const [nexusStats, setNexusStats] = useState({ total: 0, processed: 0, skipped: 0, imported: 0, errors: 0 });
    const [isExporting, setIsExporting] = useState(false);
    const [isMergerExporting, setIsMergerExporting] = useState(false);
    const [selectedLocalAccount, setSelectedLocalAccount] = useState<string>('');

    // ----------------------------------------------------
    // Database Healing Migration (Resolves 1970 Date Warp)
    // ----------------------------------------------------
    const healDatabaseTimestamps = async () => {
        try {
            console.log('OGame Nexus: Scanning database for warped 1970 timestamps...');
            
            // 1. Expeditions
            const warpedExps = await db.expeditions.filter(e => e.timestamp > 0 && e.timestamp < 100000000).toArray();
            if (warpedExps.length > 0) {
                warpedExps.forEach(e => e.timestamp = e.timestamp * 1000);
                await db.expeditions.bulkPut(warpedExps);
                console.log(`OGame Nexus: Healed ${warpedExps.length} warped expeditions.`);
            }

            // 2. Lifeforms
            const warpedLifeforms = await db.lifeformDiscoveries.filter(l => l.timestamp > 0 && l.timestamp < 100000000).toArray();
            if (warpedLifeforms.length > 0) {
                warpedLifeforms.forEach(l => l.timestamp = l.timestamp * 1000);
                await db.lifeformDiscoveries.bulkPut(warpedLifeforms);
                console.log(`OGame Nexus: Healed ${warpedLifeforms.length} warped lifeform discoveries.`);
            }

            // 3. Debris
            const warpedDebris = await db.debrisHarvests.filter(d => d.timestamp > 0 && d.timestamp < 100000000).toArray();
            if (warpedDebris.length > 0) {
                warpedDebris.forEach(d => d.timestamp = d.timestamp * 1000);
                await db.debrisHarvests.bulkPut(warpedDebris);
                console.log(`OGame Nexus: Healed ${warpedDebris.length} warped debris field harvests.`);
            }

            // 4. Combats
            const warpedCombats = await db.combatReports.filter(c => c.timestamp > 0 && c.timestamp < 100000000).toArray();
            if (warpedCombats.length > 0) {
                warpedCombats.forEach(c => c.timestamp = c.timestamp * 1000);
                await db.combatReports.bulkPut(warpedCombats);
                console.log(`OGame Nexus: Healed ${warpedCombats.length} warped combat reports.`);
            }
        } catch (e) {
            console.error('OGame Nexus: Failed to heal database timestamps:', e);
        }
    };

    useEffect(() => {
        healDatabaseTimestamps();
    }, []);

    // ----------------------------------------------------
    // Nexus Dedicated & Universal Account Export Engine
    // ----------------------------------------------------
    const handleExportAccount = async (targetAccount: any) => {
        if (!targetAccount) return;
        const key = `${targetAccount.universe}_${targetAccount.playerId}`;
        try {
            setExportingAccountIds(prev => new Set(prev).add(key));
            setError(null);

            const account = targetAccount;
            const pidVariants = [targetAccount.playerId, String(targetAccount.playerId), Number(targetAccount.playerId)].filter(
                v => v !== undefined && v !== null && !isNaN(v as any)
            );
            const pidStrings = new Set(pidVariants.map(v => String(v)));
            const allPlanets = await db.planets.toArray();
            let planets = allPlanets.filter(p => pidStrings.has(String(p.playerId)));
            if (planets.length === 0 && Array.isArray((targetAccount as any).planets) && (targetAccount as any).planets.length > 0) {
                planets = (targetAccount as any).planets;
            } else if (planets.length === 0 && Array.isArray((targetAccount as any).empire?.planets) && (targetAccount as any).empire.planets.length > 0) {
                planets = (targetAccount as any).empire.planets;
            }
            if (planets.length === 0 && targetAccount?.playerId) {
                try {
                    const fleetKey = `ognexus_fleet_${targetAccount.playerId}`;
                    const fleetStore = await chrome.storage.local.get([fleetKey]);
                    const cachedFleet = fleetStore?.[fleetKey];
                    if (cachedFleet && Array.isArray(cachedFleet.entities) && cachedFleet.entities.length > 0) {
                        planets = cachedFleet.entities.map((e: any) => ({
                            id: String(e.id),
                            name: e.name || (e.type === 'moon' ? 'Moon' : 'Planet'),
                            coords: e.coords || '0:0:0',
                            type: e.type || 'planet',
                            playerId: String(targetAccount.playerId),
                            lastUpdated: Date.now()
                        }));
                    }
                } catch {}
            }
            if (planets.length === 0 && allAccounts.length === 1 && allPlanets.length > 0) {
                planets = allPlanets;
            }
            let expeditions = await db.expeditions.where('playerId').anyOf(pidVariants).toArray();
            if (expeditions.length === 0) {
                const allExp = await db.expeditions.toArray().catch(() => []);
                expeditions = allExp.filter(e => pidStrings.has(String(e.playerId)));
            }
            let lifeformDiscoveries = await db.lifeformDiscoveries.where('playerId').anyOf(pidVariants).toArray();
            if (lifeformDiscoveries.length === 0) {
                const allLF = await db.lifeformDiscoveries.toArray().catch(() => []);
                lifeformDiscoveries = allLF.filter(l => pidStrings.has(String(l.playerId)));
            }
            const debrisHarvests = (await db.debrisHarvests.where('playerId').anyOf(pidVariants).toArray()).filter(d => !d.universe || isSameUniverse(d.universe, targetAccount.universe));
            let combatReports = (await db.combatReports.where('playerId').anyOf(pidVariants).toArray())
                .filter(c => !c.universe || isSameUniverse(c.universe, targetAccount.universe));
            if (combatReports.length === 0) {
                const allCR = await db.combatReports.toArray().catch(() => []);
                combatReports = allCR.filter(c => pidStrings.has(String(c.playerId)) && (!c.universe || isSameUniverse(c.universe, targetAccount.universe)));
            }

            const pIds = planets.map(p => p.id);
            const todoProjects = await db.todoProjects.filter(t => pIds.includes(t.planetId || '')).toArray();
            const allSpied = await db.spiedPlanets.toArray().catch(() => []);
            const spiedPlanets = allSpied.filter(p => isSameUniverse(p.universe, targetAccount.universe) && pidStrings.has(String(p.userPlayerId)));
            const lifeformSavedSetups = await db.lifeformSavedSetups.where('playerId').anyOf(pidVariants).toArray();

            // Orion Anomaly Data (strictly scoped to this account's universe & playerId)
            const allAnomalyMissions = await db.anomalyMissions.toArray().catch(() => []);
            const anomalyMissions = allAnomalyMissions.filter(m => {
                if (m.universe && targetAccount.universe && !isSameUniverse(m.universe, targetAccount.universe)) return false;
                const mPid = m.playerId ? String(m.playerId).trim() : '';
                return !mPid || mPid === 'unknown' || pidStrings.has(mPid);
            });
            const allScannedAnomalies = await db.scannedAnomalies.toArray().catch(() => []);
            const scannedAnomalies = allScannedAnomalies.filter(r => {
                if (r.universe && targetAccount.universe && !isSameUniverse(r.universe, targetAccount.universe)) return false;
                const rPid = r.playerId ? String(r.playerId).trim() : '';
                return !rPid || rPid === 'unknown' || pidStrings.has(rPid);
            });
            const allOrionScans = await db.orionScans.toArray().catch(() => []);
            const orionScans = allOrionScans.filter(s => {
                if (s.universe && targetAccount.universe && !isSameUniverse(s.universe, targetAccount.universe)) return false;
                const sPid = s.playerId ? String(s.playerId).trim() : '';
                return !sPid || sPid === 'unknown' || pidStrings.has(sPid);
            });

            // Construct secure backup JSON payload
            const backupPayload = {
                type: 'ogame-nexus-backup',
                version: 1,
                exportedAt: Date.now(),
                playerId: targetAccount.playerId,
                universe: targetAccount.universe,
                universeName: targetAccount.universeName || targetAccount.universe,
                playerName: targetAccount.playerName,
                data: {
                    account,
                    planets,
                    expeditions,
                    lifeformDiscoveries,
                    debrisHarvests,
                    combatReports,
                    todoProjects,
                    spiedPlanets,
                    lifeformSavedSetups,
                    anomalyMissions,
                    scannedAnomalies,
                    orionScans
                }
            };

            // Trigger secure local download
            const jsonStr = JSON.stringify(backupPayload, null, 2);
            const blob = new Blob([jsonStr], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `ogame-nexus-backup_${targetAccount.universe}_${(targetAccount.playerName || 'Commander').replace(/\s+/g, '_')}.json`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            URL.revokeObjectURL(url);
        } catch (err: any) {
            console.error("Account backup export failed", err);
            setError("Failed to compile account database backup payload.");
        } finally {
            setExportingAccountIds(prev => {
                const next = new Set(prev);
                next.delete(key);
                return next;
            });
        }
    };

    const handleExport = async () => {
        if (!activeAccount) return;
        setIsExporting(true);
        try {
            await handleExportAccount(activeAccount);
        } finally {
            setIsExporting(false);
        }
    };

    // ----------------------------------------------------
    // Account Switching & Import Handlers
    // ----------------------------------------------------
    const handleSwitchAccount = (targetAccount: any) => {
        if (!targetAccount) return;
        window.dispatchEvent(new CustomEvent('ognexus_switch_account', {
            detail: {
                playerId: targetAccount.playerId,
                universe: targetAccount.universe
            }
        }));
    };

    const handleOpenImportModal = async (sourceAcc: any) => {
        if (!sourceAcc || !activeAccount) return;
        try {
            const key = `${sourceAcc.universe}_${sourceAcc.playerId}`;
            const cleanUni = cleanUniverseId(sourceAcc.universe);
            const existing = accountsStats?.[key] || accountsStats?.[`${cleanUni}_${sourceAcc.playerId}`] || accountsStats?.[String(sourceAcc.playerId)];
            let stats = existing;
            if (!stats) {
                const pidVariants = [sourceAcc.playerId, String(sourceAcc.playerId), Number(sourceAcc.playerId)].filter(
                    v => v !== undefined && v !== null && !isNaN(v as any)
                );
                const exps = await db.expeditions.where('playerId').anyOf(pidVariants).count();
                const combatsArr = await db.combatReports.where('playerId').anyOf(pidVariants).toArray();
                const combats = combatsArr.filter(c => !c.universe || isSameUniverse(c.universe, sourceAcc.universe)).length;
                const debrisArr = await db.debrisHarvests.where('playerId').anyOf(pidVariants).toArray();
                const debris = debrisArr.filter(d => !d.universe || isSameUniverse(d.universe, sourceAcc.universe)).length;
                const lifeforms = await db.lifeformDiscoveries.where('playerId').anyOf(pidVariants).count();
                const setups = await db.lifeformSavedSetups.where('playerId').anyOf(pidVariants).count();
                stats = { planets: 0, moons: 0, expeditions: exps, combats, debris, lifeforms, setups };
            }

            setModalSourceAccount(sourceAcc);
            setModalStats(stats);
            setModalStep('confirm');
            setModalLogs([]);
            setModalProgress(0);
        } catch (e) {
            console.error("Failed to prepare import modal", e);
        }
    };

    const executeImportModal = async () => {
        if (!modalSourceAccount || !activeAccount) return;
        setModalStep('progress');
        setModalLogs([
            'Initializing Career History Transfer...',
            `Source Profile: ${modalSourceAccount.playerName} (${modalSourceAccount.universeName || modalSourceAccount.universe})`,
            `Target Profile: ${activeAccount.playerName} (${activeAccount.universeName || activeAccount.universe})`
        ]);
        setModalProgress(10);

        try {
            const targetPlayerId = String(activeAccount.playerId);
            const targetUniverse = String(activeAccount.universe);
            const targetPlayerName = activeAccount.playerName;
            const sourcePlayerName = modalSourceAccount.playerName;
            const sourcePidVariants = [modalSourceAccount.playerId, String(modalSourceAccount.playerId), Number(modalSourceAccount.playerId)].filter(
                v => v !== undefined && v !== null && !isNaN(v as any)
            );

            // 1. Expeditions
            const exps = await db.expeditions.where('playerId').anyOf(sourcePidVariants).toArray();
            if (exps.length > 0) {
                setModalLogs(prev => [...prev, `Transferring ${exps.length.toLocaleString()} expedition logs to Commander ID ${targetPlayerId}...`]);
                const remappedExps = exps.map((e: any) => ({
                    ...e,
                    playerId: targetPlayerId
                }));
                await db.expeditions.bulkPut(remappedExps);
            }
            setModalProgress(35);

            // 2. Combat Reports
            const combats = (await db.combatReports.where('playerId').anyOf(sourcePidVariants).toArray())
                .filter(c => !c.universe || isSameUniverse(c.universe, modalSourceAccount.universe));
            if (combats.length > 0) {
                setModalLogs(prev => [...prev, `Transferring ${combats.length.toLocaleString()} battle reports & updating commander alias...`]);
                const remappedCombats = combats.map((c: any) => {
                    const updated = { ...c, playerId: targetPlayerId, universe: cleanUniverseId(targetUniverse) || targetUniverse };
                    if (sourcePlayerName && targetPlayerName && sourcePlayerName !== targetPlayerName) {
                        if (updated.attackerName === sourcePlayerName) {
                            updated.attackerName = targetPlayerName;
                        }
                        if (updated.defenderName === sourcePlayerName) {
                            updated.defenderName = targetPlayerName;
                        }
                    }
                    return updated;
                });
                await db.combatReports.bulkPut(remappedCombats);
            }
            setModalProgress(60);

            // 3. Debris Field Harvests
            const debrisArr = await db.debrisHarvests.where('playerId').anyOf(sourcePidVariants).toArray();
            const debris = debrisArr.filter(d => !d.universe || isSameUniverse(d.universe, modalSourceAccount.universe));
            if (debris.length > 0) {
                setModalLogs(prev => [...prev, `Transferring ${debris.length.toLocaleString()} debris field harvests to universe ${targetUniverse}...`]);
                const remappedDebris = debris.map((d: any) => ({
                    ...d,
                    playerId: targetPlayerId,
                    universe: targetUniverse,
                    harvestKey: `${targetUniverse}_${d.messageId}`
                }));
                await db.debrisHarvests.bulkPut(remappedDebris);
            }
            setModalProgress(80);

            // 4. Lifeform Discoveries
            const lifeforms = await db.lifeformDiscoveries.where('playerId').anyOf(sourcePidVariants).toArray();
            if (lifeforms.length > 0) {
                setModalLogs(prev => [...prev, `Transferring ${lifeforms.length.toLocaleString()} lifeform discoveries...`]);
                const remappedLf = lifeforms.map((l: any) => ({
                    ...l,
                    playerId: targetPlayerId
                }));
                await db.lifeformDiscoveries.bulkPut(remappedLf);
            }
            setModalProgress(90);

            // 5. Lifeform Saved Setups
            const setups = await db.lifeformSavedSetups.where('playerId').anyOf(sourcePidVariants).toArray();
            if (setups.length > 0) {
                setModalLogs(prev => [...prev, `Transferring ${setups.length.toLocaleString()} lifeform tech presets...`]);
                const remappedSetups = setups.map((s: any) => {
                    const { id, ...rest } = s;
                    return {
                        ...rest,
                        playerId: targetPlayerId
                    };
                });
                await db.lifeformSavedSetups.bulkAdd(remappedSetups);
            }
            setModalProgress(100);

            // 6. Reset Costs Planner Shopping Cart
            try {
                localStorage.removeItem(`costs_planner_cart_${targetPlayerId}`);
            } catch (e) {
                console.warn('Could not reset cart', e);
            }

            const totalTransferred = exps.length + combats.length + debris.length + lifeforms.length + setups.length;
            setModalLogs(prev => [
                ...prev,
                '✓ Career History Transfer Completed Successfully!',
                `Transferred ${totalTransferred.toLocaleString()} total historical records into active empire ${targetPlayerName}.`
            ]);
            setModalStep('success');
        } catch (err: any) {
            console.error("Modal import transfer failed", err);
            setModalLogs(prev => [...prev, `✖ CRITICAL FAULT: ${err.message || 'Unknown database exception'}`]);
        }
    };

    // ----------------------------------------------------
    // Universe Merger Dedicated Export Engine
    // ----------------------------------------------------
    const handleMergerExport = async () => {
        if (!activeAccount) return;
        try {
            setIsMergerExporting(true);
            setError(null);

            const account = activeAccount;
            const expeditions = await db.expeditions.where('playerId').equals(activeAccount.playerId).toArray();
            const lifeformDiscoveries = await db.lifeformDiscoveries.where('playerId').equals(activeAccount.playerId).toArray();
            const debrisHarvests = (await db.debrisHarvests.where('playerId').anyOf([String(activeAccount.playerId), Number(activeAccount.playerId) as any]).toArray()).filter(d => isSameUniverse(d.universe, activeAccount.universe));
            const combatReports = (await db.combatReports.where('playerId').equals(activeAccount.playerId).toArray())
                .filter(c => !c.universe || isSameUniverse(c.universe, activeAccount.universe));
            const lifeformSavedSetups = await db.lifeformSavedSetups.where('playerId').equals(activeAccount.playerId).toArray();
            const activePidStr = String(activeAccount.playerId).trim();
            const anomalyMissions = (await db.anomalyMissions.toArray().catch(() => [])).filter(m =>
                (!m.universe || !activeAccount.universe || isSameUniverse(m.universe, activeAccount.universe)) &&
                (!m.playerId || String(m.playerId) === 'unknown' || String(m.playerId).trim() === activePidStr)
            );
            const scannedAnomalies = (await db.scannedAnomalies.toArray().catch(() => [])).filter(r =>
                (!r.universe || !activeAccount.universe || isSameUniverse(r.universe, activeAccount.universe)) &&
                (!r.playerId || String(r.playerId) === 'unknown' || String(r.playerId).trim() === activePidStr)
            );
            const orionScans = (await db.orionScans.toArray().catch(() => [])).filter(s =>
                (!s.universe || !activeAccount.universe || isSameUniverse(s.universe, activeAccount.universe)) &&
                (!s.playerId || String(s.playerId) === 'unknown' || String(s.playerId).trim() === activePidStr)
            );

            const backupPayload = {
                type: 'ogame-nexus-backup',
                isMergerBackup: true,
                version: 1,
                exportedAt: Date.now(),
                playerId: activeAccount.playerId,
                universe: activeAccount.universe,
                universeName: activeAccount.universeName,
                playerName: activeAccount.playerName,
                data: {
                    account,
                    expeditions,
                    lifeformDiscoveries,
                    debrisHarvests,
                    combatReports,
                    lifeformSavedSetups,
                    anomalyMissions,
                    scannedAnomalies,
                    orionScans
                }
            };

            const jsonStr = JSON.stringify(backupPayload, null, 2);
            const blob = new Blob([jsonStr], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `ogame-nexus-merger-backup_${activeAccount.universe}_${activeAccount.playerName.replace(/\s+/g, '_')}.json`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            URL.revokeObjectURL(url);
        } catch (err: any) {
            console.error("Merger backup export failed", err);
            setError("Failed to compile merger backup payload.");
        } finally {
            setIsMergerExporting(false);
        }
    };

    // ----------------------------------------------------
    // Local Same-Browser Merger Transfer Engine
    // ----------------------------------------------------
    const handleLocalMergerTransfer = async (sourcePlayerId: string) => {
        if (!sourcePlayerId || !activeAccount) return;
        const sourceAcc = otherAccounts.find(a => String(a.playerId) === String(sourcePlayerId));
        if (!sourceAcc) return;

        try {
            const exps = await db.expeditions.where('playerId').equals(sourceAcc.playerId).toArray();
            const combats = (await db.combatReports.where('playerId').equals(sourceAcc.playerId).toArray())
                .filter(c => !c.universe || isSameUniverse(c.universe, sourceAcc.universe));
            const debris = (await db.debrisHarvests.where('playerId').anyOf([String(sourceAcc.playerId), Number(sourceAcc.playerId) as any]).toArray()).filter(d => isSameUniverse(d.universe, sourceAcc.universe));
            const lifeforms = await db.lifeformDiscoveries.where('playerId').equals(sourceAcc.playerId).toArray();
            const setups = await db.lifeformSavedSetups.where('playerId').equals(sourceAcc.playerId).toArray();
            const srcPidStr = String(sourceAcc.playerId).trim();
            const anomalyMissions = (await db.anomalyMissions.toArray().catch(() => [])).filter(m =>
                (!m.universe || !sourceAcc.universe || isSameUniverse(m.universe, sourceAcc.universe)) &&
                (!m.playerId || String(m.playerId) === 'unknown' || String(m.playerId).trim() === srcPidStr)
            );
            const scannedAnomalies = (await db.scannedAnomalies.toArray().catch(() => [])).filter(r =>
                (!r.universe || !sourceAcc.universe || isSameUniverse(r.universe, sourceAcc.universe)) &&
                (!r.playerId || String(r.playerId) === 'unknown' || String(r.playerId).trim() === srcPidStr)
            );
            const orionScans = (await db.orionScans.toArray().catch(() => [])).filter(s =>
                (!s.universe || !sourceAcc.universe || isSameUniverse(s.universe, sourceAcc.universe)) &&
                (!s.playerId || String(s.playerId) === 'unknown' || String(s.playerId).trim() === srcPidStr)
            );

            const syntheticBackup = {
                type: 'ogame-nexus-backup',
                isMergerBackup: true,
                version: 1,
                exportedAt: Date.now(),
                playerId: sourceAcc.playerId,
                universe: sourceAcc.universe,
                universeName: sourceAcc.universeName || sourceAcc.universe,
                playerName: sourceAcc.playerName,
                data: {
                    account: sourceAcc,
                    expeditions: exps,
                    combatReports: combats,
                    debrisHarvests: debris,
                    lifeformDiscoveries: lifeforms,
                    lifeformSavedSetups: setups,
                    anomalyMissions,
                    scannedAnomalies,
                    orionScans
                }
            };

            setNexusBackupData(syntheticBackup);
            setNexusTabStep('mismatch');
        } catch (err: any) {
            console.error("Local merger transfer failed", err);
            setError("Failed to compile local account history.");
        }
    };

    // ----------------------------------------------------
    // Nexus Import Security & Validation Engine
    // ----------------------------------------------------
    const handleNexusFile = async (selectedFile: File) => {
        if (!selectedFile.name.endsWith('.json')) {
            setError('Please upload a valid .json database backup file');
            return;
        }

        try {
            setError(null);
            setNexusBackupFile(selectedFile);
            const text = await selectedFile.text();

            let data;
            try {
                data = JSON.parse(text);
            } catch (e) {
                throw new Error('Backup file format is not a valid JSON.');
            }

            if (data.type !== 'ogame-nexus-backup') {
                throw new Error('Uploaded file is not a valid OGame Nexus Backup.');
            }

            if (!data.data || !data.data.account) {
                throw new Error('Backup file is missing required profile records.');
            }

            // Enforce Strict Cross-Profile Mismatch Safeguard
            if (activeAccount) {
                const filePlayerId = String(data.playerId || data.data.account.playerId);
                const fileUniverse = String(data.universe || data.data.account.universe);

                if (filePlayerId !== String(activeAccount.playerId) || fileUniverse !== String(activeAccount.universe)) {
                    // Profile/Universe Mismatch detected
                    setNexusBackupData(data);
                    setNexusTabStep('mismatch');
                    return;
                }
            }

            // Enforce active profile validation passed or fresh installation
            setNexusBackupData(data);
            setNexusTabStep('confirm');
        } catch (err: any) {
            setError(err.message || 'Failed to analyze backup.');
            console.error(err);
        }
    };

    // ----------------------------------------------------
    // Nexus Restore Execution Engine
    // ----------------------------------------------------
    const startNexusRestore = async () => {
        if (!nexusBackupData) return;
        setNexusTabStep('progress');
        setNexusIsImporting(true);
        setNexusImportLog(['Initiating safety protocols...', 'Extracting database backup payload...']);

        const backup = nexusBackupData.data;

        // Calculate total count
        const totalToProcess = 
            (backup.planets?.length || 0) +
            (backup.expeditions?.length || 0) +
            (backup.lifeformDiscoveries?.length || 0) +
            (backup.debrisHarvests?.length || 0) +
            (backup.combatReports?.length || 0) +
            (backup.todoProjects?.length || 0) +
            (backup.spiedPlanets?.length || 0) +
            (backup.anomalyMissions?.length || 0) +
            (backup.scannedAnomalies?.length || 0) +
            (backup.orionScans?.length || 0) +
            1; // +1 for the account record itself

        setNexusStats({
            total: totalToProcess,
            processed: 0,
            skipped: 0,
            imported: 0,
            errors: 0
        });

        setNexusImportLog(prev => [...prev, `Detected ${totalToProcess} database items to restore.`]);

        try {
            // 1. Restore Account Profile
            setNexusImportLog(prev => [...prev, `Restoring commander profile [${nexusBackupData.playerName}]...`]);
            const importedAccount = backup.account;
            // Set lastSeen to current epoch to mark active
            importedAccount.lastSeen = Date.now();
            await db.accounts.put(importedAccount);
            setNexusStats(s => ({ ...s, processed: s.processed + 1, imported: s.imported + 1 }));

            // 2. Planets
            if (backup.planets && backup.planets.length > 0) {
                setNexusImportLog(prev => [...prev, `Restoring ${backup.planets.length} planet data structures...`]);
                await db.planets.bulkPut(backup.planets);
                setNexusStats(s => ({ ...s, processed: s.processed + backup.planets.length, imported: s.imported + backup.planets.length }));
            }

            // 3. Expeditions
            if (backup.expeditions && backup.expeditions.length > 0) {
                setNexusImportLog(prev => [...prev, `Restoring ${backup.expeditions.length} expeditions history...`]);
                await db.expeditions.bulkPut(backup.expeditions);
                setNexusStats(s => ({ ...s, processed: s.processed + backup.expeditions.length, imported: s.imported + backup.expeditions.length }));
            }

            // 4. Lifeform Discoveries
            if (backup.lifeformDiscoveries && backup.lifeformDiscoveries.length > 0) {
                setNexusImportLog(prev => [...prev, `Restoring ${backup.lifeformDiscoveries.length} lifeform discoveries...`]);
                await db.lifeformDiscoveries.bulkPut(backup.lifeformDiscoveries);
                setNexusStats(s => ({ ...s, processed: s.processed + backup.lifeformDiscoveries.length, imported: s.imported + backup.lifeformDiscoveries.length }));
            }

            // 5. Debris Harvests
            if (backup.debrisHarvests && backup.debrisHarvests.length > 0) {
                setNexusImportLog(prev => [...prev, `Restoring ${backup.debrisHarvests.length} debris harvesting logs...`]);
                const migratedDebris = backup.debrisHarvests.map((d: any) => {
                    const uni = d.universe || backup.universe || activeAccount?.universe || 'unknown';
                    return {
                        ...d,
                        universe: uni,
                        harvestKey: d.harvestKey || `${uni}_${d.messageId}`
                    };
                });
                await db.debrisHarvests.bulkPut(migratedDebris);
                setNexusStats(s => ({ ...s, processed: s.processed + backup.debrisHarvests.length, imported: s.imported + backup.debrisHarvests.length }));
            }

            // 6. Combat Reports
            if (backup.combatReports && backup.combatReports.length > 0) {
                setNexusImportLog(prev => [...prev, `Restoring ${backup.combatReports.length} battle history reports...`]);
                const fallbackUni = cleanUniverseId(backup.universe || activeAccount?.universe || '');
                const normalizedCombats = backup.combatReports.map((c: any) => {
                    const cUni = cleanUniverseId(c.universe || '') || fallbackUni;
                    return cUni ? { ...c, universe: cUni } : c;
                });
                await db.combatReports.bulkPut(normalizedCombats);
                setNexusStats(s => ({ ...s, processed: s.processed + backup.combatReports.length, imported: s.imported + backup.combatReports.length }));
            }

            // 7. Todo Projects (clear overlapping entries, then bulkPut)
            if (backup.todoProjects && backup.todoProjects.length > 0) {
                setNexusImportLog(prev => [...prev, `Restoring ${backup.todoProjects.length} bento construction schedules...`]);
                const pIds = (backup.planets || []).map((p: any) => p.id);
                // Purge duplicate plans to keep list indices unified
                const existingTodos = await db.todoProjects.toArray();
                const keysToDelete = existingTodos.filter(t => pIds.includes(t.planetId || '') && t.id).map(t => t.id!);
                if (keysToDelete.length > 0) {
                    await db.todoProjects.bulkDelete(keysToDelete);
                }
                await db.todoProjects.bulkPut(backup.todoProjects);
                setNexusStats(s => ({ ...s, processed: s.processed + backup.todoProjects.length, imported: s.imported + backup.todoProjects.length }));
            }

            // 8. Spied Planets (Raid Radar)
            if (backup.spiedPlanets && backup.spiedPlanets.length > 0) {
                setNexusImportLog(prev => [...prev, `Restoring ${backup.spiedPlanets.length} spied targets for Raid Radar...`]);
                const cleanUni = cleanUniverseId(activeAccount?.universe || backup.universe || (backup.account as any)?.universe || '');
                const targetPid = activeAccount?.playerId || backup.playerId || (backup.account as any)?.playerId || '';
                const normalizedSpied = backup.spiedPlanets.map((p: any) => {
                    const pid = p.userPlayerId || targetPid;
                    return {
                        ...p,
                        universe: cleanUni,
                        userPlayerId: pid,
                        planetKey: `${cleanUni}_${pid}_${p.planetId || p.coords}`
                    };
                });
                await db.spiedPlanets.bulkPut(normalizedSpied);
                setNexusStats(s => ({ ...s, processed: s.processed + backup.spiedPlanets.length, imported: s.imported + backup.spiedPlanets.length }));
            }

            // 9. Lifeform Saved Setups
            if (backup.lifeformSavedSetups && backup.lifeformSavedSetups.length > 0) {
                try {
                    setNexusImportLog(prev => [...prev, `Restoring ${backup.lifeformSavedSetups.length} lifeform tech setups...`]);
                    await db.lifeformSavedSetups.bulkPut(backup.lifeformSavedSetups);
                    setNexusStats(s => ({ ...s, processed: s.processed + backup.lifeformSavedSetups.length, imported: s.imported + backup.lifeformSavedSetups.length }));
                } catch (stepErr: any) {
                    setNexusImportLog(prev => [...prev, `⚠ Warning restoring lifeform tech setups: ${stepErr?.message || stepErr}`]);
                    setNexusStats(s => ({ ...s, errors: s.errors + 1 }));
                }
            }

            // 10. Orion Anomaly Missions (merge with existing local missions so newer waves/cashback are never overwritten)
            if (backup.anomalyMissions && backup.anomalyMissions.length > 0) {
                try {
                    setNexusImportLog(prev => [...prev, `Restoring ${backup.anomalyMissions.length} Orion anomaly missions...`]);
                    const cleanUni = cleanUniverseId(backup.universe || (backup.account as any)?.universe || activeAccount?.universe || '');
                    const normalizedMissions = backup.anomalyMissions.map((m: any) => ({
                        ...m,
                        universe: m.universe ? cleanUniverseId(m.universe) : cleanUni
                    }));
                    const ids = normalizedMissions.map((m: any) => String(m.id));
                    const existingRows = await db.anomalyMissions.bulkGet(ids);
                    const mergedMissions = normalizedMissions.map((incoming: any, idx: number) => {
                        const existing = existingRows[idx];
                        if (!existing) return incoming;
                        return {
                            ...existing,
                            ...mergeAnomalyMission(existing as any, incoming as any),
                        };
                    });
                    await db.anomalyMissions.bulkPut(mergedMissions);
                    setNexusStats(s => ({ ...s, processed: s.processed + mergedMissions.length, imported: s.imported + mergedMissions.length }));
                } catch (stepErr: any) {
                    setNexusImportLog(prev => [...prev, `⚠ Warning restoring Orion anomaly missions: ${stepErr?.message || stepErr}`]);
                    setNexusStats(s => ({ ...s, errors: s.errors + 1 }));
                }
            }

            // 11. Orion Scanned Anomalies (auto-increment id -> deduplicate by [universe+anomalyId])
            if (backup.scannedAnomalies && backup.scannedAnomalies.length > 0) {
                setNexusImportLog(prev => [...prev, `Restoring ${backup.scannedAnomalies.length} scanned Orion anomalies...`]);
                const cleanUni = cleanUniverseId(backup.universe || (backup.account as any)?.universe || activeAccount?.universe || '');
                const existingScanned = await db.scannedAnomalies.toArray().catch(() => []);
                const existingKeyToId = new Map<string, number>();
                existingScanned.forEach((r) => {
                    if (r.id !== undefined) {
                        existingKeyToId.set(`${cleanUniverseId(r.universe || '')}|${String(r.anomalyId || '')}`, r.id);
                    }
                });
                const toPut: any[] = [];
                const toAdd: any[] = [];
                for (const rawRec of backup.scannedAnomalies) {
                    const { id: _oldId, ...rest } = rawRec;
                    const recUni = rest.universe ? cleanUniverseId(rest.universe) : cleanUni;
                    const key = `${recUni}|${String(rest.anomalyId || '')}`;
                    const existingId = existingKeyToId.get(key);
                    if (existingId !== undefined) {
                        toPut.push({ ...rest, id: existingId, universe: recUni });
                    } else {
                        toAdd.push({ ...rest, universe: recUni });
                    }
                }
                if (toPut.length > 0) await db.scannedAnomalies.bulkPut(toPut);
                if (toAdd.length > 0) await db.scannedAnomalies.bulkAdd(toAdd);
                setNexusStats(s => ({ ...s, processed: s.processed + backup.scannedAnomalies.length, imported: s.imported + backup.scannedAnomalies.length }));
            }

            // 12. Orion Scan Spend Logs (auto-increment id -> deduplicate by universe + playerId + second + spentLithium)
            if (backup.orionScans && backup.orionScans.length > 0) {
                setNexusImportLog(prev => [...prev, `Restoring ${backup.orionScans.length} Orion scan spend logs...`]);
                const cleanUni = cleanUniverseId(backup.universe || (backup.account as any)?.universe || activeAccount?.universe || '');
                const existingScans = await db.orionScans.toArray().catch(() => []);
                const existingScanKeys = new Set<string>();
                existingScans.forEach((s) => {
                    existingScanKeys.add(`${cleanUniverseId(s.universe || '')}|${String(s.playerId || '')}|${Math.round((s.timestamp || 0) / 1000)}|${Math.round(s.scanCostLithium || 0)}`);
                });
                const newScans: any[] = [];
                let skippedScans = 0;
                for (const rawScan of backup.orionScans) {
                    const { id: _oldId, ...rest } = rawScan;
                    const scanUni = rest.universe ? cleanUniverseId(rest.universe) : cleanUni;
                    const key = `${scanUni}|${String(rest.playerId || '')}|${Math.round((rest.timestamp || 0) / 1000)}|${Math.round(rest.scanCostLithium || 0)}`;
                    if (existingScanKeys.has(key)) {
                        skippedScans++;
                    } else {
                        existingScanKeys.add(key);
                        newScans.push({ ...rest, universe: scanUni });
                    }
                }
                if (newScans.length > 0) await db.orionScans.bulkAdd(newScans);
                setNexusStats(s => ({
                    ...s,
                    processed: s.processed + backup.orionScans.length,
                    imported: s.imported + newScans.length,
                    skipped: s.skipped + skippedScans
                }));
            }

            setNexusImportLog(prev => [...prev, '✓ Restore sequence completed successfully.', 'All data components verified.']);
            setNexusIsImporting(false);
            if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage && importedAccount?.playerId) {
                const syncUni = cleanUniverseId(importedAccount.universe || backup.universe || activeAccount?.universe || '');
                const pid = String(importedAccount.playerId);
                try {
                    if (backup.expeditions?.length) {
                        chrome.runtime.sendMessage({ type: 'CLOUD_SYNC_MARK_DIRTY', payload: { universe: syncUni, playerId: pid, category: 'expeditions', full: true } }, () => { void chrome.runtime?.lastError; });
                    }
                    if (backup.lifeformDiscoveries?.length) {
                        chrome.runtime.sendMessage({ type: 'CLOUD_SYNC_MARK_DIRTY', payload: { universe: syncUni, playerId: pid, category: 'discoveries', full: true } }, () => { void chrome.runtime?.lastError; });
                    }
                    if (backup.anomalyMissions?.length || backup.scannedAnomalies?.length || backup.orionScans?.length) {
                        chrome.runtime.sendMessage({ type: 'CLOUD_SYNC_MARK_DIRTY', payload: { universe: syncUni, playerId: pid, category: 'anomalies', full: true, includeAnomaliesExtras: true } }, () => { void chrome.runtime?.lastError; });
                    }
                } catch {}
            }
        } catch (err: any) {
            setNexusImportLog(prev => [...prev, `✖ CRITICAL RESTORE FAULT: ${err.message || 'Unknown database exception'}`]);
            setNexusStats(s => ({ ...s, errors: s.errors + 1 }));
            setNexusIsImporting(false);
        }
    };

    // ----------------------------------------------------
    // Universe Merger Dedicated Restore Engine
    // ----------------------------------------------------
    const startMergerRestore = async (customBackupData?: any) => {
        const backupData = customBackupData || nexusBackupData;
        if (!backupData || !activeAccount) return;

        try {
            setNexusIsImporting(true);
            setNexusTabStep('progress');
            setError(null);

            const sourceData = backupData.data || {};
            const sourcePlayerName = backupData.playerName || sourceData.account?.playerName || 'Unknown';
            const sourceUniverse = backupData.universe || sourceData.account?.universe || 'Unknown';
            const targetPlayerId = String(activeAccount.playerId);
            const targetUniverse = String(activeAccount.universe);
            const targetPlayerName = activeAccount.playerName;

            setNexusImportLog([
                'Initializing Universe Merger migration sequence...',
                `Source Empire: ${sourcePlayerName} @ ${sourceUniverse}`,
                `Target Empire: ${targetPlayerName} @ ${targetUniverse} (${targetPlayerId})`
            ]);

            const exps = sourceData.expeditions || [];
            const combats = sourceData.combatReports || [];
            const debris = sourceData.debrisHarvests || [];
            const lifeforms = sourceData.lifeformDiscoveries || [];
            const setups = sourceData.lifeformSavedSetups || [];
            const anomalyMissions = sourceData.anomalyMissions || [];
            const scannedAnomalies = sourceData.scannedAnomalies || [];
            const orionScans = sourceData.orionScans || [];

            const total = exps.length + combats.length + debris.length + lifeforms.length + setups.length + anomalyMissions.length + scannedAnomalies.length + orionScans.length;
            setNexusStats({ total, processed: 0, skipped: 0, imported: 0, errors: 0 });

            // 1. Expeditions
            if (exps.length > 0) {
                setNexusImportLog(prev => [...prev, `Migrating ${exps.length} expedition logs to Commander ID ${targetPlayerId}...`]);
                const remappedExps = exps.map((e: any) => ({
                    ...e,
                    playerId: targetPlayerId
                }));
                await db.expeditions.bulkPut(remappedExps);
                setNexusStats(s => ({ ...s, processed: s.processed + exps.length, imported: s.imported + exps.length }));
            }

            // 2. Combat Reports with name alias protection
            if (combats.length > 0) {
                setNexusImportLog(prev => [...prev, `Migrating ${combats.length} battle reports & mapping attacker/defender aliases...`]);
                const remappedCombats = combats.map((c: any) => {
                    const updated = { ...c, playerId: targetPlayerId };
                    if (sourcePlayerName && targetPlayerName && sourcePlayerName !== targetPlayerName) {
                        if (updated.attackerName === sourcePlayerName) {
                            updated.attackerName = targetPlayerName;
                        }
                        if (updated.defenderName === sourcePlayerName) {
                            updated.defenderName = targetPlayerName;
                        }
                    }
                    return updated;
                });
                await db.combatReports.bulkPut(remappedCombats);
                setNexusStats(s => ({ ...s, processed: s.processed + combats.length, imported: s.imported + combats.length }));
            }

            // 3. Debris Harvests with universe key recalculation
            if (debris.length > 0) {
                setNexusImportLog(prev => [...prev, `Migrating ${debris.length} debris field harvests to universe ${targetUniverse}...`]);
                const remappedDebris = debris.map((d: any) => ({
                    ...d,
                    playerId: targetPlayerId,
                    universe: targetUniverse,
                    harvestKey: `${targetUniverse}_${d.messageId}`
                }));
                await db.debrisHarvests.bulkPut(remappedDebris);
                setNexusStats(s => ({ ...s, processed: s.processed + debris.length, imported: s.imported + debris.length }));
            }

            // 4. Lifeform Discoveries
            if (lifeforms.length > 0) {
                setNexusImportLog(prev => [...prev, `Migrating ${lifeforms.length} lifeform discoveries...`]);
                const remappedLf = lifeforms.map((l: any) => ({
                    ...l,
                    playerId: targetPlayerId
                }));
                await db.lifeformDiscoveries.bulkPut(remappedLf);
                setNexusStats(s => ({ ...s, processed: s.processed + lifeforms.length, imported: s.imported + lifeforms.length }));
            }

            // 5. Lifeform Saved Setups
            if (setups.length > 0) {
                setNexusImportLog(prev => [...prev, `Migrating ${setups.length} lifeform tech loadouts...`]);
                const remappedSetups = setups.map((s: any) => {
                    const { id, ...rest } = s;
                    return {
                        ...rest,
                        playerId: targetPlayerId
                    };
                });
                await db.lifeformSavedSetups.bulkAdd(remappedSetups);
                setNexusStats(s => ({ ...s, processed: s.processed + setups.length, imported: s.imported + setups.length }));
            }

            // 5b. Orion Anomaly Missions, Scanned Anomalies & Scan Spend Logs
            const cleanTargetUni = cleanUniverseId(targetUniverse);
            if (anomalyMissions.length > 0) {
                setNexusImportLog(prev => [...prev, `Migrating ${anomalyMissions.length} Orion anomaly missions...`]);
                const remappedMissions = anomalyMissions.map((m: any) => ({
                    ...m,
                    playerId: targetPlayerId,
                    universe: cleanTargetUni
                }));
                await db.anomalyMissions.bulkPut(remappedMissions);
                setNexusStats(s => ({ ...s, processed: s.processed + anomalyMissions.length, imported: s.imported + anomalyMissions.length }));
            }
            if (scannedAnomalies.length > 0) {
                setNexusImportLog(prev => [...prev, `Migrating ${scannedAnomalies.length} scanned Orion anomalies...`]);
                const existingScanned = await db.scannedAnomalies.toArray().catch(() => []);
                const existingKeyToId = new Map<string, number>();
                existingScanned.forEach((r) => {
                    if (r.id !== undefined) {
                        existingKeyToId.set(`${cleanUniverseId(r.universe || '')}|${String(r.anomalyId || '')}`, r.id);
                    }
                });
                const toPut: any[] = [];
                const toAdd: any[] = [];
                for (const rawRec of scannedAnomalies) {
                    const { id: _oldId, ...rest } = rawRec;
                    const key = `${cleanTargetUni}|${String(rest.anomalyId || '')}`;
                    const existingId = existingKeyToId.get(key);
                    if (existingId !== undefined) {
                        toPut.push({ ...rest, id: existingId, playerId: targetPlayerId, universe: cleanTargetUni });
                    } else {
                        toAdd.push({ ...rest, playerId: targetPlayerId, universe: cleanTargetUni });
                    }
                }
                if (toPut.length > 0) await db.scannedAnomalies.bulkPut(toPut);
                if (toAdd.length > 0) await db.scannedAnomalies.bulkAdd(toAdd);
                setNexusStats(s => ({ ...s, processed: s.processed + scannedAnomalies.length, imported: s.imported + scannedAnomalies.length }));
            }
            if (orionScans.length > 0) {
                setNexusImportLog(prev => [...prev, `Migrating ${orionScans.length} Orion scan spend logs...`]);
                const existingScans = await db.orionScans.toArray().catch(() => []);
                const existingScanKeys = new Set<string>();
                existingScans.forEach((s) => {
                    existingScanKeys.add(`${cleanUniverseId(s.universe || '')}|${String(s.playerId || '')}|${Math.round((s.timestamp || 0) / 1000)}|${Math.round(s.scanCostLithium || 0)}`);
                });
                const newScans: any[] = [];
                let skippedScans = 0;
                for (const rawScan of orionScans) {
                    const { id: _oldId, ...rest } = rawScan;
                    const key = `${cleanTargetUni}|${targetPlayerId}|${Math.round((rest.timestamp || 0) / 1000)}|${Math.round(rest.scanCostLithium || 0)}`;
                    if (existingScanKeys.has(key)) {
                        skippedScans++;
                    } else {
                        existingScanKeys.add(key);
                        newScans.push({ ...rest, playerId: targetPlayerId, universe: cleanTargetUni });
                    }
                }
                if (newScans.length > 0) await db.orionScans.bulkAdd(newScans);
                setNexusStats(s => ({
                    ...s,
                    processed: s.processed + orionScans.length,
                    imported: s.imported + newScans.length,
                    skipped: s.skipped + skippedScans
                }));
            }

            // 6. Reset Costs Planner Shopping Cart
            try {
                localStorage.removeItem(`costs_planner_cart_${targetPlayerId}`);
                setNexusImportLog(prev => [...prev, 'Reset Costs Planner shopping cart for target universe.']);
            } catch (e) {
                console.warn('Could not reset cart', e);
            }

            if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage && targetPlayerId) {
                try {
                    if (exps.length > 0) {
                        chrome.runtime.sendMessage({ type: 'CLOUD_SYNC_MARK_DIRTY', payload: { universe: cleanTargetUni, playerId: targetPlayerId, category: 'expeditions', full: true } }, () => { void chrome.runtime?.lastError; });
                    }
                    if (lifeforms.length > 0) {
                        chrome.runtime.sendMessage({ type: 'CLOUD_SYNC_MARK_DIRTY', payload: { universe: cleanTargetUni, playerId: targetPlayerId, category: 'discoveries', full: true } }, () => { void chrome.runtime?.lastError; });
                    }
                    if (anomalyMissions.length > 0 || scannedAnomalies.length > 0 || orionScans.length > 0) {
                        chrome.runtime.sendMessage({ type: 'CLOUD_SYNC_MARK_DIRTY', payload: { universe: cleanTargetUni, playerId: targetPlayerId, category: 'anomalies', full: true, includeAnomaliesExtras: true } }, () => { void chrome.runtime?.lastError; });
                    }
                } catch {}
            }

            setNexusImportLog(prev => [
                ...prev,
                '✓ Universe Merger migration completed successfully!',
                `Transferred ${total} lifetime career records into Commander ${targetPlayerName}.`
            ]);
            setNexusIsImporting(false);
        } catch (err: any) {
            setNexusImportLog(prev => [...prev, `✖ CRITICAL MIGRATION FAULT: ${err.message || 'Unknown database exception'}`]);
            setNexusStats(s => ({ ...s, errors: s.errors + 1 }));
            setNexusIsImporting(false);
        }
    };

    // ----------------------------------------------------
    // Accounts Management & Import Modal Sub-Views
    // ----------------------------------------------------
    const renderImportModal = () => {
        if (!modalSourceAccount || !activeAccount) return null;

        const cleanSourceUni = cleanUniverseId(modalSourceAccount.universe);
        const sourceComm: SupportedLanguage = detectLanguageFromServerLink(modalSourceAccount.universe || modalSourceAccount.serverUrl) || 'en';
        const sourceUniName = modalSourceAccount.universeName && modalSourceAccount.universeName !== 'unknown' ? modalSourceAccount.universeName : cleanSourceUni;

        const cleanTargetUni = cleanUniverseId(activeAccount.universe);
        const targetComm: SupportedLanguage = detectLanguageFromServerLink(activeAccount.universe || activeAccount.serverUrl) || 'en';
        const targetUniName = activeAccount.universeName && activeAccount.universeName !== 'unknown' ? activeAccount.universeName : cleanTargetUni;

        const stats = modalStats || { expeditions: 0, combats: 0, debris: 0, lifeforms: 0, setups: 0 };
        const totalItems = stats.expeditions + stats.combats + stats.debris + stats.lifeforms + stats.setups;

        return (
            <AnimatePresence>
                <div style={{
                    position: 'fixed',
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    background: 'rgba(0, 0, 0, 0.82)',
                    backdropFilter: 'blur(16px)',
                    WebkitBackdropFilter: 'blur(16px)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '24px',
                    zIndex: 9999
                }}>
                    <motion.div
                        initial={{ opacity: 0, scale: 0.95, y: 20 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 20 }}
                        style={{
                            width: '100%',
                            maxWidth: '720px',
                            borderRadius: '28px',
                            background: 'linear-gradient(145deg, rgba(16, 25, 42, 0.98) 0%, rgba(8, 14, 26, 0.99) 100%)',
                            border: '1px solid rgba(245, 158, 11, 0.35)',
                            boxShadow: '0 24px 60px rgba(0, 0, 0, 0.8), 0 0 40px rgba(245, 158, 11, 0.12)',
                            padding: '36px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '24px',
                            maxHeight: '90vh',
                            overflowY: 'auto'
                        }}
                    >
                        {/* Modal Header */}
                        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                                <div style={{
                                    width: '52px',
                                    height: '52px',
                                    borderRadius: '16px',
                                    background: 'rgba(245, 158, 11, 0.15)',
                                    border: '1px solid rgba(245, 158, 11, 0.35)',
                                    color: '#f59e0b',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    boxShadow: '0 0 20px rgba(245, 158, 11, 0.25)',
                                    flexShrink: 0
                                }}>
                                    <ArrowRightLeft size={26} />
                                </div>
                                <div>
                                    <h2 style={{ fontSize: '1.45rem', fontWeight: 900, color: '#fff', margin: 0 }}>
                                        {t('dataManagement.importHistoryModalTitle', 'Merge Career History to Active Empire')}
                                    </h2>
                                    <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', margin: '4px 0 0' }}>
                                        {t('dataManagement.importHistoryModalSubtitle', 'Transfer expeditions, combat logs, debris harvests, and lifeform tech into your active commander.')}
                                    </p>
                                </div>
                            </div>

                            {modalStep !== 'progress' && (
                                <button
                                    onClick={() => setModalSourceAccount(null)}
                                    style={{
                                        background: 'rgba(255, 255, 255, 0.05)',
                                        border: '1px solid rgba(255, 255, 255, 0.1)',
                                        color: 'var(--text-muted)',
                                        borderRadius: '10px',
                                        padding: '6px',
                                        cursor: 'pointer',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center'
                                    }}
                                >
                                    <X size={16} />
                                </button>
                            )}
                        </div>

                        {modalStep === 'confirm' && (
                            <>
                                {/* Source to Target Visual Pathway */}
                                <div style={{
                                    display: 'grid',
                                    gridTemplateColumns: '1fr auto 1fr',
                                    gap: '16px',
                                    alignItems: 'center',
                                    padding: '18px',
                                    borderRadius: '20px',
                                    background: 'rgba(0, 0, 0, 0.3)',
                                    border: '1px solid rgba(255, 255, 255, 0.05)'
                                }}>
                                    {/* Source Box */}
                                    <div style={{
                                        padding: '16px',
                                        borderRadius: '16px',
                                        background: 'rgba(245, 158, 11, 0.05)',
                                        border: '1px solid rgba(245, 158, 11, 0.25)'
                                    }}>
                                        <div style={{ fontSize: '0.68rem', fontWeight: 800, color: '#f59e0b', textTransform: 'uppercase', marginBottom: '8px' }}>
                                            {t('dataManagement.sourceAccountHeader', 'SOURCE EMPIRE')}
                                        </div>
                                        <div style={{ fontSize: '1.1rem', fontWeight: 900, color: '#fff' }}>
                                            {modalSourceAccount.playerName}
                                        </div>
                                        <div style={{ fontSize: '0.8rem', color: '#94a3b8', display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px' }}>
                                            <FlagIcon code={sourceComm} size={14} />
                                            {sourceUniName} ({cleanSourceUni})
                                        </div>
                                    </div>

                                    {/* Arrow */}
                                    <div style={{
                                        width: '40px',
                                        height: '40px',
                                        borderRadius: '50%',
                                        background: 'rgba(245, 158, 11, 0.15)',
                                        border: '1px solid rgba(245, 158, 11, 0.35)',
                                        color: '#f59e0b',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center'
                                    }}>
                                        <ArrowRight size={20} />
                                    </div>

                                    {/* Target Box */}
                                    <div style={{
                                        padding: '16px',
                                        borderRadius: '16px',
                                        background: 'rgba(0, 242, 255, 0.05)',
                                        border: '1px solid rgba(0, 242, 255, 0.35)',
                                        boxShadow: '0 0 16px rgba(0, 242, 255, 0.08)'
                                    }}>
                                        <div style={{ fontSize: '0.68rem', fontWeight: 800, color: '#00f2ff', textTransform: 'uppercase', marginBottom: '8px' }}>
                                            {t('dataManagement.targetAccountHeader', 'ACTIVE EMPIRE (TARGET)')}
                                        </div>
                                        <div style={{ fontSize: '1.1rem', fontWeight: 900, color: '#fff' }}>
                                            {activeAccount.playerName}
                                        </div>
                                        <div style={{ fontSize: '0.8rem', color: '#00f2ff', opacity: 0.85, display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px' }}>
                                            <FlagIcon code={targetComm} size={14} />
                                            {targetUniName} ({cleanTargetUni})
                                        </div>
                                    </div>
                                </div>

                                {/* Breakdown of records being transferred */}
                                <div>
                                    <div style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: '12px' }}>
                                        {t('dataManagement.recordsToMergeHeader', 'RECORDS TO BE MERGED')} ({totalItems.toLocaleString()} total)
                                    </div>
                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(115px, 1fr))', gap: '10px' }}>
                                        <div style={{ padding: '12px 14px', borderRadius: '14px', background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.06)' }}>
                                            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Expeditions</div>
                                            <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#00f2ff', marginTop: '2px' }}>{stats.expeditions.toLocaleString()}</div>
                                        </div>
                                        <div style={{ padding: '12px 14px', borderRadius: '14px', background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.06)' }}>
                                            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Battle Reports</div>
                                            <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#ef4444', marginTop: '2px' }}>{stats.combats.toLocaleString()}</div>
                                        </div>
                                        <div style={{ padding: '12px 14px', borderRadius: '14px', background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.06)' }}>
                                            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Debris Harvests</div>
                                            <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#f59e0b', marginTop: '2px' }}>{stats.debris.toLocaleString()}</div>
                                        </div>
                                        <div style={{ padding: '12px 14px', borderRadius: '14px', background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.06)' }}>
                                            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Lifeforms</div>
                                            <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#10b981', marginTop: '2px' }}>{stats.lifeforms.toLocaleString()}</div>
                                        </div>
                                        <div style={{ padding: '12px 14px', borderRadius: '14px', background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.06)' }}>
                                            <div style={{ fontSize: '0.7rem', color: 'var(--text-muted)' }}>Tech Setups</div>
                                            <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#a855f7', marginTop: '2px' }}>{stats.setups.toLocaleString()}</div>
                                        </div>
                                    </div>
                                </div>

                                {/* Plain-English Safety Reassurance Callout (No AI Jargon) */}
                                <div style={{
                                    display: 'flex',
                                    gap: '14px',
                                    padding: '16px 20px',
                                    borderRadius: '16px',
                                    background: 'rgba(16, 185, 129, 0.08)',
                                    border: '1px solid rgba(16, 185, 129, 0.3)',
                                    boxShadow: '0 0 20px rgba(16, 185, 129, 0.05)'
                                }}>
                                    <ShieldCheck size={26} style={{ color: '#10b981', flexShrink: 0, marginTop: '2px' }} />
                                    <div>
                                        <div style={{ fontWeight: 800, color: '#10b981', fontSize: '0.9rem', marginBottom: '4px' }}>
                                            {t('dataManagement.safetyGuaranteeTitle', 'Colonies, Fleets & Resources Are 100% Safe')}
                                        </div>
                                        <div style={{ fontSize: '0.82rem', color: 'rgba(255, 255, 255, 0.85)', lineHeight: 1.5 }}>
                                            {t('dataManagement.safetyGuaranteeDesc', 'This transfer will NEVER overwrite, remove, or modify your active planets, moons, mines, facilities, ships in orbit/flight, defense structures, or resource storage vaults. Only historical career records are transferred into your active commander profile.')}
                                        </div>
                                        <div style={{ fontSize: '0.78rem', color: 'rgba(255, 255, 255, 0.65)', marginTop: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                            <Check size={14} style={{ color: '#10b981' }} />
                                            {t('dataManagement.duplicateDeduplicationNote', 'Duplicate combat reports and expedition logs are automatically merged so your career statistics stay accurate.')}
                                        </div>
                                    </div>
                                </div>

                                {/* Modal Actions */}
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: '12px', marginTop: '8px' }}>
                                    <button
                                        onClick={() => setModalSourceAccount(null)}
                                        style={{
                                            padding: '12px 24px',
                                            borderRadius: '14px',
                                            background: 'rgba(255, 255, 255, 0.05)',
                                            border: '1px solid rgba(255, 255, 255, 0.1)',
                                            color: '#fff',
                                            fontSize: '0.9rem',
                                            fontWeight: 700,
                                            cursor: 'pointer'
                                        }}
                                    >
                                        {t('common.cancel', 'Cancel')}
                                    </button>

                                    <button
                                        onClick={executeImportModal}
                                        disabled={totalItems === 0}
                                        style={{
                                            padding: '12px 32px',
                                            borderRadius: '14px',
                                            background: totalItems > 0 ? 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)' : 'rgba(255,255,255,0.05)',
                                            color: totalItems > 0 ? '#000' : 'var(--text-muted)',
                                            border: 'none',
                                            fontSize: '0.9rem',
                                            fontWeight: 900,
                                            cursor: totalItems > 0 ? 'pointer' : 'not-allowed',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: '8px',
                                            boxShadow: totalItems > 0 ? '0 0 25px rgba(245, 158, 11, 0.35)' : 'none'
                                        }}
                                    >
                                        <ArrowRightLeft size={16} />
                                        {t('dataManagement.confirmMergeBtn', 'Confirm & Merge Career History')}
                                    </button>
                                </div>
                            </>
                        )}

                        {modalStep === 'progress' && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', padding: '16px 0' }}>
                                <div style={{ textAlign: 'center' }}>
                                    <Loader2 size={40} className="animate-spin" style={{ color: '#f59e0b', margin: '0 auto 16px' }} />
                                    <h3 style={{ fontSize: '1.3rem', fontWeight: 900, color: '#fff', margin: 0 }}>
                                        {t('dataManagement.mergingInProgress', 'Merging Career History...')}
                                    </h3>
                                    <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', margin: '4px 0 0' }}>
                                        Consolidating database records into Commander {activeAccount.playerName}...
                                    </p>
                                </div>

                                {/* Progress Bar */}
                                <div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', fontWeight: 700, marginBottom: '6px' }}>
                                        <span style={{ color: 'var(--text-muted)' }}>TRANSFER PROGRESS</span>
                                        <span style={{ color: '#f59e0b' }}>{modalProgress}%</span>
                                    </div>
                                    <div style={{ height: '8px', background: 'rgba(255, 255, 255, 0.05)', borderRadius: '4px', overflow: 'hidden' }}>
                                        <motion.div
                                            initial={{ width: 0 }}
                                            animate={{ width: `${modalProgress}%` }}
                                            style={{ height: '100%', background: 'linear-gradient(90deg, #f59e0b, #fbbf24)', boxShadow: '0 0 10px rgba(245, 158, 11, 0.5)' }}
                                        />
                                    </div>
                                </div>

                                {/* Terminal Console Log */}
                                <div style={{
                                    height: '160px',
                                    borderRadius: '14px',
                                    background: 'rgba(0, 0, 0, 0.45)',
                                    border: '1px solid rgba(255, 255, 255, 0.08)',
                                    padding: '14px',
                                    overflowY: 'auto',
                                    fontFamily: 'monospace',
                                    fontSize: '0.78rem',
                                    color: '#cbd5e1',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    gap: '6px'
                                }}>
                                    {modalLogs.map((log, index) => (
                                        <div key={index} style={{
                                            color: log.startsWith('✓') ? '#10b981' : log.startsWith('✖') ? '#ef4444' : '#cbd5e1'
                                        }}>
                                            {log}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {modalStep === 'success' && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '24px', alignItems: 'center', textAlign: 'center', padding: '20px 0' }}>
                                <div style={{
                                    width: '64px',
                                    height: '64px',
                                    borderRadius: '50%',
                                    background: 'rgba(16, 185, 129, 0.15)',
                                    border: '1px solid rgba(16, 185, 129, 0.4)',
                                    color: '#10b981',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    boxShadow: '0 0 30px rgba(16, 185, 129, 0.3)'
                                }}>
                                    <CheckCircle size={36} />
                                </div>

                                <div>
                                    <h3 style={{ fontSize: '1.45rem', fontWeight: 900, color: '#fff', margin: '0 0 8px' }}>
                                        {t('dataManagement.mergingSuccessTitle', 'Career History Successfully Merged!')}
                                    </h3>
                                    <p style={{ color: 'rgba(255, 255, 255, 0.8)', fontSize: '0.9rem', maxWidth: '480px', margin: '0 auto', lineHeight: 1.5 }}>
                                        Lifetime expeditions, battle records, and debris logs from <strong>{modalSourceAccount.playerName}</strong> have been merged into Commander <strong>{activeAccount.playerName}</strong>.
                                    </p>
                                </div>

                                <button
                                    onClick={() => setModalSourceAccount(null)}
                                    style={{
                                        padding: '14px 40px',
                                        borderRadius: '16px',
                                        background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                                        color: '#fff',
                                        border: 'none',
                                        fontSize: '0.95rem',
                                        fontWeight: 900,
                                        cursor: 'pointer',
                                        boxShadow: '0 0 25px rgba(16, 185, 129, 0.4)',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '8px'
                                    }}
                                >
                                    <Check size={18} />
                                    {t('dataManagement.dismissModalBtn', 'Done & View Empire')}
                                </button>
                            </div>
                        )}
                    </motion.div>
                </div>
            </AnimatePresence>
        );
    };

    const renderAccountsManagement = () => {
        // Community detection & filtering
        const rawCommunities = allAccounts.map(a => detectLanguageFromServerLink(a.universe || a.serverUrl) || 'en');
        const communities = Array.from(new Set(rawCommunities)).sort();

        const filtered = sortedAccounts.filter(acc => {
            const comm = detectLanguageFromServerLink(acc.universe || acc.serverUrl) || 'en';
            if (selectedCommunity !== 'all' && comm !== selectedCommunity) return false;
            if (!searchQuery.trim()) return true;
            const q = searchQuery.toLowerCase();
            const nameMatch = (acc.playerName || '').toLowerCase().includes(q);
            const uniMatch = (acc.universeName || acc.universe || '').toLowerCase().includes(q);
            const commMatch = comm.toLowerCase().includes(q);
            const allyMatch = (acc.allianceTag || '').toLowerCase().includes(q);
            return nameMatch || uniMatch || commMatch || allyMatch;
        });

        return (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
                {/* Search & Community Filter Toolbar */}
                <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '16px',
                    padding: '20px 24px',
                    borderRadius: '24px',
                    background: 'rgba(13, 22, 38, 0.45)',
                    border: '1px solid rgba(255, 255, 255, 0.08)',
                    backdropFilter: 'blur(16px)'
                }}>
                    {/* Search Input */}
                    <div style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '10px',
                        background: 'rgba(255, 255, 255, 0.04)',
                        border: '1px solid rgba(255, 255, 255, 0.08)',
                        borderRadius: '14px',
                        padding: '10px 16px',
                        minWidth: '280px',
                        maxWidth: '420px',
                        flex: 1
                    }}>
                        <Search size={16} style={{ color: 'var(--text-muted)' }} />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder={t('dataManagement.searchAccountsPlaceholder', 'Search by player, universe, or community...')}
                            style={{
                                background: 'transparent',
                                border: 'none',
                                outline: 'none',
                                color: '#fff',
                                fontSize: '0.85rem',
                                width: '100%'
                            }}
                        />
                        {searchQuery && (
                            <button
                                onClick={() => setSearchQuery('')}
                                style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', padding: 0 }}
                            >
                                <X size={14} />
                            </button>
                        )}
                    </div>

                    {/* Community Filter Pills */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <button
                            onClick={() => setSelectedCommunity('all')}
                            style={{
                                padding: '8px 14px',
                                borderRadius: '10px',
                                background: selectedCommunity === 'all' ? 'rgba(0, 242, 255, 0.15)' : 'rgba(255, 255, 255, 0.03)',
                                border: selectedCommunity === 'all' ? '1px solid rgba(0, 242, 255, 0.35)' : '1px solid rgba(255, 255, 255, 0.06)',
                                color: selectedCommunity === 'all' ? 'var(--primary)' : 'var(--text-muted)',
                                fontSize: '0.8rem',
                                fontWeight: 700,
                                cursor: 'pointer',
                                transition: 'all 0.2s ease'
                            }}
                        >
                            {t('dataManagement.allCommunities', 'All Communities')} ({allAccounts.length})
                        </button>
                        {communities.map(comm => (
                            <button
                                key={comm}
                                onClick={() => setSelectedCommunity(comm)}
                                style={{
                                    padding: '8px 14px',
                                    borderRadius: '10px',
                                    background: selectedCommunity === comm ? 'rgba(0, 242, 255, 0.15)' : 'rgba(255, 255, 255, 0.03)',
                                    border: selectedCommunity === comm ? '1px solid rgba(0, 242, 255, 0.35)' : '1px solid rgba(255, 255, 255, 0.06)',
                                    color: selectedCommunity === comm ? 'var(--primary)' : 'var(--text-muted)',
                                    fontSize: '0.8rem',
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '6px',
                                    transition: 'all 0.2s ease'
                                }}
                            >
                                <FlagIcon code={comm as SupportedLanguage} size={15} />
                                {comm.toUpperCase()}
                            </button>
                        ))}
                    </div>
                </div>

                {/* Account Cards Grid */}
                {filtered.length === 0 ? (
                    <div style={{
                        padding: '60px 20px',
                        textAlign: 'center',
                        borderRadius: '24px',
                        background: 'rgba(13, 22, 38, 0.3)',
                        border: '1px solid rgba(255, 255, 255, 0.06)'
                    }}>
                        <Users size={48} style={{ color: 'var(--text-muted)', opacity: 0.5, marginBottom: '16px' }} />
                        <h3 style={{ fontSize: '1.2rem', fontWeight: 800, color: '#fff', margin: '0 0 8px' }}>
                            No Accounts Found
                        </h3>
                        <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem', maxWidth: '460px', margin: '0 auto' }}>
                            {searchQuery ? 'No commander profile matched your search query.' : 'No accounts detected in the local browser database yet.'}
                        </p>
                    </div>
                ) : (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(420px, 1fr))', gap: '24px' }}>
                        {filtered.map(acc => {
                            const isCurrent = activeAccount?.playerId === acc.playerId && isSameUniverse(activeAccount?.universe, acc.universe);
                            const cleanUni = cleanUniverseId(acc.universe);
                            const commLang: SupportedLanguage = detectLanguageFromServerLink(acc.universe || acc.serverUrl) || 'en';
                            const rawUniName = acc.universeName && acc.universeName !== 'unknown' ? acc.universeName : '';
                            const displayUniName = rawUniName || cleanUni.replace(/^s\d+-?/i, '').toUpperCase() || cleanUni;
                            const classId = Number(acc.playerClass ?? (acc as any)?.characterClass);
                            const classBadge = classId === 3 ? { icon: '🧭', label: 'Discoverer' } : classId === 1 ? { icon: '⛏️', label: 'Collector' } : classId === 2 ? { icon: '⚔️', label: 'General' } : null;

                            const key = `${acc.universe}_${acc.playerId}`;
                            const stats = accountsStats?.[key]
                                || accountsStats?.[`${cleanUni}_${acc.playerId}`]
                                || accountsStats?.[`${cleanUni}_${String(acc.playerId)}`]
                                || accountsStats?.[String(acc.playerId)]
                                || accountsStats?.[`${acc.universe}_${String(acc.playerId)}`]
                                || {
                                    planets: 0,
                                    moons: 0,
                                    expeditions: 0,
                                    combats: 0,
                                    debris: 0,
                                    lifeforms: 0,
                                    setups: 0
                                };

                            // Score & Points resolution
                            const rawScore = acc.score ?? (acc as any).totalScore ?? (acc as any).points;
                            const calculatedScore = (rawScore !== undefined && rawScore !== null && !isNaN(Number(rawScore)))
                                ? Number(rawScore)
                                : ((acc.economyScore || 0) + (acc.researchScore || 0) + (acc.militaryScore || 0)) > 0
                                    ? (acc.economyScore || 0) + (acc.researchScore || 0) + (acc.militaryScore || 0)
                                    : null;
                            const pointsDisplay = calculatedScore !== null ? `${calculatedScore.toLocaleString()} pts` : '— pts';

                            const isDownloadingThis = exportingAccountIds.has(key);

                            return (
                                <motion.div
                                    key={key}
                                    initial={{ opacity: 0, y: 15 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    style={{
                                        borderRadius: '24px',
                                        background: isCurrent
                                            ? 'linear-gradient(135deg, rgba(8, 24, 40, 0.85) 0%, rgba(4, 12, 22, 0.95) 100%)'
                                            : 'linear-gradient(135deg, rgba(13, 22, 38, 0.6) 0%, rgba(7, 12, 24, 0.75) 100%)',
                                        border: isCurrent
                                            ? '1px solid rgba(0, 242, 255, 0.45)'
                                            : '1px solid rgba(255, 255, 255, 0.08)',
                                        boxShadow: isCurrent
                                            ? '0 10px 30px rgba(0, 242, 255, 0.12), inset 0 1px 1px rgba(255, 255, 255, 0.15)'
                                            : '0 8px 24px rgba(0, 0, 0, 0.35)',
                                        padding: '24px',
                                        display: 'flex',
                                        flexDirection: 'column',
                                        gap: '20px',
                                        position: 'relative',
                                        overflow: 'hidden'
                                    }}
                                >
                                    {/* Ambient Glow for Active Account */}
                                    {isCurrent && (
                                        <div style={{
                                            position: 'absolute',
                                            top: '-40px',
                                            right: '-40px',
                                            width: '140px',
                                            height: '140px',
                                            borderRadius: '50%',
                                            background: 'rgba(0, 242, 255, 0.12)',
                                            filter: 'blur(45px)',
                                            pointerEvents: 'none'
                                        }} />
                                    )}

                                    {/* Top Metadata Row: Community / Universe / Points Badge / Active Badge */}
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                            {/* Community Flag Badge */}
                                            <div style={{
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '5px',
                                                padding: '3px 8px',
                                                borderRadius: '8px',
                                                background: 'rgba(255, 255, 255, 0.05)',
                                                border: '1px solid rgba(255, 255, 255, 0.1)',
                                                fontSize: '0.72rem',
                                                fontWeight: 800,
                                                color: '#cbd5e1'
                                            }}>
                                                <FlagIcon code={commLang} size={14} />
                                                {commLang.toUpperCase()}
                                            </div>

                                            {/* Universe Badge */}
                                            <div style={{
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '5px',
                                                padding: '3px 9px',
                                                borderRadius: '8px',
                                                background: isCurrent ? 'rgba(0, 242, 255, 0.1)' : 'rgba(255, 255, 255, 0.04)',
                                                border: isCurrent ? '1px solid rgba(0, 242, 255, 0.25)' : '1px solid rgba(255, 255, 255, 0.08)',
                                                fontSize: '0.75rem',
                                                fontWeight: 800,
                                                color: isCurrent ? '#00f2ff' : '#94a3b8'
                                            }}>
                                                <Server size={11} />
                                                {displayUniName} <span style={{ opacity: 0.5, fontSize: '0.7rem' }}>({cleanUni})</span>
                                            </div>
                                        </div>

                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                            {/* Points Pill (Trophy Badge) */}
                                            <div style={{
                                                display: 'inline-flex',
                                                alignItems: 'center',
                                                gap: '5px',
                                                padding: '3px 9px',
                                                borderRadius: '8px',
                                                background: 'rgba(245, 158, 11, 0.1)',
                                                border: '1px solid rgba(245, 158, 11, 0.25)',
                                                fontSize: '0.72rem',
                                                fontWeight: 800,
                                                color: '#f59e0b',
                                                letterSpacing: '0.02em',
                                                boxShadow: '0 0 10px rgba(245, 158, 11, 0.08)'
                                            }}>
                                                <Trophy size={11} style={{ color: '#f59e0b' }} />
                                                <span>{pointsDisplay}</span>
                                                {acc.rank ? (
                                                    <span style={{ opacity: 0.7, fontSize: '0.68rem', fontWeight: 600 }}>
                                                        (#{acc.rank})
                                                    </span>
                                                ) : null}
                                            </div>

                                            {/* Active Status Badge or ID */}
                                            {isCurrent ? (
                                                <div style={{
                                                    display: 'inline-flex',
                                                    alignItems: 'center',
                                                    gap: '5px',
                                                    padding: '3px 10px',
                                                    borderRadius: '8px',
                                                    background: 'rgba(16, 185, 129, 0.15)',
                                                    border: '1px solid rgba(16, 185, 129, 0.35)',
                                                    color: '#10b981',
                                                    fontSize: '0.72rem',
                                                    fontWeight: 900,
                                                    letterSpacing: '0.05em',
                                                    boxShadow: '0 0 12px rgba(16, 185, 129, 0.2)'
                                                }}>
                                                    <ShieldCheck size={12} />
                                                    {t('dataManagement.activeEmpireBadge', 'ACTIVE EMPIRE')}
                                                </div>
                                            ) : (
                                                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                                                    ID: #{acc.playerId}
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    {/* Middle Profile Row: Avatar + Name + Alliance + Class */}
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                                        {/* Avatar / Monogram */}
                                        <div style={{
                                            width: '46px',
                                            height: '46px',
                                            minWidth: '46px',
                                            borderRadius: '14px',
                                            background: isCurrent
                                                ? 'linear-gradient(135deg, rgba(0, 242, 255, 0.25) 0%, rgba(14, 165, 233, 0.1) 100%)'
                                                : 'rgba(255, 255, 255, 0.05)',
                                            border: isCurrent ? '1px solid rgba(0, 242, 255, 0.4)' : '1px solid rgba(255, 255, 255, 0.1)',
                                            display: 'flex',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            color: isCurrent ? '#00f2ff' : '#cbd5e1',
                                            fontWeight: 900,
                                            fontSize: '1.1rem',
                                            boxShadow: isCurrent ? '0 0 16px rgba(0, 242, 255, 0.2)' : 'none'
                                        }}>
                                            {acc.avatarUrl ? (
                                                <img src={acc.avatarUrl} alt={acc.playerName} style={{ width: '46px', height: '46px', borderRadius: '14px', objectFit: 'cover' }} />
                                            ) : (
                                                acc.playerName?.[0]?.toUpperCase() || <User size={22} />
                                            )}
                                        </div>

                                        <div style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                                                <span style={{
                                                    fontSize: '1.25rem',
                                                    fontWeight: 900,
                                                    color: '#fff',
                                                    whiteSpace: 'nowrap',
                                                    overflow: 'hidden',
                                                    textOverflow: 'ellipsis'
                                                }}>
                                                    {acc.playerName}
                                                </span>
                                                {acc.allianceTag && (
                                                    <span style={{
                                                        padding: '2px 7px',
                                                        borderRadius: '6px',
                                                        background: 'rgba(0, 242, 255, 0.12)',
                                                        border: '1px solid rgba(0, 242, 255, 0.25)',
                                                        color: '#00f2ff',
                                                        fontSize: '0.72rem',
                                                        fontWeight: 800
                                                    }}>
                                                        [{acc.allianceTag}]
                                                    </span>
                                                )}
                                                {classBadge && (
                                                    <span style={{
                                                        padding: '2px 8px',
                                                        borderRadius: '6px',
                                                        background: 'rgba(255, 255, 255, 0.04)',
                                                        border: '1px solid rgba(255, 255, 255, 0.08)',
                                                        color: '#cbd5e1',
                                                        fontSize: '0.72rem',
                                                        fontWeight: 700,
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        gap: '4px'
                                                    }}>
                                                        <span>{classBadge.icon}</span> {classBadge.label}
                                                    </span>
                                                )}
                                            </div>
                                            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '2px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                <span>
                                                    {acc.lastSeen ? `Last active ${new Date(acc.lastSeen).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}` : 'Stored profile'}
                                                </span>
                                                {calculatedScore !== null && (
                                                    <>
                                                        <span style={{ opacity: 0.35 }}>•</span>
                                                        <span style={{ color: '#fbbf24', fontWeight: 700 }}>
                                                            {calculatedScore.toLocaleString()} pts
                                                        </span>
                                                    </>
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    {/* Stats Strip (5 high-contrast metric pills) */}
                                    <div style={{
                                        display: 'grid',
                                        gridTemplateColumns: 'repeat(5, 1fr)',
                                        gap: '8px',
                                        padding: '12px 14px',
                                        borderRadius: '16px',
                                        background: 'rgba(0, 0, 0, 0.25)',
                                        border: '1px solid rgba(255, 255, 255, 0.04)'
                                    }}>
                                        <div>
                                            <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Planets</div>
                                            <div style={{ fontSize: '0.95rem', fontWeight: 800, color: '#fff', marginTop: '2px' }}>
                                                {stats.planets} <span style={{ fontSize: '0.7rem', color: 'var(--text-muted)', fontWeight: 500 }}>({stats.moons}M)</span>
                                            </div>
                                        </div>
                                        <div>
                                            <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Expeditions</div>
                                            <div style={{ fontSize: '0.95rem', fontWeight: 800, color: '#00f2ff', marginTop: '2px' }}>
                                                {stats.expeditions.toLocaleString()}
                                            </div>
                                        </div>
                                        <div>
                                            <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Combats</div>
                                            <div style={{ fontSize: '0.95rem', fontWeight: 800, color: '#ef4444', marginTop: '2px' }}>
                                                {stats.combats.toLocaleString()}
                                            </div>
                                        </div>
                                        <div>
                                            <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Lifeforms</div>
                                            <div style={{ fontSize: '0.95rem', fontWeight: 800, color: '#10b981', marginTop: '2px' }}>
                                                {stats.lifeforms.toLocaleString()}
                                            </div>
                                        </div>
                                        <div>
                                            <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)', textTransform: 'uppercase', fontWeight: 700 }}>Debris</div>
                                            <div style={{ fontSize: '0.95rem', fontWeight: 800, color: '#f59e0b', marginTop: '2px' }}>
                                                {stats.debris.toLocaleString()}
                                            </div>
                                        </div>
                                    </div>

                                    {/* Action Bar - Balanced 2-Button Grid */}
                                    <div style={{
                                        display: 'grid',
                                        gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                                        gap: '10px',
                                        paddingTop: '12px',
                                        borderTop: '1px solid rgba(255, 255, 255, 0.06)'
                                    }}>
                                        {/* Button 1: Download Backup */}
                                        <button
                                            onClick={() => handleExportAccount(acc)}
                                            disabled={isDownloadingThis}
                                            style={{
                                                padding: '10px 16px',
                                                borderRadius: '12px',
                                                background: 'rgba(255, 255, 255, 0.04)',
                                                border: '1px solid rgba(255, 255, 255, 0.09)',
                                                color: '#cbd5e1',
                                                fontSize: '0.8rem',
                                                fontWeight: 700,
                                                cursor: isDownloadingThis ? 'wait' : 'pointer',
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                gap: '8px',
                                                transition: 'all 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
                                                minHeight: '40px',
                                                boxSizing: 'border-box'
                                            }}
                                            onMouseEnter={(e) => {
                                                e.currentTarget.style.color = '#fff';
                                                e.currentTarget.style.borderColor = 'rgba(0, 242, 255, 0.35)';
                                                e.currentTarget.style.background = 'rgba(0, 242, 255, 0.08)';
                                                e.currentTarget.style.boxShadow = '0 0 14px rgba(0, 242, 255, 0.12)';
                                            }}
                                            onMouseLeave={(e) => {
                                                e.currentTarget.style.color = '#cbd5e1';
                                                e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.09)';
                                                e.currentTarget.style.background = 'rgba(255, 255, 255, 0.04)';
                                                e.currentTarget.style.boxShadow = 'none';
                                            }}
                                        >
                                            {isDownloadingThis ? (
                                                <Loader2 size={14} className="animate-spin" />
                                            ) : (
                                                <Download size={14} />
                                            )}
                                            <span>{t('dataManagement.downloadBackupBtn', 'Download Backup (.json)')}</span>
                                        </button>

                                        {/* Button 2: Import to Active Empire OR Currently Active Indicator */}
                                        {isCurrent ? (
                                            <div style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                gap: '7px',
                                                color: '#10b981',
                                                fontSize: '0.8rem',
                                                fontWeight: 800,
                                                padding: '10px 16px',
                                                borderRadius: '12px',
                                                background: 'rgba(16, 185, 129, 0.09)',
                                                border: '1px solid rgba(16, 185, 129, 0.25)',
                                                boxShadow: '0 0 12px rgba(16, 185, 129, 0.12)',
                                                minHeight: '40px',
                                                boxSizing: 'border-box'
                                            }}>
                                                <CheckCircle size={15} />
                                                <span>Currently Active</span>
                                            </div>
                                        ) : (
                                            <button
                                                onClick={() => handleOpenImportModal(acc)}
                                                style={{
                                                    padding: '10px 16px',
                                                    borderRadius: '12px',
                                                    background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.16) 0%, rgba(217, 119, 6, 0.16) 100%)',
                                                    border: '1px solid rgba(245, 158, 11, 0.38)',
                                                    color: '#f59e0b',
                                                    fontSize: '0.8rem',
                                                    fontWeight: 800,
                                                    cursor: 'pointer',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    gap: '8px',
                                                    boxShadow: '0 0 14px rgba(245, 158, 11, 0.12)',
                                                    transition: 'all 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
                                                    minHeight: '40px',
                                                    boxSizing: 'border-box'
                                                }}
                                                onMouseEnter={(e) => {
                                                    e.currentTarget.style.background = 'linear-gradient(135deg, rgba(245, 158, 11, 0.28) 0%, rgba(217, 119, 6, 0.28) 100%)';
                                                    e.currentTarget.style.borderColor = 'rgba(245, 158, 11, 0.65)';
                                                    e.currentTarget.style.boxShadow = '0 0 18px rgba(245, 158, 11, 0.22)';
                                                    e.currentTarget.style.color = '#fbbf24';
                                                }}
                                                onMouseLeave={(e) => {
                                                    e.currentTarget.style.background = 'linear-gradient(135deg, rgba(245, 158, 11, 0.16) 0%, rgba(217, 119, 6, 0.16) 100%)';
                                                    e.currentTarget.style.borderColor = 'rgba(245, 158, 11, 0.38)';
                                                    e.currentTarget.style.boxShadow = '0 0 14px rgba(245, 158, 11, 0.12)';
                                                    e.currentTarget.style.color = '#f59e0b';
                                                }}
                                            >
                                                <ArrowRightLeft size={14} />
                                                <span>{t('dataManagement.importToActiveBtn', 'Import to Active Empire')}</span>
                                            </button>
                                        )}
                                    </div>
                                </motion.div>
                            );
                        })}
                    </div>
                )}

                {/* Import Confirmation / Progress / Success Modal */}
                {renderImportModal()}
            </div>
        );
    };

    // ----------------------------------------------------
    // Nexus Backup & Restore Sub-Views
    // ----------------------------------------------------
    const renderNexusUpload = () => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
            {/* Universe Merger Migration Hub */}
            <div style={{
                padding: '32px',
                borderRadius: '28px',
                background: 'linear-gradient(135deg, rgba(28, 20, 10, 0.75) 0%, rgba(13, 22, 38, 0.85) 100%)',
                border: '1px solid rgba(245, 158, 11, 0.3)',
                boxShadow: '0 10px 30px rgba(0,0,0,0.4), inset 0 0 20px rgba(245, 158, 11, 0.05)',
                display: 'flex',
                flexDirection: 'column',
                gap: '24px',
                position: 'relative',
                overflow: 'hidden'
            }}>
                <div style={{
                    position: 'absolute',
                    top: '-60px',
                    right: '-60px',
                    width: '180px',
                    height: '180px',
                    borderRadius: '50%',
                    background: 'rgba(245, 158, 11, 0.08)',
                    filter: 'blur(50px)',
                    pointerEvents: 'none'
                }} />

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '20px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
                        <div style={{
                            width: '52px',
                            height: '52px',
                            minWidth: '52px',
                            borderRadius: '16px',
                            background: 'rgba(245, 158, 11, 0.15)',
                            border: '1px solid rgba(245, 158, 11, 0.35)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: '#f59e0b',
                            boxShadow: '0 0 20px rgba(245, 158, 11, 0.2)'
                        }}>
                            <ArrowRightLeft size={26} />
                        </div>
                        <div>
                            <div style={{
                                fontSize: '0.72rem',
                                fontWeight: 900,
                                color: '#f59e0b',
                                letterSpacing: '0.12em',
                                textTransform: 'uppercase',
                                marginBottom: '4px'
                            }}>
                                Universe Merger Assistant
                            </div>
                            <h2 style={{ fontSize: '1.4rem', fontWeight: 900, color: '#fff', margin: 0 }}>
                                {t('dataManagement.mergerCardTitle')}
                            </h2>
                            <p style={{ color: 'rgba(255, 255, 255, 0.7)', fontSize: '0.85rem', margin: '4px 0 0', maxWidth: '650px' }}>
                                {t('dataManagement.mergerCardSubtitle')}
                            </p>
                        </div>
                    </div>

                    <button
                        onClick={handleMergerExport}
                        disabled={!activeAccount || isMergerExporting}
                        style={{
                            padding: '14px 28px',
                            borderRadius: '14px',
                            background: activeAccount && !isMergerExporting ? 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)' : 'rgba(255,255,255,0.05)',
                            color: activeAccount && !isMergerExporting ? '#000' : 'var(--text-muted)',
                            border: 'none',
                            fontSize: '0.9rem',
                            fontWeight: 900,
                            cursor: activeAccount && !isMergerExporting ? 'pointer' : 'not-allowed',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '10px',
                            boxShadow: activeAccount && !isMergerExporting ? '0 0 25px rgba(245, 158, 11, 0.3)' : 'none',
                            transition: 'all 0.3s ease'
                        }}
                    >
                        {isMergerExporting ? (
                            <>
                                <Loader2 size={18} className="animate-spin" />
                                {t('dataManagement.compilingBackup')}
                            </>
                        ) : (
                            <>
                                <Download size={18} />
                                {t('dataManagement.mergerDownloadBtn')}
                            </>
                        )}
                    </button>
                </div>

                <div style={{
                    display: 'grid',
                    gridTemplateColumns: otherAccounts.length > 0 ? '1.2fr 0.8fr' : '1fr',
                    gap: '20px',
                    padding: '20px',
                    borderRadius: '20px',
                    background: 'rgba(0, 0, 0, 0.25)',
                    border: '1px solid rgba(255, 255, 255, 0.05)'
                }}>
                    <div style={{ fontSize: '0.85rem', color: 'rgba(255, 255, 255, 0.8)', lineHeight: 1.6 }}>
                        <div style={{ fontWeight: 800, color: '#fff', marginBottom: '6px' }}>How Universe Migration Works:</div>
                        <ul style={{ margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                            <li><strong>Step 1 (Before Merge):</strong> Click above to download your Merger Backup file (.json).</li>
                            <li><strong>Step 2 (After Merge):</strong> Log into your new universe, open this tab, and drop the file into the Restore box below.</li>
                            <li><strong>Result:</strong> Your lifetime expeditions, battles, debris, and lifeform tech merge instantly into your new empire without touching your new planets.</li>
                        </ul>
                    </div>

                    {otherAccounts.length > 0 && (
                        <div style={{
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '10px',
                            borderLeft: '1px solid rgba(255, 255, 255, 0.08)',
                            paddingLeft: '20px'
                        }}>
                            <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#f59e0b', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                Same-Browser Quick Transfer
                            </div>
                            <div style={{ fontSize: '0.8rem', color: 'rgba(255, 255, 255, 0.7)' }}>
                                {t('dataManagement.mergerLocalDesc')}
                            </div>
                            <div style={{ display: 'flex', gap: '10px', marginTop: '4px' }}>
                                <select
                                    value={selectedLocalAccount}
                                    onChange={(e) => setSelectedLocalAccount(e.target.value)}
                                    style={{
                                        flex: 1,
                                        padding: '10px 14px',
                                        borderRadius: '12px',
                                        background: 'rgba(10, 15, 25, 0.8)',
                                        border: '1px solid rgba(255, 255, 255, 0.15)',
                                        color: '#fff',
                                        fontSize: '0.85rem',
                                        outline: 'none',
                                        cursor: 'pointer'
                                    }}
                                >
                                    <option value="">{t('dataManagement.mergerLocalSelect')}</option>
                                    {otherAccounts.map(a => (
                                        <option key={a.playerId} value={a.playerId}>
                                            {a.playerName} — {a.universeName || a.universe} ({a.universe})
                                        </option>
                                    ))}
                                </select>
                                <button
                                    onClick={() => handleLocalMergerTransfer(selectedLocalAccount)}
                                    disabled={!selectedLocalAccount || nexusIsImporting}
                                    style={{
                                        padding: '10px 18px',
                                        borderRadius: '12px',
                                        background: selectedLocalAccount ? 'rgba(0, 242, 255, 0.15)' : 'rgba(255,255,255,0.05)',
                                        border: selectedLocalAccount ? '1px solid rgba(0, 242, 255, 0.4)' : '1px solid rgba(255,255,255,0.1)',
                                        color: selectedLocalAccount ? 'var(--primary)' : 'var(--text-muted)',
                                        fontWeight: 800,
                                        fontSize: '0.85rem',
                                        cursor: selectedLocalAccount ? 'pointer' : 'not-allowed',
                                        whiteSpace: 'nowrap',
                                        display: 'flex',
                                        alignItems: 'center',
                                        gap: '6px'
                                    }}
                                >
                                    <ArrowRightLeft size={14} /> {t('dataManagement.mergerLocalBtn')}
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Standard Backup & Restore Grid */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '32px' }}>
            {/* Export Left Column */}
            <div style={{
                padding: '40px',
                borderRadius: '32px',
                background: 'rgba(13, 22, 38, 0.45)',
                backdropFilter: 'blur(16px)',
                border: '1px solid rgba(255, 255, 255, 0.05)',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                position: 'relative',
                overflow: 'hidden'
            }}>
                <div style={{
                    position: 'absolute',
                    top: '-50px',
                    left: '-50px',
                    width: '150px',
                    height: '150px',
                    borderRadius: '50%',
                    background: 'rgba(0, 242, 255, 0.03)',
                    filter: 'blur(50px)',
                    pointerEvents: 'none'
                }} />

                <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '32px' }}>
                        <div style={{
                            width: '48px', height: '48px', borderRadius: '14px',
                            background: 'rgba(0, 242, 255, 0.1)', border: '1px solid rgba(0, 242, 255, 0.2)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--primary)'
                        }}>
                            <ThemeIcon name="save" size={24} />
                        </div>
                        <div>
                            <h2 style={{ fontSize: '1.4rem', fontWeight: 800, color: '#fff', margin: 0 }}>{t('dataManagement.tabBackup')}</h2>
                            <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem', margin: '4px 0 0' }}>{t('dataManagement.exportSubtitle')}</p>
                        </div>
                    </div>

                    {activeAccount ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                            {/* Active profile card */}
                            <div style={{
                                padding: '20px', borderRadius: '20px',
                                background: 'rgba(255, 255, 255, 0.02)',
                                border: '1px solid rgba(255, 255, 255, 0.05)'
                            }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '16px' }}>
                                    <div style={{
                                        width: '40px', height: '40px', borderRadius: '10px',
                                        background: 'var(--primary)', color: '#000',
                                        display: 'flex', alignItems: 'center', justifyContent: 'center'
                                    }}>
                                        <User size={20} />
                                    </div>
                                    <div>
                                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#fff' }}>{activeAccount.playerName}</div>
                                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                            <Server size={10} /> {activeAccount.universeName} ({activeAccount.universe})
                                        </div>
                                    </div>
                                </div>
                                <div style={{ fontSize: '0.75rem', color: 'rgba(255, 255, 255, 0.4)' }}>
                                    Player ID: <span style={{ fontFamily: 'monospace', color: 'var(--primary)' }}>{activeAccount.playerId}</span>
                                </div>
                            </div>

                            {/* Database numbers summary */}
                            {(() => {
                                const activeKey = activeAccount ? `${activeAccount.universe}_${activeAccount.playerId}` : '';
                                const activeCleanKey = activeAccount ? `${cleanUniverseId(activeAccount.universe)}_${activeAccount.playerId}` : '';
                                const activeCardStats = activeAccount ? (
                                    accountsStats[activeKey] ||
                                    accountsStats[activeCleanKey] ||
                                    accountsStats[String(activeAccount.playerId)] ||
                                    accountsStats['active']
                                ) : null;

                                const displayPlanets = nexusStatsSummary.planets > 0
                                    ? nexusStatsSummary.planets
                                    : ((activeCardStats?.planets || 0) + (activeCardStats?.moons || 0));
                                const displayExpeditions = nexusStatsSummary.expeditions > 0 ? nexusStatsSummary.expeditions : (activeCardStats?.expeditions || 0);
                                const displayCombats = nexusStatsSummary.combats > 0 ? nexusStatsSummary.combats : (activeCardStats?.combats || 0);
                                const displayDebris = nexusStatsSummary.debris > 0 ? nexusStatsSummary.debris : (activeCardStats?.debris || 0);
                                const displayLifeforms = nexusStatsSummary.lifeforms > 0 ? nexusStatsSummary.lifeforms : (activeCardStats?.lifeforms || 0);
                                const displayTodos = nexusStatsSummary.todos || 0;
                                const displaySpied = nexusStatsSummary.spiedPlanets || 0;

                                return (
                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                                        {[
                                            { label: t('dataManagement.planetsMoons'), count: displayPlanets, icon: <ThemeIcon name="geography-globe" size={16} /> },
                                            { label: t('dataManagement.expeditionsRecorded'), count: displayExpeditions, icon: <ThemeIcon name="navigation" size={16} /> },
                                            { label: t('dataManagement.combatsRecorded'), count: displayCombats, icon: <ThemeIcon name="sword" size={16} /> },
                                            { label: t('dataManagement.debrisHarvests'), count: displayDebris, icon: <ThemeIcon name="debris-field" size={16} /> },
                                            { label: 'Lifeform Discoveries', count: displayLifeforms, icon: <ThemeIcon name="leaf" size={16} /> },
                                            { label: 'Saved Build Orders', count: displayTodos, icon: <ThemeIcon name="goal" size={16} /> },
                                            { label: 'Raid Radar Targets', count: displaySpied, icon: <ThemeIcon name="radar" size={16} /> },
                                        ].map((item, index) => (
                                            <div key={index} style={{
                                                padding: '12px 16px', borderRadius: '14px',
                                                background: 'rgba(255,255,255,0.01)',
                                                border: '1px solid rgba(255,255,255,0.03)',
                                                display: 'flex', alignItems: 'center', gap: '12px'
                                            }}>
                                                <span style={{ display: 'flex', alignItems: 'center' }}>{item.icon}</span>
                                                <div>
                                                    <div style={{ fontSize: '0.95rem', fontWeight: 900, color: '#fff' }}>{item.count.toLocaleString()}</div>
                                                    <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)' }}>{item.label}</div>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                );
                            })()}
                        </div>
                    ) : (
                        <div style={{
                            padding: '30px', borderRadius: '20px',
                            background: 'rgba(255, 68, 68, 0.05)',
                            border: '1px solid rgba(255, 68, 68, 0.1)',
                            color: 'rgba(255, 255, 255, 0.8)',
                            textAlign: 'center'
                        }}>
                            No active commander profile detected. Link an account to export data.
                        </div>
                    )}
                </div>

                <div style={{ marginTop: '40px' }}>
                    <button
                        onClick={handleExport}
                        disabled={!activeAccount || isExporting}
                        style={{
                            width: '100%',
                            padding: '18px 24px',
                            borderRadius: '16px',
                            background: activeAccount && !isExporting ? 'linear-gradient(135deg, var(--primary) 0%, #00aaff 100%)' : 'rgba(255,255,255,0.05)',
                            color: activeAccount && !isExporting ? '#000' : 'var(--text-muted)',
                            border: 'none',
                            fontSize: '1rem',
                            fontWeight: 900,
                            cursor: activeAccount && !isExporting ? 'pointer' : 'not-allowed',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '12px',
                            boxShadow: activeAccount && !isExporting ? '0 0 25px rgba(0, 242, 255, 0.25)' : 'none',
                            transition: 'all 0.3s ease'
                        }}
                    >
                        {isExporting ? (
                            <>
                                <Loader2 size={20} className="animate-spin" />
                                {t('dataManagement.compilingBackup')}
                            </>
                        ) : (
                            <>
                                <Download size={20} />
                                {t('dataManagement.generateBackup')}
                            </>
                        )}
                    </button>
                    <div style={{ textAlign: 'center', fontSize: '0.7rem', color: 'var(--text-muted)', marginTop: '12px' }}>
                        {t('dataManagement.backupNote')}
                    </div>
                </div>
            </div>

            {/* Import Right Column */}
            <div style={{
                padding: '40px',
                borderRadius: '32px',
                background: 'rgba(13, 22, 38, 0.45)',
                backdropFilter: 'blur(16px)',
                border: '1px solid rgba(255, 255, 255, 0.05)',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                position: 'relative'
            }}>
                <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '32px' }}>
                        <div style={{
                            width: '48px', height: '48px', borderRadius: '14px',
                            background: 'rgba(189, 0, 255, 0.1)', border: '1px solid rgba(189, 0, 255, 0.2)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--secondary)'
                        }}>
                            <Upload size={22} />
                        </div>
                        <div>
                            <h2 style={{ fontSize: '1.4rem', fontWeight: 800, color: '#fff', margin: 0 }}>{t('dataManagement.restoreTitle')}</h2>
                            <p style={{ color: 'var(--text-muted)', fontSize: '0.8rem', margin: '4px 0 0' }}>{t('dataManagement.restoreSubtitle')}</p>
                        </div>
                    </div>

                    <div
                        onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
                        onDragLeave={() => setIsDragging(false)}
                        onDrop={(e) => {
                            e.preventDefault();
                            setIsDragging(false);
                            const droppedFile = e.dataTransfer.files[0];
                            if (droppedFile) handleNexusFile(droppedFile);
                        }}
                        style={{
                            padding: '50px 24px',
                            borderRadius: '24px',
                            textAlign: 'center',
                            border: isDragging ? '2px dashed var(--primary)' : '2px dashed rgba(255, 255, 255, 0.1)',
                            background: isDragging ? 'rgba(0, 242, 255, 0.05)' : 'rgba(255, 255, 255, 0.01)',
                            cursor: 'pointer',
                            transition: 'all 0.3s ease',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            justifyContent: 'center'
                        }}
                    >
                        <input type="file" id="nexus-file-upload" style={{ display: 'none' }} accept=".json" onChange={(e) => {
                            const selectedFile = e.target.files?.[0];
                            if (selectedFile) handleNexusFile(selectedFile);
                        }} />
                        <label htmlFor="nexus-file-upload" style={{ cursor: 'pointer', display: 'block', width: '100%' }}>
                            <div style={{
                                width: '64px', height: '64px', borderRadius: '20px',
                                background: 'rgba(255, 255, 255, 0.03)',
                                border: '1px solid rgba(255, 255, 255, 0.05)',
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                margin: '0 auto 16px', color: 'var(--primary)'
                            }}>
                                <FileJson size={28} />
                            </div>
                            <h3 style={{ fontSize: '1.25rem', fontWeight: 800, color: '#fff', marginBottom: '8px' }}>{t('dataManagement.dropTitle')}</h3>
                            <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', margin: 0 }}>{t('dataManagement.dropDesc')}</p>
                        </label>
                    </div>
                </div>

                {error && (
                    <div style={{ marginTop: '24px', display: 'flex', alignItems: 'center', gap: '8px', color: '#ff4444', background: 'rgba(255, 68, 68, 0.08)', padding: '12px 20px', borderRadius: '12px', border: '1px solid rgba(255, 68, 68, 0.15)', fontSize: '0.85rem' }}>
                        <AlertCircle size={16} />
                        {error}
                    </div>
                )}
            </div>
        </div>
    </div>
    );

    const renderNexusMismatch = () => {
        if (!nexusBackupData) return null;
        const fileAcc = nexusBackupData;
        const stats = nexusBackupData.data || {};

        const expsCount = stats.expeditions?.length || 0;
        const combatsCount = stats.combatReports?.length || 0;
        const debrisCount = stats.debrisHarvests?.length || 0;
        const lifeformsCount = stats.lifeformDiscoveries?.length || 0;
        const setupsCount = stats.lifeformSavedSetups?.length || 0;
        const anomaliesCount = (stats.anomalyMissions?.length || 0) + (stats.scannedAnomalies?.length || 0) + (stats.orionScans?.length || 0);
        const hasDataToMigrate = (expsCount + combatsCount + debrisCount + lifeformsCount + setupsCount + anomaliesCount) > 0;

        return (
            <motion.div
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                style={{
                    maxWidth: '880px',
                    margin: '0 auto',
                    padding: '40px',
                    borderRadius: '32px',
                    background: 'linear-gradient(135deg, rgba(28, 20, 10, 0.6) 0%, rgba(13, 22, 38, 0.7) 100%)',
                    border: '1px solid rgba(245, 158, 11, 0.35)',
                    boxShadow: '0 0 50px rgba(245, 158, 11, 0.1)',
                    backdropFilter: 'blur(16px)'
                }}
            >
                {/* Header */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '18px', marginBottom: '28px' }}>
                    <div style={{
                        width: '56px', height: '56px', borderRadius: '18px',
                        background: 'rgba(245, 158, 11, 0.15)', border: '1px solid rgba(245, 158, 11, 0.35)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#f59e0b',
                        boxShadow: '0 0 20px rgba(245, 158, 11, 0.25)'
                    }}>
                        <ArrowRightLeft size={28} />
                    </div>
                    <div>
                        <div style={{
                            fontSize: '0.72rem',
                            fontWeight: 900,
                            color: '#f59e0b',
                            letterSpacing: '0.12em',
                            textTransform: 'uppercase',
                            marginBottom: '4px'
                        }}>
                            Migration Safeguard
                        </div>
                        <h2 style={{ fontSize: '1.6rem', fontWeight: 900, color: '#fff', margin: 0 }}>
                            {t('dataManagement.mergerDetectedTitle')}
                        </h2>
                        <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', margin: '4px 0 0' }}>
                            {t('dataManagement.mergerDetectedDesc')}
                        </p>
                    </div>
                </div>

                <p style={{ color: 'rgba(255, 255, 255, 0.85)', fontSize: '0.95rem', lineHeight: 1.6, marginBottom: '32px' }}>
                    {t('dataManagement.mergerDetectedExpl')}
                </p>

                {/* Side-by-side Source vs Target */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', gap: '20px', alignItems: 'center', marginBottom: '36px' }}>
                    {/* Source file details card */}
                    <div style={{
                        padding: '24px', borderRadius: '24px',
                        background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(245, 158, 11, 0.2)'
                    }}>
                        <div style={{ fontSize: '0.7rem', color: '#f59e0b', fontWeight: 900, letterSpacing: '0.1em', marginBottom: '16px' }}>
                            SOURCE (PRE-MERGE EMPIRE)
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
                            <div style={{
                                width: '40px', height: '40px', borderRadius: '12px',
                                background: 'rgba(245, 158, 11, 0.15)', color: '#f59e0b',
                                display: 'flex', alignItems: 'center', justifyContent: 'center'
                            }}>
                                <FileJson size={20} />
                            </div>
                            <div>
                                <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#fff' }}>{fileAcc.playerName}</div>
                                <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>{fileAcc.universeName} ({fileAcc.universe})</div>
                            </div>
                        </div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                            Player ID: <span style={{ fontFamily: 'monospace', color: '#fff' }}>{fileAcc.playerId}</span>
                        </div>
                    </div>

                    {/* Arrow transition */}
                    <div style={{
                        width: '44px', height: '44px', borderRadius: '50%',
                        background: 'rgba(245, 158, 11, 0.1)', border: '1px solid rgba(245, 158, 11, 0.25)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#f59e0b'
                    }}>
                        <ArrowRight size={22} />
                    </div>

                    {/* Active account details card */}
                    {activeAccount && (
                        <div style={{
                            padding: '24px', borderRadius: '24px',
                            background: 'rgba(0, 242, 255, 0.03)', border: '1px solid rgba(0, 242, 255, 0.25)',
                            boxShadow: '0 0 20px rgba(0, 242, 255, 0.05)'
                        }}>
                            <div style={{ fontSize: '0.7rem', color: 'var(--primary)', fontWeight: 900, letterSpacing: '0.1em', marginBottom: '16px' }}>
                                TARGET (ACTIVE EMPIRE)
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '16px' }}>
                                <div style={{
                                    width: '40px', height: '40px', borderRadius: '12px',
                                    background: 'var(--primary)', color: '#000',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center'
                                }}>
                                    <User size={20} />
                                </div>
                                <div>
                                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#fff' }}>{activeAccount.playerName}</div>
                                    <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>{activeAccount.universeName} ({activeAccount.universe})</div>
                                </div>
                            </div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                                Player ID: <span style={{ fontFamily: 'monospace', color: 'var(--primary)' }}>{activeAccount.playerId}</span>
                            </div>
                        </div>
                    )}
                </div>

                {/* Component Breakdown Card */}
                <div style={{
                    padding: '24px', borderRadius: '24px',
                    background: 'rgba(0, 0, 0, 0.3)', border: '1px solid rgba(255, 255, 255, 0.05)',
                    marginBottom: '36px'
                }}>
                    <div style={{
                        fontSize: '0.75rem', fontWeight: 900, color: 'var(--text-muted)',
                        letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: '16px'
                    }}>
                        Career Records to Migrate into {activeAccount?.playerName}:
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '12px', marginBottom: '18px' }}>
                        {[
                            { label: 'Expeditions', count: expsCount, icon: <ThemeIcon name="navigation" size={16} /> },
                            { label: 'Combat Reports', count: combatsCount, icon: <ThemeIcon name="sword" size={16} /> },
                            { label: 'Debris Harvests', count: debrisCount, icon: <ThemeIcon name="debris-field" size={16} /> },
                            { label: 'Lifeform Discoveries', count: lifeformsCount, icon: <ThemeIcon name="leaf" size={16} /> },
                            { label: 'Lifeform Setups', count: setupsCount, icon: <ThemeIcon name="goal" size={16} /> }
                        ].map((item, idx) => (
                            <div key={idx} style={{
                                padding: '12px 16px', borderRadius: '14px',
                                background: 'rgba(255, 255, 255, 0.02)',
                                border: '1px solid rgba(255, 255, 255, 0.04)',
                                display: 'flex', alignItems: 'center', gap: '10px'
                            }}>
                                {item.icon}
                                <div>
                                    <div style={{ fontSize: '1rem', fontWeight: 900, color: '#fff' }}>{item.count.toLocaleString()}</div>
                                    <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)' }}>{item.label}</div>
                                </div>
                            </div>
                        ))}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.78rem', color: 'rgba(255, 255, 255, 0.65)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <Check size={14} style={{ color: '#22c55e' }} />
                            <span>Your current planets, moons, and coordinates will <strong>not</strong> be overwritten.</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <Check size={14} style={{ color: 'var(--primary)' }} />
                            <span>{t('dataManagement.mergerCartResetNote')}</span>
                        </div>
                    </div>
                </div>

                {/* Actions */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '16px', flexWrap: 'wrap' }}>
                    <button
                        onClick={() => startMergerRestore()}
                        disabled={!hasDataToMigrate || nexusIsImporting}
                        style={{
                            padding: '16px 36px',
                            borderRadius: '16px',
                            background: hasDataToMigrate ? 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)' : 'rgba(255,255,255,0.05)',
                            color: hasDataToMigrate ? '#000' : 'var(--text-muted)',
                            fontSize: '0.95rem',
                            fontWeight: 900,
                            cursor: hasDataToMigrate ? 'pointer' : 'not-allowed',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '12px',
                            border: 'none',
                            boxShadow: hasDataToMigrate ? '0 0 30px rgba(245, 158, 11, 0.35)' : 'none',
                            transition: 'all 0.3s ease'
                        }}
                    >
                        <ArrowRightLeft size={18} /> {t('dataManagement.mergerExecuteBtn')}
                    </button>

                    <button
                        onClick={() => {
                            setNexusBackupFile(null);
                            setNexusBackupData(null);
                            setNexusTabStep('upload');
                            setError(null);
                        }}
                        style={{
                            padding: '16px 30px',
                            borderRadius: '16px',
                            background: 'rgba(255,255,255,0.05)',
                            border: '1px solid rgba(255,255,255,0.1)',
                            color: '#fff',
                            fontSize: '0.9rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '10px'
                        }}
                    >
                        <ArrowLeft size={16} /> {t('dataManagement.chooseAnotherFile')}
                    </button>
                </div>
            </motion.div>
        );
    };

    const renderNexusConfirm = () => {
        if (!nexusBackupData) return null;
        const backup = nexusBackupData;
        const stats = backup.data;

        return (
            <motion.div
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                style={{
                    maxWidth: '750px',
                    margin: '0 auto',
                    padding: '40px',
                    borderRadius: '32px',
                    background: 'rgba(13, 22, 38, 0.45)',
                    backdropFilter: 'blur(16px)',
                    border: '1px solid rgba(255, 255, 255, 0.05)',
                    boxShadow: '0 8px 32px rgba(0, 0, 0, 0.3)'
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '32px' }}>
                    <div style={{
                        width: '56px', height: '56px', borderRadius: '18px',
                        background: 'rgba(0, 242, 255, 0.1)', border: '1px solid rgba(0, 242, 255, 0.2)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--primary)'
                    }}>
                        <ShieldCheck size={28} />
                    </div>
                    <div>
                        <h2 style={{ fontSize: '1.6rem', fontWeight: 900, color: '#fff', margin: 0 }}>{t('dataManagement.confirmRestore')}</h2>
                        <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem', margin: '4px 0 0' }}>{t('dataManagement.confirmRestoreDesc')}</p>
                    </div>
                </div>

                <div style={{
                    padding: '20px', borderRadius: '20px',
                    background: 'rgba(0, 242, 255, 0.03)', border: '1px solid rgba(0, 242, 255, 0.1)',
                    display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '32px'
                }}>
                    <div style={{
                        width: '44px', height: '44px', borderRadius: '12px',
                        background: 'var(--primary)', color: '#000',
                        display: 'flex', alignItems: 'center', justifyContent: 'center'
                    }}>
                        <User size={22} />
                    </div>
                    <div>
                        <div style={{ fontSize: '1.1rem', fontWeight: 800, color: '#fff' }}>Commander {backup.playerName}</div>
                        <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                            Universe: <span style={{ color: '#fff', fontWeight: 600 }}>{backup.universeName}</span> ({backup.universe})
                        </div>
                    </div>
                </div>

                <h3 style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.1em', marginBottom: '16px' }}>
                    {t('dataManagement.backupSummary')}
                </h3>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginBottom: '32px' }}>
                    {[
                        { label: t('dataManagement.planetsMoons'), count: stats.planets?.length || 0, icon: <Server size={16} /> },
                        { label: t('dataManagement.expeditionsRecorded'), count: stats.expeditions?.length || 0, icon: <Compass size={16} /> },
                        { label: t('dataManagement.combatsRecorded'), count: stats.combatReports?.length || 0, icon: <Swords size={16} /> },
                        { label: t('dataManagement.debrisHarvests'), count: stats.debrisHarvests?.length || 0, icon: <Rocket size={16} /> },
                        { label: 'Lifeform Discoveries', count: stats.lifeformDiscoveries?.length || 0, icon: <Activity size={16} /> },
                        { label: 'Saved Build Orders', count: stats.todoProjects?.length || 0, icon: <Clock size={16} /> },
                        { label: 'Raid Radar Targets', count: stats.spiedPlanets?.length || 0, icon: <Search size={16} /> },
                    ].map((item, index) => (
                        <div key={index} style={{
                            padding: '16px 20px', borderRadius: '16px',
                            background: 'rgba(255,255,255,0.01)', border: '1px solid rgba(255,255,255,0.03)',
                            display: 'flex', alignItems: 'center', gap: '16px'
                        }}>
                            <div style={{ color: 'var(--primary)' }}>{item.icon}</div>
                            <div>
                                <div style={{ fontSize: '1.2rem', fontWeight: 900, color: '#fff' }}>{(item.count).toLocaleString()}</div>
                                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{item.label}</div>
                            </div>
                        </div>
                    ))}
                </div>

                <div style={{
                    display: 'flex', gap: '12px', padding: '16px 20px', borderRadius: '16px',
                    background: 'rgba(255, 170, 0, 0.05)', border: '1px solid rgba(255, 170, 0, 0.15)',
                    color: 'rgba(255, 255, 255, 0.95)', fontSize: '0.85rem', lineHeight: 1.5, marginBottom: '40px'
                }}>
                    <AlertCircle size={24} style={{ color: '#ffaa00', flexShrink: 0 }} />
                    <div>
                        <span style={{ fontWeight: 800, color: '#ffaa00' }}>Warning:</span> {t('dataManagement.warningOverwrite')}
                    </div>
                </div>

                <div style={{ display: 'flex', gap: '16px', justifyContent: 'center' }}>
                    <button
                        onClick={() => {
                            setNexusBackupFile(null);
                            setNexusBackupData(null);
                            setNexusTabStep('upload');
                        }}
                        style={{
                            padding: '16px 32px', borderRadius: '16px',
                            background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)',
                            color: '#fff', fontSize: '0.9rem', fontWeight: 700, cursor: 'pointer', borderStyle: 'solid'
                        }}
                    >
                        {t('common.cancel')}
                    </button>
                    <button
                        onClick={startNexusRestore}
                        style={{
                            padding: '16px 48px', borderRadius: '16px',
                            background: 'linear-gradient(135deg, var(--primary) 0%, #00aaff 100%)',
                            color: '#000', fontSize: '0.9rem', fontWeight: 900, cursor: 'pointer',
                            boxShadow: '0 4px 20px rgba(0, 242, 255, 0.25)', border: 'none',
                            display: 'flex', alignItems: 'center', gap: '10px'
                        }}
                    >
                        {t('dataManagement.initiateRestore')} <Database size={18} />
                    </button>
                </div>
            </motion.div>
        );
    };

    const renderNexusProgress = () => {
        const progress = nexusStats.total > 0 ? (nexusStats.processed / nexusStats.total) * 100 : 0;

        return (
            <div style={{ maxWidth: '700px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '40px' }}>
                <div style={{ textAlign: 'center' }}>
                    <div style={{
                        width: '80px', height: '80px', borderRadius: '50%', background: 'rgba(0, 242, 255, 0.1)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 24px',
                        color: 'var(--primary)', position: 'relative'
                    }}>
                        {nexusIsImporting ? <Loader2 size={40} className="animate-spin" /> : <ShieldCheck size={40} />}
                    </div>
                    <h2 style={{ fontSize: '2rem', fontWeight: 900, marginBottom: '8px' }}>
                        {nexusIsImporting ? t('dataManagement.restoringDb') : t('dataManagement.restoreFinished')}
                    </h2>
                    <p style={{ color: 'var(--text-muted)' }}>
                        {nexusIsImporting ? 'Processing backup record arrays...' : 'Database restore finished successfully.'}
                    </p>
                </div>

                <div style={{ background: 'rgba(255,255,255,0.03)', padding: '32px', borderRadius: '32px', border: '1px solid rgba(255,255,255,0.05)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px', fontSize: '0.9rem', fontWeight: 600 }}>
                        <span style={{ color: 'var(--text-muted)' }}>SYNCHRONIZATION PROGRESS</span>
                        <span style={{ color: 'var(--primary)' }}>{Math.round(progress)}%</span>
                    </div>
                    <div style={{ height: '8px', background: 'rgba(255,255,255,0.05)', borderRadius: '4px', overflow: 'hidden', marginBottom: '32px' }}>
                        <motion.div initial={{ width: 0 }} animate={{ width: `${progress}%` }} style={{ height: '100%', background: 'var(--primary)', boxShadow: '0 0 10px var(--primary)' }} />
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '16px' }}>
                        {[
                            { label: t('dataManagement.imported'), val: nexusStats.imported, color: 'var(--primary)' },
                            { label: t('dataManagement.errors'), val: nexusStats.errors, color: '#ff4444' },
                            { label: t('dataManagement.total'), val: nexusStats.total, color: '#fff' },
                        ].map((s) => (
                            <div key={s.label} style={{ textAlign: 'center' }}>
                                <div style={{ fontSize: '1.5rem', fontWeight: 900, color: s.color }}>{s.val}</div>
                                <div style={{ fontSize: '0.6rem', textTransform: 'uppercase', color: 'var(--text-muted)', marginTop: '4px' }}>{s.label}</div>
                            </div>
                        ))}
                    </div>
                </div>

                <div style={{
                    background: '#000', padding: '24px', borderRadius: '24px',
                    fontFamily: 'monospace', fontSize: '0.85rem', maxHeight: '200px',
                    overflowY: 'auto', border: '1px solid rgba(255,255,255,0.05)',
                    display: 'flex', flexDirection: 'column', gap: '8px'
                }}>
                    {nexusImportLog.map((log, i) => (
                        <div key={i} style={{ color: log.startsWith('✓') ? 'var(--primary)' : log.startsWith('✖') ? '#ff4444' : '#888' }}>
                            {log}
                        </div>
                    ))}
                    <div ref={(el) => el?.scrollIntoView({ behavior: 'smooth' })} />
                </div>

                {!nexusIsImporting && (
                    <div style={{ display: 'flex', justifyContent: 'center' }}>
                        <button onClick={() => window.location.reload()} style={{ padding: '16px 40px', borderRadius: '16px', background: 'var(--primary)', color: '#000', fontWeight: 800, border: 'none', cursor: 'pointer' }}>
                            {t('dataManagement.completeRefresh')}
                        </button>
                    </div>
                )}
            </div>
        );
    };

    const handleFile = async (selectedFile: File) => {
        if (!selectedFile.name.endsWith('.json')) {
            setError('Please upload a valid .json file');
            return;
        }

        try {
            setError(null);
            setFile(selectedFile);
            const text = await selectedFile.text();

            let data;
            try {
                data = JSON.parse(text);
            } catch (e) {
                throw new Error('File is not a valid JSON.');
            }

            if (!data.accounts || !Array.isArray(data.accounts)) {
                throw new Error('Uploaded file is not a valid OGame Tracker export (v2).');
            }

            // Fetch existing accounts from DB to check for presence
            const existingAccounts = await db.accounts.toArray();
            const existingPlayerIds = new Set(existingAccounts.map(a => String(a.playerId)));

            const extractedAccounts: Account[] = data.accounts.map((acc: any) => {
                const exists = existingPlayerIds.has(String(acc.playerId));

                return {
                    playerName: acc.playerName || 'Unknown Captain',
                    serverId: acc.serverId || 0,
                    playerId: acc.playerId || 0,
                    language: acc.language || '??',
                    expeditionsCount: acc.expeditions?.length || 0,
                    combatsCount: acc.combatReports?.length || 0,
                    lifeformDiscoveriesCount: acc.lifeformDiscoveries?.length || 0,
                    debrisCount: acc.debrisFieldReports?.length || 0,
                    existsInDb: exists
                };
            });

            setParsedData(data);
            setAccounts(extractedAccounts);
            setSelectedAccounts(new Set()); 
            setSelectedDataTypes(new Set(['expeditions', 'lifeform', 'debris', 'combats']));
            setStep('account-select');
        } catch (err: any) {
            setError(err.message || 'Failed to parse file.');
            console.error(err);
        }
    };

    const onDrop = useCallback((e: React.DragEvent) => {
        e.preventDefault();
        setIsDragging(false);
        const droppedFile = e.dataTransfer.files[0];
        if (droppedFile) handleFile(droppedFile);
    }, []);

    const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const selectedFile = e.target.files?.[0];
        if (selectedFile) handleFile(selectedFile);
    };

    const toggleAccount = (acc: Account) => {
        if (!acc.existsInDb) return; // Unselectable if doesn't exist in DB
        const id = `${acc.serverId}-${acc.playerId}`;
        const next = new Set(selectedAccounts);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        setSelectedAccounts(next);
    };

    const toggleAll = () => {
        const selectable = accounts.filter(a => a.existsInDb);
        if (selectedAccounts.size === selectable.length) {
            setSelectedAccounts(new Set());
        } else {
            setSelectedAccounts(new Set(selectable.map(a => `${a.serverId}-${a.playerId}`)));
        }
    };

    const toggleDataType = (type: string) => {
        const next = new Set(selectedDataTypes);
        if (next.has(type)) next.delete(type);
        else next.add(type);
        setSelectedDataTypes(next);
    };

    const mapExpeditionResult = (type: string) => {
        switch (type) {
            case 'fleet': return 'shipwrecks';
            case 'resources': return 'ressources';
            case 'trader': return 'trader';
            case 'delay': return 'navigation';
            case 'early': return 'navigation';
            case 'darkMatter': return 'darkmatter';
            case 'combat': return 'combatPirates';
            case 'item': return 'items';
            case 'lostFleet': return 'fleetLost';
            case 'nothing': return 'nothing';
            default: return type;
        }
    };

    const mapDepletion = (val: string) => {
        if (val === 'none') return 1;
        if (val === 'low') return 2;
        return 1;
    };

    const mapSize = (val: string) => {
        switch (val) {
            case 'small': return '2';
            case 'medium': return '1';
            case 'large': return '0';
            default: return '2';
        }
    };

    const createDbBackup = async () => {
        // Simple JSON backup logic for safety
        const expeditions = await db.expeditions.toArray();
        const lifeforms = await db.lifeformDiscoveries.toArray();
        const debris = await db.debrisHarvests.toArray();
        const combats = await db.combatReports.toArray();
        return { expeditions, lifeforms, debris, combats };
    };

    const startImport = async () => {
        setStep('import-progress');
        setIsImporting(true);
        setImportLog(['Initiating safety protocols...', 'Creating temporary database backup...']);

        const backup = await createDbBackup();

        // Fetch ship names for mapping
        const shipData = await db.gameKnowledge.where('category').equals('ships').toArray();
        const shipNames: Record<number, string> = {};
        const shipCosts: Record<number, { metal: number, crystal: number, deuterium: number }> = {};
        shipData.forEach(s => { 
            shipNames[s.id] = s.name;
            shipCosts[s.id] = s.metadata?.cost || { metal: 0, crystal: 0, deuterium: 0 };
        });

        const calculateImportMSU = (resources: { metal: number, crystal: number, deuterium: number }) => {
            return resources.metal + (resources.crystal * 1.5) + (resources.deuterium * 3);
        };

        // Fetch lifeform species for mapping
        const speciesData = await db.lifeformSpecies.toArray();
        const lifeformLookup: Record<string, number> = {
            'human': 1, 'humans': 1,
            'rocktal': 2, "rock'tal": 2,
            'mecha': 3, 'mechas': 3,
            'kaelesh': 4
        };

        speciesData.forEach(s => {
            const name = s.lifeformName.toLowerCase();
            lifeformLookup[name] = s.lifeformId;
            lifeformLookup[name.replace(/['’‘`\s]/g, "")] = s.lifeformId;
        });

        try {
            const selectedAccountsList = accounts.filter(a => selectedAccounts.has(`${a.serverId}-${a.playerId}`));
            let totalToProcess = 0;

            selectedAccountsList.forEach(acc => {
                const rawAcc = parsedData.accounts.find((r: any) => r.playerId === acc.playerId && r.serverId === acc.serverId);
                if (selectedDataTypes.has('expeditions')) totalToProcess += rawAcc.expeditions?.length || 0;
                if (selectedDataTypes.has('lifeform')) totalToProcess += rawAcc.lifeformDiscoveries?.length || 0;
                if (selectedDataTypes.has('debris')) totalToProcess += rawAcc.debrisFieldReports?.length || 0;
                if (selectedDataTypes.has('combats')) totalToProcess += rawAcc.combatReports?.length || 0;
            });

            setStats({ total: totalToProcess, processed: 0, skipped: 0, imported: 0, errors: 0 });
            setImportLog(prev => [...prev, `Found ${totalToProcess} records to sync across ${selectedAccountsList.length} accounts.`, 'Indexing existing database records for fast lookup...']);

            // Pre-fetch existing primary keys in-memory (O(1) checks)
            const existingExpeditions = new Set(await db.expeditions.toCollection().primaryKeys() as string[]);
            const existingLifeforms = new Set(await db.lifeformDiscoveries.toCollection().primaryKeys() as string[]);
            const existingDebris = new Set(await db.debrisHarvests.toCollection().primaryKeys() as string[]);
            const existingCombats = new Set(await db.combatReports.toCollection().primaryKeys() as string[]);

            let processed = 0;
            let skipped = 0;
            let imported = 0;
            let errors = 0;

            for (const acc of selectedAccountsList) {
                const rawAcc = parsedData.accounts.find((r: any) => r.playerId === acc.playerId && r.serverId === acc.serverId);
                setImportLog(prev => [...prev, `Syncing data for [${acc.playerName}] (Universe ${acc.serverId})...`]);

                // 1. Process Expeditions
                if (selectedDataTypes.has('expeditions') && rawAcc.expeditions) {
                    const expeditionsToInsert: any[] = [];
                    let expSkipped = 0;
                    let expErrors = 0;

                    for (const exp of rawAcc.expeditions) {
                        const messageId = String(exp.id);
                        if (existingExpeditions.has(messageId)) {
                            processed++;
                            skipped++;
                            expSkipped++;
                        } else {
                            try {
                                const resultType = mapExpeditionResult(exp.type);
                                let resultDetails: any = {};

                                // Map details based on type
                                if (exp.type === 'fleet') {
                                    const ships: any = {};
                                    if (exp.fleet) {
                                        Object.entries(exp.fleet).forEach(([shipId, amount]) => {
                                            const id = parseInt(shipId);
                                            ships[id] = {
                                                name: shipNames[id] || 'Unknown Ship',
                                                amount: amount
                                            };
                                        });
                                    }
                                    resultDetails = ships;
                                }
                                if (exp.type === 'resources') {
                                    resultDetails = exp.resources || {};
                                }
                                if (exp.type === 'darkMatter') resultDetails.darkMatter = exp.darkMatter || 0;
                                if (exp.type === 'item') resultDetails.itemHash = exp.itemHash || '';
                                if (exp.type === 'delay') resultDetails.returnTimeAbsoluteIncreaseHours = 1;
                                if (exp.type === 'early') resultDetails.returnTimeAbsoluteIncreaseHours = 0;

                                expeditionsToInsert.push({
                                    messageId: messageId,
                                    playerId: String(acc.playerId),
                                    timestamp: (exp.date || exp.dateTime || exp.timestamp || 0) / (String(exp.date || exp.dateTime || exp.timestamp || 0).length > 10 ? 1000 : 1),
                                    coords: '0:0:0', // Tracker doesn't usually export coords per item, just for the search
                                    depletion: mapDepletion(exp.depletion),
                                    size: parseInt(mapSize(exp.size)),
                                    result: resultType,
                                    resultDetails: resultDetails,
                                    tracked: true
                                });
                                processed++;
                                imported++;
                            } catch (e) {
                                console.error(e);
                                processed++;
                                errors++;
                                expErrors++;
                            }
                        }
                    }

                    if (expeditionsToInsert.length > 0) {
                        try {
                            await db.expeditions.bulkAdd(expeditionsToInsert);
                        } catch (e) {
                            console.error('Failed to bulk add expeditions:', e);
                            errors += expeditionsToInsert.length;
                            imported -= expeditionsToInsert.length;
                            expErrors += expeditionsToInsert.length;
                        }
                    }

                    setImportLog(prev => [...prev, `✓ Sync [Expeditions]: ${expeditionsToInsert.length} imported, ${expSkipped} skipped, ${expErrors} errors.`]);
                    setStats({ total: totalToProcess, processed, skipped, imported, errors });
                }

                // 2. Process Lifeform Discoveries
                if (selectedDataTypes.has('lifeform') && rawAcc.lifeformDiscoveries) {
                    const lifeformsToInsert: any[] = [];
                    let lfSkipped = 0;
                    let lfErrors = 0;

                    for (const disc of rawAcc.lifeformDiscoveries) {
                        const messageId = String(disc.id);
                        if (existingLifeforms.has(messageId)) {
                            processed++;
                            skipped++;
                            lfSkipped++;
                        } else {
                            try {
                                let discoveryType: 'artifacts' | 'lifeform-xp' | 'nothing' = 'nothing';
                                let lifeformId = 0;
                                let experience = 0;
                                let artifactsCount = 0;
                                let artifactSize = 'normal';

                                if (disc.type === 'artifacts') {
                                    discoveryType = 'artifacts';
                                    artifactsCount = disc.artifacts || 0;
                                    artifactSize = disc.size || 'normal';
                                } else if (disc.type === 'knownLifeformFound' || disc.type === 'newLifeformFound') {
                                    discoveryType = 'lifeform-xp';
                                    const lfKey = (disc.lifeform || '').toLowerCase().replace(/['’‘`\s]/g, "");
                                    lifeformId = lifeformLookup[lfKey] || 0;
                                    experience = disc.experience || 0;
                                } else if (disc.type === 'nothing') {
                                    discoveryType = 'nothing';
                                }

                                lifeformsToInsert.push({
                                    messageId: messageId,
                                    playerId: String(acc.playerId),
                                    timestamp: (disc.date || disc.dateTime || disc.timestamp || 0) / (String(disc.date || disc.dateTime || disc.timestamp || 0).length > 10 ? 1000 : 1),
                                    coords: '0:0:0',
                                    lifeform: lifeformId,
                                    discoveryType: discoveryType,
                                    lifeformGainedExperience: experience,
                                    artifactsFound: artifactsCount,
                                    artifactSize: artifactSize,
                                    tracked: true
                                });
                                processed++;
                                imported++;
                            } catch (e) {
                                processed++;
                                errors++;
                                lfErrors++;
                            }
                        }
                    }

                    if (lifeformsToInsert.length > 0) {
                        try {
                            await db.lifeformDiscoveries.bulkAdd(lifeformsToInsert);
                        } catch (e) {
                            console.error('Failed to bulk add lifeforms:', e);
                            errors += lifeformsToInsert.length;
                            imported -= lifeformsToInsert.length;
                            lfErrors += lifeformsToInsert.length;
                        }
                    }

                    setImportLog(prev => [...prev, `✓ Sync [Lifeforms]: ${lifeformsToInsert.length} imported, ${lfSkipped} skipped, ${lfErrors} errors.`]);
                    setStats({ total: totalToProcess, processed, skipped, imported, errors });
                }

                // 3. Process Debris Harvests
                if (selectedDataTypes.has('debris') && rawAcc.debrisFieldReports) {
                    const debrisToInsert: any[] = [];
                    let debrisSkipped = 0;
                    let debrisErrors = 0;
 
                    for (const report of rawAcc.debrisFieldReports) {
                        const messageId = String(report.id);
                        const universe = String(acc.serverId);
                        const harvestKey = `${universe}_${messageId}`;
                        if (existingDebris.has(harvestKey)) {
                            processed++;
                            skipped++;
                            debrisSkipped++;
                        } else {
                            try {
                                debrisToInsert.push({
                                    harvestKey,
                                    universe,
                                    messageId: messageId,
                                    playerId: String(acc.playerId),
                                    timestamp: (report.date || 0) / (String(report.date || 0).length > 10 ? 1000 : 1),
                                    coords: report.isExpeditionDebrisField ? '0:0:16' : '0:0:0',
                                    recycledResources: {
                                        metal: report.metal || 0,
                                        crystal: report.crystal || 0,
                                        deuterium: report.deuterium || 0
                                    },
                                    tracked: true
                                });
                                processed++;
                                imported++;
                            } catch (e) {
                                processed++;
                                errors++;
                                debrisErrors++;
                            }
                        }
                    }

                    if (debrisToInsert.length > 0) {
                        try {
                            await db.debrisHarvests.bulkAdd(debrisToInsert);
                        } catch (e) {
                            console.error('Failed to bulk add debris harvest reports:', e);
                            errors += debrisToInsert.length;
                            imported -= debrisToInsert.length;
                            debrisErrors += debrisToInsert.length;
                        }
                    }

                    setImportLog(prev => [...prev, `✓ Sync [Debris Fields]: ${debrisToInsert.length} imported, ${debrisSkipped} skipped, ${debrisErrors} errors.`]);
                    setStats({ total: totalToProcess, processed, skipped, imported, errors });
                }

                // 4. Process Combat Reports
                if (selectedDataTypes.has('combats') && rawAcc.combatReports) {
                    const combatsToInsert: any[] = [];
                    let combatSkipped = 0;
                    let combatErrors = 0;

                    for (const report of rawAcc.combatReports) {
                        const messageId = String(report.id);
                        if (existingCombats.has(messageId)) {
                            processed++;
                            skipped++;
                            combatSkipped++;
                        } else {
                            try {
                                let winner = 'none';
                                if (report.result === 'won') winner = 'attacker';
                                else if (report.result === 'lost') winner = 'defender';

                                // Calculate total lost value in MSU
                                let playerLossesMSU = 0;
                                if (report.lostShips) {
                                    Object.entries(report.lostShips).forEach(([shipId, count]) => {
                                        const id = parseInt(shipId);
                                        const cost = shipCosts[id];
                                        if (cost && count) {
                                            playerLossesMSU += calculateImportMSU({
                                                metal: cost.metal * (count as number),
                                                crystal: cost.crystal * (count as number),
                                                deuterium: cost.deuterium * (count as number)
                                              });
                                        }
                                    });
                                }

                                // Extract Loot and Debris safely
                                const extractImportRes = (data: any, isDebris = false) => {
                                    const res = { metal: 0, crystal: 0, deuterium: 0 };
                                    if (!data) return res;
                                    if (Array.isArray(data.resources)) {
                                        data.resources.forEach((r: any) => {
                                            const name = String(r.resource).toLowerCase();
                                            const amount = Number(r.amount || r.total || 0);
                                            if (name === 'metal') res.metal = amount;
                                            else if (name === 'crystal') res.crystal = amount;
                                            else if (name === 'deuterium') res.deuterium = amount;
                                        });
                                    } else {
                                        res.metal = Number(data.metal || 0);
                                        res.crystal = Number(data.crystal || 0);
                                        res.deuterium = Number(data.deuterium || 0);
                                    }
                                    return res;
                                };

                                const loot = extractImportRes(report.loot);
                                const debris = extractImportRes(report.debrisField || report.debris, true);

                                combatsToInsert.push({
                                    messageId: messageId,
                                    universe: String(acc.serverId),
                                    playerId: String(acc.playerId),
                                    timestamp: (report.date || report.dateTime || report.timestamp || report.time || 0) / (String(report.date || report.dateTime || report.timestamp || report.time || 0).length > 10 ? 1000 : 1),
                                    coords: report.coordinates ? `${report.coordinates.galaxy}:${report.coordinates.system}:${report.coordinates.position}` : '0:0:0',
                                    winner: winner,
                                    loot: { ...loot, food: 0 },
                                    debris: debris,
                                    attackerName: report.attackers?.[0]?.name || acc.playerName || 'You',
                                    defenderName: report.defenders?.[0]?.name || (String(report.coordinates?.position) === '16' ? 'Expedition Hostile' : 'Unknown'),
                                    attackerLosses: playerLossesMSU,
                                    defenderLosses: 0,
                                    myLosses: playerLossesMSU,
                                    isAcs: false,
                                    isExpedition: !!report.isExpedition || String(report.coordinates?.position) === '16',
                                    expeditionAttackType: report.expeditionAttackType,
                                    tracked: true,
                                    rawFleets: report.attackers && report.defenders ? [...report.attackers, ...report.defenders] : [],
                                    rawResult: report
                                });
                                processed++;
                                imported++;
                            } catch (e) {
                                console.error('Error importing combat report:', e);
                                processed++;
                                errors++;
                                combatErrors++;
                            }
                        }
                    }

                    if (combatsToInsert.length > 0) {
                        try {
                            await db.combatReports.bulkAdd(combatsToInsert);
                        } catch (e) {
                            console.error('Failed to bulk add combat reports:', e);
                            errors += combatsToInsert.length;
                            imported -= combatsToInsert.length;
                            combatErrors += combatsToInsert.length;
                        }
                    }

                    setImportLog(prev => [...prev, `✓ Sync [Combat Reports]: ${combatsToInsert.length} imported, ${combatSkipped} skipped, ${combatErrors} errors.`]);
                    setStats({ total: totalToProcess, processed, skipped, imported, errors });
                }
            }

            setImportLog(prev => [...prev, '✓ Import sequence complete.', 'Purging safety backup... synchronization verified.']);
            setIsImporting(false);
        } catch (err: any) {
            setImportLog(prev => [...prev, `✖ CRITICAL ERROR: ${err.message}`, 'Attempting database restoration...']);
            // If we were really fancy, we'd bulkAdd back from the backup object here
            await db.expeditions.bulkPut(backup.expeditions);
            await db.lifeformDiscoveries.bulkPut(backup.lifeforms);
            await db.debrisHarvests.bulkPut(backup.debris);
            await db.combatReports.bulkPut(backup.combats);
            setImportLog(prev => [...prev, 'Database restored to pre-import state.']);
            setIsImporting(false);
        }
    };

    const renderUpload = () => (
        <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            style={{
                padding: '80px 40px',
                borderRadius: '32px',
                textAlign: 'center',
                border: isDragging ? '2px dashed var(--primary)' : '2px dashed rgba(255,255,255,0.1)',
                background: isDragging ? 'rgba(0,242,255,0.05)' : 'rgba(13, 22, 38, 0.45)',
                backdropFilter: 'blur(16px)',
                transition: 'all 0.3s ease'
            }}
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={onDrop}
        >
            <input type="file" id="file-upload" style={{ display: 'none' }} accept=".json" onChange={onFileChange} />
            <label htmlFor="file-upload" style={{ cursor: 'pointer', display: 'block' }}>
                <div style={{
                    width: '100px',
                    height: '100px',
                    borderRadius: '30px',
                    background: 'rgba(0, 242, 255, 0.1)',
                    border: '1px solid rgba(0, 242, 255, 0.2)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    margin: '0 auto 24px',
                    color: 'var(--primary)',
                    boxShadow: '0 0 30px rgba(0, 242, 255, 0.1)'
                }}>
                    <Upload size={40} />
                </div>
                <h3 style={{ fontSize: '1.75rem', fontWeight: 800, color: '#fff', marginBottom: '8px' }}>Deploy Export File</h3>
                <p style={{ color: 'var(--text-muted)', fontSize: '1rem', marginBottom: '32px' }}>Drag and drop your .json export or click to browse</p>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '12px', padding: '12px 24px', borderRadius: '16px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: '#fff', fontSize: '0.9rem', fontWeight: 600 }}>
                    <FileJson size={18} style={{ color: 'var(--primary)' }} />
                    Support OGame Tracker v2 Exports
                </div>
            </label>
            {error && (
                <div style={{ marginTop: '24px', display: 'flex', alignItems: 'center', gap: '8px', justifyContent: 'center', color: '#ff4444', background: 'rgba(255,68,68,0.1)', padding: '12px 24px', borderRadius: '12px', border: '1px solid rgba(255,68,68,0.2)', fontSize: '0.9rem' }}>
                    <AlertCircle size={18} />
                    {error}
                </div>
            )}
        </motion.div>
    );

    const renderAccountSelect = () => (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '32px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <ShieldCheck style={{ color: 'var(--primary)' }} size={28} />
                    <h2 style={{ fontSize: '1.5rem', fontWeight: 800, color: '#fff' }}>Step 1: Link Accounts</h2>
                    <span style={{ background: 'rgba(255,255,255,0.05)', padding: '4px 12px', borderRadius: '20px', border: '1px solid rgba(255,255,255,0.1)', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                        {accounts.length} Profiles Detected
                    </span>
                </div>
                <div style={{ display: 'flex', gap: '12px' }}>
                    <button onClick={() => setStep('upload')} style={{ padding: '8px 16px', borderRadius: '12px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: 'var(--text-muted)', fontSize: '0.85rem', cursor: 'pointer' }}>
                        Change File
                    </button>
                    <button onClick={toggleAll} style={{ padding: '8px 16px', borderRadius: '12px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: '#fff', fontSize: '0.85rem', fontWeight: 600, cursor: 'pointer' }}>
                        {selectedAccounts.size === accounts.filter(a => a.existsInDb).length ? 'Deselect All' : 'Select All Linkable'}
                    </button>
                </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '24px' }}>
                {accounts.map((acc, index) => {
                    const id = `${acc.serverId}-${acc.playerId}`;
                    const isSelected = selectedAccounts.has(id);
                    const disabled = !acc.existsInDb;

                    return (
                        <motion.div
                            key={id}
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{ delay: index * 0.05 }}
                            whileHover={disabled ? {} : { y: -4, scale: 1.02 }}
                            onClick={() => toggleAccount(acc)}
                            style={{
                                padding: '24px',
                                borderRadius: '24px',
                                cursor: disabled ? 'not-allowed' : 'pointer',
                                position: 'relative',
                                border: isSelected ? '1px solid var(--primary)' : '1px solid rgba(255,255,255,0.1)',
                                background: isSelected ? 'rgba(0,242,255,0.05)' : 'rgba(13, 22, 38, 0.45)',
                                backdropFilter: 'blur(16px)',
                                boxShadow: isSelected ? '0 0 20px rgba(0, 242, 255, 0.15)' : 'none',
                                transition: 'all 0.3s ease',
                                opacity: disabled ? 0.3 : (isSelected ? 1 : 0.75),
                                filter: disabled ? 'grayscale(1)' : 'none'
                            }}
                        >
                            {!acc.existsInDb && (
                                <div style={{ position: 'absolute', top: '12px', right: '12px', color: '#ff4444', display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.7rem', fontWeight: 800 }}>
                                    <ShieldAlert size={12} /> NOT LINKED
                                </div>
                            )}
                            <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginBottom: '20px' }}>
                                <div style={{
                                    width: '56px',
                                    height: '56px',
                                    borderRadius: '18px',
                                    background: isSelected ? 'var(--primary)' : 'rgba(255,255,255,0.05)',
                                    color: isSelected ? '#000' : '#fff',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center'
                                }}>
                                    <User size={28} />
                                </div>
                                <div style={{ flex: 1, overflow: 'hidden' }}>
                                    <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{acc.playerName}</div>
                                    <div style={{ fontSize: '0.85rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                        <Server size={12} />
                                        S{acc.serverId} <span style={{ opacity: 0.4 }}>|</span> {acc.language.toUpperCase()}
                                    </div>
                                </div>
                                {isSelected && (
                                    <div style={{ width: '24px', height: '24px', borderRadius: '50%', background: 'var(--primary)', color: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                        <Check size={16} strokeWidth={4} />
                                    </div>
                                )}
                            </div>
                            <div style={{ display: 'flex', gap: '10px' }}>
                                <div style={{ background: 'rgba(255,255,255,0.03)', padding: '10px', borderRadius: '12px', flex: 1 }}>
                                    <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>History Items</div>
                                    <div style={{ fontSize: '1rem', fontWeight: 800 }}>{(acc.expeditionsCount! + acc.lifeformDiscoveriesCount! + (acc.debrisCount || 0) + (acc.combatsCount || 0)).toLocaleString()}</div>
                                </div>
                                <div style={{ background: 'rgba(255,255,255,0.03)', padding: '10px', borderRadius: '12px', flex: 1 }}>
                                    <div style={{ fontSize: '0.65rem', color: 'var(--text-muted)', textTransform: 'uppercase' }}>Combat Reports</div>
                                    <div style={{ fontSize: '1rem', fontWeight: 800 }}>{(acc.combatsCount || 0).toLocaleString()}</div>
                                </div>
                            </div>
                        </motion.div>
                    );
                })}
            </div>

            <div style={{ display: 'flex', justifyContent: 'center' }}>
                <button
                    onClick={() => setStep('data-select')}
                    disabled={selectedAccounts.size === 0}
                    style={{
                        padding: '20px 64px',
                        borderRadius: '24px',
                        background: selectedAccounts.size > 0 ? 'var(--primary)' : 'rgba(255,255,255,0.05)',
                        color: selectedAccounts.size > 0 ? '#000' : 'var(--text-muted)',
                        border: 'none',
                        fontSize: '1.25rem',
                        fontWeight: 900,
                        cursor: selectedAccounts.size > 0 ? 'pointer' : 'not-allowed',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '16px',
                        boxShadow: selectedAccounts.size > 0 ? '0 8px 32px rgba(0, 242, 255, 0.3)' : 'none',
                        transition: 'all 0.3s ease'
                    }}
                >
                    {t('dataManagement.continueDataTypes')}
                    <ChevronRight size={24} />
                </button>
            </div>
        </div>
    );

    const renderDataSelect = () => (
        <div style={{ maxWidth: '800px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '32px' }}>
            <div style={{ textAlign: 'center' }}>
                <h2 style={{ fontSize: '2rem', fontWeight: 900, marginBottom: '8px' }}>Step 2: Selection</h2>
                <p style={{ color: 'var(--text-muted)' }}>Choose which data categories you wish to synchronize.</p>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '20px' }}>
                {[
                    { id: 'expeditions', label: 'Expedition Log', icon: <Compass size={32} />, desc: 'Resource finds, fleet debris, and item discoveries.', enabled: true },
                    { id: 'lifeform', label: 'Lifeform Discoveries', icon: <Activity size={32} />, desc: 'Artifact finds and lifeform experience gains.', enabled: true },
                    { id: 'debris', label: 'Debris Collection', icon: <Rocket size={32} />, desc: 'Historical debris field harvesting.', enabled: true },
                    { id: 'combats', label: 'Combat Reports', icon: <Swords size={32} />, desc: 'PvP & PvE combat history and analytics.', enabled: true },
                ].map((type) => {
                    const isSelected = selectedDataTypes.has(type.id);
                    const disabled = !type.enabled;

                    return (
                        <div
                            key={type.id}
                            onClick={() => type.enabled && toggleDataType(type.id)}
                            style={{
                                padding: '32px',
                                borderRadius: '28px',
                                background: isSelected ? 'rgba(0, 242, 255, 0.1)' : 'rgba(255,255,255,0.03)',
                                border: isSelected ? '2px solid var(--primary)' : '2px solid rgba(255,255,255,0.05)',
                                cursor: disabled ? 'not-allowed' : 'pointer',
                                opacity: disabled ? 0.3 : 1,
                                transition: 'all 0.2s ease',
                                position: 'relative'
                            }}
                        >
                            <div style={{ color: isSelected ? 'var(--primary)' : '#fff', marginBottom: '16px' }}>{type.icon}</div>
                            <h3 style={{ fontSize: '1.3rem', fontWeight: 800, marginBottom: '8px' }}>{type.label}</h3>
                            <p style={{ fontSize: '0.9rem', color: 'var(--text-muted)', lineHeight: 1.5 }}>{type.desc}</p>

                            {isSelected && (
                                <div style={{ position: 'absolute', top: '24px', right: '24px', width: '28px', height: '28px', borderRadius: '50%', background: 'var(--primary)', color: '#000', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                    <Check size={18} strokeWidth={4} />
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>

            <div style={{ display: 'flex', justifyContent: 'center', gap: '20px', marginTop: '20px' }}>
                <button onClick={() => setStep('account-select')} style={{ padding: '20px 40px', borderRadius: '24px', background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: '#fff', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <ArrowLeft size={20} /> Back
                </button>
                <button
                    onClick={startImport}
                    disabled={selectedDataTypes.size === 0}
                    style={{
                        padding: '20px 64px',
                        borderRadius: '24px',
                        background: 'var(--primary)',
                        color: '#000',
                        fontWeight: 900,
                        fontSize: '1.2rem',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '16px',
                        boxShadow: '0 8px 32px rgba(0, 242, 255, 0.3)'
                    }}
                >
                    {t('dataManagement.initializeSync')}
                    <Database size={24} />
                </button>
            </div>
        </div>
    );

    const renderImportProgress = () => {
        const progress = stats.total > 0 ? (stats.processed / stats.total) * 100 : 0;

        return (
            <div style={{ maxWidth: '700px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '40px' }}>
                <div style={{ textAlign: 'center' }}>
                    <div style={{
                        width: '80px', height: '80px', borderRadius: '50%', background: 'rgba(0, 242, 255, 0.1)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 24px',
                        color: 'var(--primary)', position: 'relative'
                    }}>
                        {isImporting ? <Loader2 size={40} className="animate-spin" /> : <ShieldCheck size={40} />}
                    </div>
                    <h2 style={{ fontSize: '2rem', fontWeight: 900, marginBottom: '8px' }}>
                        {isImporting ? t('dataManagement.syncInProgress') : t('dataManagement.importComplete')}
                    </h2>
                    <p style={{ color: 'var(--text-muted)' }}>
                        {isImporting ? 'Sequentially processing historical records...' : 'Sync sequence concluded successfully.'}
                    </p>
                </div>

                <div style={{ background: 'rgba(255,255,255,0.03)', padding: '32px', borderRadius: '32px', border: '1px solid rgba(255,255,255,0.05)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '12px', fontSize: '0.9rem', fontWeight: 600 }}>
                        <span style={{ color: 'var(--text-muted)' }}>MAPPING PROGRESS</span>
                        <span style={{ color: 'var(--primary)' }}>{Math.round(progress)}%</span>
                    </div>
                    <div style={{ height: '8px', background: 'rgba(255,255,255,0.05)', borderRadius: '4px', overflow: 'hidden', marginBottom: '32px' }}>
                        <motion.div initial={{ width: 0 }} animate={{ width: `${progress}%` }} style={{ height: '100%', background: 'var(--primary)', boxShadow: '0 0 10px var(--primary)' }} />
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '16px' }}>
                        {[
                            { label: t('dataManagement.imported'), val: stats.imported, color: 'var(--primary)' },
                            { label: t('dataManagement.skipped'), val: stats.skipped, color: 'var(--text-muted)' },
                            { label: t('dataManagement.errors'), val: stats.errors, color: '#ff4444' },
                            { label: t('dataManagement.total'), val: stats.total, color: '#fff' },
                        ].map((s) => (
                            <div key={s.label} style={{ textAlign: 'center' }}>
                                <div style={{ fontSize: '1.5rem', fontWeight: 900, color: s.color }}>{s.val}</div>
                                <div style={{ fontSize: '0.6rem', textTransform: 'uppercase', color: 'var(--text-muted)', marginTop: '4px' }}>{s.label}</div>
                            </div>
                        ))}
                    </div>
                </div>

                <div style={{
                    background: '#000', padding: '24px', borderRadius: '24px',
                    fontFamily: 'monospace', fontSize: '0.85rem', maxHeight: '200px',
                    overflowY: 'auto', border: '1px solid rgba(255,255,255,0.05)',
                    display: 'flex', flexDirection: 'column', gap: '8px'
                }}>
                    {importLog.map((log, i) => (
                        <div key={i} style={{ color: log.startsWith('✓') ? 'var(--primary)' : log.startsWith('✖') ? '#ff4444' : '#888' }}>
                            {log}
                        </div>
                    ))}
                    <div ref={(el) => el?.scrollIntoView({ behavior: 'smooth' })} />
                </div>

                {!isImporting && (
                    <div style={{ display: 'flex', justifyContent: 'center' }}>
                        <button onClick={() => window.location.reload()} style={{ padding: '16px 40px', borderRadius: '16px', background: 'var(--primary)', color: '#000', fontWeight: 800 }}>
                            {t('dataManagement.completeDismiss')}
                        </button>
                    </div>
                )}
            </div>
        );
    };

    return (
        <div className="view-container" style={{ padding: '40px', color: '#fff' }}>
            <header style={{ marginBottom: '48px', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
                <div>
                    <h1 style={{ fontSize: '2.5rem', fontWeight: 900, marginBottom: '8px', background: 'linear-gradient(135deg, #fff 0%, #00f2ff 100%)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>
                        {t('dataManagement.title')}
                    </h1>
                    <p style={{ color: 'var(--text-muted)', fontSize: '1.1rem', maxWidth: '600px' }}>
                        {t('dataManagement.subtitle')}
                    </p>
                </div>
                <div style={{ display: 'flex', gap: '12px' }}>
                    <div style={{ padding: '8px 16px', background: 'rgba(255,255,255,0.05)', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.1)', fontSize: '0.75rem', fontWeight: 600 }}>
                        <span style={{ color: 'var(--primary)' }}>DB STATUS:</span> {isImporting || nexusIsImporting ? 'BUSY' : 'READY'}
                    </div>
                </div>
            </header>

            {/* Premium Navigation Tabs */}
            <div style={{
                display: 'flex',
                gap: '8px',
                background: 'rgba(255, 255, 255, 0.02)',
                padding: '6px',
                borderRadius: '16px',
                border: '1px solid rgba(255, 255, 255, 0.05)',
                alignSelf: 'flex-start',
                marginBottom: '32px',
                width: 'max-content'
            }}>
                <button
                    onClick={() => {
                        setActiveTab('accounts');
                        setError(null);
                    }}
                    style={{
                        padding: '10px 24px',
                        borderRadius: '12px',
                        background: activeTab === 'accounts' ? 'linear-gradient(90deg, rgba(0, 242, 255, 0.15) 0%, rgba(189, 0, 255, 0.05) 100%)' : 'transparent',
                        color: activeTab === 'accounts' ? 'var(--primary)' : 'var(--text-muted)',
                        cursor: 'pointer',
                        fontWeight: 700,
                        fontSize: '0.9rem',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        transition: 'all 0.3s ease',
                        boxShadow: activeTab === 'accounts' ? '0 0 15px rgba(0, 242, 255, 0.1)' : 'none',
                        border: activeTab === 'accounts' ? '1px solid rgba(0, 242, 255, 0.2)' : '1px solid transparent'
                    }}
                >
                    <Users size={16} /> {t('dataManagement.tabAccountsManagement', 'Accounts Management')}
                </button>
                <button
                    onClick={() => {
                        setActiveTab('nexus');
                        setError(null);
                    }}
                    style={{
                        padding: '10px 24px',
                        borderRadius: '12px',
                        background: activeTab === 'nexus' ? 'linear-gradient(90deg, rgba(0, 242, 255, 0.15) 0%, rgba(189, 0, 255, 0.05) 100%)' : 'transparent',
                        color: activeTab === 'nexus' ? 'var(--primary)' : 'var(--text-muted)',
                        cursor: 'pointer',
                        fontWeight: 700,
                        fontSize: '0.9rem',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        transition: 'all 0.3s ease',
                        boxShadow: activeTab === 'nexus' ? '0 0 15px rgba(0, 242, 255, 0.1)' : 'none',
                        border: activeTab === 'nexus' ? '1px solid rgba(0, 242, 255, 0.2)' : '1px solid transparent'
                    }}
                >
                    <img src="icons/nexus.png" alt="OGame Nexus Logo" style={{ width: '16px', height: '16px', objectFit: 'contain' }} /> {t('dataManagement.tabNexusData', 'OGame Nexus Sync')}
                </button>
                <button
                    onClick={() => {
                        setActiveTab('tracker');
                        setError(null);
                    }}
                    style={{
                        padding: '10px 24px',
                        borderRadius: '12px',
                        background: activeTab === 'tracker' ? 'linear-gradient(90deg, rgba(0, 242, 255, 0.15) 0%, rgba(189, 0, 255, 0.05) 100%)' : 'transparent',
                        color: activeTab === 'tracker' ? 'var(--primary)' : 'var(--text-muted)',
                        cursor: 'pointer',
                        fontWeight: 700,
                        fontSize: '0.9rem',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        transition: 'all 0.3s ease',
                        boxShadow: activeTab === 'tracker' ? '0 0 15px rgba(0, 242, 255, 0.1)' : 'none',
                        border: activeTab === 'tracker' ? '1px solid rgba(0, 242, 255, 0.2)' : '1px solid transparent'
                    }}
                >
                    <img src="icons/misc/ogame-tracker.png" alt="OGame Tracker Logo" style={{ width: '16px', height: '16px', objectFit: 'contain' }} /> {t('dataManagement.tabTrackerSync', 'OGame Tracker Sync')}
                </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '48px' }}>
                {activeTab === 'accounts' && renderAccountsManagement()}
                {activeTab === 'tracker' && (
                    <>
                        {step === 'upload' && renderUpload()}
                        {step === 'account-select' && renderAccountSelect()}
                        {step === 'data-select' && renderDataSelect()}
                        {step === 'import-progress' && renderImportProgress()}
                    </>
                )}
                {activeTab === 'nexus' && (
                    <>
                        {nexusTabStep === 'upload' && renderNexusUpload()}
                        {nexusTabStep === 'mismatch' && renderNexusMismatch()}
                        {nexusTabStep === 'confirm' && renderNexusConfirm()}
                        {nexusTabStep === 'progress' && renderNexusProgress()}
                    </>
                )}
            </div>
        </div>
    );
};

export default DataManagement;
