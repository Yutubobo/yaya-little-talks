const API_BASE = import.meta.env?.MODE === 'sites' ? '/functions/v1/app' : '/api';

export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}
