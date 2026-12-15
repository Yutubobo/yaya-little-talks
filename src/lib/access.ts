export const APP_PASSPHRASE_STORAGE_KEY = 'yaya-app-passphrase-v1';
export const APP_PASSPHRASE_REJECTED_EVENT = 'yaya-app-passphrase-rejected';

let activePassphrase = '';

export function loadAppPassphrase(): string {
  if (activePassphrase) return activePassphrase;
  if (typeof window === 'undefined') return activePassphrase;
  try {
    activePassphrase = window.localStorage.getItem(APP_PASSPHRASE_STORAGE_KEY) || '';
  } catch {
    return '';
  }
  return activePassphrase;
}

export function saveAppPassphrase(value: string) {
  activePassphrase = value.trim();
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(APP_PASSPHRASE_STORAGE_KEY, activePassphrase);
  } catch {
    return false;
  }
  return true;
}

export function clearAppPassphrase() {
  activePassphrase = '';
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(APP_PASSPHRASE_STORAGE_KEY);
  } catch {
    return;
  }
}

export function appPassphraseHeaders(headers: HeadersInit = {}): Headers {
  const result = new Headers(headers);
  const passphrase = loadAppPassphrase();
  if (passphrase) result.set('X-App-Passphrase', passphrase);
  return result;
}

export function reportAppPassphraseRejected(response: Response) {
  if (response.status !== 401) return;
  clearAppPassphrase();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(APP_PASSPHRASE_REJECTED_EVENT));
}
