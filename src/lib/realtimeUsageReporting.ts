import { buildRealtimeUsageReport, type RealtimeUsageReport } from '../../shared/realtimeUsageV2.ts';
import { appPassphraseHeaders } from './access.ts';
import { apiUrl } from './api.ts';

export type RealtimeUsageFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export interface RealtimeUsageReportPayload {
  usage: RealtimeUsageReport;
}

/** Build the only payload permitted to leave the browser: fixed token counts, no IDs or media. */
export function buildRealtimeUsageReportPayload(usage: unknown): RealtimeUsageReportPayload | null {
  const report = buildRealtimeUsageReport(usage);
  return report ? { usage: report } : null;
}

/**
 * Best-effort, default-off reporting to the Node-local unverified aggregation
 * endpoint. Failure is intentionally silent to the teaching flow; callers never
 * retry, and a report is sent only for a newly captured local sample.
 */
export async function reportRealtimeUsage(usage: unknown, fetchImpl: RealtimeUsageFetch = fetch): Promise<boolean> {
  const payload = buildRealtimeUsageReportPayload(usage);
  if (!payload) return false;
  try {
    const response = await fetchImpl(apiUrl('/realtime/usage'), {
      method: 'POST',
      headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
      keepalive: true,
    });
    return response.ok;
  } catch {
    return false;
  }
}
