import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  LifeBuoy,
  MoreVertical,
  Pause,
  RefreshCw,
  Settings,
} from 'lucide-react';
import {
  AppSettings,
  CloudAccount,
  DEFAULT_APP_SETTINGS,
  FolderFilters,
  FolderIndexSnapshot,
  FolderPair,
  LiveSyncProgress,
  ManifestEntry,
  SavedSyncQueue,
  SyncLogEntry,
  SyncStatusState,
  TransferCheckpoint,
} from './types/sync';
import { User } from 'firebase/auth';
import {
  getUsableFolderIndexes,
  hasCompleteLocalIndexesForPairs,
} from './engine/folderIndex';
import { pruneCompletedQueueActions } from './engine/savedQueue';
import {
  clearAccountToken,
  completeRedirectSignIn,
  formatAuthError,
  getAccessToken,
  googleSignIn,
  googleSignInWithRedirect,
  initAuth,
  logout,
} from './services/auth';
import {
  appendLogEntries,
  buildExportConfigJson,
  clearAllLogs,
  clearSyncQueue,
  createCleanInitialStatus,
  deleteAccount,
  deleteCheckpoint,
  deleteFolderPair,
  getDirectoryHandle,
  hydrateDatabase,
  saveAccount,
  saveDirectoryHandle,
  saveFolderPair,
  saveSettings,
  saveStatus,
  saveSyncQueue,
  wipeAllLocalData,
} from './services/db';
import { fetchDriveAbout, isDriveAuthExpiredError } from './services/driveApi';
import {
  clearAllMobileSelections,
  clearMobileFolderFiles,
  ensureDirectoryPermission,
  pickLocalDirectory,
  registerMobileFolderFiles,
} from './services/localFs';
import {
  buildSyncPlans,
  buildSyncPlansFromIndex,
  executeSyncPlans,
  hydrateContextsFromSavedQueue,
  LiveProgressPatch,
  PairExecutionContext,
  planHasDestructiveMutations,
} from './services/syncOrchestrator';
import { StatusView } from './components/StatusView';
import { SyncHistoryView } from './components/SyncHistoryView';
import { SyncedFoldersView } from './components/SyncedFoldersView';
import { SettingsSectionId, SettingsView } from './components/SettingsView';
import { FolderPairModal } from './components/FolderPairModal';
import { FolderFiltersModal } from './components/FolderFiltersModal';
import { ConfirmActionModal, ConfirmModalConfig } from './components/ConfirmActionModal';
import { ResumeModalRequest, ResumeSyncModal } from './components/ResumeSyncModal';
import { PinLockScreen } from './components/PinLockScreen';
import { LiveSyncCompactBanner } from './components/LiveSyncPanel';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';

type PrimaryTab = 'status' | 'history' | 'folders';

const TABS: Array<{ id: PrimaryTab; label: string }> = [
  { id: 'status', label: 'Status' },
  { id: 'history', label: 'Sync history' },
  { id: 'folders', label: 'Synced folders' },
];

function downloadTextFile(filename: string, content: string, mime = 'application/json') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function App() {
  const [hydrated, setHydrated] = useState(false);
  const [activeTab, setActiveTab] = useState<PrimaryTab>('status');
  const [showSettings, setShowSettings] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>('accounts');
  const [overflowOpen, setOverflowOpen] = useState(false);

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [status, setStatus] = useState<SyncStatusState>(createCleanInitialStatus);
  const [accounts, setAccounts] = useState<CloudAccount[]>([]);
  const [pairs, setPairs] = useState<FolderPair[]>([]);
  const [checkpoints, setCheckpoints] = useState<TransferCheckpoint[]>([]);
  const [logs, setLogs] = useState<SyncLogEntry[]>([]);
  const [manifest, setManifest] = useState<ManifestEntry[]>([]);
  const [savedQueue, setSavedQueue] = useState<SavedSyncQueue | null>(null);
  const [folderIndexes, setFolderIndexes] = useState<Record<string, FolderIndexSnapshot>>({});

  const [isLocked, setIsLocked] = useState(false);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [liveProgress, setLiveProgress] = useState<LiveSyncProgress | null>(null);
  const [bannerMessage, setBannerMessage] = useState<{
    tone: 'info' | 'error' | 'success';
    text: string;
  } | null>(null);

  // Modals
  const [pairModalOpen, setPairModalOpen] = useState(false);
  const [editingPair, setEditingPair] = useState<FolderPair | null>(null);
  const [filtersModalPair, setFiltersModalPair] = useState<FolderPair | null>(null);
  const [confirmModal, setConfirmModal] = useState<ConfirmModalConfig | null>(null);
  const [resumeModalRequest, setResumeModalRequest] = useState<ResumeModalRequest | null>(null);

  const abortControllerRef = useRef<AbortController | null>(null);

  const handleFolderIndexUpdate = useCallback((index: FolderIndexSnapshot) => {
    setFolderIndexes((prev) => ({ ...prev, [index.pairId]: index }));
  }, []);

  // Hydrate encrypted IndexedDB vault on startup (zero sample data)
  useEffect(() => {
    let active = true;
    hydrateDatabase()
      .then((data) => {
        if (!active) return;
        const prunedQueue = data.savedQueue
          ? pruneCompletedQueueActions(data.savedQueue, data.manifest)
          : null;
        if (data.savedQueue && !prunedQueue) {
          void clearSyncQueue();
        }
        setSavedQueue(prunedQueue);

        const nextStatus: SyncStatusState =
          data.status.engineState === 'syncing' || prunedQueue
            ? {
                ...data.status,
                engineState:
                  data.status.engineState === 'syncing'
                    ? 'paused'
                    : data.status.engineState,
                statusMessage:
                  data.status.engineState === 'syncing'
                    ? 'Paused (earlier scan saved)'
                    : data.status.statusMessage,
                resumablePairIds:
                  prunedQueue?.pairs.map((p) => p.pairId) ?? data.status.resumablePairIds,
              }
            : data.status;

        setSettings(data.settings);
        setStatus(nextStatus);
        setAccounts(
          data.accounts.map((acc) =>
            acc.provider === 'google_drive'
              ? { ...acc, isConnected: Boolean(getAccessToken(acc.email)) }
              : acc
          )
        );
        setPairs(data.pairs);
        setCheckpoints(data.checkpoints);
        setLogs(data.logs);
        setManifest(data.manifest);
        setFolderIndexes(data.folderIndexes);

        const urlParams = new URLSearchParams(window.location.search);
        const autostart = urlParams.get('autostart') === '1';
        if (
          !autostart &&
          data.settings.security.pinEnabled &&
          data.settings.security.pinRecord &&
          data.settings.security.requirePinOnOpen
        ) {
          setIsLocked(true);
        }
        setHydrated(true);
      })
      .catch((err) => {
        console.error('Failed to hydrate local vault:', err);
        setHydrated(true);
      });
    return () => {
      active = false;
    };
  }, []);

  // Apply Light Sage / Dark Steel / System theme to <html>
  useEffect(() => {
    const applyTheme = () => {
      const prefersDark =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-color-scheme: dark)').matches;
      const shouldBeDark =
        settings.theme === 'dark_steel' ||
        (settings.theme === 'system' && prefersDark);
      document.documentElement.classList.toggle('dark', shouldBeDark);
      const themeMeta = document.querySelector('meta[name="theme-color"]');
      if (themeMeta) {
        themeMeta.setAttribute('content', shouldBeDark ? '#111613' : '#F7F9F4');
      }
    };

    applyTheme();
    if (settings.theme === 'system') {
      const mql = window.matchMedia('(prefers-color-scheme: dark)');
      mql.addEventListener('change', applyTheme);
      return () => mql.removeEventListener('change', applyTheme);
    }
    return undefined;
  }, [settings.theme]);

  // Inactivity auto-lock timer (locks UI when PIN is enabled)
  useEffect(() => {
    if (
      !hydrated ||
      isLocked ||
      !settings.security.pinEnabled ||
      !settings.security.pinRecord ||
      settings.security.autoLockMinutes <= 0
    ) {
      return;
    }

    const timeoutMs = settings.security.autoLockMinutes * 60 * 1000;
    let timer = window.setTimeout(() => setIsLocked(true), timeoutMs);

    const resetTimer = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setIsLocked(true), timeoutMs);
    };

    const events = ['pointerdown', 'keydown', 'touchstart'] as const;
    for (const evt of events) window.addEventListener(evt, resetTimer, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const evt of events) window.removeEventListener(evt, resetTimer);
    };
  }, [
    hydrated,
    isLocked,
    settings.security.pinEnabled,
    settings.security.pinRecord,
    settings.security.autoLockMinutes,
  ]);

  // Listen to Firebase Auth state changes (in-memory token lifecycle only)
  useEffect(() => {
    const unsub = initAuth(
      (user) => {
        const email = user.email?.toLowerCase();
        if (!email) return;
        setAccounts((prev) =>
          prev.map((acc) =>
            acc.email.toLowerCase() === email ? { ...acc, isConnected: true } : acc
          )
        );
      },
      () => {
        setAccounts((prev) =>
          prev.map((acc) =>
            acc.provider === 'google_drive' ? { ...acc, isConnected: false } : acc
          )
        );
      }
    );
    return unsub;
  }, []);

  const showToast = useCallback((tone: 'info' | 'error' | 'success', text: string) => {
    setBannerMessage({ tone, text });
    if (tone !== 'error') {
      window.setTimeout(() => {
        setBannerMessage((curr) => (curr?.text === text ? null : curr));
      }, 5500);
    }
  }, []);

  const handleUpdateSettings = useCallback((next: AppSettings) => {
    setSettings(next);
    void saveSettings(next);
    const nextScheduled = next.autosyncEnabled
      ? new Date(Date.now() + next.intervalMinutes * 60 * 1000).toISOString()
      : null;
    setStatus((prev) => {
      const updated = { ...prev, nextScheduledAt: nextScheduled };
      void saveStatus(updated);
      return updated;
    });
  }, []);

  const finalizeGoogleConnection = useCallback(
    async (user: User, accessToken: string) => {
      let displayName = user.displayName || 'Google Drive';
      let email = user.email || '';
      let photoUrl = user.photoURL || undefined;
      let storageUsedBytes = 0;
      let storageQuotaBytes = 15 * 1024 ** 3;
      let profileWarning: string | null = null;

      try {
        const about = await fetchDriveAbout(accessToken);
        displayName = about.displayName || displayName;
        email = about.email || email;
        photoUrl = about.photoLink || photoUrl;
        storageUsedBytes = about.storageUsedBytes;
        storageQuotaBytes = about.storageQuotaBytes;
      } catch (profileErr) {
        const statusCode =
          typeof profileErr === 'object' && profileErr !== null && 'status' in profileErr
            ? Number((profileErr as { status?: unknown }).status)
            : 0;
        const msg =
          profileErr instanceof Error
            ? profileErr.message
            : 'Could not read Google Drive storage quota.';
        // If Drive API explicitly denied access (401/403), surface the exact error persistently.
        if (statusCode === 401 || statusCode === 403) {
          throw new Error(msg);
        }
        profileWarning = msg;
      }

      const accountId = `gdrive-${(email || user.uid).toLowerCase()}`;
      const newAccount: CloudAccount = {
        id: accountId,
        provider: 'google_drive',
        displayName,
        email,
        photoUrl,
        storageUsedBytes,
        storageQuotaBytes,
        isConnected: true,
        connectedAt: new Date().toISOString(),
      };

      await saveAccount(newAccount);
      setAccounts((prev) => [newAccount, ...prev.filter((a) => a.id !== accountId)]);
      setAuthError(null);
      if (profileWarning) {
        showToast(
          'info',
          `Connected Google Drive (${newAccount.email || newAccount.displayName}). Storage telemetry will refresh on next sync.`
        );
      } else {
        showToast(
          'success',
          `Connected Google Drive (${newAccount.email || newAccount.displayName}).`
        );
      }
    },
    [showToast]
  );

  // Complete any pending Google redirect sign-in (used inside installed phone PWAs)
  useEffect(() => {
    let active = true;
    completeRedirectSignIn()
      .then(async (result) => {
        if (!active || !result) return;
        setIsSigningIn(true);
        try {
          await finalizeGoogleConnection(result.user, result.accessToken);
        } finally {
          if (active) setIsSigningIn(false);
        }
      })
      .catch((err) => {
        if (!active) return;
        const message = formatAuthError(err);
        setAuthError(message);
        showToast('error', message);
      });
    return () => {
      active = false;
    };
  }, [finalizeGoogleConnection, showToast]);

  // Google Drive OAuth Sign-In (Firebase Auth popup with automatic redirect fallback)
  const handleGoogleSignIn = useCallback(
    async (forceSelect = false, loginHint?: string) => {
      const effectiveHint =
        !forceSelect
          ? loginHint || accounts.find((a) => a.provider === 'google_drive')?.email
          : undefined;
      setAuthError(null);
      setIsSigningIn(true);
      try {
        const result = await googleSignIn(forceSelect, effectiveHint);
        if (!result) {
          // Redirect flow was initiated; browser will navigate away.
          return;
        }
        await finalizeGoogleConnection(result.user, result.accessToken);
      } catch (err) {
        const message = formatAuthError(err);
        setAuthError(message);
        showToast('error', message);
      } finally {
        setIsSigningIn(false);
      }
    },
    [accounts, finalizeGoogleConnection, showToast]
  );

  const handleGoogleRedirectSignIn = useCallback(
    async (forceSelect = false, loginHint?: string) => {
      const effectiveHint =
        !forceSelect
          ? loginHint || accounts.find((a) => a.provider === 'google_drive')?.email
          : undefined;
      setAuthError(null);
      setIsSigningIn(true);
      try {
        await googleSignInWithRedirect(forceSelect, effectiveHint);
      } catch (err) {
        const message = formatAuthError(err);
        setAuthError(message);
        showToast('error', message);
        setIsSigningIn(false);
      }
    },
    [accounts, showToast]
  );

  const handleAddWebdavAccount = useCallback(
    (url: string, username: string, displayName: string) => {
      const account: CloudAccount = {
        id: `webdav-${Date.now()}`,
        provider: 'webdav',
        displayName,
        email: `${username}@${new URL(url).hostname}`,
        storageUsedBytes: 0,
        storageQuotaBytes: 1024 * 1024 ** 3,
        isConnected: true,
        webdavUrl: url,
        webdavUsername: username,
        connectedAt: new Date().toISOString(),
      };
      void saveAccount(account);
      setAccounts((prev) => [...prev, account]);
      showToast('success', `Added WebDAV server "${displayName}".`);
    },
    [showToast]
  );

  const handleRemoveAccount = useCallback(
    (account: CloudAccount) => {
      setConfirmModal({
        title: `Disconnect ${account.displayName}?`,
        description: `This removes ${account.email} from RP Drive Sync and clears its active session token from device memory. Your files in Google Drive will not be deleted.`,
        confirmLabel: 'Disconnect account',
        tone: 'danger',
        onConfirm: () => {
          setConfirmModal(null);
          clearAccountToken(account.email);
          if (account.provider === 'google_drive') {
            void logout();
          }
          void deleteAccount(account.id);
          setAccounts((prev) => prev.filter((a) => a.id !== account.id));
          showToast('info', `Disconnected ${account.email}.`);
        },
      });
    },
    [showToast]
  );

  const applyLivePatch = useCallback(
    (patch: LiveProgressPatch) => {
      const { logEvent, ...fields } = patch;
      setLiveProgress((prev) => {
        const base: LiveSyncProgress = prev || {
          phase: 'scanning_local',
          pairName: fields.pairName || 'Folder sync',
          pairIndex: 1,
          totalPairs: 1,
          headline: 'Starting sync...',
          startedAt: Date.now(),
          localFilesScanned: 0,
          localBytesScanned: 0,
          remoteFilesScanned: 0,
          remoteFoldersScanned: 0,
          checksumsCompleted: 0,
          checksumsTotal: 0,
          actionsCompleted: 0,
          actionsTotal: 0,
          uploadedCount: 0,
          downloadedCount: 0,
          skippedCount: 0,
          currentFileBytes: 0,
          currentFileTotalBytes: 0,
          parallelConcurrency: settings.parallelThreads,
          activeTransfers: [],
          recentEvents: [],
        };
        const timeTag = new Date().toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        const nextEvents = logEvent
          ? [`[${timeTag}] ${logEvent}`, ...base.recentEvents].slice(0, 5)
          : base.recentEvents;
        return {
          ...base,
          ...fields,
          recentEvents: nextEvents,
        };
      });
    },
    [settings.parallelThreads]
  );

  // Execute approved on-device sync plans
  const runApprovedSync = useCallback(
    async (contexts: PairExecutionContext[], planningErrors: SyncLogEntry[]) => {
      const sessionId = `session-${Date.now()}`;
      const startIso = new Date().toISOString();
      const startMs = Date.now();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      const sessionLogs: SyncLogEntry[] = [
        {
          id: `log-start-${Date.now()}`,
          sessionId,
          kind: 'session_start',
          title: 'Sync started',
          subtitle: `${contexts.length} folder ${contexts.length === 1 ? 'pair' : 'pairs'} queued`,
          timestamp: startIso,
          severity: 'info',
        },
        ...planningErrors.map((e) => ({ ...e, sessionId })),
      ];

      setLogs((prev) => [...sessionLogs.reverse(), ...prev]);
      void appendLogEntries(sessionLogs);

      setStatus((prev) => ({
        ...prev,
        engineState: 'syncing',
        lastSyncStartedAt: startIso,
        statusMessage: 'Syncing...',
        activeSessionId: sessionId,
      }));

      try {
        const summary = await executeSyncPlans({
          sessionId,
          contexts,
          existingCheckpoints: checkpoints,
          settings,
          signal: controller.signal,
          callbacks: {
            onLog: (entry) => {
              setLogs((prev) => [entry, ...prev]);
              void appendLogEntries([entry]);
            },
            onCheckpointUpdate: (ckpt) => {
              setCheckpoints((prev) => {
                const exists = prev.some((c) => c.transferId === ckpt.transferId);
                return exists
                  ? prev.map((c) => (c.transferId === ckpt.transferId ? ckpt : c))
                  : [ckpt, ...prev];
              });
            },
            onCheckpointRemoved: (transferId) => {
              setCheckpoints((prev) => prev.filter((c) => c.transferId !== transferId));
            },
            onStatusMessage: (msg) => {
              setStatus((prev) => ({ ...prev, statusMessage: msg }));
            },
            onLiveProgress: applyLivePatch,
            onSummaryUpdate: (partialSummary) => {
              setStatus((prev) => ({ ...prev, recentChanges: partialSummary }));
            },
            onSavedQueueChange: (nextQueue) => {
              setSavedQueue(nextQueue);
            },
            onFolderIndexUpdate: handleFolderIndexUpdate,
          },
        });

        const endIso = new Date().toISOString();
        const durationSec = Math.max(1, Math.round((Date.now() - startMs) / 1000));
        const nextScheduled = settings.autosyncEnabled
          ? new Date(Date.now() + settings.intervalMinutes * 60 * 1000).toISOString()
          : null;

        const finishLog: SyncLogEntry = {
          id: `log-end-${Date.now()}`,
          sessionId,
          kind: 'session_end',
          title: 'Sync finished',
          subtitle: `${summary.uploaded} uploaded · ${summary.downloaded} downloaded · ${summary.alreadySyncedSkipped} already synced skipped`,
          timestamp: endIso,
          severity: 'info',
        };
        setLogs((prev) => [finishLog, ...prev]);
        void appendLogEntries([finishLog]);

        const finalStatus: SyncStatusState = {
          engineState: planningErrors.length > 0 ? 'error' : 'ready',
          lastSyncStartedAt: startIso,
          lastSyncEndedAt: endIso,
          lastDurationSeconds: durationSec,
          nextScheduledAt: nextScheduled,
          statusMessage: planningErrors.length > 0 ? 'Completed with errors' : 'Ready',
          recentChanges: summary,
          activeSessionId: null,
          resumablePairIds: [],
          interruptedByNetwork: false,
        };
        setStatus(finalStatus);
        void saveStatus(finalStatus);

        const hydratedAfter = await hydrateDatabase();
        setManifest(hydratedAfter.manifest);

        if (
          settings.notifications.onComplete &&
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted'
        ) {
          new Notification('RP Drive Sync complete', {
            body: `${summary.uploaded} uploaded, ${summary.downloaded} downloaded, ${summary.alreadySyncedSkipped} already synced skipped.`,
          });
        }
      } catch (err) {
        const isPaused = (err as Error)?.name === 'AbortError';
        const isAuthExpired = isDriveAuthExpiredError(err);
        const rawErrMsg = err instanceof Error ? err.message : 'Sync interrupted';
        const isNetworkDrop =
          !isPaused &&
          !isAuthExpired &&
          (!navigator.onLine ||
            /network|failed to fetch|offline|timeout|load failed|connection/i.test(rawErrMsg));
        const endIso = new Date().toISOString();
        const durationSec = Math.max(1, Math.round((Date.now() - startMs) / 1000));
        const resumableIds = contexts.map((c) => c.pair.id);

        if (isAuthExpired) {
          // Clear expired in-memory Drive tokens so tapping Resume triggers 1-tap session refresh
          const affectedAccIds = new Set(contexts.map((c) => c.pair.accountId));
          setAccounts((prev) =>
            prev.map((acc) => {
              if (acc.provider === 'google_drive' && affectedAccIds.has(acc.id)) {
                clearAccountToken(acc.email);
                return { ...acc, isConnected: false };
              }
              return acc;
            })
          );
          showToast(
            'info',
            'Your 1-hour Google Drive session expired mid-sync. Completed files and your scan queue are saved — tap Resume sync to refresh in 1 tap and continue.'
          );
        }

        const abortLog: SyncLogEntry = {
          id: `log-abort-${Date.now()}`,
          sessionId,
          kind: 'session_end',
          title: isAuthExpired
            ? 'Session expired (paused)'
            : isPaused
              ? 'Sync paused'
              : 'Sync interrupted',
          subtitle: isAuthExpired
            ? 'Google Drive access token expired after 1 hour — saved scan queue preserved for 1-tap resume'
            : isPaused
              ? 'Paused by user — completed files and byte-offset checkpoints saved for resume'
              : `${rawErrMsg} — progress saved for resume`,
          timestamp: endIso,
          severity: isPaused || isAuthExpired ? 'warning' : 'error',
        };
        setLogs((prev) => [abortLog, ...prev]);
        void appendLogEntries([abortLog]);

        setStatus((prev) => {
          const nextStatus: SyncStatusState = {
            ...prev,
            engineState: isPaused || isAuthExpired ? 'paused' : 'error',
            lastSyncEndedAt: endIso,
            lastDurationSeconds: durationSec,
            statusMessage: isAuthExpired
              ? 'Google Drive session expired — tap Resume sync'
              : isPaused
                ? 'Paused (ready to resume)'
                : isNetworkDrop
                  ? 'Network interrupted (ready to resume)'
                  : 'Interrupted (ready to resume)',
            activeSessionId: null,
            resumablePairIds: resumableIds,
            interruptedByNetwork: isNetworkDrop,
          };
          void saveStatus(nextStatus);
          return nextStatus;
        });

        // Hydrate incrementally persisted manifest entries so completed files are immediately recognized on resume
        hydrateDatabase()
          .then((hydratedAfter) => setManifest(hydratedAfter.manifest))
          .catch(() => {});
      } finally {
        abortControllerRef.current = null;
        setLiveProgress(null);
      }
    },
    [applyLivePatch, checkpoints, handleFolderIndexUpdate, settings, showToast]
  );

  // Trigger sync for all enabled pairs or one specific pair
  const handleTriggerSync = useCallback(
    async (targetPairs?: FolderPair[], options?: { background?: boolean }) => {
      if (status.engineState === 'syncing') return;
      const isBackground = Boolean(options?.background);

      if (accounts.length === 0) {
        if (!isBackground) {
          showToast('info', 'Sign in with Google Drive on the Status tab first.');
          setActiveTab('status');
        }
        return;
      }

      const pairsToSync = targetPairs || pairs.filter((p) => p.enabled);
      if (pairsToSync.length === 0) {
        if (!isBackground) {
          showToast(
            'info',
            'Add and enable a folder pair in Synced folders to begin syncing.'
          );
          setActiveTab('folders');
        }
        return;
      }

      // 1. Pre-authorize local folder handles IMMEDIATELY while the user's tap/click
      // activation is fresh — BEFORE Google sign-in popups or long Drive scans expire it!
      for (const pair of pairsToSync) {
        if (!pair.localHandleKey) continue;
        const dirHandle = await getDirectoryHandle(pair.localHandleKey);
        if (!dirHandle) continue;
        const permStatus = await ensureDirectoryPermission(
          dirHandle,
          pair.syncMode === 'upload_only' ? 'read' : 'readwrite',
          { allowPrompt: !isBackground }
        );
        if (permStatus === 'needs_user_activation') {
          setStatus((prev) => {
            const nextStatus: SyncStatusState = {
              ...prev,
              engineState: 'paused',
              statusMessage: 'Folder permission needed (tap Resume)',
              resumablePairIds: pairsToSync.map((p) => p.id),
            };
            void saveStatus(nextStatus);
            return nextStatus;
          });
          showToast(
            'info',
            `Browser security requires a quick tap to re-authorize "${pair.localPath}" after an app update or refresh. Tap Resume sync to continue.`
          );
          return;
        }
        if (permStatus === 'denied') {
          showToast('error', `Permission denied for local folder "${pair.localPath}".`);
          return;
        }
      }

      // 2. Seamless 1-tap Google Drive session refresh if a page reload / GitHub update cleared the in-memory token
      let effectiveAccounts = accounts;
      const neededGoogleAccountIds = new Set(pairsToSync.map((p) => p.accountId));
      const staleGoogleAcc = accounts.find(
        (acc) =>
          neededGoogleAccountIds.has(acc.id) &&
          acc.provider === 'google_drive' &&
          !getAccessToken(acc.email)
      );

      if (staleGoogleAcc) {
        if (isBackground) {
          setStatus((prev) => {
            const nextStatus: SyncStatusState = {
              ...prev,
              engineState: 'paused',
              statusMessage: 'Session refresh needed (tap Resume)',
              resumablePairIds: pairsToSync.map((p) => p.id),
            };
            void saveStatus(nextStatus);
            return nextStatus;
          });
          return;
        }
        setAuthError(null);
        setIsSigningIn(true);
        showToast(
          'info',
          `Refreshing Google Drive session for ${staleGoogleAcc.email}...`
        );
        try {
          const result = await googleSignIn(false, staleGoogleAcc.email);
          if (!result) {
            // Redirect initiated; browser will navigate away and return with token.
            return;
          }
          await finalizeGoogleConnection(result.user, result.accessToken);
          effectiveAccounts = accounts.map((a) =>
            a.id === staleGoogleAcc.id ||
            a.email.toLowerCase() === (result.user.email || '').toLowerCase()
              ? { ...a, isConnected: true }
              : a
          );
        } catch (err) {
          const message = formatAuthError(err);
          setAuthError(message);
          showToast('error', message);
          return;
        } finally {
          setIsSigningIn(false);
        }
      }

      const scanController = new AbortController();
      abortControllerRef.current = scanController;

      setLiveProgress({
        phase: 'scanning_local',
        pairName: pairsToSync[0].name,
        pairIndex: 1,
        totalPairs: pairsToSync.length,
        headline: `Scanning device folder "${pairsToSync[0].name}"`,
        currentItem: pairsToSync[0].localPath,
        startedAt: Date.now(),
        localFilesScanned: 0,
        localBytesScanned: 0,
        remoteFilesScanned: 0,
        remoteFoldersScanned: 0,
        checksumsCompleted: 0,
        checksumsTotal: 0,
        actionsCompleted: 0,
        actionsTotal: 0,
        uploadedCount: 0,
        downloadedCount: 0,
        skippedCount: 0,
        currentFileBytes: 0,
        currentFileTotalBytes: 0,
        parallelConcurrency: settings.parallelThreads,
        activeTransfers: [],
        recentEvents: [],
      });

      setStatus((prev) => ({
        ...prev,
        engineState: 'syncing',
        statusMessage: `Scanning "${pairsToSync[0].name}"...`,
        interruptedByNetwork: false,
      }));

      try {
        const { contexts, errors } = await buildSyncPlans({
          pairs: pairsToSync,
          accounts: effectiveAccounts,
          manifest,
          settings,
          signal: scanController.signal,
          allowPermissionPrompt: !isBackground,
          onProgress: (msg) => setStatus((prev) => ({ ...prev, statusMessage: msg })),
          onLiveProgress: applyLivePatch,
          onFolderIndexUpdate: handleFolderIndexUpdate,
          onSavedQueueChange: (nextQueue) => setSavedQueue(nextQueue),
        });

        if (contexts.length === 0 && errors.length > 0) {
          const stampedErrors = errors.map((e) => ({
            ...e,
            sessionId: `plan-${Date.now()}`,
          }));
          setLogs((prev) => [...stampedErrors, ...prev]);
          void appendLogEntries(stampedErrors);
          setStatus((prev) => {
            const nextStatus: SyncStatusState = {
              ...prev,
              engineState: 'error',
              statusMessage: 'Action needed',
              resumablePairIds: pairsToSync.map((p) => p.id),
            };
            void saveStatus(nextStatus);
            return nextStatus;
          });
          setLiveProgress(null);
          abortControllerRef.current = null;
          showToast('error', errors[0].subtitle || 'Could not start sync.');
          return;
        }

        // MANDATORY destructive / mutating confirmation gate before modifying or deleting user files
        if (planHasDestructiveMutations(contexts)) {
          const affectedItems: string[] = [];
          let remoteDeletes = 0;
          let localDeletes = 0;
          let overwrites = 0;

          for (const ctx of contexts) {
            for (const a of ctx.plan.actions) {
              if (a.type === 'delete_remote') {
                remoteDeletes++;
                affectedItems.push(`Delete in Drive: ${ctx.pair.remotePath}/${a.relativePath}`);
              } else if (a.type === 'delete_local') {
                localDeletes++;
                affectedItems.push(`Delete locally: ${ctx.pair.localPath}/${a.relativePath}`);
              } else if (a.type === 'upload_update' || a.type === 'download_update') {
                overwrites++;
                affectedItems.push(`Overwrite: ${a.relativePath}`);
              }
            }
          }

          setLiveProgress(null);
          abortControllerRef.current = null;
          setStatus((prev) => ({ ...prev, engineState: 'ready', statusMessage: 'Ready' }));

          setConfirmModal({
            title: 'Confirm file changes before syncing',
            description: `This sync cycle will perform ${overwrites} overwrite(s), ${remoteDeletes} Google Drive deletion(s), and ${localDeletes} local deletion(s). Review affected items below before continuing.`,
            items: affectedItems,
            confirmLabel: 'Confirm & sync',
            tone: remoteDeletes > 0 || localDeletes > 0 ? 'danger' : 'primary',
            requirePin:
              settings.security.pinEnabled && settings.security.requirePinForDestructive,
            pinRecord: settings.security.pinRecord,
            onConfirm: () => {
              setConfirmModal(null);
              void runApprovedSync(contexts, errors);
            },
          });
          return;
        }

        await runApprovedSync(contexts, errors);
      } catch (err) {
        const isPaused = (err as Error)?.name === 'AbortError';
        const rawErrMsg = err instanceof Error ? err.message : 'Unable to start sync.';
        const isNetworkDrop =
          !isPaused &&
          (!navigator.onLine ||
            /network|failed to fetch|offline|timeout|load failed|connection/i.test(rawErrMsg));
        setLiveProgress(null);
        abortControllerRef.current = null;
        setStatus((prev) => {
          const nextStatus: SyncStatusState = {
            ...prev,
            engineState: isPaused ? 'paused' : 'error',
            statusMessage: isPaused ? 'Paused (ready to resume)' : 'Error',
            resumablePairIds: pairsToSync.map((p) => p.id),
            interruptedByNetwork: isNetworkDrop,
          };
          void saveStatus(nextStatus);
          return nextStatus;
        });
        showToast(
          isPaused ? 'info' : 'error',
          isPaused
            ? 'Scan paused. Tap Resume sync anytime to continue.'
            : rawErrMsg
        );
      }
    },
    [
      accounts,
      applyLivePatch,
      finalizeGoogleConnection,
      handleFolderIndexUpdate,
      manifest,
      pairs,
      runApprovedSync,
      settings,
      showToast,
      status.engineState,
    ]
  );

  const handlePauseSync = useCallback(() => {
    abortControllerRef.current?.abort();
  }, []);

  // Immediately resume remaining queued items from the earlier saved scan without rescanning!
  const handleContinueFromSavedQueue = useCallback(
    async (queueToResume: SavedSyncQueue) => {
      setResumeModalRequest(null);
      if (status.engineState === 'syncing') return;

      const pruned = pruneCompletedQueueActions(queueToResume, manifest);
      if (!pruned) {
        await clearSyncQueue();
        setSavedQueue(null);
        showToast('success', 'All files from your earlier scan are already synced!');
        return;
      }

      const targetPairIds = new Set(pruned.pairs.map((p) => p.pairId));
      const targetPairs = pairs.filter((p) => targetPairIds.has(p.id));
      if (targetPairs.length === 0) {
        await clearSyncQueue();
        setSavedQueue(null);
        showToast('info', 'The folder pairs from your earlier scan are no longer configured.');
        return;
      }

      // 1. Pre-authorize local folder handles immediately while user tap activation is fresh
      for (const pair of targetPairs) {
        if (!pair.localHandleKey) continue;
        const dirHandle = await getDirectoryHandle(pair.localHandleKey);
        if (!dirHandle) continue;
        const permStatus = await ensureDirectoryPermission(
          dirHandle,
          pair.syncMode === 'upload_only' ? 'read' : 'readwrite',
          { allowPrompt: true }
        );
        if (permStatus === 'needs_user_activation') {
          showToast(
            'info',
            `Tap Resume sync again to grant local folder access for "${pair.localPath}".`
          );
          return;
        }
        if (permStatus === 'denied') {
          showToast('error', `Permission denied for local folder "${pair.localPath}".`);
          return;
        }
      }

      // 2. Refresh Google Drive token in 1 tap if cleared after a GitHub reload
      let effectiveAccounts = accounts;
      const neededGoogleAccountIds = new Set(targetPairs.map((p) => p.accountId));
      const staleGoogleAcc = accounts.find(
        (acc) =>
          neededGoogleAccountIds.has(acc.id) &&
          acc.provider === 'google_drive' &&
          !getAccessToken(acc.email)
      );

      if (staleGoogleAcc) {
        setAuthError(null);
        setIsSigningIn(true);
        showToast('info', `Refreshing Google Drive session for ${staleGoogleAcc.email}...`);
        try {
          const result = await googleSignIn(false, staleGoogleAcc.email);
          if (!result) return;
          await finalizeGoogleConnection(result.user, result.accessToken);
          effectiveAccounts = accounts.map((a) =>
            a.id === staleGoogleAcc.id ||
            a.email.toLowerCase() === (result.user.email || '').toLowerCase()
              ? { ...a, isConnected: true }
              : a
          );
        } catch (err) {
          const message = formatAuthError(err);
          setAuthError(message);
          showToast('error', message);
          return;
        } finally {
          setIsSigningIn(false);
        }
      }

      const { contexts, errors, prunedQueue } = await hydrateContextsFromSavedQueue({
        queue: pruned,
        pairs,
        accounts: effectiveAccounts,
        manifest,
        allowPermissionPrompt: true,
      });

      if (!prunedQueue) {
        await clearSyncQueue();
        setSavedQueue(null);
        showToast('success', 'All files from your earlier scan are already synced!');
        return;
      }

      if (contexts.length === 0 && errors.length > 0) {
        const stampedErrors = errors.map((e) => ({
          ...e,
          sessionId: `resume-${Date.now()}`,
        }));
        setLogs((prev) => [...stampedErrors, ...prev]);
        void appendLogEntries(stampedErrors);
        showToast('error', errors[0].subtitle || 'Could not resume from saved scan.');
        return;
      }

      // Respect the mandatory confirmation gate if destructive mutations remain
      if (planHasDestructiveMutations(contexts)) {
        const affectedItems: string[] = [];
        let remoteDeletes = 0;
        let localDeletes = 0;
        let overwrites = 0;

        for (const ctx of contexts) {
          for (const a of ctx.plan.actions) {
            if (a.type === 'delete_remote') {
              remoteDeletes++;
              affectedItems.push(`Delete in Drive: ${ctx.pair.remotePath}/${a.relativePath}`);
            } else if (a.type === 'delete_local') {
              localDeletes++;
              affectedItems.push(`Delete locally: ${ctx.pair.localPath}/${a.relativePath}`);
            } else if (a.type === 'upload_update' || a.type === 'download_update') {
              overwrites++;
              affectedItems.push(`Overwrite: ${a.relativePath}`);
            }
          }
        }

        setConfirmModal({
          title: 'Confirm remaining file changes before resuming',
          description: `Resuming will perform ${overwrites} overwrite(s), ${remoteDeletes} Google Drive deletion(s), and ${localDeletes} local deletion(s). Review affected items below before continuing.`,
          items: affectedItems,
          confirmLabel: 'Confirm & resume',
          tone: remoteDeletes > 0 || localDeletes > 0 ? 'danger' : 'primary',
          requirePin:
            settings.security.pinEnabled && settings.security.requirePinForDestructive,
          pinRecord: settings.security.pinRecord,
          onConfirm: () => {
            setConfirmModal(null);
            void runApprovedSync(contexts, errors);
          },
        });
        return;
      }

      showToast('info', 'Continuing directly from earlier scan — skipping full folder scan.');
      await runApprovedSync(contexts, errors);
    },
    [
      accounts,
      finalizeGoogleConnection,
      manifest,
      pairs,
      runApprovedSync,
      settings.security.pinEnabled,
      settings.security.pinRecord,
      settings.security.requirePinForDestructive,
      showToast,
      status.engineState,
    ]
  );

  // Use the persistent on-device folder index in IndexedDB to skip scanning the device folder completely
  const handleContinueFromFolderIndex = useCallback(
    async (targetPairs: FolderPair[]) => {
      setResumeModalRequest(null);
      if (status.engineState === 'syncing' || targetPairs.length === 0) return;

      // 1. Pre-authorize local folder handles immediately while user tap activation is fresh
      for (const pair of targetPairs) {
        if (!pair.localHandleKey) continue;
        const dirHandle = await getDirectoryHandle(pair.localHandleKey);
        if (!dirHandle) continue;
        const permStatus = await ensureDirectoryPermission(
          dirHandle,
          pair.syncMode === 'upload_only' ? 'read' : 'readwrite',
          { allowPrompt: true }
        );
        if (permStatus === 'needs_user_activation') {
          showToast(
            'info',
            `Tap Resume sync again to grant local folder access for "${pair.localPath}".`
          );
          return;
        }
        if (permStatus === 'denied') {
          showToast('error', `Permission denied for local folder "${pair.localPath}".`);
          return;
        }
      }

      // 2. Refresh Google Drive token in 1 tap if cleared after a GitHub reload
      let effectiveAccounts = accounts;
      const neededGoogleAccountIds = new Set(targetPairs.map((p) => p.accountId));
      const staleGoogleAcc = accounts.find(
        (acc) =>
          neededGoogleAccountIds.has(acc.id) &&
          acc.provider === 'google_drive' &&
          !getAccessToken(acc.email)
      );

      if (staleGoogleAcc) {
        setAuthError(null);
        setIsSigningIn(true);
        showToast('info', `Refreshing Google Drive session for ${staleGoogleAcc.email}...`);
        try {
          const result = await googleSignIn(false, staleGoogleAcc.email);
          if (!result) return;
          await finalizeGoogleConnection(result.user, result.accessToken);
          effectiveAccounts = accounts.map((a) =>
            a.id === staleGoogleAcc.id ||
            a.email.toLowerCase() === (result.user.email || '').toLowerCase()
              ? { ...a, isConnected: true }
              : a
          );
        } catch (err) {
          const message = formatAuthError(err);
          setAuthError(message);
          showToast('error', message);
          return;
        } finally {
          setIsSigningIn(false);
        }
      }

      const planController = new AbortController();
      abortControllerRef.current = planController;
      setStatus((prev) => ({
        ...prev,
        engineState: 'syncing',
        statusMessage: `Loading saved index for "${targetPairs[0].name}"...`,
        interruptedByNetwork: false,
      }));

      try {
        const { contexts, errors } = await buildSyncPlansFromIndex({
          pairs: targetPairs,
          indexesByPair: folderIndexes,
          accounts: effectiveAccounts,
          manifest,
          settings,
          signal: planController.signal,
          allowPermissionPrompt: true,
          onProgress: (msg) => setStatus((prev) => ({ ...prev, statusMessage: msg })),
          onLiveProgress: applyLivePatch,
          onFolderIndexUpdate: handleFolderIndexUpdate,
          onSavedQueueChange: (nextQueue) => setSavedQueue(nextQueue),
        });

        if (contexts.length === 0 && errors.length > 0) {
          const stampedErrors = errors.map((e) => ({
            ...e,
            sessionId: `index-${Date.now()}`,
          }));
          setLogs((prev) => [...stampedErrors, ...prev]);
          void appendLogEntries(stampedErrors);
          setLiveProgress(null);
          abortControllerRef.current = null;
          setStatus((prev) => ({ ...prev, engineState: 'error', statusMessage: 'Action needed' }));
          showToast('error', errors[0].subtitle || 'Could not sync using saved device index.');
          return;
        }

        if (planHasDestructiveMutations(contexts)) {
          const affectedItems: string[] = [];
          let remoteDeletes = 0;
          let localDeletes = 0;
          let overwrites = 0;

          for (const ctx of contexts) {
            for (const a of ctx.plan.actions) {
              if (a.type === 'delete_remote') {
                remoteDeletes++;
                affectedItems.push(`Delete in Drive: ${ctx.pair.remotePath}/${a.relativePath}`);
              } else if (a.type === 'delete_local') {
                localDeletes++;
                affectedItems.push(`Delete locally: ${ctx.pair.localPath}/${a.relativePath}`);
              } else if (a.type === 'upload_update' || a.type === 'download_update') {
                overwrites++;
                affectedItems.push(`Overwrite: ${a.relativePath}`);
              }
            }
          }

          setLiveProgress(null);
          abortControllerRef.current = null;
          setStatus((prev) => ({ ...prev, engineState: 'ready', statusMessage: 'Ready' }));

          setConfirmModal({
            title: 'Confirm file changes before syncing',
            description: `This sync cycle will perform ${overwrites} overwrite(s), ${remoteDeletes} Google Drive deletion(s), and ${localDeletes} local deletion(s). Review affected items below before continuing.`,
            items: affectedItems,
            confirmLabel: 'Confirm & sync',
            tone: remoteDeletes > 0 || localDeletes > 0 ? 'danger' : 'primary',
            requirePin:
              settings.security.pinEnabled && settings.security.requirePinForDestructive,
            pinRecord: settings.security.pinRecord,
            onConfirm: () => {
              setConfirmModal(null);
              void runApprovedSync(contexts, errors);
            },
          });
          return;
        }

        showToast('info', 'Using saved on-device folder index — skipped device folder scan.');
        await runApprovedSync(contexts, errors);
      } catch (err) {
        const isPaused = (err as Error)?.name === 'AbortError';
        const rawErrMsg = err instanceof Error ? err.message : 'Unable to sync from saved index.';
        setLiveProgress(null);
        abortControllerRef.current = null;
        setStatus((prev) => {
          const nextStatus: SyncStatusState = {
            ...prev,
            engineState: isPaused ? 'paused' : 'error',
            statusMessage: isPaused ? 'Paused (ready to resume)' : 'Error',
            resumablePairIds: targetPairs.map((p) => p.id),
          };
          void saveStatus(nextStatus);
          return nextStatus;
        });
        showToast(
          isPaused ? 'info' : 'error',
          isPaused ? 'Sync paused. Your saved device index is preserved.' : rawErrMsg
        );
      }
    },
    [
      accounts,
      applyLivePatch,
      finalizeGoogleConnection,
      folderIndexes,
      handleFolderIndexUpdate,
      manifest,
      runApprovedSync,
      settings,
      showToast,
      status.engineState,
    ]
  );

  const handleRescanAndSync = useCallback(
    async (request?: ResumeModalRequest | null) => {
      setResumeModalRequest(null);
      await clearSyncQueue();
      setSavedQueue(null);

      const targetPairs =
        request?.targetPairs && request.targetPairs.length > 0
          ? request.targetPairs
          : pairs.filter((p) => p.enabled);

      void handleTriggerSync(targetPairs.length > 0 ? targetPairs : undefined);
    },
    [handleTriggerSync, pairs]
  );

  /**
   * Unified entry point for ALL manual sync / resume buttons so the user is NEVER
   * forced into a full device folder scan when either a saved queue OR a complete
   * on-device folder index already exists in IndexedDB.
   */
  const requestSyncWithSavedChoice = useCallback(
    (explicitPairs?: FolderPair[]) => {
      if (status.engineState === 'syncing') return;

      const resolvedPairs =
        explicitPairs && explicitPairs.length > 0
          ? explicitPairs
          : (() => {
              const savedIds = status.resumablePairIds ?? [];
              const checkpointIds = Array.from(new Set(checkpoints.map((c) => c.pairId)));
              const preferredIds = savedIds.length > 0 ? savedIds : checkpointIds;
              const matched =
                preferredIds.length > 0
                  ? pairs.filter((p) => preferredIds.includes(p.id))
                  : [];
              return matched.length > 0 ? matched : pairs.filter((p) => p.enabled);
            })();

      const targetPairIdSet = new Set(resolvedPairs.map((p) => p.id));

      // 1. Prefer an unfinished saved queue matching these pairs
      const pruned = savedQueue ? pruneCompletedQueueActions(savedQueue, manifest) : null;
      if (pruned) {
        const filteredQueuePairs =
          targetPairIdSet.size > 0
            ? pruned.pairs.filter((qp) => targetPairIdSet.has(qp.pairId))
            : pruned.pairs;
        if (filteredQueuePairs.length > 0) {
          const queuePairIds = new Set(filteredQueuePairs.map((qp) => qp.pairId));
          const queueTargetPairs = pairs.filter((p) => queuePairIds.has(p.id));
          setResumeModalRequest({
            mode: 'saved_queue',
            queue: { ...pruned, pairs: filteredQueuePairs },
            targetPairs: queueTargetPairs.length > 0 ? queueTargetPairs : resolvedPairs,
          });
          return;
        }
      }

      // 2. Otherwise, check if our persistent on-device folder index already covers these pairs!
      if (hasCompleteLocalIndexesForPairs(resolvedPairs, folderIndexes)) {
        const usableIndexes = getUsableFolderIndexes(resolvedPairs, folderIndexes);
        setResumeModalRequest({
          mode: 'folder_index',
          indexes: usableIndexes,
          targetPairs: resolvedPairs,
        });
        return;
      }

      // 3. First-time sync for these pairs: run full scan (which saves the index as it finishes)
      void handleTriggerSync(resolvedPairs.length > 0 ? resolvedPairs : undefined);
    },
    [
      checkpoints,
      folderIndexes,
      handleTriggerSync,
      manifest,
      pairs,
      savedQueue,
      status.engineState,
      status.resumablePairIds,
    ]
  );

  const handleResumeSync = useCallback(() => {
    requestSyncWithSavedChoice();
  }, [requestSyncWithSavedChoice]);

  const handleResumeCheckpoint = useCallback(
    (ckpt: TransferCheckpoint) => {
      const targetPair = pairs.find((p) => p.id === ckpt.pairId);
      if (!targetPair) {
        showToast('error', 'The folder pair for this transfer was removed.');
        return;
      }
      requestSyncWithSavedChoice([targetPair]);
    },
    [pairs, requestSyncWithSavedChoice, showToast]
  );

  const handleDiscardCheckpoint = useCallback((transferId: string) => {
    void deleteCheckpoint(transferId);
    setCheckpoints((prev) => prev.filter((c) => c.transferId !== transferId));
  }, []);

  // Automatically resume sync when device network returns after a mid-sync network drop
  useEffect(() => {
    if (
      !hydrated ||
      !status.interruptedByNetwork ||
      status.engineState === 'syncing' ||
      !(status.resumablePairIds && status.resumablePairIds.length > 0)
    ) {
      return;
    }

    const handleOnline = () => {
      const targetPairs = pairs.filter((p) => status.resumablePairIds?.includes(p.id));
      if (targetPairs.length === 0) return;

      const allTokensReady = targetPairs.every((p) => {
        const acc = accounts.find((a) => a.id === p.accountId);
        return !acc || acc.provider !== 'google_drive' || Boolean(getAccessToken(acc.email));
      });

      if (allTokensReady) {
        const pruned = savedQueue ? pruneCompletedQueueActions(savedQueue, manifest) : null;
        if (pruned) {
          showToast('info', 'Connection restored — resuming directly from saved scan queue.');
          void handleContinueFromSavedQueue(pruned);
        } else {
          showToast('info', 'Connection restored — resuming sync automatically from saved checkpoints.');
          void handleTriggerSync(targetPairs, { background: true });
        }
      } else {
        showToast('info', 'Connection restored — tap Resume sync to continue from saved checkpoints.');
      }
    };

    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [
    accounts,
    handleContinueFromSavedQueue,
    handleTriggerSync,
    hydrated,
    manifest,
    pairs,
    savedQueue,
    showToast,
    status.engineState,
    status.interruptedByNetwork,
    status.resumablePairIds,
  ]);

  // Periodic Autosync scheduler while app is open
  useEffect(() => {
    if (!hydrated || !settings.autosyncEnabled || pairs.length === 0 || accounts.length === 0) {
      return;
    }
    const ms = settings.intervalMinutes * 60 * 1000;
    const timer = window.setInterval(() => {
      if (status.engineState === 'ready' && navigator.onLine) {
        void handleTriggerSync(undefined, { background: true });
      }
    }, ms);
    return () => window.clearInterval(timer);
  }, [
    hydrated,
    settings.autosyncEnabled,
    settings.intervalMinutes,
    pairs.length,
    accounts.length,
    status.engineState,
    handleTriggerSync,
  ]);

  // Folder pair CRUD handlers
  const handleSavePair = useCallback(
    async (
      savedPair: FolderPair,
      pickedHandle?: FileSystemDirectoryHandle,
      pickedMobileFiles?: File[]
    ) => {
      if (pickedHandle && savedPair.localHandleKey) {
        await saveDirectoryHandle(savedPair.localHandleKey, pickedHandle);
        clearMobileFolderFiles(savedPair.id);
      } else if (pickedMobileFiles && pickedMobileFiles.length > 0) {
        registerMobileFolderFiles(savedPair.id, pickedMobileFiles, savedPair.localPath);
      }
      await saveFolderPair(savedPair);
      setPairs((prev) => {
        const exists = prev.some((p) => p.id === savedPair.id);
        return exists
          ? prev.map((p) => (p.id === savedPair.id ? savedPair : p))
          : [...prev, savedPair];
      });
      setPairModalOpen(false);
      setEditingPair(null);
      showToast('success', `Saved folder pair "${savedPair.name}".`);
    },
    [showToast]
  );

  const handleTogglePairEnabled = useCallback((pairId: string, enabled: boolean) => {
    setPairs((prev) =>
      prev.map((p) => {
        if (p.id !== pairId) return p;
        const updated = { ...p, enabled };
        void saveFolderPair(updated);
        return updated;
      })
    );
  }, []);

  const handleSaveFilters = useCallback(
    (pairId: string, filters: FolderFilters) => {
      setPairs((prev) =>
        prev.map((p) => {
          if (p.id !== pairId) return p;
          const updated = { ...p, filters };
          void saveFolderPair(updated);
          return updated;
        })
      );
      setFiltersModalPair(null);
      showToast('success', 'Updated folder filters.');
    },
    [showToast]
  );

  const handleLinkLocalFolder = useCallback(
    async (pair: FolderPair) => {
      try {
        const handle = await pickLocalDirectory();
        await saveDirectoryHandle(pair.id, handle);
        clearMobileFolderFiles(pair.id);
        const updated: FolderPair = {
          ...pair,
          localPath: handle.name,
          localHandleKey: pair.id,
        };
        await saveFolderPair(updated);
        setPairs((prev) => prev.map((p) => (p.id === pair.id ? updated : p)));
        showToast('success', `Linked local folder "${handle.name}" to ${pair.name}.`);
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        showToast(
          'error',
          err instanceof Error
            ? err.message
            : 'Local folder picker unavailable in this browser context.'
        );
      }
    },
    [showToast]
  );

  const handleLinkMobileFiles = useCallback(
    (pair: FolderPair, files: File[]) => {
      const firstRel = (files[0] as File & { webkitRelativePath?: string })?.webkitRelativePath;
      const folderName =
        firstRel && firstRel.includes('/')
          ? firstRel.split('/')[0]
          : `${files.length} selected ${files.length === 1 ? 'file' : 'files'}`;
      registerMobileFolderFiles(pair.id, files, folderName);
      const updated: FolderPair = { ...pair, localPath: folderName };
      void saveFolderPair(updated);
      setPairs((prev) => prev.map((p) => (p.id === pair.id ? updated : p)));
      showToast(
        'success',
        `Loaded ${files.length} local ${files.length === 1 ? 'file' : 'files'} on-device for "${pair.name}".`
      );
    },
    [showToast]
  );

  const handleDeletePair = useCallback(
    (pair: FolderPair) => {
      setConfirmModal({
        title: `Delete "${pair.name}"?`,
        description:
          'Removes this sync pair and its encrypted local manifest from RP Drive Sync. Your existing files on device and in Google Drive stay untouched.',
        confirmLabel: 'Delete pair',
        tone: 'danger',
        onConfirm: () => {
          setConfirmModal(null);
          clearMobileFolderFiles(pair.id);
          void deleteFolderPair(pair.id);
          setPairs((prev) => prev.filter((p) => p.id !== pair.id));
          setFolderIndexes((prev) => {
            if (!prev[pair.id]) return prev;
            const next = { ...prev };
            delete next[pair.id];
            return next;
          });
          setSavedQueue((prev) => {
            if (!prev) return null;
            const remainingPairs = prev.pairs.filter((p) => p.pairId !== pair.id);
            if (remainingPairs.length === 0) {
              void clearSyncQueue();
              return null;
            }
            const nextQueue = { ...prev, pairs: remainingPairs };
            void saveSyncQueue(nextQueue);
            return nextQueue;
          });
          showToast('info', `Deleted folder pair "${pair.name}".`);
        },
      });
    },
    [showToast]
  );

  const handleExportLogs = useCallback(() => {
    const content = JSON.stringify(
      {
        app: 'RP Drive Sync',
        exportedAt: new Date().toISOString(),
        entries: logs,
      },
      null,
      2
    );
    downloadTextFile(`rp-drive-sync-logs-${Date.now()}.json`, content);
    showToast('success', 'Exported sync history logs.');
  }, [logs, showToast]);

  const handleClearLogs = useCallback(() => {
    setConfirmModal({
      title: 'Clear sync history?',
      description: 'Permanently removes all audit log entries stored locally on this device.',
      confirmLabel: 'Clear history',
      tone: 'danger',
      onConfirm: () => {
        setConfirmModal(null);
        void clearAllLogs();
        setLogs([]);
        showToast('info', 'Sync history cleared.');
      },
    });
  }, [showToast]);

  const handleExportConfig = useCallback(
    async (passphrase?: string) => {
      const json = await buildExportConfigJson(settings, pairs, passphrase);
      const suffix = passphrase?.trim() ? 'encrypted-backup' : 'config';
      downloadTextFile(`rp-drive-sync-${suffix}-${Date.now()}.json`, json);
      showToast(
        'success',
        passphrase?.trim()
          ? 'Exported AES-256-GCM encrypted backup file.'
          : 'Exported portable JSON configuration.'
      );
    },
    [pairs, settings, showToast]
  );

  const handleImportConfig = useCallback(
    (importedSettings: Omit<AppSettings, 'security'>, importedPairs: FolderPair[]) => {
      const merged: AppSettings = {
        ...importedSettings,
        security: settings.security,
      };
      handleUpdateSettings(merged);
      setPairs(importedPairs);
      for (const p of importedPairs) {
        void saveFolderPair(p);
      }
      showToast('success', `Imported ${importedPairs.length} folder pair(s).`);
    },
    [handleUpdateSettings, settings.security, showToast]
  );

  const handleExportDiagnostics = useCallback(() => {
    const diag = {
      app: 'RP Drive Sync',
      version: '1.0.0/20261213',
      timestamp: new Date().toISOString(),
      online: navigator.onLine,
      onDeviceEncryption: 'AES-256-GCM (non-extractable CryptoKey)',
      pairsCount: pairs.length,
      activePairsCount: pairs.filter((p) => p.enabled).length,
      pendingCheckpointsCount: checkpoints.length,
      recentLogsCount: logs.length,
      settingsSummary: {
        autosyncEnabled: settings.autosyncEnabled,
        intervalMinutes: settings.intervalMinutes,
        chunkSizeMB: settings.chunkSizeMB,
        parallelThreads: settings.parallelThreads,
        conflictPolicy: settings.conflictPolicy,
      },
    };
    downloadTextFile(
      `rp-drive-sync-diagnostics-${Date.now()}.json`,
      JSON.stringify(diag, null, 2)
    );
    showToast('success', 'Exported anonymized diagnostics report.');
  }, [checkpoints.length, logs.length, pairs, settings, showToast]);

  const handleWipeLocalData = useCallback(() => {
    setConfirmModal({
      title: 'Wipe all local device data?',
      description:
        'This permanently deletes all local folder pairs, encryption keys, manifests, history logs, and disconnects active Google Drive sessions on this device. Your files in Google Drive and on your phone storage are not deleted.',
      confirmLabel: 'Wipe everything locally',
      tone: 'danger',
      requirePin: settings.security.pinEnabled,
      pinRecord: settings.security.pinRecord,
      onConfirm: async () => {
        setConfirmModal(null);
        abortControllerRef.current?.abort();
        clearAllMobileSelections();
        await logout();
        await wipeAllLocalData();
        setSettings(DEFAULT_APP_SETTINGS);
        setStatus(createCleanInitialStatus());
        setAccounts([]);
        setPairs([]);
        setCheckpoints([]);
        setLogs([]);
        setManifest([]);
        setSavedQueue(null);
        setFolderIndexes({});
        setResumeModalRequest(null);
        setShowSettings(false);
        setActiveTab('status');
        showToast('info', 'All local vault data and session tokens have been wiped.');
      },
    });
  }, [settings.security.pinEnabled, settings.security.pinRecord, showToast]);

  const activePairsCount = pairs.filter((p) => p.enabled).length;
  const isSyncing = status.engineState === 'syncing';

  if (isLocked && settings.security.pinRecord) {
    return (
      <PinLockScreen
        pinRecord={settings.security.pinRecord}
        onUnlock={() => setIsLocked(false)}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#F7F9F4] text-[#18231A] dark:bg-[#111613] dark:text-[#E6EFE7]">
      {/* Top App Bar (Strict 3-Zone Contract on Desktop) */}
      <header className="sticky top-0 z-30 border-b border-[#DCE5D5] bg-[#F7F9F4]/95 backdrop-blur-sm dark:border-[#242F28] dark:bg-[#111613]/95">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-8 px-4 sm:px-6">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => {
              setShowSettings(false);
              setActiveTab('status');
            }}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-[#2E7D32] rounded-lg"
          >
            <img
              src={`${import.meta.env.BASE_URL}icon.svg`}
              alt=""
              className="h-7 w-7 rounded-lg shrink-0"
              aria-hidden="true"
            />
            <span className="font-display text-lg font-bold tracking-tight text-[#18231A] dark:text-[#E6EFE7]">
              RP Drive Sync
            </span>
          </button>

          {/* Zone 2: Clean Single-Line Navigation Links (Desktop) */}
          {!showSettings && (
            <nav
              aria-label="Primary sections"
              className="hidden md:flex items-center gap-6"
            >
              {TABS.map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(tab.id)}
                    className={`relative py-5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'text-[#1F5C24] font-semibold dark:text-[#81C784]'
                        : 'text-[#546457] hover:text-[#18231A] dark:text-[#9AA99D] dark:hover:text-[#E6EFE7]'
                    }`}
                  >
                    {tab.label}
                    {active && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-[#2E7D32] dark:bg-[#66BB6A]"
                      />
                    )}
                  </button>
                );
              })}
            </nav>
          )}

          {/* Zone 3: Primary Action + Overflow Menu */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (isSyncing) {
                  handlePauseSync();
                } else {
                  requestSyncWithSavedChoice();
                }
              }}
              aria-label={isSyncing ? 'Pause current sync' : 'Sync now'}
              className="inline-flex items-center gap-2 rounded-xl bg-[#2E7D32] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#256728] dark:bg-[#388E3C] dark:hover:bg-[#2E7D32] transition-colors whitespace-nowrap shrink-0"
            >
              {isSyncing ? (
                <>
                  <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Pause</span>
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Sync now</span>
                </>
              )}
            </button>

            <div className="relative">
              <button
                type="button"
                onClick={() => setOverflowOpen((v) => !v)}
                aria-label="Open app menu"
                aria-expanded={overflowOpen}
                aria-haspopup="menu"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-[#3B4B3E] hover:bg-[#E4ECE0] dark:text-[#B5C6B8] dark:hover:bg-[#1E2722]"
              >
                <MoreVertical className="h-5 w-5" aria-hidden="true" />
              </button>

              {overflowOpen && (
                <>
                  <div
                    className="fixed inset-0 z-30"
                    aria-hidden="true"
                    onClick={() => setOverflowOpen(false)}
                  />
                  <div
                    role="menu"
                    className="absolute right-0 top-11 z-40 w-52 overflow-hidden rounded-xl border border-[#DCE5D5] bg-white py-1 shadow-xl dark:border-[#2E3C34] dark:bg-[#1B231E]"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOverflowOpen(false);
                        setSettingsSection('accounts');
                        setShowSettings(true);
                      }}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm text-[#18231A] hover:bg-[#EFF3EA] dark:text-[#E6EFE7] dark:hover:bg-[#243028]"
                    >
                      <Settings className="h-4 w-4 text-[#546457] dark:text-[#9AA99D]" aria-hidden="true" />
                      <span>Settings</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOverflowOpen(false);
                        handleExportLogs();
                      }}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm text-[#18231A] hover:bg-[#EFF3EA] dark:text-[#E6EFE7] dark:hover:bg-[#243028]"
                    >
                      <Download className="h-4 w-4 text-[#546457] dark:text-[#9AA99D]" aria-hidden="true" />
                      <span>Export logs</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setOverflowOpen(false);
                        setSettingsSection('diagnostics');
                        setShowSettings(true);
                      }}
                      className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm text-[#18231A] hover:bg-[#EFF3EA] dark:text-[#E6EFE7] dark:hover:bg-[#243028]"
                    >
                      <LifeBuoy className="h-4 w-4 text-[#546457] dark:text-[#9AA99D]" aria-hidden="true" />
                      <span>Diagnostics</span>
                    </button>
                    <div className="my-1 border-t border-[#E6EEE1] dark:border-[#27322C]" />
                    <PWAInstallButton compact />
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Mobile 3-Tab Navigation Bar */}
        {!showSettings && (
          <nav
            aria-label="Mobile primary sections"
            role="tablist"
            className="grid grid-cols-3 border-t border-[#E4ECE0] md:hidden dark:border-[#232D27]"
          >
            {TABS.map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={`relative py-2.5 text-center text-xs font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'text-[#1F5C24] font-semibold dark:text-[#81C784]'
                      : 'text-[#546457] dark:text-[#9AA99D]'
                  }`}
                >
                  {tab.label}
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-4 bottom-0 h-0.5 rounded-full bg-[#2E7D32] dark:bg-[#66BB6A]"
                    />
                  )}
                </button>
              );
            })}
          </nav>
        )}
      </header>

      {/* Main Content Container */}
      <main className="mx-auto max-w-5xl px-4 py-6 pb-24 sm:px-6">
        {liveProgress && (showSettings || activeTab !== 'status') && (
          <LiveSyncCompactBanner
            progress={liveProgress}
            onViewStatus={() => {
              setShowSettings(false);
              setActiveTab('status');
            }}
            onPause={handlePauseSync}
          />
        )}

        {bannerMessage && (
          <div
            role="status"
            className={`mb-5 flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
              bannerMessage.tone === 'error'
                ? 'border-[#F2B8B5] bg-[#FDECEB] text-[#8A1C1C] dark:border-[#63292B] dark:bg-[#311819] dark:text-[#FCA5A5]'
                : bannerMessage.tone === 'success'
                  ? 'border-[#B9DCB9] bg-[#E8F5E9] text-[#143B18] dark:border-[#2B4D30] dark:bg-[#1A2F1E] dark:text-[#CBEFCC]'
                  : 'border-[#DCE5D5] bg-[#EFF3EA] text-[#18231A] dark:border-[#27322C] dark:bg-[#19201C] dark:text-[#E6EFE7]'
            }`}
          >
            <span>{bannerMessage.text}</span>
            <button
              type="button"
              onClick={() => setBannerMessage(null)}
              className="text-xs font-medium underline whitespace-nowrap"
            >
              Dismiss
            </button>
          </div>
        )}

        {!hydrated ? (
          <div className="space-y-4">
            <div className="h-56 animate-pulse rounded-2xl bg-[#EFF3EA] dark:bg-[#19201C]" />
            <div className="h-40 animate-pulse rounded-2xl bg-[#EFF3EA] dark:bg-[#19201C]" />
          </div>
        ) : showSettings ? (
          <SettingsView
            initialSection={settingsSection}
            settings={settings}
            accounts={accounts}
            pairs={pairs}
            logsCount={logs.length}
            isSigningIn={isSigningIn}
            authError={authError}
            onClearAuthError={() => setAuthError(null)}
            onBack={() => setShowSettings(false)}
            onUpdateSettings={handleUpdateSettings}
            onGoogleSignIn={handleGoogleSignIn}
            onGoogleRedirectSignIn={handleGoogleRedirectSignIn}
            onAddWebdavAccount={handleAddWebdavAccount}
            onRemoveAccount={handleRemoveAccount}
            onExportConfig={(passphrase) => void handleExportConfig(passphrase)}
            onImportConfig={handleImportConfig}
            onExportDiagnostics={handleExportDiagnostics}
            onLockNow={() => setIsLocked(true)}
            onWipeLocalData={handleWipeLocalData}
          />
        ) : activeTab === 'status' ? (
          <StatusView
            status={status}
            liveProgress={liveProgress}
            savedQueue={savedQueue}
            folderIndexes={folderIndexes}
            settings={settings}
            accounts={accounts}
            checkpoints={checkpoints}
            activePairsCount={activePairsCount}
            isSigningIn={isSigningIn}
            authError={authError}
            onClearAuthError={() => setAuthError(null)}
            onJumpToHistory={() => setActiveTab('history')}
            onGoogleSignIn={handleGoogleSignIn}
            onGoogleRedirectSignIn={handleGoogleRedirectSignIn}
            onResumeSync={handleResumeSync}
            onResumeCheckpoint={handleResumeCheckpoint}
            onPauseSync={handlePauseSync}
            onDiscardCheckpoint={handleDiscardCheckpoint}
            onOpenAccountsSettings={() => {
              setSettingsSection('accounts');
              setShowSettings(true);
            }}
          />
        ) : activeTab === 'history' ? (
          <SyncHistoryView
            logs={logs}
            density={settings.rowDensity}
            onExportLogs={handleExportLogs}
            onClearLogs={handleClearLogs}
          />
        ) : (
          <SyncedFoldersView
            pairs={pairs}
            accounts={accounts}
            folderIndexes={folderIndexes}
            settings={settings}
            isSyncing={isSyncing}
            onToggleMasterAutosync={(enabled) =>
              handleUpdateSettings({ ...settings, autosyncEnabled: enabled })
            }
            onTogglePairEnabled={handleTogglePairEnabled}
            onAddPair={() => {
              setEditingPair(null);
              setPairModalOpen(true);
            }}
            onEditPair={(pair) => {
              setEditingPair(pair);
              setPairModalOpen(true);
            }}
            onEditFilters={(pair) => setFiltersModalPair(pair)}
            onSyncPairNow={(pair) => requestSyncWithSavedChoice([pair])}
            onLinkLocalFolder={(pair) => void handleLinkLocalFolder(pair)}
            onLinkMobileFiles={handleLinkMobileFiles}
            onDeletePair={handleDeletePair}
          />
        )}
      </main>

      {/* Persistent Floating Action Button (FAB) on primary views */}
      {!showSettings && hydrated && (
        <button
          type="button"
          onClick={() => {
            if (isSyncing) {
              handlePauseSync();
            } else {
              requestSyncWithSavedChoice();
            }
          }}
          aria-label={isSyncing ? 'Pause active sync' : 'Run manual sync'}
          className="fixed bottom-6 right-6 z-30 inline-flex items-center gap-2.5 rounded-2xl bg-[#C8E6C9] px-5 py-3.5 text-sm font-semibold text-[#143B18] shadow-lg hover:bg-[#B7DFB9] active:scale-[0.98] dark:bg-[#234329] dark:text-[#D5F5D7] dark:hover:bg-[#2D5535] transition-all whitespace-nowrap"
        >
          {isSyncing ? (
            <>
              <Pause className="h-4 w-4" aria-hidden="true" />
              <span>Pause</span>
            </>
          ) : (
            <>
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Sync</span>
            </>
          )}
        </button>
      )}

      {/* Offline Status Banner */}
      <OfflineIndicator />

      {/* Modals */}
      <FolderPairModal
        isOpen={pairModalOpen}
        editingPair={editingPair}
        accounts={accounts}
        onClose={() => {
          setPairModalOpen(false);
          setEditingPair(null);
        }}
        onSave={(pair, handle, mobileFiles) =>
          void handleSavePair(pair, handle, mobileFiles)
        }
      />

      <FolderFiltersModal
        pair={filtersModalPair}
        onClose={() => setFiltersModalPair(null)}
        onSave={handleSaveFilters}
      />

      <ConfirmActionModal
        config={confirmModal}
        onCancel={() => setConfirmModal(null)}
      />

      <ResumeSyncModal
        request={resumeModalRequest}
        onUseSavedState={() => {
          if (!resumeModalRequest) return;
          if (resumeModalRequest.mode === 'saved_queue') {
            void handleContinueFromSavedQueue(resumeModalRequest.queue);
          } else {
            void handleContinueFromFolderIndex(resumeModalRequest.targetPairs);
          }
        }}
        onScanAgain={() => void handleRescanAndSync(resumeModalRequest)}
        onClose={() => setResumeModalRequest(null)}
      />
    </div>
  );
}
