import React, { useState } from 'react';
import { Download, Smartphone, WifiOff, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

interface PWAInstallButtonProps {
  compact?: boolean;
  showWhenFallback?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  compact = false,
  showWhenFallback = true,
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) return null;
  if (!isInstallable && !isIOS && !showWhenFallback) return null;

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        className={
          compact
            ? 'flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left text-sm text-[#18231A] hover:bg-[#EFF3EA] dark:text-[#E6EFE7] dark:hover:bg-[#243028] transition-colors whitespace-nowrap'
            : 'inline-flex items-center gap-2 rounded-xl border border-[#C6D5C0] bg-white px-3.5 py-2 text-xs font-semibold text-[#1F3A22] hover:bg-[#EFF3EA] dark:border-[#304036] dark:bg-[#19201C] dark:text-[#D2E8D4] dark:hover:bg-[#222D26] transition-colors whitespace-nowrap shrink-0'
        }
      >
        <Download
          className="h-4 w-4 text-[#2E7D32] dark:text-[#66BB6A]"
          aria-hidden="true"
        />
        <span>{isIOS ? 'Install on iPhone' : 'Install app'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-guide-title"
        >
          <div className="w-full max-w-sm rounded-2xl border border-[#DCE5D5] bg-[#F7F9F4] p-6 shadow-2xl dark:border-[#2C3A32] dark:bg-[#18201B]">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#C8E6C9] text-[#143B18] dark:bg-[#1E3A24] dark:text-[#CBEFCC]">
                  <Smartphone className="h-5 w-5" aria-hidden="true" />
                </div>
                <h3
                  id="pwa-install-guide-title"
                  className="text-base font-semibold text-[#18231A] dark:text-[#E6EFE7]"
                >
                  Install RP Drive Sync
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install instructions"
                className="flex h-8 w-8 items-center justify-center rounded-lg text-[#546457] hover:bg-[#E4ECE0] dark:text-[#9AA99D] dark:hover:bg-[#232F28]"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {isIOS ? (
              <ol className="mt-4 list-decimal space-y-2 pl-5 text-sm text-[#3B4B3E] dark:text-[#B5C6B8]">
                <li>
                  Tap the <strong>Share</strong> icon in Safari&apos;s bottom toolbar.
                </li>
                <li>
                  Scroll down and tap <strong>Add to Home Screen</strong>.
                </li>
                <li>
                  Tap <strong>Add</strong> to launch RP Drive Sync as a standalone app.
                </li>
              </ol>
            ) : (
              <ol className="mt-4 list-decimal space-y-2 pl-5 text-sm text-[#3B4B3E] dark:text-[#B5C6B8]">
                <li>
                  Open this page directly in Chrome, Edge, or Brave on your phone or desktop.
                </li>
                <li>
                  Tap the browser menu (<strong>⋮</strong>) and choose{' '}
                  <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                </li>
                <li>
                  Once installed, RP Drive Sync runs offline-ready with all processing strictly on your device.
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-5 w-full rounded-xl bg-[#2E7D32] py-2.5 text-sm font-semibold text-white hover:bg-[#256728] transition-colors"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-5 left-5 z-40 flex items-center gap-2 rounded-lg border border-[#E6CA7A] bg-[#FFF9C4] px-3.5 py-2 text-xs font-medium text-[#5D4200] shadow-md dark:border-[#5C4C1E] dark:bg-[#2E2714] dark:text-[#FDE68A]"
    >
      <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span>Offline — paused transfers resume automatically once back online.</span>
    </div>
  );
};
