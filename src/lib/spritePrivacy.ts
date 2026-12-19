export const SPRITE_CONSENT_VERSION = 1;
export const SPRITE_CONSENT_KEY = 'mengbao-sprite-consent-v1';

export interface SpriteConsent {
  version: typeof SPRITE_CONSENT_VERSION;
  acceptedAt: string;
  householdAdultsAcknowledgedAt: string;
}

function browserStorage() {
  return typeof window === 'undefined' ? null : window.localStorage;
}

export function loadSpriteConsent(storage: Storage | null = browserStorage()): SpriteConsent | null {
  try {
    const value = JSON.parse(storage?.getItem(SPRITE_CONSENT_KEY) || 'null') as Partial<SpriteConsent> | null;
    if (value?.version !== SPRITE_CONSENT_VERSION || typeof value.acceptedAt !== 'string' || typeof value.householdAdultsAcknowledgedAt !== 'string') return null;
    if (!Number.isFinite(Date.parse(value.acceptedAt)) || !Number.isFinite(Date.parse(value.householdAdultsAcknowledgedAt))) return null;
    return {
      version: SPRITE_CONSENT_VERSION,
      acceptedAt: new Date(value.acceptedAt).toISOString(),
      householdAdultsAcknowledgedAt: new Date(value.householdAdultsAcknowledgedAt).toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveSpriteConsent(accepted: boolean, storage: Storage | null = browserStorage(), now = new Date()): SpriteConsent | null {
  try {
    if (!accepted) {
      storage?.removeItem(SPRITE_CONSENT_KEY);
      return null;
    }
    const acceptedAt = now.toISOString();
    const consent = { version: SPRITE_CONSENT_VERSION, acceptedAt, householdAdultsAcknowledgedAt: acceptedAt } as const;
    storage?.setItem(SPRITE_CONSENT_KEY, JSON.stringify(consent));
    return consent;
  } catch {
    return null;
  }
}
