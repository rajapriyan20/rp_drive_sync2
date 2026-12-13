import React, { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { PinRecord } from '../types/sync';
import { verifyPinDigest } from '../services/crypto';

interface PinLockScreenProps {
  pinRecord: PinRecord;
  onUnlock: () => void;
}

const MAX_ATTEMPTS_BEFORE_COOLDOWN = 5;
const COOLDOWN_SECONDS = 30;

export const PinLockScreen: React.FC<PinLockScreenProps> = ({ pinRecord, onUnlock }) => {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [cooldownSec, setCooldownSec] = useState(0);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (cooldownSec > 0 || verifying) return;
    if (!pin.trim()) {
      setError('Enter your PIN to unlock RP Drive Sync.');
      return;
    }

    setVerifying(true);
    try {
      const ok = await verifyPinDigest(pin.trim(), pinRecord);
      if (ok) {
        setPin('');
        setError(null);
        setFailedAttempts(0);
        onUnlock();
      } else {
        const nextFails = failedAttempts + 1;
        setFailedAttempts(nextFails);
        setPin('');
        if (nextFails >= MAX_ATTEMPTS_BEFORE_COOLDOWN) {
          setCooldownSec(COOLDOWN_SECONDS);
          setError(`Too many incorrect attempts. Try again in ${COOLDOWN_SECONDS} seconds.`);
        } else {
          setError(
            `Incorrect PIN (${MAX_ATTEMPTS_BEFORE_COOLDOWN - nextFails} attempts remaining before cooldown).`
          );
        }
      }
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#F7F9F4] p-4 dark:bg-[#111613]">
      <div className="w-full max-w-sm rounded-2xl border border-[#DCE5D5] bg-[#EFF3EA] p-6 dark:border-[#27322C] dark:bg-[#19201C]">
        <div className="flex flex-col items-center text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#C8E6C9] text-[#143B18] dark:bg-[#1E3A24] dark:text-[#CBEFCC]">
            <Lock className="h-6 w-6" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-xl font-semibold text-[#18231A] dark:text-[#E6EFE7]">
            RP Drive Sync locked
          </h1>
          <p className="mt-1 text-sm text-[#546457] dark:text-[#9AA99D]">
            Enter your on-device passcode to unlock your encrypted sync workspace.
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-4">
          <div>
            <label htmlFor="unlock-pin-input" className="sr-only">
              Passcode PIN
            </label>
            <input
              id="unlock-pin-input"
              type="password"
              inputMode="numeric"
              autoFocus
              disabled={cooldownSec > 0 || verifying}
              value={pin}
              onChange={(e) => {
                setPin(e.target.value);
                setError(null);
              }}
              placeholder="Enter PIN"
              className="w-full rounded-xl border border-[#CED9C7] bg-white px-4 py-3 text-center font-mono text-lg tracking-[0.35em] text-[#18231A] focus:border-[#2E7D32] focus:outline-none disabled:opacity-50 dark:border-[#304036] dark:bg-[#111613] dark:text-[#E6EFE7]"
            />
            {error && (
              <p role="alert" className="mt-2 text-center text-xs text-[#B3261E] dark:text-[#F28B82]">
                {cooldownSec > 0
                  ? `Too many incorrect attempts. Wait ${cooldownSec}s.`
                  : error}
              </p>
            )}
          </div>

          <button
            type="submit"
            disabled={cooldownSec > 0 || verifying}
            className="w-full rounded-xl bg-[#2E7D32] py-2.5 text-sm font-semibold text-white hover:bg-[#256728] disabled:opacity-50 transition-colors"
          >
            {verifying ? 'Verifying...' : cooldownSec > 0 ? `Locked (${cooldownSec}s)` : 'Unlock'}
          </button>
        </form>
      </div>
    </div>
  );
};
