const DEPLOYMENT_MODE = import.meta.env ? import.meta.env.DEPLOYMENT_MODE : 'local';
const API_BASE = DEPLOYMENT_MODE === 'netlify' ? '/functions/v1/app' : '/api';

export function apiUrl(path: string): string {
  return `${API_BASE}${path}`;
}
