import React, { useRef, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Cloud,
  Download,
  FileText,
  Info,
  LifeBuoy,
  Lock,
  Palette,
  RefreshCw,
  Scale,
  Server,
  Shield,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { formatBytes } from '../engine/chunking';
import {
  AppSettings,
  CloudAccount,
  CONFLICT_POLICY_LABELS,
  ConflictPolicy,
  FolderPair,
  RowDensity,
  ThemePreference,
} from '../types/sync';
import { isStandalonePWA } from '../services/auth';
import { derivePinDigest } from '../services/crypto';
import { parseImportConfigJson } from '../services/db';
import { isFileSystemAccessSupported } from '../services/localFs';
import { GoogleSignInButton } from './GoogleSignInButton';
import { PWAInstallButton } from './PWAInstallButton';

export type SettingsSectionId =
  | 'accounts'
  | 'synchronization'
  | 'appearance'
  | 'notifications'
  | 'security'
  | 'backup'
  | 'about'
  | 'diagnostics'
  | 'legal';

interface SettingsViewProps {
  initialSection?: SettingsSectionId;
  settings: AppSettings;
  accounts: CloudAccount[];
  pairs: FolderPair[];
  logsCount: number;
  isSigningIn: boolean;
  authError: string | null;
  onClearAuthError: () => void;
  onBack: () => void;
  onUpdateSettings: (next: AppSettings) => void;
  onGoogleSignIn: (forceSelect?: boolean, loginHint?: string) => void;
  onGoogleRedirectSignIn: (forceSelect?: boolean, loginHint?: string) => void;
  onAddWebdavAccount: (url: string, username: string, displayName: string) => void;
  onRemoveAccount: (account: CloudAccount) => void;
  onExportConfig: (passphrase?: string) => void;
  onImportConfig: (
    importedSettings: Omit<AppSettings, 'security'>,
    importedPairs: FolderPair[]
  ) => void;
  onExportDiagnostics: () => void;
  onLockNow: () => void;
  onWipeLocalData: () => void;
}

const CONFIG_ITEMS: Array<{
  id: SettingsSectionId;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'accounts',
    label: 'Cloud Accounts',
    subtitle: 'Google Drive & WebDAV connections',
    icon: Cloud,
  },
  {
    id: 'synchronization',
    label: 'Synchronization',
    subtitle: 'Intervals, chunks, threads & conflicts',
    icon: RefreshCw,
  },
  {
    id: 'appearance',
    label: 'Language and appearance',
    subtitle: 'Theme, language & row density',
    icon: Palette,
  },
  {
    id: 'notifications',
    label: 'Notifications',
    subtitle: 'Sync completion, errors & conflicts',
    icon: Bell,
  },
  {
    id: 'security',
    label: 'Security',
    subtitle: 'Encryption, PIN lock & auto-lock',
    icon: Shield,
  },
  {
    id: 'backup',
    label: 'Backup/Restore settings',
    subtitle: 'Encrypted portable JSON backup',
    icon: Download,
  },
];

const ABOUT_ITEMS: Array<{
  id: SettingsSectionId;
  label: string;
  subtitle: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    id: 'about',
    label: 'About',
    subtitle: 'Version 1.0.0/20261213',
    icon: Info,
  },
  {
    id: 'diagnostics',
    label: 'Support / Diagnostics',
    subtitle: 'Capabilities & anonymized debug logs',
    icon: LifeBuoy,
  },
  {
    id: 'legal',
    label: 'Legal & Licensing',
    subtitle: 'Privacy policy & open source licenses',
    icon: Scale,
  },
];

function isBlockedPrivateHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (lower === 'localhost' || lower === '::1' || lower.endsWith('.local')) return true;
  if (/^127\./.test(lower)) return true;
  if (/^169\.254\./.test(lower)) return true;
  if (/^10\./.test(lower)) return true;
  if (/^192\.168\./.test(lower)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(lower)) return true;
  return false;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  initialSection = 'accounts',
  settings,
  accounts,
  pairs,
  logsCount,
  isSigningIn,
  authError,
  onClearAuthError,
  onBack,
  onUpdateSettings,
  onGoogleSignIn,
  onGoogleRedirectSignIn,
  onAddWebdavAccount,
  onRemoveAccount,
  onExportConfig,
  onImportConfig,
  onExportDiagnostics,
  onLockNow,
  onWipeLocalData,
}) => {
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(initialSection);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  // WebDAV form state
  const [showWebdavForm, setShowWebdavForm] = useState(false);
  const [webdavName, setWebdavName] = useState('');
  const [webdavUrl, setWebdavUrl] = useState('');
  const [webdavUser, setWebdavUser] = useState('');
  const [webdavError, setWebdavError] = useState<string | null>(null);

  // PIN form state
  const [pinDraft, setPinDraft] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [pinSaving, setPinSaving] = useState(false);
  const [pinFeedback, setPinFeedback] = useState<string | null>(null);

  // Encrypted backup export/import state
  const [backupPassphrase, setBackupPassphrase] = useState('');
  const [pendingEncryptedImportRaw, setPendingEncryptedImportRaw] = useState<{
    filename: string;
    raw: string;
  } | null>(null);
  const [importPassphrase, setImportPassphrase] = useState('');
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const [importFeedback, setImportFeedback] = useState<string | null>(null);

  // Notification permission state
  const [notifStatus, setNotifStatus] = useState<string>(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );

  const isMobileViewport = () =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches;

  const selectSection = (id: SettingsSectionId) => {
    setActiveSection(id);
    if (isMobileViewport()) {
      setMobileDetailOpen(true);
    }
  };

  const handleSaveWebdav = (e: React.FormEvent) => {
    e.preventDefault();
    const url = webdavUrl.trim();
    const user = webdavUser.trim();
    const label = webdavName.trim();
    if (!label || !url) {
      setWebdavError('Enter both a server display name and a secure HTTPS WebDAV URL.');
      return;
    }
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:') {
        setWebdavError('Only encrypted HTTPS WebDAV endpoints are allowed.');
        return;
      }
      if (isBlockedPrivateHost(parsed.hostname)) {
        setWebdavError('Loopback or private network metadata addresses are blocked for security.');
        return;
      }
    } catch {
      setWebdavError('Enter a valid URL starting with https://.');
      return;
    }
    onAddWebdavAccount(url, user || 'webdav-user', label);
    setWebdavName('');
    setWebdavUrl('');
    setWebdavUser('');
    setWebdavError(null);
    setShowWebdavForm(false);
  };

  const handleSavePin = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPin = pinDraft.trim();
    if (!/^\d{4,8}$/.test(cleanPin)) {
      setPinFeedback('PIN must be 4 to 8 numeric digits.');
      return;
    }
    if (cleanPin !== pinConfirm.trim()) {
      setPinFeedback('PIN entries do not match.');
      return;
    }
    setPinSaving(true);
    try {
      const pinRecord = await derivePinDigest(cleanPin);
      onUpdateSettings({
        ...settings,
        security: {
          ...settings.security,
          pinEnabled: true,
          pinRecord,
        },
      });
      setPinDraft('');
      setPinConfirm('');
      setPinFeedback('PIN lock saved using PBKDF2-HMAC-SHA256 (210,000 iterations).');
    } finally {
      setPinSaving(false);
    }
  };

  const handleDisablePin = () => {
    onUpdateSettings({
      ...settings,
      security: {
        ...settings.security,
        pinEnabled: false,
        pinRecord: null,
      },
    });
    setPinFeedback('PIN lock disabled.');
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportFeedback(null);
    setPendingEncryptedImportRaw(null);
    setImportPassphrase('');
    try {
      const raw = await file.text();
      const parsed = await parseImportConfigJson(raw);
      onImportConfig(parsed.settings, parsed.pairs);
      setImportFeedback(
        `Restored settings and ${parsed.pairs.length} folder pair(s) from ${file.name}.`
      );
    } catch (err) {
      if (err instanceof Error && err.message === 'PASSPHRASE_REQUIRED') {
        const raw = await file.text();
        setPendingEncryptedImportRaw({ filename: file.name, raw });
        setImportFeedback('This backup is AES-256-GCM encrypted. Enter its passphrase below.');
      } else {
        setImportFeedback(
          err instanceof Error ? err.message : 'Unable to parse configuration file.'
        );
      }
    } finally {
      if (importInputRef.current) importInputRef.current.value = '';
    }
  };

  const handleDecryptPendingImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingEncryptedImportRaw) return;
    try {
      const parsed = await parseImportConfigJson(
        pendingEncryptedImportRaw.raw,
        importPassphrase
      );
      onImportConfig(parsed.settings, parsed.pairs);
      setImportFeedback(
        `Decrypted and restored ${parsed.pairs.length} folder pair(s) from ${pendingEncryptedImportRaw.filename}.`
      );
      setPendingEncryptedImportRaw(null);
      setImportPassphrase('');
    } catch (err) {
      setImportFeedback(
        err instanceof Error ? err.message : 'Unable to decrypt backup file.'
      );
    }
  };

  const handleRequestNotifications = async () => {
    if (typeof Notification === 'undefined') return;
    const perm = await Notification.requestPermission();
    setNotifStatus(perm);
  };

  const renderSectionContent = () => {
    switch (activeSection) {
      case 'accounts':
        return (
          <div className="space-y-5">
            <div>
              <h2 className="text-lg font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                Cloud Accounts
              </h2>
              <p className="mt-1 text-sm text-[#546457] dark:text-[#9AA99D]">
                Link unlimited Google Drive accounts or HTTPS WebDAV servers. OAuth access tokens stay strictly in device memory and are never saved to storage.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <GoogleSignInButton
                onClick={() => onGoogleSignIn(true)}
                disabled={isSigningIn}
                label={isSigningIn ? 'Connecting...' : 'Add Google Drive account'}
              />
              <button
                type="button"
                onClick={() => setShowWebdavForm((v) => !v)}
                className="inline-flex items-center gap-2 rounded-xl border border-[#CED9C7] bg-white px-4 py-2.5 text-sm font-medium text-[#18231A] hover:bg-[#EFF3EA] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
              >
                <Server className="h-4 w-4 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />
                <span>Add WebDAV server</span>
              </button>
              {(isStandalonePWA() || authError) && (
                <button
                  type="button"
                  disabled={isSigningIn}
                  onClick={() => onGoogleRedirectSignIn(true)}
                  className="text-xs font-medium text-[#2E7D32] underline-offset-2 hover:underline disabled:opacity-50 dark:text-[#81C784]"
                >
                  Sign in via redirect (installed phone app)
                </button>
              )}
            </div>

            {authError && (
              <div
                role="alert"
                className="flex items-start justify-between gap-3 rounded-xl border border-[#F2B8B5] bg-[#FDECEB] px-4 py-3 text-xs text-[#8A1C1C] dark:border-[#63292B] dark:bg-[#311819] dark:text-[#FCA5A5]"
              >
                <span className="leading-relaxed">{authError}</span>
                <button
                  type="button"
                  onClick={onClearAuthError}
                  className="shrink-0 font-semibold underline"
                >
                  Dismiss
                </button>
              </div>
            )}

            {showWebdavForm && (
              <form
                onSubmit={handleSaveWebdav}
                className="rounded-xl border border-[#DCE5D5] bg-white p-4 space-y-3 dark:border-[#2C3A32] dark:bg-[#121814]"
              >
                <h3 className="text-sm font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                  HTTPS WebDAV Endpoint
                </h3>
                {webdavError && (
                  <p role="alert" className="text-xs text-[#B3261E] dark:text-[#F28B82]">
                    {webdavError}
                  </p>
                )}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="webdav-name"
                      className="block text-xs font-medium text-[#4A5B4D] dark:text-[#9AA99D]"
                    >
                      Server label
                    </label>
                    <input
                      id="webdav-name"
                      type="text"
                      value={webdavName}
                      onChange={(e) => setWebdavName(e.target.value)}
                      placeholder="Nextcloud / WebDAV"
                      className="mt-1 w-full rounded-lg border border-[#CED9C7] bg-[#F7F9F4] px-3 py-2 text-sm text-[#18231A] dark:border-[#304036] dark:bg-[#19201C] dark:text-[#E6EFE7]"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="webdav-user"
                      className="block text-xs font-medium text-[#4A5B4D] dark:text-[#9AA99D]"
                    >
                      Username
                    </label>
                    <input
                      id="webdav-user"
                      type="text"
                      value={webdavUser}
                      onChange={(e) => setWebdavUser(e.target.value)}
                      placeholder="username"
                      className="mt-1 w-full rounded-lg border border-[#CED9C7] bg-[#F7F9F4] px-3 py-2 text-sm text-[#18231A] dark:border-[#304036] dark:bg-[#19201C] dark:text-[#E6EFE7]"
                    />
                  </div>
                </div>
                <div>
                  <label
                    htmlFor="webdav-url"
                    className="block text-xs font-medium text-[#4A5B4D] dark:text-[#9AA99D]"
                  >
                    WebDAV HTTPS URL
                  </label>
                  <input
                    id="webdav-url"
                    type="url"
                    value={webdavUrl}
                    onChange={(e) => setWebdavUrl(e.target.value)}
                    placeholder="https://cloud.example.com/remote.php/dav/files/user/"
                    className="mt-1 w-full rounded-lg border border-[#CED9C7] bg-[#F7F9F4] px-3 py-2 font-mono text-xs text-[#18231A] dark:border-[#304036] dark:bg-[#19201C] dark:text-[#E6EFE7]"
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setShowWebdavForm(false)}
                    className="rounded-lg border border-[#CED9C7] px-3 py-1.5 text-xs font-medium text-[#18231A] dark:border-[#304036] dark:text-[#E6EFE7]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="rounded-lg bg-[#2E7D32] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#256728]"
                  >
                    Save endpoint
                  </button>
                </div>
              </form>
            )}

            {accounts.length === 0 ? (
              <div className="rounded-xl border border-[#DCE5D5] bg-white p-5 text-center dark:border-[#27322C] dark:bg-[#141B17]">
                <p className="text-sm font-medium text-[#18231A] dark:text-[#E6EFE7]">
                  No cloud accounts connected yet
                </p>
                <p className="mt-1 text-xs text-[#546457] dark:text-[#9AA99D]">
                  Use &ldquo;Add Google Drive account&rdquo; above to sign in securely on your device.
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-[#DCE5D5] rounded-xl border border-[#DCE5D5] bg-white dark:divide-[#27322C] dark:border-[#27322C] dark:bg-[#141B17]">
                {accounts.map((acc) => (
                  <li
                    key={acc.id}
                    className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                        {acc.provider === 'google_drive' ? 'Google Drive' : 'WebDAV'} ·{' '}
                        {acc.displayName}
                      </p>
                      <p className="text-xs text-[#546457] dark:text-[#9AA99D]">
                        {acc.email} · {formatBytes(acc.storageUsedBytes)} of{' '}
                        {formatBytes(acc.storageQuotaBytes)} used
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRemoveAccount(acc)}
                      aria-label={`Remove account ${acc.email}`}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#F2B8B5] px-3 py-1.5 text-xs font-medium text-[#B3261E] hover:bg-[#FDECEB] dark:border-[#63292B] dark:text-[#FCA5A5] dark:hover:bg-[#311819] self-start sm:self-center"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Disconnect</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );

      case 'synchronization':
        return (
          <div className="space-y-5">
            <div>
              <h2 className="text-lg font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                Synchronization
              </h2>
              <p className="mt-1 text-sm text-[#546457] dark:text-[#9AA99D]">
                Configure polling intervals, resumable chunk sizing, concurrency, and conflict policies with zero artificial limits.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div>
                <label
                  htmlFor="setting-interval"
                  className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
                >
                  Autosync polling interval
                </label>
                <select
                  id="setting-interval"
                  value={settings.intervalMinutes}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      intervalMinutes: Number(e.target.value) as AppSettings['intervalMinutes'],
                    })
                  }
                  className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white px-3.5 py-2.5 text-sm text-[#18231A] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
                >
                  <option value={15}>Every 15 minutes</option>
                  <option value={30}>Every 30 minutes</option>
                  <option value={60}>Every 1 hour</option>
                  <option value={360}>Every 6 hours</option>
                  <option value={1440}>Every 24 hours</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="setting-chunk-size"
                  className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
                >
                  Resumable upload chunk size
                </label>
                <select
                  id="setting-chunk-size"
                  value={settings.chunkSizeMB}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      chunkSizeMB: Number(e.target.value) as AppSettings['chunkSizeMB'],
                    })
                  }
                  className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white px-3.5 py-2.5 text-sm text-[#18231A] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
                >
                  <option value={8}>8 MB chunks (best for mobile networks)</option>
                  <option value={16}>16 MB chunks (balanced default)</option>
                  <option value={32}>32 MB chunks (fast Wi-Fi / multi-GB video)</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="setting-threads"
                  className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
                >
                  Parallel upload streams
                </label>
                <select
                  id="setting-threads"
                  value={settings.parallelThreads}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      parallelThreads: Number(e.target.value) as AppSettings['parallelThreads'],
                    })
                  }
                  className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white px-3.5 py-2.5 text-sm text-[#18231A] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
                >
                  {[1, 2, 3, 4, 6].map((n) => (
                    <option key={n} value={n}>
                      {n} concurrent upload {n === 1 ? 'stream' : 'streams'}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-[#546457] dark:text-[#9AA99D]">
                  Uploads run in parallel for faster speed; downloads remain sequential.
                </p>
              </div>

              <div>
                <label
                  htmlFor="setting-conflict"
                  className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
                >
                  Conflict resolution policy
                </label>
                <select
                  id="setting-conflict"
                  value={settings.conflictPolicy}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      conflictPolicy: e.target.value as ConflictPolicy,
                    })
                  }
                  className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white px-3.5 py-2.5 text-sm text-[#18231A] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
                >
                  {(Object.keys(CONFLICT_POLICY_LABELS) as ConflictPolicy[]).map((key) => (
                    <option key={key} value={key}>
                      {CONFLICT_POLICY_LABELS[key]}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-3 rounded-xl border border-[#DCE5D5] bg-white p-4 dark:border-[#27322C] dark:bg-[#141B17]">
              <label className="flex items-center justify-between gap-4 text-sm text-[#18231A] dark:text-[#E6EFE7] cursor-pointer">
                <span>
                  <strong className="font-medium">Instant file watcher</strong>
                  <span className="block text-xs text-[#546457] dark:text-[#9AA99D]">
                    Check linked folders when the app regains focus or changes occur.
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={settings.instantWatcherEnabled}
                  onChange={(e) =>
                    onUpdateSettings({ ...settings, instantWatcherEnabled: e.target.checked })
                  }
                  className="h-4 w-4 accent-[#2E7D32]"
                />
              </label>

              <label className="flex items-center justify-between gap-4 pt-3 border-t border-[#E6EEE1] dark:border-[#242F28] text-sm text-[#18231A] dark:text-[#E6EFE7] cursor-pointer">
                <span>
                  <strong className="font-medium">Verify MD5 checksum by default</strong>
                  <span className="block text-xs text-[#546457] dark:text-[#9AA99D]">
                    Stream-hash local files on-device before skipping files already synced by other apps.
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={settings.verifyMd5Default}
                  onChange={(e) =>
                    onUpdateSettings({ ...settings, verifyMd5Default: e.target.checked })
                  }
                  className="h-4 w-4 accent-[#2E7D32]"
                />
              </label>

              <label className="flex items-center justify-between gap-4 pt-3 border-t border-[#E6EEE1] dark:border-[#242F28] text-sm text-[#18231A] dark:text-[#E6EFE7] cursor-pointer">
                <span>
                  <strong className="font-medium">Wi-Fi / unmetered network only</strong>
                  <span className="block text-xs text-[#546457] dark:text-[#9AA99D]">
                    Pause automatic background runs when the device reports a metered mobile link.
                  </span>
                </span>
                <input
                  type="checkbox"
                  checked={settings.wifiOnly}
                  onChange={(e) =>
                    onUpdateSettings({ ...settings, wifiOnly: e.target.checked })
                  }
                  className="h-4 w-4 accent-[#2E7D32]"
                />
              </label>

              <div className="pt-3 border-t border-[#E6EEE1] dark:border-[#242F28]">
                <div className="flex items-center justify-between text-sm">
                  <label
                    htmlFor="setting-battery-range"
                    className="font-medium text-[#18231A] dark:text-[#E6EFE7]"
                  >
                    Minimum battery threshold
                  </label>
                  <span className="font-mono text-xs text-[#546457] dark:text-[#9AA99D] tabular-nums">
                    {settings.minBatteryPercent}%
                  </span>
                </div>
                <input
                  id="setting-battery-range"
                  type="range"
                  min={0}
                  max={60}
                  step={5}
                  value={settings.minBatteryPercent}
                  onChange={(e) =>
                    onUpdateSettings({ ...settings, minBatteryPercent: Number(e.target.value) })
                  }
                  className="mt-2 w-full accent-[#2E7D32]"
                />
              </div>
            </div>
          </div>
        );

      case 'appearance':
        return (
          <div className="space-y-5">
            <div>
              <h2 className="text-lg font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                Language and appearance
              </h2>
              <p className="mt-1 text-sm text-[#546457] dark:text-[#9AA99D]">
                Customize the color palette, interface language, and sync log row density.
              </p>
            </div>

            <div className="space-y-4">
              <div>
                <span className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]">
                  Theme
                </span>
                <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  {(
                    [
                      { id: 'light_sage', label: 'Light Sage' },
                      { id: 'dark_steel', label: 'Dark Steel' },
                      { id: 'system', label: 'System Default' },
                    ] as Array<{ id: ThemePreference; label: string }>
                  ).map((opt) => {
                    const active = settings.theme === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onUpdateSettings({ ...settings, theme: opt.id })}
                        aria-pressed={active}
                        className={`rounded-xl border px-4 py-3 text-sm font-medium transition-colors ${
                          active
                            ? 'border-[#2E7D32] bg-[#C8E6C9] text-[#143B18] dark:border-[#4CAF50] dark:bg-[#1E3A24] dark:text-[#D5F5D7]'
                            : 'border-[#DCE5D5] bg-white text-[#18231A] hover:bg-[#EFF3EA] dark:border-[#2C3A32] dark:bg-[#141B17] dark:text-[#E6EFE7]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="setting-language"
                    className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
                  >
                    Display language
                  </label>
                  <select
                    id="setting-language"
                    value={settings.language}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        language: e.target.value as AppSettings['language'],
                      })
                    }
                    className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white px-3.5 py-2.5 text-sm text-[#18231A] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
                  >
                    <option value="en">English</option>
                    <option value="ta">Tamil (தமிழ்)</option>
                    <option value="hi">Hindi (हिन्दी)</option>
                    <option value="es">Español</option>
                    <option value="de">Deutsch</option>
                    <option value="fr">Français</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="setting-density"
                    className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
                  >
                    History row density
                  </label>
                  <select
                    id="setting-density"
                    value={settings.rowDensity}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        rowDensity: e.target.value as RowDensity,
                      })
                    }
                    className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-white px-3.5 py-2.5 text-sm text-[#18231A] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
                  >
                    <option value="comfortable">Comfortable</option>
                    <option value="compact">Compact</option>
                  </select>
                </div>
              </div>
            </div>
          </div>
        );

      case 'notifications':
        return (
          <div className="space-y-5">
            <div>
              <h2 className="text-lg font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                Notifications
              </h2>
              <p className="mt-1 text-sm text-[#546457] dark:text-[#9AA99D]">
                Choose which sync lifecycle events trigger on-device notifications.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DCE5D5] bg-white p-4 dark:border-[#27322C] dark:bg-[#141B17]">
              <div>
                <p className="text-sm font-medium text-[#18231A] dark:text-[#E6EFE7]">
                  Device notification permission
                </p>
                <p className="text-xs text-[#546457] dark:text-[#9AA99D] capitalize">
                  Current status: {notifStatus}
                </p>
              </div>
              {notifStatus !== 'granted' && notifStatus !== 'unsupported' && (
                <button
                  type="button"
                  onClick={() => void handleRequestNotifications()}
                  className="rounded-lg bg-[#2E7D32] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#256728]"
                >
                  Allow notifications
                </button>
              )}
            </div>

            <div className="space-y-3 rounded-xl border border-[#DCE5D5] bg-white p-4 dark:border-[#27322C] dark:bg-[#141B17]">
              {(
                [
                  {
                    key: 'onComplete',
                    title: 'Sync completion summary',
                    desc: 'Notify after a scheduled or manual sync finishes transferring files.',
                  },
                  {
                    key: 'onError',
                    title: 'Transfer errors & interruptions',
                    desc: 'Notify immediately if a network error pauses a resumable checkpoint.',
                  },
                  {
                    key: 'onConflict',
                    title: 'Conflict alerts',
                    desc: 'Notify when simultaneous edits trigger a conflict resolution policy.',
                  },
                ] as const
              ).map((item, idx) => (
                <label
                  key={item.key}
                  className={`flex items-center justify-between gap-4 text-sm text-[#18231A] dark:text-[#E6EFE7] cursor-pointer ${
                    idx > 0 ? 'pt-3 border-t border-[#E6EEE1] dark:border-[#242F28]' : ''
                  }`}
                >
                  <span>
                    <strong className="font-medium">{item.title}</strong>
                    <span className="block text-xs text-[#546457] dark:text-[#9AA99D]">
                      {item.desc}
                    </span>
                  </span>
                  <input
                    type="checkbox"
                    checked={settings.notifications[item.key]}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        notifications: {
                          ...settings.notifications,
                          [item.key]: e.target.checked,
                        },
                      })
                    }
                    className="h-4 w-4 accent-[#2E7D32]"
                  />
                </label>
              ))}
            </div>
          </div>
        );

      case 'security':
        return (
          <div className="space-y-5">
            <div>
              <h2 className="text-lg font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                Security &amp; On-Device Protection
              </h2>
              <p className="mt-1 text-sm text-[#546457] dark:text-[#9AA99D]">
                All file scanning, hashing, and transfers run strictly on your device. Local metadata is protected at rest with AES-256-GCM using a non-extractable hardware-isolated browser key.
              </p>
            </div>

            {/* Active Cryptographic Protections Summary */}
            <dl className="divide-y divide-[#DCE5D5] rounded-xl border border-[#DCE5D5] bg-white px-4 text-xs dark:divide-[#27322C] dark:border-[#27322C] dark:bg-[#141B17]">
              <div className="flex items-center justify-between py-2.5">
                <dt className="flex items-center gap-2 text-[#546457] dark:text-[#9AA99D]">
                  <ShieldCheck className="h-4 w-4 text-[#2E7D32] dark:text-[#66BB6A]" aria-hidden="true" />
                  <span>Local vault encryption at rest</span>
                </dt>
                <dd className="font-mono font-medium text-[#18231A] dark:text-[#E6EFE7]">
                  AES-256-GCM (Non-extractable key)
                </dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-[#546457] dark:text-[#9AA99D]">PIN key derivation</dt>
                <dd className="font-mono font-medium text-[#18231A] dark:text-[#E6EFE7]">
                  PBKDF2-HMAC-SHA256 (210k rounds)
                </dd>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <dt className="text-[#546457] dark:text-[#9AA99D]">Google Drive access tokens</dt>
                <dd className="font-mono font-medium text-[#18231A] dark:text-[#E6EFE7]">
                  RAM only (cleared on lock/sign-out)
                </dd>
              </div>
            </dl>

            <form
              onSubmit={(e) => void handleSavePin(e)}
              className="rounded-xl border border-[#DCE5D5] bg-white p-4 space-y-3 dark:border-[#27322C] dark:bg-[#141B17]"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                  {settings.security.pinEnabled ? 'Change local PIN' : 'Set local PIN'}
                </h3>
                <span className="text-xs font-medium text-[#2E7D32] dark:text-[#81C784]">
                  {settings.security.pinEnabled ? 'PIN active' : 'Not configured'}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="pin-new"
                    className="block text-xs font-medium text-[#4A5B4D] dark:text-[#9AA99D]"
                  >
                    New PIN (4–8 digits)
                  </label>
                  <input
                    id="pin-new"
                    type="password"
                    inputMode="numeric"
                    value={pinDraft}
                    onChange={(e) => {
                      setPinDraft(e.target.value);
                      setPinFeedback(null);
                    }}
                    placeholder="••••"
                    className="mt-1 w-full rounded-lg border border-[#CED9C7] bg-[#F7F9F4] px-3 py-2 font-mono text-sm tracking-widest text-[#18231A] dark:border-[#304036] dark:bg-[#19201C] dark:text-[#E6EFE7]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="pin-confirm"
                    className="block text-xs font-medium text-[#4A5B4D] dark:text-[#9AA99D]"
                  >
                    Confirm PIN
                  </label>
                  <input
                    id="pin-confirm"
                    type="password"
                    inputMode="numeric"
                    value={pinConfirm}
                    onChange={(e) => {
                      setPinConfirm(e.target.value);
                      setPinFeedback(null);
                    }}
                    placeholder="••••"
                    className="mt-1 w-full rounded-lg border border-[#CED9C7] bg-[#F7F9F4] px-3 py-2 font-mono text-sm tracking-widest text-[#18231A] dark:border-[#304036] dark:bg-[#19201C] dark:text-[#E6EFE7]"
                  />
                </div>
              </div>

              {pinFeedback && (
                <p role="status" className="text-xs font-medium text-[#2E7D32] dark:text-[#81C784]">
                  {pinFeedback}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="submit"
                  disabled={pinSaving}
                  className="rounded-lg bg-[#2E7D32] px-4 py-2 text-xs font-semibold text-white hover:bg-[#256728] disabled:opacity-50"
                >
                  {pinSaving
                    ? 'Securing PIN...'
                    : settings.security.pinEnabled
                      ? 'Update PIN'
                      : 'Enable PIN lock'}
                </button>
                {settings.security.pinEnabled && (
                  <>
                    <button
                      type="button"
                      onClick={onLockNow}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#CED9C7] px-3.5 py-2 text-xs font-medium text-[#18231A] hover:bg-[#EFF3EA] dark:border-[#304036] dark:text-[#E6EFE7]"
                    >
                      <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Lock now</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDisablePin}
                      className="rounded-lg border border-[#F2B8B5] px-3.5 py-2 text-xs font-medium text-[#B3261E] hover:bg-[#FDECEB] dark:border-[#63292B] dark:text-[#FCA5A5]"
                    >
                      Disable PIN
                    </button>
                  </>
                )}
              </div>
            </form>

            <div className="space-y-3 rounded-xl border border-[#DCE5D5] bg-white p-4 dark:border-[#27322C] dark:bg-[#141B17]">
              <label className="flex items-center justify-between gap-4 text-sm text-[#18231A] dark:text-[#E6EFE7] cursor-pointer">
                <span>Require PIN when opening the app</span>
                <input
                  type="checkbox"
                  disabled={!settings.security.pinEnabled}
                  checked={settings.security.requirePinOnOpen}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      security: { ...settings.security, requirePinOnOpen: e.target.checked },
                    })
                  }
                  className="h-4 w-4 accent-[#2E7D32]"
                />
              </label>

              <label className="flex items-center justify-between gap-4 pt-3 border-t border-[#E6EEE1] dark:border-[#242F28] text-sm text-[#18231A] dark:text-[#E6EFE7] cursor-pointer">
                <span>Require PIN before destructive file deletions</span>
                <input
                  type="checkbox"
                  disabled={!settings.security.pinEnabled}
                  checked={settings.security.requirePinForDestructive}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      security: {
                        ...settings.security,
                        requirePinForDestructive: e.target.checked,
                      },
                    })
                  }
                  className="h-4 w-4 accent-[#2E7D32]"
                />
              </label>

              <div className="flex flex-col gap-2 pt-3 border-t border-[#E6EEE1] dark:border-[#242F28] sm:flex-row sm:items-center sm:justify-between">
                <label
                  htmlFor="setting-autolock"
                  className="text-sm text-[#18231A] dark:text-[#E6EFE7]"
                >
                  Auto-lock after inactivity
                </label>
                <select
                  id="setting-autolock"
                  disabled={!settings.security.pinEnabled}
                  value={settings.security.autoLockMinutes}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      security: {
                        ...settings.security,
                        autoLockMinutes: Number(e.target.value) as 0 | 1 | 5 | 15,
                      },
                    })
                  }
                  className="rounded-lg border border-[#CED9C7] bg-[#F7F9F4] px-3 py-1.5 text-xs text-[#18231A] disabled:opacity-50 dark:border-[#304036] dark:bg-[#19201C] dark:text-[#E6EFE7]"
                >
                  <option value={1}>1 minute</option>
                  <option value={5}>5 minutes</option>
                  <option value={15}>15 minutes</option>
                  <option value={0}>Never</option>
                </select>
              </div>
            </div>

            {/* Emergency Wipe */}
            <div className="flex flex-col gap-3 rounded-xl border border-[#F2B8B5] bg-[#FDECEB]/60 p-4 sm:flex-row sm:items-center sm:justify-between dark:border-[#63292B] dark:bg-[#311819]/50">
              <div>
                <h3 className="text-sm font-semibold text-[#8A1C1C] dark:text-[#FCA5A5]">
                  Wipe all local device data
                </h3>
                <p className="mt-0.5 text-xs text-[#6E2626] dark:text-[#F2B8B5]">
                  Permanently erases all local settings, encryption keys, manifests, history logs, and active sessions from this device.
                </p>
              </div>
              <button
                type="button"
                onClick={onWipeLocalData}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#B3261E] px-4 py-2 text-xs font-semibold text-white hover:bg-[#931E17] whitespace-nowrap shrink-0 self-start sm:self-center"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Wipe device data</span>
              </button>
            </div>
          </div>
        );

      case 'backup':
        return (
          <div className="space-y-5">
            <div>
              <h2 className="text-lg font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                Backup/Restore settings
              </h2>
              <p className="mt-1 text-sm text-[#546457] dark:text-[#9AA99D]">
                Export folder pairs, filters, and schedules as a portable JSON file. Optionally protect the export with AES-256-GCM passphrase encryption. Access tokens and PIN records are never exported.
              </p>
            </div>

            <div className="rounded-xl border border-[#DCE5D5] bg-white p-4 space-y-3 dark:border-[#27322C] dark:bg-[#141B17]">
              <label
                htmlFor="backup-export-passphrase"
                className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
              >
                Optional encryption passphrase (AES-256-GCM)
              </label>
              <input
                id="backup-export-passphrase"
                type="password"
                value={backupPassphrase}
                onChange={(e) => setBackupPassphrase(e.target.value)}
                placeholder="Leave blank for unencrypted JSON, or enter a strong passphrase"
                className="w-full rounded-lg border border-[#CED9C7] bg-[#F7F9F4] px-3 py-2 text-sm text-[#18231A] dark:border-[#304036] dark:bg-[#19201C] dark:text-[#E6EFE7]"
              />
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => onExportConfig(backupPassphrase || undefined)}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#2E7D32] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#256728]"
                >
                  <Download className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {backupPassphrase.trim()
                      ? 'Export encrypted backup (.json)'
                      : 'Export configuration (.json)'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => importInputRef.current?.click()}
                  className="inline-flex items-center gap-2 rounded-xl border border-[#CED9C7] bg-white px-4 py-2.5 text-sm font-medium text-[#18231A] hover:bg-[#EFF3EA] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
                >
                  <Upload className="h-4 w-4" aria-hidden="true" />
                  <span>Import configuration (.json)</span>
                </button>
                <input
                  ref={importInputRef}
                  type="file"
                  accept="application/json,.json"
                  onChange={(e) => void handleImportFile(e)}
                  className="hidden"
                  aria-label="Import configuration JSON file"
                />
              </div>
            </div>

            {pendingEncryptedImportRaw && (
              <form
                onSubmit={(e) => void handleDecryptPendingImport(e)}
                className="rounded-xl border border-[#C6D9C2] bg-white p-4 space-y-3 dark:border-[#2E4033] dark:bg-[#141B17]"
              >
                <label
                  htmlFor="backup-import-passphrase"
                  className="block text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
                >
                  Enter passphrase to decrypt {pendingEncryptedImportRaw.filename}
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    id="backup-import-passphrase"
                    type="password"
                    value={importPassphrase}
                    onChange={(e) => setImportPassphrase(e.target.value)}
                    placeholder="Passphrase"
                    className="flex-1 min-w-[180px] rounded-lg border border-[#CED9C7] bg-[#F7F9F4] px-3 py-2 text-sm text-[#18231A] dark:border-[#304036] dark:bg-[#19201C] dark:text-[#E6EFE7]"
                  />
                  <button
                    type="submit"
                    className="rounded-lg bg-[#2E7D32] px-4 py-2 text-xs font-semibold text-white hover:bg-[#256728]"
                  >
                    Decrypt &amp; restore
                  </button>
                </div>
              </form>
            )}

            {importFeedback && (
              <p
                role="status"
                className="rounded-xl border border-[#C6D9C2] bg-white px-4 py-3 text-sm text-[#18231A] dark:border-[#2E4033] dark:bg-[#141B17] dark:text-[#E6EFE7]"
              >
                {importFeedback}
              </p>
            )}
          </div>
        );

      case 'about':
        return (
          <div className="space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                About RP Drive Sync
              </h2>
              <p className="mt-1 font-mono text-xs text-[#546457] dark:text-[#9AA99D]">
                Version 1.0.0/20261213
              </p>
            </div>
            <p className="text-sm leading-relaxed text-[#3B4B3E] dark:text-[#B5C6B8]">
              RP Drive Sync is an unrestricted, ad-free, 100% on-device Progressive Web App for automatic file synchronization with Google Drive. There are no file-size limits, no folder-pair limits, no proxy servers, and no advertisements.
            </p>
            <dl className="divide-y divide-[#DCE5D5] rounded-xl border border-[#DCE5D5] bg-white px-4 text-sm dark:divide-[#27322C] dark:border-[#27322C] dark:bg-[#141B17]">
              <div className="flex justify-between py-3">
                <dt className="text-[#546457] dark:text-[#9AA99D]">Configured folder pairs</dt>
                <dd className="font-mono tabular-nums text-[#18231A] dark:text-[#E6EFE7]">
                  {pairs.length} (Unlimited)
                </dd>
              </div>
              <div className="flex justify-between py-3">
                <dt className="text-[#546457] dark:text-[#9AA99D]">Max single file size</dt>
                <dd className="font-mono text-[#18231A] dark:text-[#E6EFE7]">
                  Unlimited (Resumable chunks)
                </dd>
              </div>
              <div className="flex justify-between py-3">
                <dt className="text-[#546457] dark:text-[#9AA99D]">Audit log entries stored</dt>
                <dd className="font-mono tabular-nums text-[#18231A] dark:text-[#E6EFE7]">
                  {logsCount}
                </dd>
              </div>
            </dl>
            <div className="pt-1">
              <PWAInstallButton />
            </div>
          </div>
        );

      case 'diagnostics':
        return (
          <div className="space-y-4">
            <div>
              <h2 className="text-lg font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                Support / Diagnostics
              </h2>
              <p className="mt-1 text-sm text-[#546457] dark:text-[#9AA99D]">
                Inspect on-device browser capabilities and export anonymized diagnostics.
              </p>
            </div>

            <dl className="divide-y divide-[#DCE5D5] rounded-xl border border-[#DCE5D5] bg-white px-4 text-sm dark:divide-[#27322C] dark:border-[#27322C] dark:bg-[#141B17]">
              <div className="flex justify-between py-3">
                <dt className="text-[#546457] dark:text-[#9AA99D]">Direct Disk Folder API</dt>
                <dd className="font-medium text-[#18231A] dark:text-[#E6EFE7]">
                  {isFileSystemAccessSupported() ? 'Supported' : 'Mobile file picker active'}
                </dd>
              </div>
              <div className="flex justify-between py-3">
                <dt className="text-[#546457] dark:text-[#9AA99D]">Encrypted IndexedDB Vault</dt>
                <dd className="font-medium text-[#18231A] dark:text-[#E6EFE7]">
                  {typeof indexedDB !== 'undefined' ? 'AES-256-GCM active' : 'Unavailable'}
                </dd>
              </div>
              <div className="flex justify-between py-3">
                <dt className="text-[#546457] dark:text-[#9AA99D]">Service Worker / PWA</dt>
                <dd className="font-medium text-[#18231A] dark:text-[#E6EFE7]">
                  {'serviceWorker' in navigator ? 'Registered' : 'Unavailable'}
                </dd>
              </div>
              <div className="flex justify-between py-3">
                <dt className="text-[#546457] dark:text-[#9AA99D]">On-Device Web Crypto &amp; MD5</dt>
                <dd className="font-medium text-[#18231A] dark:text-[#E6EFE7]">Ready</dd>
              </div>
            </dl>

            <button
              type="button"
              onClick={onExportDiagnostics}
              className="inline-flex items-center gap-2 rounded-xl bg-[#2E7D32] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#256728]"
            >
              <FileText className="h-4 w-4" aria-hidden="true" />
              <span>Export anonymized diagnostics (.json)</span>
            </button>
          </div>
        );

      case 'legal':
        return (
          <div className="space-y-4">
            <h2 className="text-lg font-semibold text-[#18231A] dark:text-[#E6EFE7]">
              Legal &amp; Licensing
            </h2>
            <div className="space-y-3 rounded-xl border border-[#DCE5D5] bg-white p-4 text-sm text-[#3B4B3E] dark:border-[#27322C] dark:bg-[#141B17] dark:text-[#B5C6B8]">
              <div>
                <h3 className="font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                  Privacy Policy (100% On-Device)
                </h3>
                <p className="mt-1 text-xs leading-relaxed">
                  RP Drive Sync executes all file inspection, MD5 checksumming, reconciliation, and encryption directly on your phone or browser. Your device communicates solely with Google Drive APIs over HTTPS using your authorized session—no file contents, filenames, or OAuth tokens are ever sent to any intermediary server.
                </p>
              </div>
              <div className="pt-3 border-t border-[#E6EEE1] dark:border-[#242F28]">
                <h3 className="font-semibold text-[#18231A] dark:text-[#E6EFE7]">
                  License Agreement &amp; Open Source
                </h3>
                <p className="mt-1 text-xs leading-relaxed">
                  Built with React, TypeScript, Tailwind CSS, Lucide Icons, idb, vite-plugin-pwa, and Firebase Auth SDK under Apache-2.0 and MIT open-source licenses.
                </p>
              </div>
            </div>
          </div>
        );
    }
  };

  return (
    <div className="space-y-5">
      {/* Settings Header with Back Arrow */}
      <div className="flex items-center gap-3 pb-3 border-b border-[#DCE5D5] dark:border-[#27322C]">
        <button
          type="button"
          onClick={() => {
            if (mobileDetailOpen && isMobileViewport()) {
              setMobileDetailOpen(false);
            } else {
              setMobileDetailOpen(false);
              onBack();
            }
          }}
          aria-label={
            mobileDetailOpen && isMobileViewport()
              ? 'Back to settings menu'
              : 'Back to main view'
          }
          className="flex h-10 w-10 items-center justify-center rounded-xl text-[#18231A] hover:bg-[#E4ECE0] dark:text-[#E6EFE7] dark:hover:bg-[#232F28]"
        >
          <ArrowLeft className="h-5 w-5" aria-hidden="true" />
        </button>
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[#18231A] dark:text-[#E6EFE7]">
            Settings
          </h1>
          <p className="text-xs text-[#546457] dark:text-[#9AA99D]">
            Configuration, cloud accounts &amp; on-device encryption
          </p>
        </div>
      </div>

      {/* Master-Detail Layout */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <nav
          aria-label="Settings categories"
          className={`lg:col-span-4 rounded-2xl border border-[#DCE5D5] bg-[#EFF3EA] p-2.5 dark:border-[#27322C] dark:bg-[#19201C] ${
            mobileDetailOpen ? 'hidden lg:block' : 'block'
          }`}
        >
          <div className="space-y-0.5">
            {CONFIG_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectSection(item.id)}
                  className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left transition-colors ${
                    active
                      ? 'bg-[#C8E6C9] text-[#143B18] dark:bg-[#1E3A24] dark:text-[#D5F5D7]'
                      : 'text-[#18231A] hover:bg-[#E3EADD] dark:text-[#E6EFE7] dark:hover:bg-[#222C26]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{item.label}</div>
                    <div
                      className={`truncate text-xs ${
                        active
                          ? 'text-[#255429] dark:text-[#A8D5AC]'
                          : 'text-[#546457] dark:text-[#9AA99D]'
                      }`}
                    >
                      {item.subtitle}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          <hr className="my-2.5 border-[#DCE5D5] dark:border-[#27322C]" />

          <div className="space-y-0.5">
            {ABOUT_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectSection(item.id)}
                  className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left transition-colors ${
                    active
                      ? 'bg-[#C8E6C9] text-[#143B18] dark:bg-[#1E3A24] dark:text-[#D5F5D7]'
                      : 'text-[#18231A] hover:bg-[#E3EADD] dark:text-[#E6EFE7] dark:hover:bg-[#222C26]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium">{item.label}</div>
                    <div
                      className={`truncate text-xs ${
                        active
                          ? 'text-[#255429] dark:text-[#A8D5AC]'
                          : 'text-[#546457] dark:text-[#9AA99D]'
                      }`}
                    >
                      {item.subtitle}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </nav>

        <section
          className={`lg:col-span-8 rounded-2xl border border-[#DCE5D5] bg-[#EFF3EA] p-6 dark:border-[#27322C] dark:bg-[#19201C] ${
            mobileDetailOpen ? 'block' : 'hidden lg:block'
          }`}
        >
          {renderSectionContent()}
        </section>
      </div>
    </div>
  );
};
