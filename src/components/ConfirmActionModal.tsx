import React, { useEffect, useState } from 'react';
import { AlertTriangle, Lock } from 'lucide-react';
import { PinRecord } from '../types/sync';
import { verifyPinDigest } from '../services/crypto';

export interface ConfirmModalConfig {
  title: string;
  description: string;
  items?: string[];
  confirmLabel: string;
  tone?: 'danger' | 'primary';
  requirePin?: boolean;
  pinRecord?: PinRecord | null;
  onConfirm: () => void;
}

interface ConfirmActionModalProps {
  config: ConfirmModalConfig | null;
  onCancel: () => void;
}

export const ConfirmActionModal: React.FC<ConfirmActionModalProps> = ({
  config,
  onCancel,
}) => {
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  useEffect(() => {
    setPinInput('');
    setPinError(null);
    setVerifying(false);
  }, [config]);

  if (!config) return null;

  const needsPin = Boolean(config.requirePin && config.pinRecord);

  const handleConfirm = async () => {
    if (needsPin && config.pinRecord) {
      if (!pinInput.trim()) {
        setPinError('Enter your security PIN to confirm this action.');
        return;
      }
      setVerifying(true);
      try {
        const valid = await verifyPinDigest(pinInput.trim(), config.pinRecord);
        if (!valid) {
          setPinError('Incorrect PIN. Please try again.');
          return;
        }
      } finally {
        setVerifying(false);
      }
    }
    config.onConfirm();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-action-title"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#DCE5D5] bg-white p-6 shadow-2xl dark:border-[#2C3A32] dark:bg-[#18201B]">
        <div className="flex items-start gap-3">
          <div
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
              config.tone === 'danger'
                ? 'bg-[#FDECEB] text-[#B3261E] dark:bg-[#311819] dark:text-[#FCA5A5]'
                : 'bg-[#FFF9C4] text-[#5D4200] dark:bg-[#2E2714] dark:text-[#FDE68A]'
            }`}
          >
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <h2
              id="confirm-action-title"
              className="text-base font-semibold text-[#18231A] dark:text-[#E6EFE7]"
            >
              {config.title}
            </h2>
            <p className="mt-1.5 text-sm text-[#4A5B4D] dark:text-[#A9B9AC]">
              {config.description}
            </p>
          </div>
        </div>

        {config.items && config.items.length > 0 && (
          <ul className="mt-4 max-h-44 overflow-y-auto rounded-xl border border-[#E4ECE0] bg-[#F7F9F4] p-3 space-y-1.5 font-mono text-xs text-[#2B3D2F] dark:border-[#27322C] dark:bg-[#111613] dark:text-[#C5D5C8]">
            {config.items.slice(0, 12).map((item, idx) => (
              <li key={idx} className="truncate">
                {item}
              </li>
            ))}
            {config.items.length > 12 && (
              <li className="text-[#546457] dark:text-[#8E9F91]">
                ...and {config.items.length - 12} more items
              </li>
            )}
          </ul>
        )}

        {needsPin && (
          <div className="mt-4">
            <label
              htmlFor="confirm-pin-input"
              className="flex items-center gap-1.5 text-xs font-semibold text-[#3B4B3E] dark:text-[#B5C6B8]"
            >
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Enter Security PIN</span>
            </label>
            <input
              id="confirm-pin-input"
              type="password"
              inputMode="numeric"
              value={pinInput}
              onChange={(e) => {
                setPinInput(e.target.value);
                setPinError(null);
              }}
              placeholder="Enter PIN"
              className="mt-1.5 w-full rounded-xl border border-[#CED9C7] bg-[#F7F9F4] px-3.5 py-2 font-mono text-sm tracking-widest text-[#18231A] focus:border-[#2E7D32] focus:outline-none dark:border-[#304036] dark:bg-[#111613] dark:text-[#E6EFE7]"
            />
            {pinError && (
              <p className="mt-1 text-xs text-[#B3261E] dark:text-[#F28B82]">{pinError}</p>
            )}
          </div>
        )}

        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-xl border border-[#CED9C7] bg-white px-4 py-2 text-sm font-medium text-[#18231A] hover:bg-[#EFF3EA] dark:border-[#304036] dark:bg-[#121814] dark:text-[#E6EFE7]"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={verifying}
            onClick={() => void handleConfirm()}
            className={`rounded-xl px-4 py-2 text-sm font-semibold text-white transition-colors disabled:opacity-50 ${
              config.tone === 'danger'
                ? 'bg-[#B3261E] hover:bg-[#931E17]'
                : 'bg-[#2E7D32] hover:bg-[#256728]'
            }`}
          >
            {verifying ? 'Verifying...' : config.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
