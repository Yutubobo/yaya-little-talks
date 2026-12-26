/**
 * Phase 5 visual-choice activity (pure, deterministic, model-free).
 *
 * This is a small multimodal slice: it attaches three safe emoji+text choices
 * (with optional project-authored local SVG illustrations for a small safe
 * word allowlist) to an already-pending Tutor V2 word practice opportunity.
 * It does not fetch or play audio, does not accept images from the child, does
 * not call a model and never writes LearningEvidence/Mastery by itself.
 */
import { emojiForObject } from './emojiMap.ts';

export const VISUAL_ACTIVITY_V2_POLICY_VERSION = 'yaya-tutor-visual-activity-v2-rules-v1';
export const VISUAL_ACTIVITY_IMAGE_PATHS: Readonly<Record<string, string>> = Object.freeze({
  apple: '/activity-v2/apple.svg',
  banana: '/activity-v2/banana.svg',
  cat: '/activity-v2/cat.svg',
  dog: '/activity-v2/dog.svg',
  fish: '/activity-v2/fish.svg',
  sun: '/activity-v2/sun.svg',
  rain: '/activity-v2/rain.svg',
});

export interface VisualActivityV2Concept {
  conceptId: string;
  title: string;
  kind?: 'word' | 'sentence' | 'reading' | 'knowledge';
}

export interface VisualActivityV2Option {
  optionId: string;
  conceptId: string;
  label: string;
  visual: string;
  imagePath: string | null;
}

export interface VisualActivityV2Info {
  policyVersion: typeof VISUAL_ACTIVITY_V2_POLICY_VERSION;
  activityId: string;
  kind: 'visual_choice';
  modality: 'text+emoji+image';
  prompt: string;
  targetConceptId: string;
  options: VisualActivityV2Option[];
  audioAsset: null;
  providerCalls: 0;
  notMastery: true;
}

export interface BuildVisualActivityV2Input {
  concepts: readonly VisualActivityV2Concept[];
  targetConceptId: string | null;
  turnId: string;
}

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isWordConcept(concept: VisualActivityV2Concept): boolean {
  if (concept.kind !== undefined) return concept.kind === 'word';
  return concept.conceptId.startsWith('word:');
}

function suffix(conceptId: string): string {
  const separator = conceptId.indexOf(':');
  return separator >= 0 ? conceptId.slice(separator + 1) : conceptId;
}

function safeLabel(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback.slice(0, 80);
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (!trimmed || trimmed.length > 80 || CONTROL_CHARS.test(trimmed)) return fallback.slice(0, 80);
  return trimmed;
}

function hashText(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(index), 0x01000193) >>> 0;
  }
  return hash;
}

export function imagePathForObject(id: string): string | null {
  if (typeof id !== 'string') return null;
  return VISUAL_ACTIVITY_IMAGE_PATHS[id.trim().toLowerCase()] || null;
}

export function buildVisualActivityV2(input: BuildVisualActivityV2Input): VisualActivityV2Info | null {
  if (!isRecord(input) || typeof input.targetConceptId !== 'string' || !Array.isArray(input.concepts)) return null;
  const targetConceptId = input.targetConceptId;
  if (!targetConceptId.startsWith('word:') || targetConceptId.length > 160) return null;
  const targetKey = suffix(targetConceptId);
  const targetVisual = emojiForObject(targetKey);
  if (!targetVisual) return null;
  const rawConcepts = input.concepts as unknown[];
  const concepts: VisualActivityV2Concept[] = [];
  for (const raw of rawConcepts) {
    if (!isRecord(raw) || typeof raw.conceptId !== 'string' || typeof raw.title !== 'string') continue;
    if (raw.conceptId.length > 160 || raw.title.length > 240 || CONTROL_CHARS.test(raw.conceptId) || CONTROL_CHARS.test(raw.title)) continue;
    if (raw.kind !== undefined && !['word', 'sentence', 'reading', 'knowledge'].includes(String(raw.kind))) continue;
    concepts.push({
      conceptId: raw.conceptId,
      title: raw.title,
      ...(raw.kind !== undefined ? { kind: raw.kind as VisualActivityV2Concept['kind'] } : {}),
    });
  }
  const targetConcept = concepts.find((concept) => concept.conceptId === targetConceptId);
  if (targetConcept && !isWordConcept(targetConcept)) return null;

  const distractors: Array<{ conceptId: string; label: string; visual: string; imagePath: string | null }> = [];
  const seen = new Set<string>([targetConceptId]);
  for (const concept of [...concepts].sort((left, right) => left.conceptId.localeCompare(right.conceptId))) {
    if (seen.has(concept.conceptId) || !isWordConcept(concept)) continue;
    const key = suffix(concept.conceptId);
    const visual = emojiForObject(key);
    if (!visual) continue;
    seen.add(concept.conceptId);
    distractors.push({
      conceptId: concept.conceptId,
      label: safeLabel(concept.title, key),
      visual,
      imagePath: imagePathForObject(key),
    });
  }
  if (distractors.length < 2) return null;

  const turnId = typeof input.turnId === 'string' && input.turnId.length > 0 && input.turnId.length <= 200 && !CONTROL_CHARS.test(input.turnId)
    ? input.turnId
    : 'turn';
  const seed = hashText(`${turnId}:${targetConceptId}`);
  const start = seed % distractors.length;
  const pickedDistractors = [
    distractors[start],
    distractors[(start + 1) % distractors.length],
  ];
  const targetOption = {
    conceptId: targetConceptId,
    label: safeLabel(targetConcept?.title, targetKey),
    visual: targetVisual,
    imagePath: imagePathForObject(targetKey),
  };
  const targetPosition = hashText(`position:${targetConceptId}:${turnId}`) % 3;
  const choices = [
    ...pickedDistractors.slice(0, targetPosition),
    targetOption,
    ...pickedDistractors.slice(targetPosition),
  ];

  return {
    policyVersion: VISUAL_ACTIVITY_V2_POLICY_VERSION,
    activityId: `visual-choice:${turnId}:${targetConceptId}`,
    kind: 'visual_choice',
    modality: 'text+emoji+image',
    prompt: `Find the ${targetKey}!`,
    targetConceptId,
    options: choices.map((choice, index) => ({
      optionId: `option-${index + 1}`,
      ...choice,
    })),
    audioAsset: null,
    providerCalls: 0,
    notMastery: true,
  };
}
