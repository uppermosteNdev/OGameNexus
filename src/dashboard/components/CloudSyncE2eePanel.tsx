import React, { useState, useRef } from 'react';
import { Lock, ShieldCheck, ShieldAlert, KeyRound, Download, Copy, Check, RefreshCw, AlertTriangle } from 'lucide-react';
import {
  RECOVERY_KEY_FILENAME,
  buildRecoveryKeyFileText,
  generateRecoveryKey,
  normalizeRecoveryKey,
} from '../../utils/cloudSyncCrypto';
import {
  enableOrUpgradeE2ee,
  unlockE2eeVault,
  rotateE2eeRecoveryKey,
  resetEncryptedCloudVault,
} from '../../utils/cloudSyncClient';
import { runManualCloudSyncAll } from '../../background/cloudSyncScheduler';
import { SyncCategory } from '../../utils/cloudSyncMerge';

interface CloudSyncE2eePanelProps {
  isEncrypted: boolean;
  isUnlocked: boolean;
  hasLegacyAccounts: boolean;
  onboardingMode?: boolean;
  onboardingSelection?: {
    categories: Record<SyncCategory, boolean>;
    accounts: Record<string, boolean>;
  };
  setupDisabled?: boolean;
  onStatusChanged: () => Promise<void>;
  onToast: (msg: string) => void;
  onError: (msg: string | null) => void;
}

function downloadKeyFile(key: string) {
  const text = buildRecoveryKeyFileText(key);
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = RECOVERY_KEY_FILENAME;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

const modalBackdropStyle: React.CSSProperties = {
  position: 'fixed',
  inset: 0,
  background: 'rgba(2, 6, 14, 0.78)',
  backdropFilter: 'blur(4px)',
  zIndex: 9999,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '20px',
};

const modalCardStyle: React.CSSProperties = {
  width: '100%',
  maxWidth: '480px',
  background: 'var(--nx-surface, #0c1526)',
  border: '1px solid var(--nx-border-strong, rgba(148, 163, 184, 0.25))',
  borderRadius: '14px',
  padding: '22px',
  boxShadow: '0 24px 60px rgba(0, 0, 0, 0.65)',
  display: 'flex',
  flexDirection: 'column',
  gap: '14px',
};

const keyBoxStyle: React.CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  fontSize: '14px',
  fontWeight: 700,
  letterSpacing: '0.3px',
  color: '#00f2ff',
  background: 'rgba(0, 242, 255, 0.08)',
  border: '1px solid rgba(0, 242, 255, 0.35)',
  borderRadius: '10px',
  padding: '12px 14px',
  wordBreak: 'break-word',
  textAlign: 'center',
  userSelect: 'all',
};

export const CloudSyncE2eePanel: React.FC<CloudSyncE2eePanelProps> = ({
  isEncrypted,
  isUnlocked,
  hasLegacyAccounts,
  onboardingMode = false,
  onboardingSelection,
  setupDisabled = false,
  onStatusChanged,
  onToast,
  onError,
}) => {
  const [modalMode, setModalMode] = useState<null | 'setup' | 'rotate' | 'reset'>(null);
  const [generatedKey, setGeneratedKey] = useState('');
  const [savedChecked, setSavedChecked] = useState(false);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progressMsg, setProgressMsg] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  // Unlock / Rotate / Reset inputs
  const [unlockInput, setUnlockInput] = useState('');
  const [currentKeyInput, setCurrentKeyInput] = useState('');
  const [resetConfirmText, setResetConfirmText] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const rotateFileInputRef = useRef<HTMLInputElement | null>(null);

  const openModal = (mode: 'setup' | 'rotate' | 'reset') => {
    setGeneratedKey(generateRecoveryKey());
    setSavedChecked(false);
    setCopied(false);
    setCurrentKeyInput('');
    setResetConfirmText('');
    setLocalError(null);
    setProgressMsg('');
    setModalMode(mode);
  };

  const handleCopyKey = async (key: string) => {
    try {
      await navigator.clipboard.writeText(key);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setLocalError('Could not copy automatically — please select and copy the key.');
    }
  };

  const handleFileLoad = async (e: React.ChangeEvent<HTMLInputElement>, target: 'unlock' | 'rotate') => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const norm = normalizeRecoveryKey(text);
      if (!norm) {
        setLocalError('Could not find a valid 6-word NX- recovery key inside that file.');
        return;
      }
      setLocalError(null);
      if (target === 'unlock') setUnlockInput(norm);
      else setCurrentKeyInput(norm);
    } catch {
      setLocalError('Failed to read key file.');
    }
  };

  const handleUnlock = async () => {
    setBusy(true);
    setLocalError(null);
    onError(null);
    try {
      await unlockE2eeVault(unlockInput, { enableSync: onboardingMode });
      setUnlockInput('');
      setProgressMsg('Syncing encrypted vault...');
      const syncRes = await runManualCloudSyncAll().catch((err: any) => ({
        syncedCount: 0,
        errors: [err?.message || 'Initial sync after unlock failed'],
      }));
      await onStatusChanged();
      if (syncRes.errors.length > 0) {
        onError(syncRes.errors[0]);
        onToast('Vault unlocked — review sync status.');
      } else {
        onToast(
          syncRes.syncedCount > 0
            ? `Encrypted vault unlocked — synced ${syncRes.syncedCount} account${syncRes.syncedCount === 1 ? '' : 's'}.`
            : 'Encrypted Cloud Sync vault unlocked.'
        );
      }
    } catch (err: any) {
      setLocalError(err?.message || 'Incorrect recovery key. Double-check the 6 words and try again.');
    } finally {
      setBusy(false);
      setProgressMsg('');
    }
  };

  const handleConfirmSetup = async () => {
    setBusy(true);
    setLocalError(null);
    onError(null);
    try {
      const res = await enableOrUpgradeE2ee(
        generatedKey,
        (msg) => setProgressMsg(msg),
        onboardingSelection
          ? {
              selectedCategories: onboardingSelection.categories,
              selectedAccounts: onboardingSelection.accounts,
            }
          : undefined
      );
      setModalMode(null);
      await onStatusChanged();
      onToast(
        res.hadLegacyBackup
          ? 'End-to-End Encryption enabled! Legacy plaintext backup wiped.'
          : 'Encrypted Cloud Sync enabled!'
      );
    } catch (err: any) {
      setLocalError(err?.message || 'Failed to enable encryption.');
    } finally {
      setBusy(false);
      setProgressMsg('');
    }
  };

  const handleConfirmRotate = async () => {
    setBusy(true);
    setLocalError(null);
    onError(null);
    try {
      await rotateE2eeRecoveryKey(currentKeyInput, generatedKey);
      setModalMode(null);
      await onStatusChanged();
      onToast('Recovery key rotated successfully.');
    } catch (err: any) {
      setLocalError(err?.message || 'Failed to rotate recovery key.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmReset = async () => {
    setBusy(true);
    setLocalError(null);
    onError(null);
    try {
      await resetEncryptedCloudVault(generatedKey, (msg) => setProgressMsg(msg));
      setModalMode(null);
      await onStatusChanged();
      onToast('Cloud vault reset with new NX- recovery key.');
    } catch (err: any) {
      setLocalError(err?.message || 'Failed to reset cloud vault.');
    } finally {
      setBusy(false);
      setProgressMsg('');
    }
  };

  return (
    <>
      {onboardingMode && !isEncrypted ? (
        <button
          type="button"
          className="nx-btn nx-btn-primary"
          disabled={busy || setupDisabled}
          onClick={() => openModal('setup')}
        >
          <Lock size={14} />
          <span>{hasLegacyAccounts ? 'Enable Encrypted Cloud Sync (Upgrade)' : 'Enable Encrypted Cloud Sync'}</span>
        </button>
      ) : onboardingMode && isEncrypted && !isUnlocked ? (
        <div
          style={{
            padding: '14px',
            borderRadius: '10px',
            border: '1px solid rgba(0, 242, 255, 0.3)',
            background: 'rgba(0, 242, 255, 0.06)',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
            <div style={{ fontSize: '13.5px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Lock size={14} color="#00f2ff" />
              <span>Unlock Your Encrypted Cloud Vault</span>
            </div>
            <span className="nx-pill" style={{ fontSize: '11px', color: '#fbbf24', borderColor: 'rgba(251,191,36,0.4)', background: 'rgba(251,191,36,0.1)' }}>
              Key Required
            </span>
          </div>
          <div style={{ fontSize: '12.5px', lineHeight: 1.5, color: 'var(--nx-text-secondary, #cbd5e1)' }}>
            This Nexus Cloud account uses Zero-Knowledge Encryption. Enter your 6-word <code>NX-</code> recovery key (or load <code>{RECOVERY_KEY_FILENAME}</code>) to unlock and sync your data to this browser.
          </div>
          <input
            type="text"
            value={unlockInput}
            onChange={(e) => {
              setUnlockInput(e.target.value);
              setLocalError(null);
            }}
            placeholder="NX-word1-word2-...-word6"
            spellCheck={false}
            autoComplete="off"
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '9px 12px',
              borderRadius: '8px',
              fontFamily: 'ui-monospace, monospace',
              fontSize: '12px',
              background: 'rgba(2, 6, 14, 0.65)',
              color: '#fff',
              border: '1px solid rgba(148, 163, 184, 0.3)',
              outline: 'none',
            }}
          />
          {progressMsg && !modalMode && (
            <div style={{ fontSize: '12px', color: '#00f2ff', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <RefreshCw size={12} className="nx-spin" /> {progressMsg}
            </div>
          )}
          {localError && !modalMode && (
            <div style={{ fontSize: '12px', color: '#f87171' }}>{localError}</div>
          )}
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button type="button" className="nx-btn nx-btn-primary" disabled={busy || !unlockInput.trim()} onClick={handleUnlock}>
              {busy ? <RefreshCw size={13} className="nx-spin" /> : <KeyRound size={13} />}
              <span>{busy ? (progressMsg || 'Unlocking...') : 'Unlock & Enable Sync'}</span>
            </button>
            <button type="button" className="nx-btn nx-btn-secondary" disabled={busy} onClick={() => fileInputRef.current?.click()}>
              <Download size={13} /> Load .txt
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,text/plain"
              style={{ display: 'none' }}
              onChange={(e) => handleFileLoad(e, 'unlock')}
            />
          </div>
          <button
            type="button"
            style={{
              alignSelf: 'flex-start',
              background: 'none',
              border: 'none',
              padding: '2px 0 0',
              fontSize: '11.5px',
              color: '#94a3b8',
              cursor: 'pointer',
              textDecoration: 'underline',
              textUnderlineOffset: '2px',
            }}
            onClick={() => openModal('reset')}
          >
            Lost your recovery key? Reset Cloud Vault (keeps local browser data)
          </button>
        </div>
      ) : (
      <div className="nx-tower-section" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
        <div className="nx-tower-row" style={{ alignItems: 'center' }}>
          <span className="nx-setting-label" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {isEncrypted && isUnlocked ? (
              <ShieldCheck size={14} color="#34d399" />
            ) : (
              <ShieldAlert size={14} color="#f59e0b" />
            )}
            <span>Encryption</span>
          </span>
          {isEncrypted && isUnlocked ? (
            <span className="nx-pill connected" style={{ fontSize: '11px' }}>
              <Lock size={10} /> End-to-End Encrypted
            </span>
          ) : isEncrypted && !isUnlocked ? (
            <span className="nx-pill" style={{ fontSize: '11px', color: '#fbbf24', borderColor: 'rgba(251,191,36,0.4)', background: 'rgba(251,191,36,0.1)' }}>
              Locked — Key Required
            </span>
          ) : (
            <span className="nx-pill" style={{ fontSize: '11px', color: '#fbbf24', borderColor: 'rgba(251,191,36,0.4)', background: 'rgba(251,191,36,0.1)' }}>
              Standard Sync
            </span>
          )}
        </div>

        {/* v0 -> Upgrade Banner */}
        {!isEncrypted && (
          <div style={{
            padding: '10px 12px',
            borderRadius: '10px',
            border: '1px solid rgba(251, 191, 36, 0.35)',
            background: 'rgba(251, 191, 36, 0.08)',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}>
            <div style={{ fontSize: '12px', lineHeight: 1.45, color: 'var(--nx-text-secondary, #cbd5e1)' }}>
              <strong>Upgrade to Zero-Knowledge Encryption</strong> — encrypt expeditions, combats, and anomalies so nobody (including Nexus admins) can read them.
              {hasLegacyAccounts && (
                <div style={{ marginTop: '4px', fontSize: '11px', color: 'var(--nx-text-tertiary, #94a3b8)' }}>
                  Older devices on v1.3.5 will pause syncing until updated to v1.3.6+.
                </div>
              )}
            </div>
            <button type="button" className="nx-btn nx-btn-primary nx-btn-sm" onClick={() => openModal('setup')}>
              <Lock size={12} /> {hasLegacyAccounts ? 'Upgrade to E2EE' : 'Enable Encrypted Sync'}
            </button>
          </div>
        )}

        {/* v1 + Locked -> Inline Unlock Card */}
        {isEncrypted && !isUnlocked && (
          <div style={{
            padding: '10px 12px',
            borderRadius: '10px',
            border: '1px solid rgba(0, 242, 255, 0.3)',
            background: 'rgba(0, 242, 255, 0.06)',
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
          }}>
            <div style={{ fontSize: '12px', color: 'var(--nx-text-secondary, #cbd5e1)' }}>
              Your local data is safe. Enter your 6-word <code>NX-</code> recovery key to unlock sync on this device.
            </div>
            <input
              type="text"
              value={unlockInput}
              onChange={(e) => {
                setUnlockInput(e.target.value);
                setLocalError(null);
              }}
              placeholder="NX-word1-word2-...-word6"
              spellCheck={false}
              autoComplete="off"
              style={{
                width: '100%',
                boxSizing: 'border-box',
                padding: '8px 10px',
                borderRadius: '8px',
                fontFamily: 'ui-monospace, monospace',
                fontSize: '11.5px',
                background: 'rgba(2, 6, 14, 0.65)',
                color: '#fff',
                border: '1px solid rgba(148, 163, 184, 0.3)',
                outline: 'none',
              }}
            />
            {localError && !modalMode && (
              <div style={{ fontSize: '11.5px', color: '#f87171' }}>{localError}</div>
            )}
            <div style={{ display: 'flex', gap: '6px' }}>
              <button type="button" className="nx-btn nx-btn-primary nx-btn-sm" style={{ flex: 1 }} disabled={busy || !unlockInput.trim()} onClick={handleUnlock}>
                {busy ? <RefreshCw size={12} className="nx-spin" /> : <KeyRound size={12} />}
                <span>{busy ? 'Unlocking...' : 'Unlock Vault'}</span>
              </button>
              <button type="button" className="nx-btn nx-btn-secondary nx-btn-sm" disabled={busy} onClick={() => fileInputRef.current?.click()}>
                <Download size={12} /> Load .txt
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".txt,text/plain"
                style={{ display: 'none' }}
                onChange={(e) => handleFileLoad(e, 'unlock')}
              />
            </div>
            <button
              type="button"
              style={{
                alignSelf: 'flex-start',
                background: 'none',
                border: 'none',
                padding: '2px 0 0',
                fontSize: '11px',
                color: '#94a3b8',
                cursor: 'pointer',
                textDecoration: 'underline',
                textUnderlineOffset: '2px',
              }}
              onClick={() => openModal('reset')}
            >
              Lost your recovery key? Reset Cloud Vault
            </button>
          </div>
        )}

        {/* v1 + Unlocked -> Security Actions */}
        {isEncrypted && isUnlocked && (
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button type="button" className="nx-btn nx-btn-sm nx-btn-ghost" onClick={() => openModal('rotate')}>
              <KeyRound size={12} /> Rotate Recovery Key
            </button>
            <button type="button" className="nx-btn nx-btn-sm nx-btn-danger-ghost" onClick={() => openModal('reset')}>
              Reset Cloud Vault
            </button>
          </div>
        )}
      </div>
      )}

      {/* Modals */}
      {modalMode && (
        <div style={modalBackdropStyle} role="dialog" aria-modal="true">
          <div style={modalCardStyle}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              {modalMode === 'reset' ? (
                <AlertTriangle size={20} color="#f87171" />
              ) : (
                <Lock size={20} color="#00f2ff" />
              )}
              <h3 style={{ margin: 0, fontSize: '16px', color: '#fff' }}>
                {modalMode === 'setup'
                  ? hasLegacyAccounts ? 'Upgrade to Zero-Knowledge Encryption' : 'Set Up Encrypted Cloud Sync'
                  : modalMode === 'rotate'
                    ? 'Rotate Recovery Key'
                    : 'Reset Encrypted Cloud Vault'}
              </h3>
            </div>

            <p style={{ margin: 0, fontSize: '12.5px', lineHeight: 1.5, color: '#94a3b8' }}>
              {modalMode === 'setup' && (
                <>Save this recovery key somewhere safe. <strong>Even Nexus admins cannot read your data</strong> — and cannot recover it if you lose this key.</>
              )}
              {modalMode === 'rotate' && (
                <>Creates a new <code>NX-</code> key and re-wraps your vault without re-uploading data. Your old key will stop working for new devices.</>
              )}
              {modalMode === 'reset' && (
                <>Permanently deletes your encrypted cloud backup and starts fresh with a new <code>NX-</code> key. <strong>Your local data in this browser will NOT be deleted.</strong></>
              )}
            </p>

            {modalMode === 'rotate' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <label style={{ fontSize: '11.5px', color: '#cbd5e1', fontWeight: 600 }}>Current Recovery Key</label>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <input
                    type="text"
                    value={currentKeyInput}
                    onChange={(e) => {
                      setCurrentKeyInput(e.target.value);
                      setLocalError(null);
                    }}
                    placeholder="NX-..."
                    spellCheck={false}
                    autoComplete="off"
                    style={{
                      flex: 1,
                      minWidth: 0,
                      boxSizing: 'border-box',
                      padding: '8px 10px',
                      borderRadius: '8px',
                      fontFamily: 'ui-monospace, monospace',
                      fontSize: '12px',
                      background: 'rgba(2, 6, 14, 0.7)',
                      color: '#fff',
                      border: '1px solid rgba(148, 163, 184, 0.3)',
                    }}
                  />
                  <button
                    type="button"
                    className="nx-btn nx-btn-secondary nx-btn-sm"
                    disabled={busy}
                    onClick={() => rotateFileInputRef.current?.click()}
                  >
                    <Download size={12} /> Load .txt
                  </button>
                  <input
                    ref={rotateFileInputRef}
                    type="file"
                    accept=".txt,text/plain"
                    style={{ display: 'none' }}
                    onChange={(e) => handleFileLoad(e, 'rotate')}
                  />
                </div>
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <label style={{ fontSize: '11.5px', color: '#cbd5e1', fontWeight: 600 }}>
                {modalMode === 'setup' ? 'Your Recovery Key' : 'Your New Recovery Key'}
              </label>
              <div style={keyBoxStyle}>{generatedKey}</div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button type="button" className="nx-btn nx-btn-secondary nx-btn-sm" style={{ flex: 1 }} onClick={() => handleCopyKey(generatedKey)}>
                  {copied ? <Check size={13} color="#34d399" /> : <Copy size={13} />}
                  <span>{copied ? 'Copied!' : 'Copy Key'}</span>
                </button>
                <button type="button" className="nx-btn nx-btn-secondary nx-btn-sm" style={{ flex: 1 }} onClick={() => downloadKeyFile(generatedKey)}>
                  <Download size={13} />
                  <span>Download .txt</span>
                </button>
              </div>
            </div>

            {modalMode === 'reset' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <label style={{ fontSize: '11.5px', color: '#fca5a5', fontWeight: 600 }}>
                  Type <code>RESET</code> to confirm cloud wipe
                </label>
                <input
                  type="text"
                  value={resetConfirmText}
                  onChange={(e) => setResetConfirmText(e.target.value)}
                  placeholder="RESET"
                  autoComplete="off"
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '8px 10px',
                    borderRadius: '8px',
                    background: 'rgba(2, 6, 14, 0.7)',
                    color: '#fff',
                    border: '1px solid rgba(248, 113, 113, 0.45)',
                  }}
                />
              </div>
            )}

            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: '#e2e8f0', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={savedChecked}
                onChange={(e) => setSavedChecked(e.target.checked)}
              />
              <span>I saved my recovery key somewhere safe.</span>
            </label>

            {progressMsg && (
              <div style={{ fontSize: '12px', color: '#00f2ff', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <RefreshCw size={12} className="nx-spin" /> {progressMsg}
              </div>
            )}
            {localError && (
              <div style={{ fontSize: '12px', color: '#f87171' }}>{localError}</div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '4px' }}>
              <button type="button" className="nx-btn nx-btn-ghost nx-btn-sm" disabled={busy} onClick={() => setModalMode(null)}>
                Cancel
              </button>
              {modalMode === 'setup' && (
                <button type="button" className="nx-btn nx-btn-primary nx-btn-sm" disabled={busy || !savedChecked} onClick={handleConfirmSetup}>
                  {busy ? 'Encrypting...' : 'Enable Encrypted Sync'}
                </button>
              )}
              {modalMode === 'rotate' && (
                <button
                  type="button"
                  className="nx-btn nx-btn-primary nx-btn-sm"
                  disabled={busy || !savedChecked || !currentKeyInput.trim()}
                  onClick={handleConfirmRotate}
                >
                  {busy ? 'Rotating...' : 'Rotate Key'}
                </button>
              )}
              {modalMode === 'reset' && (
                <button
                  type="button"
                  className="nx-btn nx-btn-sm"
                  style={{ background: '#dc2626', color: '#fff', border: 'none' }}
                  disabled={busy || !savedChecked || resetConfirmText.trim().toUpperCase() !== 'RESET'}
                  onClick={handleConfirmReset}
                >
                  {busy ? 'Resetting...' : 'Reset Cloud Vault'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
