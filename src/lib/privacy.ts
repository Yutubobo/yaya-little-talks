const PARENT_CONSENT_KEY = 'yaya-parent-consent-v1';

function browserStorage() {
  return typeof window === 'undefined' ? null : window.localStorage;
}

export function loadParentConsent(storage: Storage | null = browserStorage()) {
  try {
    const value = JSON.parse(storage?.getItem(PARENT_CONSENT_KEY) || 'null') as { version?: number; acceptedAt?: string } | null;
    return value?.version === 1 && typeof value.acceptedAt === 'string' && Boolean(value.acceptedAt);
  } catch {
    return false;
  }
}

export function saveParentConsent(accepted: boolean, storage: Storage | null = browserStorage(), now = new Date()) {
  try {
    if (accepted) storage?.setItem(PARENT_CONSENT_KEY, JSON.stringify({ version: 1, acceptedAt: now.toISOString() }));
    else storage?.removeItem(PARENT_CONSENT_KEY);
    return true;
  } catch {
    return false;
  }
}
