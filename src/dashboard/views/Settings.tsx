import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
    getLinkedAccount,
    signInWithGoogle,
    completeFallbackSignIn,
    fetchCloudSessionInfo,
    revokeCloudSession,
    unlinkGoogleAccount,
    logoutAllDevices,
    deleteCloudAccount,
    getFallbackSignInUrl,
    CLOUD_AUTH_STORAGE_KEY,
    CLOUD_AUTH_UPDATED_EVENT,
    GoogleAccount,
    CloudSessionDevice,
} from '../../utils/googleAuth';
import {
    Check,
    Cloud,
    Database,
    ExternalLink,
    KeyRound,
    Lock,
    Monitor,
    Search,
    ShieldCheck,
    Sliders,
    Wrench,
    AlertTriangle,
    RefreshCw,
} from 'lucide-react';
import {
    CLOUD_SYNC_CONFIG_KEY,
    CLOUD_SYNC_UPDATED_EVENT,
    MANUAL_SYNC_COOLDOWN_MS,
    accountSyncKey,
    defaultCloudSyncConfig,
    getCloudSyncConfig,
    updateCloudSyncConfig,
    getLocalAccountRecordCounts,
    fetchCloudSyncStatus,
    isE2eeVaultUnlocked,
    syncAllOptedInAccounts,
    removeAccountFromCloud,
    CloudSyncConfig,
    LocalAccountRecordCounts,
    CloudAccountStatusDto,
} from '../../utils/cloudSyncClient';
import { CloudSyncE2eePanel } from '../components/CloudSyncE2eePanel';
import {
    flushDirtySyncQueue,
    queueStrandedAnomaliesForManualSync,
} from '../../background/cloudSyncScheduler';
import { SyncCategory } from '../../utils/cloudSyncMerge';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../../db';
import { useTranslation } from '../../i18n';
import './Settings.css';

type SectionId = 'cloud' | 'economy' | 'tools' | 'data';
type ClearTableKey = 'expeditions' | 'combatReports' | 'debrisHarvests';

const GoogleGMark: React.FC = () => (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
        <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z" />
        <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z" />
        <path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z" />
        <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z" />
    </svg>
);

const Settings: React.FC = () => {
    const { t } = useTranslation();
    const rootRef = useRef<HTMLDivElement>(null);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const toastTimerRef = useRef<number | null>(null);

    // Cloud Auth State
    const [account, setAccount] = useState<GoogleAccount | null>(null);
    const [sessions, setSessions] = useState<CloudSessionDevice[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [isAuthBusy, setIsAuthBusy] = useState(false);
    const [authError, setAuthError] = useState<string | null>(null);
    const [authNotice, setAuthNotice] = useState<string | null>(null);
    const [showInlineConsent, setShowInlineConsent] = useState(false);
    const [consentChecked, setConsentChecked] = useState(false);
    const [consentAction, setConsentAction] = useState<'pkce' | 'fallback'>('pkce');
    const [showFallbackPanel, setShowFallbackPanel] = useState(false);
    const [fallbackStartUrl, setFallbackStartUrl] = useState<string>(getFallbackSignInUrl());
    const [fallbackCode, setFallbackCode] = useState('');
    const [showDeleteModal, setShowDeleteModal] = useState(false);
    const [deleteConfirmText, setDeleteConfirmText] = useState('');

    // Cloud Sync State (Stage 2 + Stage 3)
    const [syncConfig, setSyncConfig] = useState<CloudSyncConfig>(defaultCloudSyncConfig());
    const [localAccountCounts, setLocalAccountCounts] = useState<LocalAccountRecordCounts[]>([]);
    const [optInSelectedAccounts, setOptInSelectedAccounts] = useState<Record<string, boolean>>({});
    const [optInCategories, setOptInCategories] = useState<Record<SyncCategory, boolean>>({
        expeditions: true,
        discoveries: true,
        anomalies: true,
        combats: true,
        debris: true,
    });
    const [isSyncingNow, setIsSyncingNow] = useState(false);
    const [syncProgressMsg, setSyncProgressMsg] = useState<string | null>(null);
    const [pendingQueueByAccount, setPendingQueueByAccount] = useState<Record<string, number>>({});
    const [confirmRemoveCloudKey, setConfirmRemoveCloudKey] = useState<string | null>(null);
    const [cooldownNowTick, setCooldownNowTick] = useState(Date.now());
    const [isE2eeUnlocked, setIsE2eeUnlocked] = useState(true);
    const [signOutWarningMode, setSignOutWarningMode] = useState<null | 'current' | 'all'>(null);

    // Live 1s UI countdown tick while manual-sync cooldown is active (pure local UI state, zero polling)
    React.useEffect(() => {
        const lastSync = syncConfig.lastManualSyncAt || 0;
        if (!lastSync) return;
        const elapsed = Date.now() - lastSync;
        if (elapsed < 0 || elapsed >= MANUAL_SYNC_COOLDOWN_MS) return;
        const timer = window.setTimeout(() => setCooldownNowTick(Date.now()), 1000);
        return () => window.clearTimeout(timer);
    }, [syncConfig.lastManualSyncAt, cooldownNowTick]);

    // Economy Rates State
    const conversionRates = useLiveQuery(() => db.settings.get('conversion_rates'));
    const [rates, setRates] = useState({ metal: 3, crystal: 2, deuterium: 1 });
    const [savedRates, setSavedRates] = useState({ metal: 3, crystal: 2, deuterium: 1 });
    const [isSavingRates, setIsSavingRates] = useState(false);

    // Tools Preferences State
    const [scrapPercent, setScrapPercent] = useState(35);
    const [removeOGLight, setRemoveOGLight] = useState(true);
    const [lowAnimationMode, setLowAnimationMode] = useState(false);
    const [enableExpeditionHorizontalView, setEnableExpeditionHorizontalView] = useState(false);
    const [enableNexusOverseer, setEnableNexusOverseer] = useState(true);

    // Focused Workspace UI State
    const [activeSection, setActiveSection] = useState<SectionId>('cloud');
    const [accountFilter, setAccountFilter] = useState<'active' | 'all'>('active');
    const [searchQuery, setSearchQuery] = useState('');
    const [confirmClearKey, setConfirmClearKey] = useState<ClearTableKey | null>(null);
    const [toastMessage, setToastMessage] = useState<string | null>(null);

    const showToast = useCallback((msg: string) => {
        setToastMessage(msg);
        if (toastTimerRef.current) {
            window.clearTimeout(toastTimerRef.current);
        }
        toastTimerRef.current = window.setTimeout(() => {
            setToastMessage(null);
        }, 2600);
    }, []);

    const refreshSyncData = useCallback(async (fetchRemoteStatus = false) => {
        try {
            const [cfg, localCounts, qStore] = await Promise.all([
                getCloudSyncConfig(),
                getLocalAccountRecordCounts(),
                typeof chrome !== 'undefined' && chrome.storage?.local
                    ? chrome.storage.local.get('nexus_cloud_dirty_queue')
                    : Promise.resolve({}),
            ]);
            setSyncConfig(cfg);
            setLocalAccountCounts(localCounts);

            const qMap: Record<string, number> = {};
            const rawQueue = (qStore as any)?.nexus_cloud_dirty_queue || {};
            for (const [k, entry] of Object.entries<any>(rawQueue)) {
                qMap[k] =
                    (entry?.fullExpeditions ? 1 : (entry?.expeditionIds?.length || 0)) +
                    (entry?.fullDiscoveries ? 1 : (entry?.discoveryIds?.length || 0)) +
                    (entry?.fullAnomalies
                        ? 1
                        : (entry?.missionIds?.length || 0) +
                          (entry?.scannedAnomalyIds?.length || 0) +
                          (entry?.orionScanTimestamps?.length || 0) +
                          (entry?.includeAnomaliesExtras ? 1 : 0)) +
                    (entry?.fullCombats ? 1 : (entry?.combatIds?.length || 0)) +
                    (entry?.fullDebris ? 1 : (entry?.debrisKeys?.length || 0));
            }
            setPendingQueueByAccount(qMap);

            let effectiveCfg = cfg;
            if (fetchRemoteStatus) {
                await fetchCloudSyncStatus(false).catch(() => null);
                effectiveCfg = await getCloudSyncConfig();
                setSyncConfig(effectiveCfg);
            }

            setOptInSelectedAccounts((prev) => {
                const next = { ...prev };
                for (const la of localCounts) {
                    const k = accountSyncKey(la.universeId, la.playerId);
                    if (next[k] === undefined) {
                        const localTotal =
                            (la.expeditions || 0) +
                            (la.discoveries || 0) +
                            (la.anomalies || 0) +
                            (la.combats || 0) +
                            (la.debris || 0);
                        next[k] = effectiveCfg.accounts[k]?.enabled ?? localTotal > 0;
                    }
                }
                for (const ca of effectiveCfg.cachedCloudAccounts) {
                    const k = accountSyncKey(ca.universeId, ca.playerId);
                    if (next[k] === undefined) next[k] = effectiveCfg.accounts[k]?.enabled ?? true;
                }
                return next;
            });
            setIsE2eeUnlocked(await isE2eeVaultUnlocked().catch(() => false));
        } catch (err) {
            console.warn('[Settings] refreshSyncData warning:', err);
        }
    }, []);

    const refreshCloudState = useCallback(async (fetchRemote = true) => {
        try {
            const cached = await getLinkedAccount();
            setAccount(cached);
            if (cached && fetchRemote) {
                const info = await fetchCloudSessionInfo();
                if (info) {
                    setAccount(info.user);
                    setSessions(info.sessions);
                    await refreshSyncData(true);
                } else {
                    setAccount(null);
                    setSessions([]);
                }
            } else if (cached) {
                await refreshSyncData(false);
            } else {
                setSessions([]);
            }
        } catch (e) {
            console.error('[Settings] Cloud state refresh error:', e);
        } finally {
            setIsLoading(false);
        }
    }, [refreshSyncData]);

    useEffect(() => {
        refreshCloudState(true);

        const onAuthUpdated = () => {
            refreshCloudState(true);
        };
        const onSyncUpdated = () => {
            refreshSyncData(false);
        };
        const onStorageChanged = (changes: { [key: string]: chrome.storage.StorageChange }, area: string) => {
            if (area === 'local' && changes[CLOUD_AUTH_STORAGE_KEY]) {
                refreshCloudState(false);
            }
            if (area === 'local' && (changes[CLOUD_SYNC_CONFIG_KEY] || changes.nexus_cloud_dirty_queue)) {
                refreshSyncData(false);
            }
        };

        window.addEventListener(CLOUD_AUTH_UPDATED_EVENT, onAuthUpdated);
        window.addEventListener(CLOUD_SYNC_UPDATED_EVENT, onSyncUpdated);
        if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
            chrome.storage.onChanged.addListener(onStorageChanged);
        }

        const loadSettings = async () => {
            try {
                const localData = await chrome.storage.local.get(['globalSettings', 'nexus_assistant_settings']);
                if (localData?.nexus_assistant_settings?.enabled !== undefined) {
                    setEnableNexusOverseer(localData.nexus_assistant_settings.enabled !== false);
                } else if (localData?.globalSettings?.enableNexusOverseer !== undefined) {
                    setEnableNexusOverseer(localData.globalSettings.enableNexusOverseer !== false);
                }

                if (localData?.globalSettings) {
                    const settings = localData.globalSettings;
                    if (settings.defaultScrapPercent !== undefined) setScrapPercent(settings.defaultScrapPercent);
                    if (settings.removeOGLightDuplicates !== undefined) setRemoveOGLight(settings.removeOGLightDuplicates);
                    if (settings.lowAnimationMode !== undefined) setLowAnimationMode(settings.lowAnimationMode);
                    if (settings.enableExpeditionHorizontalView !== undefined) {
                        setEnableExpeditionHorizontalView(settings.enableExpeditionHorizontalView);
                    }
                } else {
                    const globalSettings = localStorage.getItem('og-nexus-global-settings');
                    if (globalSettings) {
                        const parsed = JSON.parse(globalSettings);
                        if (parsed.enableNexusOverseer !== undefined) setEnableNexusOverseer(parsed.enableNexusOverseer !== false);
                        if (parsed.defaultScrapPercent !== undefined) setScrapPercent(parsed.defaultScrapPercent);
                        if (parsed.removeOGLightDuplicates !== undefined) setRemoveOGLight(parsed.removeOGLightDuplicates);
                        if (parsed.lowAnimationMode !== undefined) setLowAnimationMode(parsed.lowAnimationMode);
                        if (parsed.enableExpeditionHorizontalView !== undefined) {
                            setEnableExpeditionHorizontalView(parsed.enableExpeditionHorizontalView);
                        }
                    }
                }
            } catch (e) {
                console.error('Failed to load settings from storage', e);
            }
        };
        loadSettings();

        return () => {
            window.removeEventListener(CLOUD_AUTH_UPDATED_EVENT, onAuthUpdated);
            window.removeEventListener(CLOUD_SYNC_UPDATED_EVENT, onSyncUpdated);
            if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
                chrome.storage.onChanged.removeListener(onStorageChanged);
            }
            if (toastTimerRef.current) {
                window.clearTimeout(toastTimerRef.current);
            }
        };
    }, [refreshCloudState, refreshSyncData]);

    useEffect(() => {
        if (conversionRates) {
            const loaded = {
                metal: conversionRates.metal || 3,
                crystal: conversionRates.crystal || 2,
                deuterium: conversionRates.deuterium || 1,
            };
            setRates(loaded);
            setSavedRates(loaded);
        }
    }, [conversionRates]);

    // `/` shortcut focuses Settings quick filter; `Escape` clears it
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            const tag = (document.activeElement?.tagName || '').toUpperCase();
            if (e.key === '/' && tag !== 'INPUT' && tag !== 'TEXTAREA') {
                e.preventDefault();
                searchInputRef.current?.focus();
            } else if (e.key === 'Escape' && searchQuery) {
                setSearchQuery('');
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [searchQuery]);

    const switchTab = (id: SectionId) => {
        setSearchQuery('');
        setActiveSection(id);
    };

    // Cloud Auth Handlers (100% preserved)
    const openConsentFlow = (mode: 'pkce' | 'fallback') => {
        setAuthError(null);
        setAuthNotice(null);
        setConsentChecked(false);
        setConsentAction(mode);
        setShowInlineConsent(true);
    };

    const handleConsentContinue = async () => {
        if (!consentChecked) return;
        setShowInlineConsent(false);

        if (consentAction === 'fallback') {
            const url = getFallbackSignInUrl();
            setFallbackStartUrl(url);
            setShowFallbackPanel(true);
            window.open(url, '_blank', 'noopener,noreferrer');
            return;
        }

        setIsAuthBusy(true);
        setAuthError(null);
        try {
            const res = await signInWithGoogle();
            if (res.status === 'signed_in') {
                setAccount(res.user);
                setShowFallbackPanel(false);
                showToast(`Signed in as ${res.user.email || res.user.name || 'Nexus Cloud'}`);
                await refreshCloudState(true);
            } else if (res.status === 'fallback_required') {
                setFallbackStartUrl(res.startUrl);
                setShowFallbackPanel(true);
                setAuthNotice(res.reason);
            } else if (res.status === 'error') {
                setAuthError(res.message);
            }
        } finally {
            setIsAuthBusy(false);
        }
    };

    const handleRedeemFallbackCode = async () => {
        setIsAuthBusy(true);
        setAuthError(null);
        setAuthNotice(null);
        try {
            const res = await completeFallbackSignIn(fallbackCode);
            if (res.ok) {
                setAccount(res.user);
                setFallbackCode('');
                setShowFallbackPanel(false);
                showToast(`Signed in as ${res.user.email || res.user.name || 'Nexus Cloud'}`);
                await refreshCloudState(true);
            } else {
                setAuthError(res.error);
            }
        } finally {
            setIsAuthBusy(false);
        }
    };

    const isE2eeEncrypted = (syncConfig.e2ee?.encryptionVersion ?? account?.encryptionVersion ?? 0) === 1;

    const performSignOutCurrent = async () => {
        setIsAuthBusy(true);
        setAuthError(null);
        try {
            await unlinkGoogleAccount();
            setAccount(null);
            setSessions([]);
            await refreshSyncData(false);
            showToast('Signed out from this browser.');
        } finally {
            setIsAuthBusy(false);
        }
    };

    const performSignOutAll = async () => {
        setIsAuthBusy(true);
        setAuthError(null);
        try {
            await logoutAllDevices();
            setAccount(null);
            setSessions([]);
            await refreshSyncData(false);
            showToast('Signed out from all devices.');
        } finally {
            setIsAuthBusy(false);
        }
    };

    const handleSignOutCurrent = async () => {
        if (isE2eeEncrypted && isE2eeUnlocked) {
            setSignOutWarningMode('current');
            return;
        }
        await performSignOutCurrent();
    };

    const handleSignOutAll = async () => {
        if (isE2eeEncrypted && isE2eeUnlocked) {
            setSignOutWarningMode('all');
            return;
        }
        await performSignOutAll();
    };

    const handleRevokeDevice = async (sessionId: string) => {
        setIsAuthBusy(true);
        setAuthError(null);
        try {
            const ok = await revokeCloudSession(sessionId);
            if (ok) {
                setSessions((prev) => prev.filter((s) => s.sessionId !== sessionId));
                showToast('Device session revoked.');
            } else {
                setAuthError('Could not revoke device session.');
            }
        } finally {
            setIsAuthBusy(false);
        }
    };

    const handleDeleteCloudAccount = async () => {
        if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') return;
        setIsAuthBusy(true);
        setAuthError(null);
        try {
            const res = await deleteCloudAccount();
            if (res.ok) {
                setShowDeleteModal(false);
                setDeleteConfirmText('');
                setAccount(null);
                setSessions([]);
                await refreshSyncData(false);
                showToast('Cloud account deleted. Local browser data is untouched.');
            } else {
                setAuthError(res.error || 'Failed to delete cloud account.');
            }
        } finally {
            setIsAuthBusy(false);
        }
    };

    // Economy & Preferences Handlers (100% preserved)
    const saveRates = async () => {
        setIsSavingRates(true);
        try {
            await db.settings.put({
                id: 'conversion_rates',
                metal: rates.metal,
                crystal: rates.crystal,
                deuterium: rates.deuterium,
            });
            setSavedRates({ ...rates });
            showToast(`Trade ratios saved (${rates.metal}:${rates.crystal}:${rates.deuterium})`);
        } catch (e) {
            console.error(e);
        } finally {
            setIsSavingRates(false);
        }
    };

    const saveScrapPercent = async (val: number) => {
        const num = Math.min(100, Math.max(0, Number.isFinite(val) ? val : 0));
        setScrapPercent(num);
        try {
            const current = JSON.parse(localStorage.getItem('og-nexus-global-settings') || '{}');
            current.defaultScrapPercent = num;
            localStorage.setItem('og-nexus-global-settings', JSON.stringify(current));
            await chrome.storage.local.set({ globalSettings: current });

            const scrapOpt = JSON.parse(localStorage.getItem('og-nexus-scrap-optimizer') || '{}');
            scrapOpt.scrapPercent = num;
            localStorage.setItem('og-nexus-scrap-optimizer', JSON.stringify(scrapOpt));
        } catch (e) {
            console.error(e);
        }
    };

    const saveRemoveOGLight = async (val: boolean) => {
        setRemoveOGLight(val);
        try {
            const current = JSON.parse(localStorage.getItem('og-nexus-global-settings') || '{}');
            current.removeOGLightDuplicates = val;
            localStorage.setItem('og-nexus-global-settings', JSON.stringify(current));
            await chrome.storage.local.set({ globalSettings: current });
            showToast('Preference saved');
        } catch (e) {
            console.error(e);
        }
    };

    const saveLowAnimationMode = async (val: boolean) => {
        setLowAnimationMode(val);
        try {
            const current = JSON.parse(localStorage.getItem('og-nexus-global-settings') || '{}');
            current.lowAnimationMode = val;
            localStorage.setItem('og-nexus-global-settings', JSON.stringify(current));
            await chrome.storage.local.set({ globalSettings: current });
            showToast('Preference saved');
        } catch (e) {
            console.error(e);
        }
    };

    const saveEnableExpeditionHorizontalView = async (val: boolean) => {
        setEnableExpeditionHorizontalView(val);
        try {
            const current = JSON.parse(localStorage.getItem('og-nexus-global-settings') || '{}');
            current.enableExpeditionHorizontalView = val;
            localStorage.setItem('og-nexus-global-settings', JSON.stringify(current));
            await chrome.storage.local.set({ globalSettings: current });
            showToast('Preference saved');
        } catch (e) {
            console.error(e);
        }
    };

    const saveEnableNexusOverseer = async (val: boolean) => {
        setEnableNexusOverseer(val);
        try {
            const current = JSON.parse(localStorage.getItem('og-nexus-global-settings') || '{}');
            current.enableNexusOverseer = val;
            localStorage.setItem('og-nexus-global-settings', JSON.stringify(current));
            await chrome.storage.local.set({ globalSettings: current });

            const data = await chrome.storage.local.get('nexus_assistant_settings');
            const assistantSettings = data?.nexus_assistant_settings || {};
            assistantSettings.enabled = val;
            await chrome.storage.local.set({ nexus_assistant_settings: assistantSettings });
            showToast('Preference saved');
        } catch (e) {
            console.error(e);
        }
    };

    const executeClearTable = async (tableName: ClearTableKey, label: string) => {
        try {
            await db[tableName].clear();
            setConfirmClearKey(null);
            showToast(`Cleared ${label}.`);
        } catch (e) {
            console.error(`Failed to clear ${tableName}`, e);
            setAuthError(`Failed to clear ${label}.`);
        }
    };

    const resetWelcomeModal = () => {
        try {
            if (typeof chrome !== 'undefined' && chrome.storage?.local) {
                chrome.storage.local.remove('welcomeDismissed');
            }
            localStorage.removeItem('og-nexus-welcome-dismissed');
            showToast('Welcome modal reset — refresh dashboard to view.');
        } catch (e) {
            console.error(e);
            localStorage.removeItem('og-nexus-welcome-dismissed');
            showToast('Welcome modal reset.');
        }
    };

    const resetChangelogModal = () => {
        try {
            if (typeof chrome !== 'undefined' && chrome.storage?.local) {
                chrome.storage.local.remove('changelogDismissedVersion');
            }
            localStorage.removeItem('og-nexus-changelog-dismissed-version');
            showToast('Release changelog modal reset — refresh dashboard to view.');
        } catch (e) {
            console.error(e);
            localStorage.removeItem('og-nexus-changelog-dismissed-version');
            showToast('Release changelog modal reset.');
        }
    };

    // Cloud Sync Handlers (Stage 2 + Stage 3)
    const handleEnableCloudSync = async () => {
        setAuthError(null);
        setIsSyncingNow(true);
        setSyncProgressMsg('Enabling Cloud Sync...');
        try {
            const nextAccounts: CloudSyncConfig['accounts'] = { ...syncConfig.accounts };
            for (const [k, enabled] of Object.entries(optInSelectedAccounts)) {
                nextAccounts[k] = {
                    enabled,
                    lastPulledSeqs: nextAccounts[k]?.lastPulledSeqs || {
                        expeditions: 0,
                        discoveries: 0,
                        anomalies: 0,
                        combats: 0,
                        debris: 0,
                    },
                    lastSyncedAt: nextAccounts[k]?.lastSyncedAt || null,
                };
            }
            await updateCloudSyncConfig((prev) => ({
                ...prev,
                enabled: true,
                syncConsentAcceptedAt: Date.now(),
                categories: { ...optInCategories },
                accounts: nextAccounts,
                pendingNewAccounts: [],
            }));

            const res = await syncAllOptedInAccounts((msg) => setSyncProgressMsg(msg));
            await refreshSyncData(false);
            setCooldownNowTick(Date.now());
            window.setTimeout(() => setCooldownNowTick(Date.now()), MANUAL_SYNC_COOLDOWN_MS + 100);
            if (res.errors.length > 0) {
                setAuthError(res.errors[0]);
            } else {
                showToast(`Cloud Sync enabled — synced ${res.syncedCount} account${res.syncedCount === 1 ? '' : 's'}.`);
            }
        } catch (err: any) {
            setAuthError(err?.message || 'Failed to enable Cloud Sync');
        } finally {
            setIsSyncingNow(false);
            setSyncProgressMsg(null);
        }
    };

    const handleManualSyncNow = async () => {
        const now = Date.now();
        setCooldownNowTick(now);
        const lastSync = syncConfig.lastManualSyncAt || 0;
        const elapsed = now >= lastSync ? now - lastSync : MANUAL_SYNC_COOLDOWN_MS;
        const remaining = lastSync ? MANUAL_SYNC_COOLDOWN_MS - elapsed : 0;
        if (remaining > 0) {
            showToast(`Please wait ${Math.ceil(remaining / 1000)}s before syncing again.`);
            return;
        }
        setAuthError(null);
        setIsSyncingNow(true);
        setSyncProgressMsg('Flushing pending deltas...');
        try {
            let flushError: string | null = null;
            let portFailed = false;

            if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
                const bgRes = await new Promise<{ ok: boolean; error?: string; portFailed?: boolean }>((resolve) => {
                    try {
                        chrome.runtime.sendMessage({ type: 'CLOUD_SYNC_FLUSH_DIRTY' }, (resp: any) => {
                            const lastErr = chrome.runtime?.lastError;
                            if (lastErr) {
                                resolve({ ok: false, error: lastErr.message, portFailed: true });
                                return;
                            }
                            if (resp && resp.success === false) {
                                resolve({ ok: false, error: resp.error || 'Failed to push pending changes' });
                                return;
                            }
                            resolve({ ok: Boolean(resp?.success) });
                        });
                    } catch (e: any) {
                        resolve({ ok: false, error: e?.message, portFailed: true });
                    }
                });
                if (!bgRes.ok) {
                    if (bgRes.portFailed || !bgRes.error) {
                        portFailed = true;
                    } else {
                        flushError = bgRes.error;
                    }
                }
            } else {
                portFailed = true;
            }

            if (portFailed) {
                try {
                    await queueStrandedAnomaliesForManualSync();
                    await flushDirtySyncQueue(true);
                } catch (err: any) {
                    flushError = err?.message || 'Failed to push pending changes';
                }
            }

            const res = await syncAllOptedInAccounts((msg) => setSyncProgressMsg(msg));
            const combinedErrors = flushError ? [flushError, ...res.errors] : res.errors;
            if (flushError) {
                await updateCloudSyncConfig((prev) => ({
                    ...prev,
                    lastSyncError: combinedErrors[0],
                }));
            }

            await refreshSyncData(false);
            setCooldownNowTick(Date.now());
            window.setTimeout(() => setCooldownNowTick(Date.now()), MANUAL_SYNC_COOLDOWN_MS + 100);
            if (combinedErrors.length > 0) {
                setAuthError(combinedErrors[0]);
            } else {
                showToast(`Synced ${res.syncedCount} account${res.syncedCount === 1 ? '' : 's'}.`);
            }
        } catch (err: any) {
            setAuthError(err?.message || 'Cloud sync failed');
        } finally {
            setIsSyncingNow(false);
            setSyncProgressMsg(null);
        }
    };

    const handleToggleSyncMode = async (mode: 'auto' | 'manual') => {
        await updateCloudSyncConfig((prev) => ({ ...prev, mode }));
        showToast(mode === 'auto' ? 'Automatic sync enabled' : 'Switched to manual sync only');
    };

    const handleToggleCategory = async (cat: SyncCategory) => {
        await updateCloudSyncConfig((prev) => ({
            ...prev,
            categories: { ...prev.categories, [cat]: !prev.categories[cat] },
        }));
    };

    const handleToggleAccountSync = async (key: string) => {
        await updateCloudSyncConfig((prev) => {
            const cur = prev.accounts[key] || {
                enabled: true,
                lastPulledSeqs: { expeditions: 0, discoveries: 0, anomalies: 0, combats: 0, debris: 0 },
                lastSyncedAt: null,
            };
            return {
                ...prev,
                accounts: {
                    ...prev.accounts,
                    [key]: { ...cur, enabled: !cur.enabled },
                },
            };
        });
    };

    const handleAcceptPendingAccount = async (universeId: string, playerId: string, accept: boolean) => {
        const key = accountSyncKey(universeId, playerId);
        await updateCloudSyncConfig((prev) => ({
            ...prev,
            pendingNewAccounts: prev.pendingNewAccounts.filter(
                (p) => !(p.universeId === universeId && p.playerId === playerId)
            ),
            accounts: {
                ...prev.accounts,
                [key]: {
                    enabled: accept,
                    lastPulledSeqs: prev.accounts[key]?.lastPulledSeqs || {
                        expeditions: 0,
                        discoveries: 0,
                        anomalies: 0,
                        combats: 0,
                        debris: 0,
                    },
                    lastSyncedAt: prev.accounts[key]?.lastSyncedAt || null,
                },
            },
        }));
        if (accept) showToast('Account added to Cloud Sync.');
    };

    const handleRemoveAccountFromCloud = async (universeId: string, playerId: string) => {
        setIsSyncingNow(true);
        setAuthError(null);
        try {
            await removeAccountFromCloud(universeId, playerId);
            setConfirmRemoveCloudKey(null);
            await refreshSyncData(true);
            showToast('Removed account backup from cloud (local data preserved).');
        } catch (err: any) {
            setAuthError(err?.message || 'Could not remove account from cloud');
        } finally {
            setIsSyncingNow(false);
        }
    };

    const formatStorageSize = (bytes: number) => {
        if (!bytes || bytes <= 0) return '0 KB';
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    };

    const mergedSyncRows = (() => {
        const map = new Map<string, {
            key: string;
            universeId: string;
            universeName: string;
            playerId: string;
            playerName: string;
            local?: LocalAccountRecordCounts;
            cloud?: CloudAccountStatusDto;
        }>();
        for (const la of localAccountCounts) {
            const k = accountSyncKey(la.universeId, la.playerId);
            map.set(k, {
                key: k,
                universeId: la.universeId,
                universeName: la.universeName,
                playerId: la.playerId,
                playerName: la.playerName,
                local: la,
            });
        }
        for (const ca of syncConfig.cachedCloudAccounts) {
            const k = accountSyncKey(ca.universeId, ca.playerId);
            const prev = map.get(k);
            if (prev) {
                prev.cloud = ca;
            } else {
                map.set(k, {
                    key: k,
                    universeId: ca.universeId,
                    universeName: ca.universeName,
                    playerId: ca.playerId,
                    playerName: ca.playerName,
                    cloud: ca,
                });
            }
        }
        return Array.from(map.values());
    })();

    const ratesDirty =
        rates.metal !== savedRates.metal ||
        rates.crystal !== savedRates.crystal ||
        rates.deuterium !== savedRates.deuterium;

    const msuPreview = (
        1 +
        (rates.crystal > 0 ? rates.metal / rates.crystal : 0) +
        (rates.deuterium > 0 ? rates.metal / rates.deuterium : 0)
    ).toFixed(2);

    const isPreset = (m: number, c: number, d: number) =>
        rates.metal === m && rates.crystal === c && rates.deuterium === d;

    const q = searchQuery.trim().toLowerCase();
    const matchesQuery = (...fields: Array<string | undefined | null>) => {
        if (!q) return true;
        return fields.some((f) => String(f || '').toLowerCase().includes(q));
    };

    const isAccountActiveOrSynced = (row: (typeof mergedSyncRows)[number]) => {
        const localTotal =
            (row.local?.expeditions || 0) +
            (row.local?.discoveries || 0) +
            (row.local?.anomalies || 0) +
            (row.local?.combats || 0) +
            (row.local?.debris || 0);
        const cloudTotal =
            (row.cloud?.categories?.expeditions?.recordCount || 0) +
            (row.cloud?.categories?.discoveries?.recordCount || 0) +
            (row.cloud?.categories?.anomalies?.recordCount || 0) +
            (row.cloud?.categories?.combats?.recordCount || 0) +
            (row.cloud?.categories?.debris?.recordCount || 0);
        const pending = pendingQueueByAccount[row.key] || 0;
        const accountEnabledSetting = syncConfig.accounts[row.key]?.enabled;
        if (accountEnabledSetting === false) {
            return cloudTotal > 0 || pending > 0 || Boolean(row.cloud);
        }
        return localTotal > 0 || cloudTotal > 0 || pending > 0 || Boolean(row.cloud) || accountEnabledSetting === true;
    };

    const activeSyncRows = mergedSyncRows.filter(isAccountActiveOrSynced);
    const baseSyncRows = accountFilter === 'active' && !q ? activeSyncRows : mergedSyncRows;
    const shownSyncRows = baseSyncRows.filter((row) =>
        matchesQuery(row.playerName, row.universeName, row.universeId)
    );

    const renderAlignedCount = (localVal: number, cloudVal: number, hasCloud: boolean, caughtUp = false) => {
        if (localVal === cloudVal || caughtUp) {
            const displayVal = caughtUp ? Math.max(localVal, cloudVal) : cloudVal;
            return (
                <>
                    <div className="nx-acc-num-main">{displayVal.toLocaleString('en-US')}</div>
                    {displayVal > 0 || hasCloud ? (
                        <div className="nx-acc-num-sub synced">Synced</div>
                    ) : (
                        <div className="nx-acc-num-sub">—</div>
                    )}
                </>
            );
        }
        return (
            <>
                <div className="nx-acc-num-main">{localVal.toLocaleString('en-US')}</div>
                <div className={`nx-acc-num-sub ${localVal === 0 ? 'cloud' : 'pending'}`}>
                    Cloud {cloudVal.toLocaleString('en-US')}
                </div>
            </>
        );
    };

    const renderClearRow = (key: ClearTableKey, label: string, desc: string) => {
        if (confirmClearKey === key) {
            return (
                <div className="nx-setting-row confirming" key={key}>
                    <div className="nx-confirm-bar">
                        <span>
                            Permanently delete <strong>{label}</strong> from this browser? This cannot be undone.
                        </span>
                        <div style={{ display: 'flex', gap: '8px' }}>
                            <button type="button" className="nx-btn nx-btn-sm nx-btn-ghost" onClick={() => setConfirmClearKey(null)}>
                                Cancel
                            </button>
                            <button type="button" className="nx-btn nx-btn-sm nx-btn-danger-solid" onClick={() => executeClearTable(key, label)}>
                                Confirm clear
                            </button>
                        </div>
                    </div>
                </div>
            );
        }

        return (
            <div className="nx-setting-row" key={key}>
                <div className="nx-setting-meta">
                    <div className="nx-setting-label">{label}</div>
                    <p className="nx-setting-help">{desc}</p>
                </div>
                <button type="button" className="nx-btn nx-btn-sm nx-btn-danger-ghost" onClick={() => setConfirmClearKey(key)}>
                    Clear
                </button>
            </div>
        );
    };

    const lastSync = syncConfig.lastManualSyncAt || 0;
    const cooldownLeft =
        lastSync && cooldownNowTick >= lastSync
            ? Math.max(
                  0,
                  Math.min(
                      Math.ceil(MANUAL_SYNC_COOLDOWN_MS / 1000),
                      Math.ceil((MANUAL_SYNC_COOLDOWN_MS - (cooldownNowTick - lastSync)) / 1000)
                  )
              )
            : 0;

    const quotaPct =
        syncConfig.quotas && syncConfig.quotas.maxStorageBytes > 0
            ? Math.min(100, (syncConfig.quotas.usedStorageBytes / syncConfig.quotas.maxStorageBytes) * 100)
            : 0;

    const toolRows = [
        {
            key: 'overseer',
            title: t('settings.enableNexusOverseer'),
            desc: t('settings.enableNexusOverseerDesc'),
            checked: enableNexusOverseer,
            onChange: saveEnableNexusOverseer,
        },
        {
            key: 'oglight',
            title: t('settings.cleanOGLight'),
            desc: t('settings.cleanOGLightDesc'),
            checked: removeOGLight,
            onChange: saveRemoveOGLight,
        },
        {
            key: 'horizontal',
            title: t('settings.expeditionHorizontalView'),
            desc: t('settings.expeditionHorizontalViewDesc'),
            checked: enableExpeditionHorizontalView,
            onChange: saveEnableExpeditionHorizontalView,
        },
        {
            key: 'lowAnim',
            title: t('settings.lowAnimationMode'),
            desc: t('settings.lowAnimationModeDesc'),
            checked: lowAnimationMode,
            onChange: saveLowAnimationMode,
        },
    ].filter((item) => matchesQuery(item.title, item.desc, 'tools interface display'));

    const showScrapRow = matchesQuery(t('settings.defaultScrapPercent'), t('settings.defaultScrapPercentDesc'), 'scrap optimizer');
    const showOnboardingPanel = matchesQuery(t('settings.resetWelcomeModal'), t('settings.resetUpdateModal'), 'welcome changelog modal onboarding');
    const dangerRows = [
        {
            key: 'expeditions' as ClearTableKey,
            label: t('settings.clearExpeditions'),
            desc: 'Deletes locally stored expedition reports on this browser. Synced cloud snapshots are unaffected.',
        },
        {
            key: 'combatReports' as ClearTableKey,
            label: t('settings.clearCombats'),
            desc: 'Deletes all combat reports stored in this browser.',
        },
        {
            key: 'debrisHarvests' as ClearTableKey,
            label: t('settings.clearDebris'),
            desc: 'Deletes all recycler harvest logs stored in this browser.',
        },
    ].filter((d) => matchesQuery(d.label, d.desc, 'danger clear local data'));

    return (
        <div className="nx-settings" ref={rootRef}>
            <header className="nx-settings-header">
                <div>
                    <h1 className="nx-settings-title">{t('settings.title')}</h1>
                    <p className="nx-settings-subtitle">Manage Cloud Sync, universe trade ratios, tool preferences, and local backups.</p>
                </div>

                <div className="nx-rail-search-wrap nx-header-search">
                    <Search size={14} className="nx-rail-search-icon" />
                    <input
                        ref={searchInputRef}
                        type="search"
                        className="nx-rail-search"
                        placeholder={activeSection === 'cloud' ? 'Filter universes...' : 'Filter settings...'}
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        aria-label={activeSection === 'cloud' ? 'Filter universes' : 'Filter settings'}
                    />
                    {searchQuery ? (
                        <button
                            type="button"
                            className="nx-search-clear"
                            onClick={() => setSearchQuery('')}
                            aria-label="Clear search"
                        >
                            esc
                        </button>
                    ) : (
                        <span className="nx-rail-kbd">/</span>
                    )}
                </div>
            </header>

            <div className="nx-tabs-bar">
                <div className="nx-tab-list" role="tablist" aria-label="Settings Sections">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeSection === 'cloud'}
                        className={`nx-tab-btn ${activeSection === 'cloud' ? 'active' : ''}`}
                        onClick={() => switchTab('cloud')}
                    >
                        <Cloud size={15} />
                        <span>Cloud Sync</span>
                        <span className={`nx-rail-pill ${account ? 'connected' : authError ? 'error' : ''}`}>
                            {account ? 'Connected' : authError ? 'Error' : 'Local'}
                        </span>
                    </button>

                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeSection === 'economy'}
                        className={`nx-tab-btn ${activeSection === 'economy' ? 'active' : ''}`}
                        onClick={() => switchTab('economy')}
                    >
                        <Sliders size={15} />
                        <span>Economy &amp; Ratios</span>
                    </button>

                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeSection === 'tools'}
                        className={`nx-tab-btn ${activeSection === 'tools' ? 'active' : ''}`}
                        onClick={() => switchTab('tools')}
                    >
                        <Wrench size={15} />
                        <span>Tools &amp; Display</span>
                    </button>

                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeSection === 'data'}
                        className={`nx-tab-btn ${activeSection === 'data' ? 'active' : ''}`}
                        onClick={() => switchTab('data')}
                    >
                        <Database size={15} />
                        <span>Data &amp; Reset</span>
                    </button>
                </div>
            </div>

            {/* 1. CLOUD SYNC TAB */}
            {activeSection === 'cloud' && (
                <section className="nx-section-block" id="nx-sec-cloud" data-section="cloud">
                    {isLoading ? (
                        <div className="nx-panel">
                            <div className="nx-panel-body" style={{ textAlign: 'center', color: 'var(--nx-text-secondary)', fontSize: '13px' }}>
                                Checking cloud session...
                            </div>
                        </div>
                    ) : account && syncConfig.enabled ? (
                        <div className="nx-cloud-split">
                            {/* Left: Aligned-Column Accounts & Signed-In Browsers */}
                            <div className="nx-cloud-main">
                                <div className="nx-panel">
                                    <div className="nx-sub-header" style={{ borderTop: 'none' }}>
                                        <span>OGame Accounts ({shownSyncRows.length} of {mergedSyncRows.length})</span>
                                        <div className="nx-seg" style={{ textTransform: 'none', letterSpacing: 0 }}>
                                            <button
                                                type="button"
                                                className={accountFilter === 'active' ? 'active' : ''}
                                                onClick={() => setAccountFilter('active')}
                                            >
                                                Synced ({activeSyncRows.length})
                                            </button>
                                            <button
                                                type="button"
                                                className={accountFilter === 'all' ? 'active' : ''}
                                                onClick={() => setAccountFilter('all')}
                                            >
                                                All ({mergedSyncRows.length})
                                            </button>
                                        </div>
                                    </div>

                                    {syncConfig.pendingNewAccounts.map((p) => (
                                        <div className="nx-sync-strip" key={`${p.universeId}:${p.playerId}`} style={{ background: 'rgba(34, 211, 238, 0.05)' }}>
                                            <span style={{ fontSize: '12.5px' }}>
                                                New local account detected: <strong>{p.playerName} ({p.universeName})</strong>
                                            </span>
                                            <div style={{ display: 'flex', gap: '8px' }}>
                                                <button type="button" className="nx-btn nx-btn-sm nx-btn-ghost" onClick={() => handleAcceptPendingAccount(p.universeId, p.playerId, false)}>
                                                    Skip
                                                </button>
                                                <button type="button" className="nx-btn nx-btn-sm nx-btn-primary" onClick={() => handleAcceptPendingAccount(p.universeId, p.playerId, true)}>
                                                    Include
                                                </button>
                                            </div>
                                        </div>
                                    ))}

                                    {shownSyncRows.length === 0 ? (
                                        <div className="nx-panel-body" style={{ textAlign: 'center', fontSize: '12.5px', color: 'var(--nx-text-secondary)' }}>
                                            {q ? (
                                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
                                                    <span>No OGame accounts match &ldquo;{searchQuery}&rdquo;.</span>
                                                    <button type="button" className="nx-btn nx-btn-sm nx-btn-secondary" onClick={() => setSearchQuery('')}>
                                                        Clear filter
                                                    </button>
                                                </div>
                                            ) : accountFilter === 'active' && mergedSyncRows.length > 0 ? (
                                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px' }}>
                                                    <span>No synced universes with recorded logs yet.</span>
                                                    <button type="button" className="nx-btn nx-btn-sm nx-btn-secondary" onClick={() => setAccountFilter('all')}>
                                                        Show all {mergedSyncRows.length} accounts
                                                    </button>
                                                </div>
                                            ) : (
                                                'No OGame accounts detected yet. Open OGame in this browser to register your account.'
                                            )}
                                        </div>
                                    ) : (
                                        <>
                                            <div className="nx-acc-grid-head">
                                                <span>Account</span>
                                                <span className="nx-acc-col-r">Expeditions</span>
                                                <span className="nx-acc-col-r">Discoveries</span>
                                                <span className="nx-acc-col-r">Anomalies</span>
                                                <span className="nx-acc-col-r">Combats</span>
                                                <span className="nx-acc-col-r">Debris</span>
                                                <span />
                                            </div>
                                            <div>
                                                {shownSyncRows.map((row) => {
                                                    const accEnabled = syncConfig.accounts[row.key]?.enabled ?? true;
                                                    const pendingCount = pendingQueueByAccount[row.key] || 0;
                                                    const localExp = row.local?.expeditions ?? 0;
                                                    const localDisc = row.local?.discoveries ?? 0;
                                                    const localAnom = row.local?.anomalies ?? 0;
                                                    const localComb = row.local?.combats ?? 0;
                                                    const localDebris = row.local?.debris ?? 0;
                                                    const cloudExp = row.cloud?.categories?.expeditions?.recordCount ?? 0;
                                                    const cloudDisc = row.cloud?.categories?.discoveries?.recordCount ?? 0;
                                                    const cloudAnom = row.cloud?.categories?.anomalies?.recordCount ?? 0;
                                                    const cloudComb = row.cloud?.categories?.combats?.recordCount ?? 0;
                                                    const cloudDebris = row.cloud?.categories?.debris?.recordCount ?? 0;
                                                    const hasCloud = Boolean(row.cloud);
                                                    const accCursor = syncConfig.accounts[row.key];
                                                    const isCatCaughtUp = (cat: SyncCategory, localVal: number, cloudVal: number) => {
                                                        if (!row.cloud || pendingCount > 0 || !accEnabled) return false;
                                                        const cloudCat = row.cloud.categories?.[cat];
                                                        if (!cloudCat || !accCursor?.bootstrapped?.[cat]) return false;
                                                        if ((accCursor.lastPulledSeqs?.[cat] || 0) < (cloudCat.headSeq || 0)) return false;
                                                        return localVal === cloudVal || (localVal > cloudVal && (cloudCat.hotDeltaCount || 0) > 0);
                                                    };

                                                    if (confirmRemoveCloudKey === row.key) {
                                                        return (
                                                            <div className="nx-setting-row confirming" key={row.key}>
                                                                <div className="nx-confirm-bar">
                                                                    <span>Remove cloud backup for <strong>{row.playerName} ({row.universeName})</strong>? Local browser data stays safe.</span>
                                                                    <div style={{ display: 'flex', gap: '8px' }}>
                                                                        <button type="button" className="nx-btn nx-btn-sm nx-btn-ghost" onClick={() => setConfirmRemoveCloudKey(null)}>
                                                                            Cancel
                                                                        </button>
                                                                        <button type="button" className="nx-btn nx-btn-sm nx-btn-danger-solid" disabled={isSyncingNow} onClick={() => handleRemoveAccountFromCloud(row.universeId, row.playerId)}>
                                                                            Confirm remove
                                                                        </button>
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        );
                                                    }

                                                    return (
                                                        <div className="nx-acc-grid-row" key={row.key}>
                                                            <div className="nx-acc-id-cell">
                                                                <label className="nx-switch">
                                                                    <input
                                                                        type="checkbox"
                                                                        checked={accEnabled}
                                                                        onChange={() => handleToggleAccountSync(row.key)}
                                                                        aria-label={`Toggle Cloud Sync for ${row.playerName} ${row.universeName}`}
                                                                    />
                                                                    <span className="nx-switch-track" />
                                                                </label>
                                                                <div style={{ minWidth: 0 }}>
                                                                    <div className="nx-acc-title-wrap">
                                                                        <span className="nx-acc-title">{row.playerName} · {row.universeName}</span>
                                                                        {pendingCount > 0 && (
                                                                            <span className="nx-tag-current">Pending ({pendingCount})</span>
                                                                        )}
                                                                        {!row.local && row.cloud && (
                                                                            <span className="nx-tag-current">Cloud only</span>
                                                                        )}
                                                                    </div>
                                                                    <div className="nx-acc-uni-id">{row.universeId}</div>
                                                                </div>
                                                            </div>

                                                            <div className="nx-acc-num-col">{renderAlignedCount(localExp, cloudExp, hasCloud, isCatCaughtUp('expeditions', localExp, cloudExp))}</div>
                                                            <div className="nx-acc-num-col">{renderAlignedCount(localDisc, cloudDisc, hasCloud, isCatCaughtUp('discoveries', localDisc, cloudDisc))}</div>
                                                            <div className="nx-acc-num-col">{renderAlignedCount(localAnom, cloudAnom, hasCloud, isCatCaughtUp('anomalies', localAnom, cloudAnom))}</div>
                                                            <div className="nx-acc-num-col">{renderAlignedCount(localComb, cloudComb, hasCloud, isCatCaughtUp('combats', localComb, cloudComb))}</div>
                                                            <div className="nx-acc-num-col">{renderAlignedCount(localDebris, cloudDebris, hasCloud, isCatCaughtUp('debris', localDebris, cloudDebris))}</div>

                                                            <div className="nx-acc-act-col">
                                                                {row.cloud && (
                                                                    <button
                                                                        type="button"
                                                                        className="nx-btn nx-btn-sm nx-btn-ghost"
                                                                        disabled={isSyncingNow}
                                                                        onClick={() => setConfirmRemoveCloudKey(row.key)}
                                                                    >
                                                                        Remove
                                                                    </button>
                                                                )}
                                                            </div>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        </>
                                    )}
                                </div>

                                <div className="nx-panel">
                                    <div className="nx-sub-header" style={{ borderTop: 'none' }}>
                                        <span>Signed-In Browsers ({sessions.length})</span>
                                        <span>Sessions</span>
                                    </div>

                                    <div>
                                        {sessions.map((s) => (
                                            <div className="nx-device-row" key={s.sessionId}>
                                                <div className="nx-device-left">
                                                    <div className="nx-device-icon">
                                                        <Monitor size={14} />
                                                    </div>
                                                    <div>
                                                        <div className="nx-device-name">
                                                            <span>{s.deviceLabel}</span>
                                                            {s.isCurrent && <span className="nx-tag-current">This browser</span>}
                                                        </div>
                                                        <div className="nx-device-time">
                                                            Last active {new Date(s.lastSeenAt).toLocaleString()}
                                                        </div>
                                                    </div>
                                                </div>
                                                {s.isCurrent ? (
                                                    <span style={{ fontSize: '12px', color: 'var(--nx-text-tertiary)' }}>Active session</span>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        className="nx-btn nx-btn-sm nx-btn-ghost"
                                                        disabled={isAuthBusy}
                                                        onClick={() => handleRevokeDevice(s.sessionId)}
                                                    >
                                                        Revoke
                                                    </button>
                                                )}
                                            </div>
                                        ))}
                                    </div>

                                    <div className="nx-panel-footer">
                                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                            <button type="button" className="nx-btn nx-btn-sm nx-btn-secondary" disabled={isAuthBusy} onClick={handleSignOutCurrent}>
                                                Sign out
                                            </button>
                                            <button type="button" className="nx-btn nx-btn-sm nx-btn-ghost" disabled={isAuthBusy} onClick={handleSignOutAll}>
                                                Sign out all browsers
                                            </button>
                                        </div>
                                        <button
                                            type="button"
                                            className="nx-btn nx-btn-sm nx-btn-danger-ghost"
                                            disabled={isAuthBusy}
                                            onClick={() => {
                                                setDeleteConfirmText('');
                                                setShowDeleteModal(true);
                                            }}
                                        >
                                            Delete cloud account
                                        </button>
                                    </div>
                                </div>
                            </div>

                            {/* Right: Sticky Sync Control Tower */}
                            <aside className="nx-cloud-tower">
                                <div className="nx-panel">
                                    <div className="nx-cloud-head" style={{ padding: '14px 16px' }}>
                                        <div className="nx-cloud-id">
                                            {account.picture ? (
                                                <img src={account.picture} alt={account.name} className="nx-avatar-img" />
                                            ) : (
                                                <div className="nx-avatar-fallback">{account.name?.[0]?.toUpperCase() || 'N'}</div>
                                            )}
                                            <div style={{ minWidth: 0 }}>
                                                <div className="nx-cloud-name">{account.name || 'Nexus Cloud'}</div>
                                                <div className="nx-cloud-email">{account.email || 'Zero-Knowledge Cloud Account'}</div>
                                            </div>
                                        </div>
                                        <span className="nx-pill connected">
                                            <span className="nx-dot online" />
                                            Connected
                                        </span>
                                    </div>

                                    {authError && (
                                        <div className="nx-panel-body" style={{ paddingBottom: 0 }}>
                                            <div className="nx-alert error" role="alert">
                                                <span>{authError}</span>
                                                <button type="button" className="nx-btn nx-btn-sm nx-btn-ghost" onClick={() => setAuthError(null)}>
                                                    Dismiss
                                                </button>
                                            </div>
                                        </div>
                                    )}

                                    <CloudSyncE2eePanel
                                        isEncrypted={isE2eeEncrypted}
                                        isUnlocked={isE2eeUnlocked}
                                        hasLegacyAccounts={syncConfig.cachedCloudAccounts.length > 0}
                                        onStatusChanged={() => refreshSyncData(true)}
                                        onToast={(msg) => showToast(msg)}
                                        onError={(msg) => setAuthError(msg)}
                                    />

                                    <div className="nx-tower-section">
                                        {syncConfig.quotas && (
                                            <div className="nx-quota-block">
                                                <div className="nx-quota-row">
                                                    <span>Cloud storage used</span>
                                                    <span className="nx-quota-val">
                                                        {formatStorageSize(syncConfig.quotas.usedStorageBytes)} / {formatStorageSize(syncConfig.quotas.maxStorageBytes)}
                                                    </span>
                                                </div>
                                                <div className="nx-quota-track">
                                                    <div className="nx-quota-fill" style={{ width: `${quotaPct}%` }} />
                                                </div>
                                            </div>
                                        )}
                                        <div className="nx-quota-row" style={{ fontSize: '11.5px', color: 'var(--nx-text-tertiary)' }}>
                                            <span>Last synced</span>
                                            <span className="nx-mono-num">
                                                {isSyncingNow
                                                    ? (syncProgressMsg || 'Syncing...')
                                                    : syncConfig.lastManualSyncAt
                                                        ? new Date(syncConfig.lastManualSyncAt).toLocaleTimeString()
                                                        : 'Ready'}
                                            </span>
                                        </div>
                                        <button
                                            type="button"
                                            className="nx-btn nx-btn-primary"
                                            style={{ width: '100%' }}
                                            disabled={isSyncingNow || cooldownLeft > 0 || (isE2eeEncrypted && !isE2eeUnlocked)}
                                            onClick={handleManualSyncNow}
                                        >
                                            <RefreshCw size={14} className={isSyncingNow ? 'nx-spin' : undefined} />
                                            <span>
                                                {isE2eeEncrypted && !isE2eeUnlocked
                                                    ? 'Unlock Vault to Sync'
                                                    : isSyncingNow
                                                        ? 'Syncing changes...'
                                                        : cooldownLeft > 0
                                                            ? `Sync Now (${cooldownLeft}s)`
                                                            : 'Sync Now'}
                                            </span>
                                        </button>
                                    </div>

                                    <div className="nx-tower-section">
                                        <div className="nx-tower-row">
                                            <span className="nx-setting-label">Sync Mode</span>
                                            <div className="nx-seg" role="tablist">
                                                <button
                                                    type="button"
                                                    className={syncConfig.mode === 'auto' ? 'active' : ''}
                                                    onClick={() => handleToggleSyncMode('auto')}
                                                >
                                                    Automatic
                                                </button>
                                                <button
                                                    type="button"
                                                    className={syncConfig.mode === 'manual' ? 'active' : ''}
                                                    onClick={() => handleToggleSyncMode('manual')}
                                                >
                                                    Manual only
                                                </button>
                                            </div>
                                        </div>
                                        <p className="nx-setting-help">
                                            Automatically backs up new logs every 30s and checks for updates when you open the Dashboard (up to once every 2 minutes).
                                        </p>
                                    </div>

                                    <div className="nx-tower-section">
                                        <div className="nx-tower-row" style={{ alignItems: 'flex-start' }}>
                                            <div>
                                                <div className="nx-setting-label">Auto-include new accounts</div>
                                                <p className="nx-setting-help">Automatically turn on Cloud Sync when you open a new OGame universe.</p>
                                            </div>
                                            <label className="nx-switch" style={{ marginTop: '2px' }}>
                                                <input
                                                    type="checkbox"
                                                    checked={syncConfig.autoIncludeNewAccounts}
                                                    onChange={(e) =>
                                                        updateCloudSyncConfig((prev) => ({ ...prev, autoIncludeNewAccounts: e.target.checked }))
                                                    }
                                                />
                                                <span className="nx-switch-track" />
                                            </label>
                                        </div>
                                    </div>

                                    <div className="nx-tower-section">
                                        <div>
                                            <div className="nx-setting-label">Synced categories</div>
                                            <p className="nx-setting-help">Choose which mission logs sync to your Nexus Cloud account.</p>
                                        </div>
                                        <div className="nx-sync-cat-grid">
                                            {([
                                                { id: 'expeditions', label: 'Expeditions' },
                                                { id: 'discoveries', label: 'Discoveries' },
                                                { id: 'anomalies', label: 'Anomalies' },
                                                { id: 'combats', label: 'Combats' },
                                                { id: 'debris', label: 'Debris' },
                                            ] as Array<{ id: SyncCategory; label: string }>).map((cat) => {
                                                const isEnabled = Boolean(syncConfig.categories[cat.id]);
                                                return (
                                                    <button
                                                        key={cat.id}
                                                        type="button"
                                                        role="switch"
                                                        aria-checked={isEnabled}
                                                        className={`nx-cat-card ${isEnabled ? 'active' : ''}`}
                                                        onClick={() => handleToggleCategory(cat.id)}
                                                    >
                                                        <span className="nx-cat-card-label">{cat.label}</span>
                                                        <span className="nx-cat-switch" aria-hidden="true">
                                                            <span className="nx-cat-switch-thumb" />
                                                        </span>
                                                    </button>
                                                );
                                            })}
                                        </div>
                                    </div>

                                    <div className="nx-tower-section">
                                        <div>
                                            <div className="nx-setting-label">Support Cloud Hosting</div>
                                            <p className="nx-setting-help">
                                                Cloud Sync is free for everyone, but server &amp; storage costs add up. If it&apos;s useful to you, a coffee helps keep it running.
                                            </p>
                                        </div>
                                        <a
                                            href="https://ko-fi.com/W0M821KSSE"
                                            target="_blank"
                                            rel="noopener noreferrer"
                                            className="nx-kofi-btn"
                                            aria-label="Buy Me a Coffee at ko-fi.com"
                                        >
                                            <img
                                                height="32"
                                                src="https://storage.ko-fi.com/cdn/kofi2.png?v=6"
                                                alt="Buy Me a Coffee at ko-fi.com"
                                            />
                                        </a>
                                    </div>
                                </div>
                            </aside>
                        </div>
                    ) : account ? (
                        <div className="nx-panel">
                            <div className="nx-cloud-head">
                                <div className="nx-cloud-id">
                                    {account.picture ? (
                                        <img src={account.picture} alt={account.name} className="nx-avatar-img" />
                                    ) : (
                                        <div className="nx-avatar-fallback">{account.name?.[0]?.toUpperCase() || 'N'}</div>
                                    )}
                                    <div style={{ minWidth: 0 }}>
                                        <div className="nx-cloud-name">{account.name || 'Nexus Cloud'}</div>
                                        <div className="nx-cloud-email">{account.email || 'Zero-Knowledge Cloud Account'}</div>
                                    </div>
                                </div>
                                <span className="nx-pill connected">
                                    <span className="nx-dot online" />
                                    Connected
                                </span>
                            </div>

                            {authError && (
                                <div className="nx-panel-body" style={{ paddingBottom: 0 }}>
                                    <div className="nx-alert error" role="alert">
                                        <span>{authError}</span>
                                        <button type="button" className="nx-btn nx-btn-sm nx-btn-ghost" onClick={() => setAuthError(null)}>
                                            Dismiss
                                        </button>
                                    </div>
                                </div>
                            )}

                            <div className="nx-panel-body" style={{ borderBottom: '1px solid var(--nx-border-hairline)' }}>
                                {isE2eeEncrypted && !isE2eeUnlocked ? (
                                    <CloudSyncE2eePanel
                                        onboardingMode
                                        isEncrypted
                                        isUnlocked={false}
                                        hasLegacyAccounts={syncConfig.cachedCloudAccounts.length > 0}
                                        onStatusChanged={() => refreshSyncData(true)}
                                        onToast={(msg) => showToast(msg)}
                                        onError={(msg) => setAuthError(msg)}
                                    />
                                ) : (
                                    <>
                                        <div style={{ fontSize: '13.5px', fontWeight: 600, marginBottom: '4px' }}>
                                            Enable Encrypted Cloud Sync
                                        </div>
                                        <p style={{ margin: '0 0 14px', fontSize: '12.5px', color: 'var(--nx-text-secondary)', lineHeight: 1.5 }}>
                                            Sync Expeditions, Lifeform Discoveries, Anomalies (including Orion scanner history), Combat Reports, and Debris Harvests across your browsers using client-side <strong>AES-256-GCM</strong> encryption. Game cookies, inbox text, and raw combat HTML never leave your device.
                                        </p>

                                        <div style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--nx-text-secondary)', marginBottom: '8px' }}>
                                            Categories to sync
                                        </div>
                                        <div className="nx-sync-modules" style={{ marginBottom: '14px' }}>
                                            {([
                                                { id: 'expeditions', label: 'Expeditions' },
                                                { id: 'discoveries', label: 'Lifeform Discoveries' },
                                                { id: 'anomalies', label: 'Anomalies & Orion' },
                                                { id: 'combats', label: 'Combat Reports' },
                                                { id: 'debris', label: 'Debris Harvests' },
                                            ] as Array<{ id: SyncCategory; label: string }>).map((cat) => (
                                                <button
                                                    key={cat.id}
                                                    type="button"
                                                    className={`nx-mod-chip ${optInCategories[cat.id] ? 'active' : ''}`}
                                                    onClick={() => setOptInCategories((prev) => ({ ...prev, [cat.id]: !prev[cat.id] }))}
                                                >
                                                    <span>{cat.label}</span>
                                                </button>
                                            ))}
                                        </div>

                                        {mergedSyncRows.length > 0 && (
                                            <>
                                                <div style={{ fontSize: '11.5px', fontWeight: 600, color: 'var(--nx-text-secondary)', marginBottom: '8px' }}>
                                                    Accounts to include ({Object.values(optInSelectedAccounts).filter(Boolean).length} selected)
                                                </div>
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '16px' }}>
                                                    {mergedSyncRows.map((row) => (
                                                        <label className="nx-optin-row" key={row.key}>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
                                                                <input
                                                                    type="checkbox"
                                                                    checked={optInSelectedAccounts[row.key] ?? false}
                                                                    onChange={(e) =>
                                                                        setOptInSelectedAccounts((prev) => ({ ...prev, [row.key]: e.target.checked }))
                                                                    }
                                                                />
                                                                <div>
                                                                    <div style={{ fontSize: '13px', fontWeight: 500 }}>
                                                                        {row.playerName} <span style={{ color: 'var(--nx-text-tertiary)' }}>· {row.universeName}</span>
                                                                    </div>
                                                                    <div className="nx-sync-acc-counts">
                                                                        Expeditions {row.local?.expeditions || 0} · Discoveries {row.local?.discoveries || 0} · Anomalies {row.local?.anomalies || 0} · Combats {row.local?.combats || 0} · Debris {row.local?.debris || 0}
                                                                        {row.cloud ? `  |  Cloud: ${row.cloud.categories.expeditions?.recordCount || 0} / ${row.cloud.categories.discoveries?.recordCount || 0} / ${row.cloud.categories.anomalies?.recordCount || 0} / ${row.cloud.categories.combats?.recordCount || 0} / ${row.cloud.categories.debris?.recordCount || 0}` : ''}
                                                                    </div>
                                                                </div>
                                                            </div>
                                                        </label>
                                                    ))}
                                                </div>
                                            </>
                                        )}

                                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                                            <CloudSyncE2eePanel
                                                onboardingMode
                                                isEncrypted={false}
                                                isUnlocked
                                                hasLegacyAccounts={syncConfig.cachedCloudAccounts.length > 0}
                                                onboardingSelection={{
                                                    categories: optInCategories,
                                                    accounts: optInSelectedAccounts,
                                                }}
                                                setupDisabled={isSyncingNow || !Object.values(optInCategories).some(Boolean)}
                                                onStatusChanged={() => refreshSyncData(true)}
                                                onToast={(msg) => showToast(msg)}
                                                onError={(msg) => setAuthError(msg)}
                                            />
                                            {syncConfig.cachedCloudAccounts.length > 0 && syncConfig.e2ee?.legacyV0Allowed !== false && (
                                                <button
                                                    type="button"
                                                    className="nx-text-link"
                                                    disabled={isSyncingNow || !Object.values(optInCategories).some(Boolean)}
                                                    onClick={handleEnableCloudSync}
                                                >
                                                    {isSyncingNow ? (syncProgressMsg || 'Syncing...') : 'Or enable Standard Sync (v0) without upgrading yet'}
                                                </button>
                                            )}
                                        </div>
                                    </>
                                )}
                            </div>

                            <div className="nx-sub-header">
                                <span>Signed-In Browsers ({sessions.length})</span>
                            </div>
                            <div>
                                {sessions.map((s) => (
                                    <div className="nx-device-row" key={s.sessionId}>
                                        <div className="nx-device-left">
                                            <div className="nx-device-icon">
                                                <Monitor size={14} />
                                            </div>
                                            <div>
                                                <div className="nx-device-name">
                                                    <span>{s.deviceLabel}</span>
                                                    {s.isCurrent && <span className="nx-tag-current">This browser</span>}
                                                </div>
                                                <div className="nx-device-time">
                                                    Last active {new Date(s.lastSeenAt).toLocaleString()}
                                                </div>
                                            </div>
                                        </div>
                                        {s.isCurrent ? (
                                            <span style={{ fontSize: '12px', color: 'var(--nx-text-tertiary)' }}>Active session</span>
                                        ) : (
                                            <button
                                                type="button"
                                                className="nx-btn nx-btn-sm nx-btn-ghost"
                                                disabled={isAuthBusy}
                                                onClick={() => handleRevokeDevice(s.sessionId)}
                                            >
                                                Revoke
                                            </button>
                                        )}
                                    </div>
                                ))}
                            </div>

                            <div className="nx-panel-footer">
                                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                                    <button type="button" className="nx-btn nx-btn-sm nx-btn-secondary" disabled={isAuthBusy} onClick={handleSignOutCurrent}>
                                        Sign out
                                    </button>
                                    <button type="button" className="nx-btn nx-btn-sm nx-btn-ghost" disabled={isAuthBusy} onClick={handleSignOutAll}>
                                        Sign out all browsers
                                    </button>
                                </div>
                                <button
                                    type="button"
                                    className="nx-btn nx-btn-sm nx-btn-danger-ghost"
                                    disabled={isAuthBusy}
                                    onClick={() => {
                                        setDeleteConfirmText('');
                                        setShowDeleteModal(true);
                                    }}
                                >
                                    Delete cloud account
                                </button>
                            </div>
                        </div>
                    ) : (
                        <div className="nx-panel">
                            <div className="nx-cloud-head">
                                <div>
                                    <div className="nx-cloud-name">Google Identity</div>
                                    <div className="nx-cloud-email">Optional — Nexus runs 100% locally until you sign in</div>
                                </div>
                                <span className="nx-pill local">
                                    <span className="nx-dot offline" />
                                    Local only
                                </span>
                            </div>

                            <div className="nx-panel-body">
                                {authError && (
                                    <div className="nx-alert error" role="alert">
                                        <span>{authError}</span>
                                        <button type="button" className="nx-btn nx-btn-sm nx-btn-ghost" onClick={() => setAuthError(null)}>
                                            Dismiss
                                        </button>
                                    </div>
                                )}

                                {authNotice && !authError && (
                                    <div className="nx-alert info">
                                        <span>{authNotice}</span>
                                    </div>
                                )}

                                <div className="nx-privacy-grid">
                                    <div className="nx-privacy-box stored">
                                        <strong>
                                            <ShieldCheck size={13} /> Stored on Nexus Cloud
                                        </strong>
                                        Salted hash of your Google ID, end-to-end encrypted gameplay backups (AES-256-GCM), browser label, and hashed session token. Your Google email, name, and avatar stay local.
                                    </div>
                                    <div className="nx-privacy-box never">
                                        <strong>
                                            <Lock size={13} /> Never leaves your browser
                                        </strong>
                                        OGame passwords, Gameforge cookies, fleets, or messages.
                                    </div>
                                </div>

                                {showInlineConsent ? (
                                    <div className="nx-consent-box">
                                        <div style={{ fontSize: '13px', fontWeight: 600 }}>Confirm privacy &amp; consent before connecting</div>
                                        <label className="nx-consent-check">
                                            <input
                                                type="checkbox"
                                                checked={consentChecked}
                                                onChange={(e) => setConsentChecked(e.target.checked)}
                                            />
                                            <span>
                                                I consent to linking my Google profile and device session with OGame Nexus Cloud. I can sign out or delete my cloud account at any time.
                                            </span>
                                        </label>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                                            <button
                                                type="button"
                                                className="nx-btn-google"
                                                disabled={!consentChecked || isAuthBusy}
                                                onClick={handleConsentContinue}
                                            >
                                                <GoogleGMark />
                                                <span>{isAuthBusy ? 'Connecting...' : 'Continue with Google'}</span>
                                            </button>
                                            <button type="button" className="nx-btn nx-btn-ghost" onClick={() => setShowInlineConsent(false)}>
                                                Cancel
                                            </button>
                                        </div>
                                    </div>
                                ) : (
                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
                                        <button
                                            type="button"
                                            className="nx-btn-google"
                                            disabled={isAuthBusy}
                                            onClick={() => openConsentFlow('pkce')}
                                        >
                                            <GoogleGMark />
                                            <span>{isAuthBusy ? 'Connecting...' : 'Sign in with Google'}</span>
                                        </button>
                                        <button
                                            type="button"
                                            className="nx-text-link"
                                            onClick={() => {
                                                if (showFallbackPanel) {
                                                    setShowFallbackPanel(false);
                                                } else {
                                                    openConsentFlow('fallback');
                                                }
                                            }}
                                        >
                                            {showFallbackPanel ? 'Hide browser code sign-in' : 'Opera, Edge, or dev build? Use code'}
                                        </button>
                                    </div>
                                )}

                                {showFallbackPanel && (
                                    <div className="nx-fallback-box">
                                        <div style={{ fontSize: '12.5px', color: 'var(--nx-text-secondary)' }}>
                                            Open Google Sign-In in a separate tab, copy the 8-character code shown there, and verify within 2 minutes.
                                        </div>
                                        <div>
                                            <a
                                                href={fallbackStartUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="nx-btn nx-btn-sm nx-btn-secondary"
                                                style={{ textDecoration: 'none' }}
                                            >
                                                <ExternalLink size={13} />
                                                <span>Open Google Sign-In tab</span>
                                            </a>
                                        </div>
                                        <div className="nx-code-row">
                                            <input
                                                type="text"
                                                className="nx-code-input"
                                                value={fallbackCode}
                                                onChange={(e) => setFallbackCode(e.target.value.toUpperCase())}
                                                placeholder="XXXX-XXXX"
                                                maxLength={12}
                                            />
                                            <button
                                                type="button"
                                                className="nx-btn nx-btn-primary"
                                                disabled={isAuthBusy || !fallbackCode.trim()}
                                                onClick={handleRedeemFallbackCode}
                                            >
                                                <KeyRound size={14} />
                                                <span>Verify code</span>
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </section>
            )}

            {/* 2. ECONOMY & RATIOS TAB */}
            {activeSection === 'economy' && (
                <section className="nx-section-block" id="nx-sec-economy" data-section="economy">
                    <div className="nx-section-head">
                        <h2 className="nx-section-title">{t('settings.marketRates')}</h2>
                        <p className="nx-section-desc">{t('settings.marketRatesDesc')}</p>
                    </div>

                    <div className="nx-panel">
                        <div className="nx-rates-grid">
                            <label className="nx-rate-box">
                                <span className="nx-rate-label">
                                    <span className="nx-res-dot metal" />
                                    {t('settings.metalRate')}
                                </span>
                                <input
                                    className="nx-rate-input"
                                    type="number"
                                    step="0.1"
                                    min="0.1"
                                    value={rates.metal}
                                    onChange={(e) => setRates({ ...rates, metal: parseFloat(e.target.value) || 0 })}
                                />
                            </label>
                            <label className="nx-rate-box">
                                <span className="nx-rate-label">
                                    <span className="nx-res-dot crystal" />
                                    {t('settings.crystalRate')}
                                </span>
                                <input
                                    className="nx-rate-input"
                                    type="number"
                                    step="0.1"
                                    min="0.1"
                                    value={rates.crystal}
                                    onChange={(e) => setRates({ ...rates, crystal: parseFloat(e.target.value) || 0 })}
                                />
                            </label>
                            <label className="nx-rate-box">
                                <span className="nx-rate-label">
                                    <span className="nx-res-dot deut" />
                                    {t('settings.deuteriumRate')}
                                </span>
                                <input
                                    className="nx-rate-input"
                                    type="number"
                                    step="0.1"
                                    min="0.1"
                                    value={rates.deuterium}
                                    onChange={(e) => setRates({ ...rates, deuterium: parseFloat(e.target.value) || 0 })}
                                />
                            </label>
                        </div>

                        <div className="nx-msu-preview">
                            <span>1M Metal + 1M Crystal + 1M Deuterium</span>
                            <span className="nx-msu-formula">= {msuPreview}M MSU</span>
                        </div>

                        <div className="nx-panel-footer">
                            <div className="nx-preset-row">
                                <span style={{ fontSize: '12px', color: 'var(--nx-text-tertiary)', marginRight: '2px' }}>Presets:</span>
                                <button
                                    type="button"
                                    className={`nx-preset-chip ${isPreset(3, 2, 1) ? 'active' : ''}`}
                                    onClick={() => setRates({ metal: 3, crystal: 2, deuterium: 1 })}
                                >
                                    3 : 2 : 1
                                </button>
                                <button
                                    type="button"
                                    className={`nx-preset-chip ${isPreset(2.5, 1.5, 1) ? 'active' : ''}`}
                                    onClick={() => setRates({ metal: 2.5, crystal: 1.5, deuterium: 1 })}
                                >
                                    2.5 : 1.5 : 1
                                </button>
                                <button
                                    type="button"
                                    className={`nx-preset-chip ${isPreset(2, 1, 1) ? 'active' : ''}`}
                                    onClick={() => setRates({ metal: 2, crystal: 1, deuterium: 1 })}
                                >
                                    2 : 1 : 1
                                </button>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                {ratesDirty && (
                                    <button type="button" className="nx-btn nx-btn-sm nx-btn-ghost" onClick={() => setRates({ ...savedRates })}>
                                        Discard
                                    </button>
                                )}
                                <button
                                    type="button"
                                    className={`nx-btn nx-btn-sm ${ratesDirty ? 'nx-btn-primary' : 'nx-btn-secondary'}`}
                                    disabled={!ratesDirty || isSavingRates}
                                    onClick={saveRates}
                                >
                                    {isSavingRates ? 'Saving...' : ratesDirty ? t('settings.saveRates') : 'Saved'}
                                </button>
                            </div>
                        </div>
                    </div>
                </section>
            )}

            {/* 3. TOOLS & DISPLAY TAB */}
            {activeSection === 'tools' && (
                <section className="nx-section-block" id="nx-sec-tools" data-section="tools">
                    <div className="nx-section-head">
                        <h2 className="nx-section-title">{t('settings.toolPreferences')}</h2>
                        <p className="nx-section-desc">{t('settings.toolPreferencesDesc')}</p>
                    </div>

                    {!showScrapRow && toolRows.length === 0 ? (
                        <div className="nx-empty-search">
                            No tool preferences match &ldquo;<strong>{searchQuery}</strong>&rdquo;.{' '}
                            <button type="button" className="nx-text-link" onClick={() => setSearchQuery('')}>Clear filter</button>
                        </div>
                    ) : (
                        <div className="nx-panel">
                            {showScrapRow && (
                                <div className="nx-setting-row">
                                    <div className="nx-setting-meta">
                                        <div className="nx-setting-label">{t('settings.defaultScrapPercent')}</div>
                                        <p className="nx-setting-help">{t('settings.defaultScrapPercentDesc')}</p>
                                    </div>
                                    <div className="nx-input-wrap">
                                        <input
                                            type="number"
                                            min="0"
                                            max="100"
                                            value={scrapPercent}
                                            onChange={(e) => saveScrapPercent(parseInt(e.target.value, 10))}
                                            aria-label={t('settings.defaultScrapPercent')}
                                        />
                                        <span className="nx-unit">%</span>
                                    </div>
                                </div>
                            )}

                            {toolRows.map((item) => (
                                <div className="nx-setting-row" key={item.key}>
                                    <div className="nx-setting-meta">
                                        <div className="nx-setting-label">{item.title}</div>
                                        <p className="nx-setting-help">{item.desc}</p>
                                    </div>
                                    <label className="nx-switch">
                                        <input
                                            type="checkbox"
                                            checked={item.checked}
                                            onChange={(e) => item.onChange(e.target.checked)}
                                        />
                                        <span className="nx-switch-track" />
                                    </label>
                                </div>
                            ))}
                        </div>
                    )}
                </section>
            )}

            {/* 4. DATA & RESET TAB */}
            {activeSection === 'data' && (
                <section className="nx-section-block" id="nx-sec-data" data-section="data" style={{ display: 'flex', flexDirection: 'column', gap: '28px' }}>
                    {!showOnboardingPanel && dangerRows.length === 0 && (
                        <div className="nx-empty-search">
                            No data or reset settings match &ldquo;<strong>{searchQuery}</strong>&rdquo;.{' '}
                            <button type="button" className="nx-text-link" onClick={() => setSearchQuery('')}>Clear filter</button>
                        </div>
                    )}

                    {showOnboardingPanel && (
                        <div>
                            <div className="nx-section-head">
                                <h2 className="nx-section-title">Onboarding &amp; Guides</h2>
                                <p className="nx-section-desc">Re-open introductory guides without touching tracked game logs.</p>
                            </div>
                            <div className="nx-panel">
                                <div className="nx-setting-row">
                                    <div className="nx-setting-meta">
                                        <div className="nx-setting-label">{t('settings.resetWelcomeModal')}</div>
                                        <p className="nx-setting-help">Show the getting-started tour on your next Dashboard visit.</p>
                                    </div>
                                    <button type="button" className="nx-btn nx-btn-sm nx-btn-ghost" onClick={resetWelcomeModal}>
                                        Show again
                                    </button>
                                </div>
                                <div className="nx-setting-row">
                                    <div className="nx-setting-meta">
                                        <div className="nx-setting-label">{t('settings.resetUpdateModal')}</div>
                                        <p className="nx-setting-help">Re-open the latest release notes and feature highlights popup.</p>
                                    </div>
                                    <button type="button" className="nx-btn nx-btn-sm nx-btn-ghost" onClick={resetChangelogModal}>
                                        Show again
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    {dangerRows.length > 0 && (
                        <div>
                            <div className="nx-section-head">
                                <h2 className="nx-section-title danger">{t('settings.dataManagementTitle')}</h2>
                                <p className="nx-section-desc">{t('settings.dataManagementDesc')}</p>
                            </div>
                            <div className="nx-danger-panel">
                                <div className="nx-sub-header" style={{ borderTop: 'none', color: 'var(--nx-danger)' }}>
                                    <span>Local Browser Storage · IndexedDB Only</span>
                                </div>
                                {dangerRows.map((d) => renderClearRow(d.key, d.label, d.desc))}
                            </div>
                        </div>
                    )}
                </section>
            )}

            {/* Delete Cloud Account Modal */}
            {signOutWarningMode && (
                <div
                    role="dialog"
                    aria-modal="true"
                    style={{
                        position: 'fixed',
                        inset: 0,
                        background: 'rgba(2, 6, 14, 0.78)',
                        backdropFilter: 'blur(4px)',
                        zIndex: 9999,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        padding: '20px',
                    }}
                >
                    <div
                        style={{
                            width: '100%',
                            maxWidth: '440px',
                            background: 'var(--nx-surface, #0c1526)',
                            border: '1px solid rgba(251, 191, 36, 0.45)',
                            borderRadius: '14px',
                            padding: '22px',
                            boxShadow: '0 24px 60px rgba(0, 0, 0, 0.65)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '14px',
                        }}
                    >
                        <h3 style={{ margin: 0, fontSize: '16px', color: '#fff' }}>
                            Save Your Recovery Key First
                        </h3>
                        <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.5, color: '#cbd5e1' }}>
                            Signing out removes your encryption key from this browser. Make sure you saved your{' '}
                            <code>NX-</code> recovery key — you will need it to unlock Cloud Sync when you sign back in.
                        </p>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                            <button
                                type="button"
                                className="nx-btn nx-btn-ghost nx-btn-sm"
                                onClick={() => setSignOutWarningMode(null)}
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                className="nx-btn nx-btn-primary nx-btn-sm"
                                onClick={async () => {
                                    const mode = signOutWarningMode;
                                    setSignOutWarningMode(null);
                                    if (mode === 'all') await performSignOutAll();
                                    else await performSignOutCurrent();
                                }}
                            >
                                I have my key — Sign Out
                            </button>
                        </div>
                    </div>
                </div>
            )}
            {showDeleteModal && (
                <div className="nx-modal-backdrop" onClick={() => setShowDeleteModal(false)}>
                    <div className="nx-modal-card" onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '8px' }}>
                            <AlertTriangle size={18} color="#f87171" />
                            <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 600 }}>Delete Cloud Account?</h3>
                        </div>
                        <p style={{ margin: '0 0 14px', fontSize: '13px', color: 'var(--nx-text-secondary)', lineHeight: 1.5 }}>
                            This permanently deletes your Nexus Cloud profile and revokes all active device sessions. Your local browser data will NOT be deleted.
                        </p>
                        <input
                            type="text"
                            className="nx-modal-input"
                            value={deleteConfirmText}
                            onChange={(e) => setDeleteConfirmText(e.target.value)}
                            placeholder="Type DELETE to confirm"
                            autoFocus
                        />
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                            <button type="button" className="nx-btn nx-btn-ghost" onClick={() => setShowDeleteModal(false)}>
                                Cancel
                            </button>
                            <button
                                type="button"
                                className="nx-btn nx-btn-danger-solid"
                                disabled={isAuthBusy || deleteConfirmText.trim().toUpperCase() !== 'DELETE'}
                                onClick={handleDeleteCloudAccount}
                            >
                                Delete permanently
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Subtle Status Toast */}
            {toastMessage && (
                <div className="nx-toast" role="status" aria-live="polite">
                    <Check size={14} color="#22d3ee" />
                    <span>{toastMessage}</span>
                </div>
            )}
        </div>
    );
};

export default Settings;
