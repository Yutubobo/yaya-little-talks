/**
 * Shared knowledge retrieval contracts for the isolated V2 knowledge path.
 * V1 guideProvider / rag/ are not changed by these types.
 */

// "explanation" is retained for the existing local RAG POC fixture sources.
export const KNOWLEDGE_SOURCE_TYPES = ['pdf', 'markdown', 'obsidian', 'curriculum', 'web', 'explanation'] as const;
export type KnowledgeSourceType = (typeof KNOWLEDGE_SOURCE_TYPES)[number];
export type KnowledgeFallbackMode = 'fts_only' | 'vector_only' | 'rerank_fallback' | 'none';
export type KnowledgeMatchedBy = 'vector' | 'fts';

export interface SourceCitation {
  sourceId: string;
  sourceTitle: string;
  sourceType: KnowledgeSourceType;
  page?: number;
  headingPath: string[];
  chunkId: string;
  charStart?: number;
  charEnd?: number;
  excerpt: string;
}

export interface KnowledgeSearchRequest {
  query: string;
  learnerId?: string;
  collectionIds?: string[];
  conceptIds?: string[];
  language?: 'zh' | 'en' | 'mixed' | 'unknown';
  ageMonths?: number;
  topK?: number;
  rerank?: boolean;
}

export interface KnowledgeSearchResult {
  chunkId: string;
  score: number;
  text: string;
  citation: SourceCitation;
  matchedBy: KnowledgeMatchedBy[];
  conceptIds?: string[];
}

export interface KnowledgeSearchResponse {
  results: KnowledgeSearchResult[];
  generationId: string;
  latencyMs: number;
  fallbackMode?: KnowledgeFallbackMode;
  rerankApplied?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function optionalString(value: unknown, maxLength: number): boolean {
  return value === undefined || (typeof value === 'string' && value.length > 0 && value.length <= maxLength);
}

function optionalStringArray(value: unknown, maxItems: number): boolean {
  return value === undefined || (
    Array.isArray(value)
    && value.length <= maxItems
    && value.every((item) => typeof item === 'string' && item.length > 0 && item.length <= 120)
  );
}

export function validateKnowledgeSearchRequest(input: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ['request_not_object'] };
  if (typeof input.query !== 'string' || !input.query.trim() || input.query.length > 300) errors.push('query_invalid');
  if (!optionalString(input.learnerId, 80)) errors.push('learnerId_invalid');
  if (!optionalStringArray(input.collectionIds, 20)) errors.push('collectionIds_invalid');
  else if (
    Array.isArray(input.collectionIds)
    && input.collectionIds.some((item) => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(String(item)))
  ) errors.push('collectionIds_invalid');
  if (!optionalStringArray(input.conceptIds, 20)) errors.push('conceptIds_invalid');
  else if (
    Array.isArray(input.conceptIds)
    && input.conceptIds.some((item) => typeof item === 'string' && (!item.trim() || /[\u0000-\u001f\u007f]/.test(item)))
  ) errors.push('conceptIds_invalid');
  if (input.language !== undefined && !['zh', 'en', 'mixed', 'unknown'].includes(String(input.language))) errors.push('language_invalid');
  if (input.ageMonths !== undefined && (!Number.isInteger(input.ageMonths) || (input.ageMonths as number) < 0 || (input.ageMonths as number) > 120)) errors.push('ageMonths_invalid');
  if (input.topK !== undefined && (!Number.isInteger(input.topK) || (input.topK as number) < 1 || (input.topK as number) > 10)) errors.push('topK_invalid');
  if (input.rerank !== undefined && typeof input.rerank !== 'boolean') errors.push('rerank_invalid');
  return { ok: errors.length === 0, errors };
}

export function validateSourceCitation(input: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!isRecord(input)) return { ok: false, errors: ['citation_not_object'] };
  for (const key of ['sourceId', 'sourceTitle', 'chunkId', 'excerpt'] as const) {
    if (typeof input[key] !== 'string' || !input[key].trim()) errors.push(`${key}_missing`);
  }
  if (!KNOWLEDGE_SOURCE_TYPES.includes(input.sourceType as KnowledgeSourceType)) errors.push('sourceType_invalid');
  if (!Array.isArray(input.headingPath) || input.headingPath.some((item) => typeof item !== 'string')) errors.push('headingPath_invalid');
  if (input.page !== undefined && (!Number.isInteger(input.page) || (input.page as number) < 1)) errors.push('page_invalid');
  if (input.charStart !== undefined && (!Number.isInteger(input.charStart) || (input.charStart as number) < 0)) errors.push('charStart_invalid');
  if (input.charEnd !== undefined && (!Number.isInteger(input.charEnd) || (input.charEnd as number) < 0)) errors.push('charEnd_invalid');
  return { ok: errors.length === 0, errors };
}
