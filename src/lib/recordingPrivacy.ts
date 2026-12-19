export const RECORDING_CONSENT_VERSION = 1;
export const RECORDING_CONSENT_KEY = 'yaya-recording-consent-v1';

export interface RecordingConsent {
  version: typeof RECORDING_CONSENT_VERSION;
  acceptedAt: string;
}

function browserStorage() {
  return typeof window === 'undefined' ? null : window.localStorage;
}

export function loadRecordingConsent(storage: Storage | null = browserStorage()): RecordingConsent | null {
  try {
    const value = JSON.parse(storage?.getItem(RECORDING_CONSENT_KEY) || 'null') as Partial<RecordingConsent> | null;
    if (value?.version !== RECORDING_CONSENT_VERSION || typeof value.acceptedAt !== 'string' || !Number.isFinite(Date.parse(value.acceptedAt))) return null;
    return { version: RECORDING_CONSENT_VERSION, acceptedAt: new Date(value.acceptedAt).toISOString() };
  } catch {
    return null;
  }
}

export function saveRecordingConsent(accepted: boolean, storage: Storage | null = browserStorage(), now = new Date()): RecordingConsent | null {
  try {
    if (!accepted) {
      storage?.removeItem(RECORDING_CONSENT_KEY);
      return null;
    }
    const consent = { version: RECORDING_CONSENT_VERSION, acceptedAt: now.toISOString() } as const;
    storage?.setItem(RECORDING_CONSENT_KEY, JSON.stringify(consent));
    return consent;
  } catch {
    return null;
  }
}
