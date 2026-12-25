/**
 * Phase 5 song/library licensing metadata (default-closed, no audio playback).
 *
 * The catalog contains only project-authored original lyrics and explicit
 * license records. No recording, melody file, commercial lyric or artist
 * imitation is permitted by this schema version. Nothing here proves legal
 * title; it is an engineering authorization ledger and not a legal review.
 */
export const SONG_LIBRARY_V2_VERSION = 'yaya-songs-v1';
export const SONG_LIBRARY_V2_POLICY_VERSION = 'yaya-song-license-v1';

export type SongLanguageV2 = 'en' | 'zh' | 'mixed';
export type SongLicenseTypeV2 = 'project-owned-original';
export type SongStatusV2 = 'approved' | 'draft' | 'blocked';

export interface SongLicenseV2 {
  id: string;
  type: SongLicenseTypeV2;
  rightsHolder: string;
  sourceRef: string;
  clearedForAudioPlayback: boolean;
  reviewedAt: string;
  reviewNote: string;
}

export interface SongEntryV2 {
  id: string;
  title: string;
  language: SongLanguageV2;
  minAgeMonths: number;
  maxAgeMonths: number;
  theme: string;
  status: SongStatusV2;
  licenseId: string;
  lyrics: string[];
  audioAsset: null;
}

export interface SongLibraryV2 {
  libraryVersion: typeof SONG_LIBRARY_V2_VERSION;
  policyVersion: typeof SONG_LIBRARY_V2_POLICY_VERSION;
  licenses: SongLicenseV2[];
  songs: SongEntryV2[];
}

export interface SongSuggestionV2 {
  id: string;
  title: string;
  language: SongLanguageV2;
  theme: string;
  license: {
    id: string;
    type: SongLicenseTypeV2;
    rightsHolder: string;
    sourceRef: string;
  };
  audioPlayback: false;
  lyricsIncluded: false;
  providerCalls: 0;
  notMastery: true;
}

export interface SongLibraryListResponse {
  libraryVersion: typeof SONG_LIBRARY_V2_VERSION;
  policyVersion: typeof SONG_LIBRARY_V2_POLICY_VERSION;
  providerCalls: 0;
  audioPlaybackAvailable: false;
  totalApproved: number;
  songs: SongEntryV2[];
  licenses: SongLicenseV2[];
  note: string;
}

export type SongLibraryValidation =
  | { ok: true; value: SongLibraryV2 }
  | { ok: false; errors: string[] };

const ID_PATTERN = /^song:[a-z0-9][a-z0-9-]{2,60}$/;
const LICENSE_ID_PATTERN = /^license:[a-z0-9][a-z0-9-]{2,80}$/;
const THEME_PATTERN = /^[a-z][a-z0-9-]{1,30}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value: unknown, min: number, max: number): value is string {
  return typeof value === 'string' && value.trim().length >= min && value.length <= max && !CONTROL.test(value);
}

function onlyKeys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function safeSourceRef(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 240
    && (value.startsWith('docs/') || value.startsWith('https://'));
}

export function validateSongLibraryV2(input: unknown): SongLibraryValidation {
  if (!isRecord(input)) return { ok: false, errors: ['library_not_object'] };
  if (!onlyKeys(input, ['libraryVersion', 'policyVersion', 'licenses', 'songs'])) {
    return { ok: false, errors: ['library_field_not_allowed'] };
  }
  const errors: string[] = [];
  if (input.libraryVersion !== SONG_LIBRARY_V2_VERSION) errors.push('libraryVersion_invalid');
  if (input.policyVersion !== SONG_LIBRARY_V2_POLICY_VERSION) errors.push('policyVersion_invalid');
  if (!Array.isArray(input.licenses) || input.licenses.length > 100) errors.push('licenses_invalid');
  if (!Array.isArray(input.songs) || input.songs.length > 200) errors.push('songs_invalid');
  if (errors.length) return { ok: false, errors };

  const licenseIds = new Set<string>();
  const licenseFields = ['id', 'type', 'rightsHolder', 'sourceRef', 'clearedForAudioPlayback', 'reviewedAt', 'reviewNote'];
  for (const [index, raw] of (input.licenses as unknown[]).entries()) {
    const at = `licenses[${index}]`;
    if (!isRecord(raw) || !onlyKeys(raw, licenseFields)) {
      errors.push(`${at}_invalid`);
      continue;
    }
    if (typeof raw.id !== 'string' || !LICENSE_ID_PATTERN.test(raw.id)) errors.push(`${at}.id_invalid`);
    if (raw.id && licenseIds.has(raw.id as string)) errors.push(`${at}.id_duplicate`);
    if (raw.type !== 'project-owned-original') errors.push(`${at}.type_unsupported`);
    if (!boundedText(raw.rightsHolder, 2, 120)) errors.push(`${at}.rightsHolder_invalid`);
    if (!safeSourceRef(raw.sourceRef)) errors.push(`${at}.sourceRef_invalid`);
    if (raw.clearedForAudioPlayback !== false) errors.push(`${at}.audio_not_cleared`);
    if (typeof raw.reviewedAt !== 'string' || !DATE_PATTERN.test(raw.reviewedAt)
      || !Number.isFinite(Date.parse(`${raw.reviewedAt}T00:00:00Z`))) errors.push(`${at}.reviewedAt_invalid`);
    if (!boundedText(raw.reviewNote, 5, 300)) errors.push(`${at}.reviewNote_invalid`);
    if (typeof raw.id === 'string') licenseIds.add(raw.id);
  }

  const songIds = new Set<string>();
  const songFields = [
    'id', 'title', 'language', 'minAgeMonths', 'maxAgeMonths', 'theme',
    'status', 'licenseId', 'lyrics', 'audioAsset',
  ];
  for (const [index, raw] of (input.songs as unknown[]).entries()) {
    const at = `songs[${index}]`;
    if (!isRecord(raw) || !onlyKeys(raw, songFields)) {
      errors.push(`${at}_invalid`);
      continue;
    }
    if (typeof raw.id !== 'string' || !ID_PATTERN.test(raw.id)) errors.push(`${at}.id_invalid`);
    if (typeof raw.id === 'string' && songIds.has(raw.id)) errors.push(`${at}.id_duplicate`);
    if (!boundedText(raw.title, 1, 60) || /[<>]/.test(raw.title as string)) errors.push(`${at}.title_invalid`);
    if (!['en', 'zh', 'mixed'].includes(raw.language as string)) errors.push(`${at}.language_invalid`);
    if (!Number.isInteger(raw.minAgeMonths) || !Number.isInteger(raw.maxAgeMonths)
      || (raw.minAgeMonths as number) < 12 || (raw.maxAgeMonths as number) > 72
      || (raw.minAgeMonths as number) > (raw.maxAgeMonths as number)) errors.push(`${at}.ageRange_invalid`);
    if (typeof raw.theme !== 'string' || !THEME_PATTERN.test(raw.theme)) errors.push(`${at}.theme_invalid`);
    if (!['approved', 'draft', 'blocked'].includes(raw.status as string)) errors.push(`${at}.status_invalid`);
    if (typeof raw.licenseId !== 'string' || !licenseIds.has(raw.licenseId)) errors.push(`${at}.licenseId_missing`);
    if (!Array.isArray(raw.lyrics) || raw.lyrics.length < 2 || raw.lyrics.length > 6) {
      errors.push(`${at}.lyrics_invalid`);
    } else {
      for (const [lineIndex, line] of raw.lyrics.entries()) {
        if (typeof line !== 'string' || !line.trim() || line.length > 80 || CONTROL.test(line) || /[<>]/.test(line)) {
          errors.push(`${at}.lyrics[${lineIndex}]_invalid`);
        }
      }
    }
    // v1 deliberately has no audio asset representation: metadata cannot
    // accidentally authorize a recording, TTS-singing or commercial song.
    if (raw.audioAsset !== null) errors.push(`${at}.audioAsset_not_supported`);
    if (typeof raw.id === 'string') songIds.add(raw.id);
  }
  if (errors.length) return { ok: false, errors: [...new Set(errors)] };
  return { ok: true, value: input as unknown as SongLibraryV2 };
}

export function listApprovedSongsV2(library: SongLibraryV2): SongLibraryListResponse {
  const licenses = new Map(library.licenses.map((license) => [license.id, license]));
  const songs = library.songs
    .filter((song) => song.status === 'approved' && song.audioAsset === null && licenses.has(song.licenseId))
    .map((song) => ({ ...song, lyrics: [...song.lyrics] }));
  return {
    libraryVersion: library.libraryVersion,
    policyVersion: library.policyVersion,
    providerCalls: 0,
    audioPlaybackAvailable: false,
    totalApproved: songs.length,
    songs,
    licenses: library.licenses.map((license) => ({ ...license })),
    note: '仅含项目自编原创歌词与授权元数据；未提供、未授权任何录音/伴奏，不把普通 TTS 当作唱歌。',
  };
}

export function suggestApprovedSongV2(
  library: SongLibraryV2,
  input: { ageMonths?: number; text?: string } = {},
): SongSuggestionV2 | null {
  const ageMonths = Number.isInteger(input.ageMonths) ? input.ageMonths as number : 23;
  const text = String(input.text || '').toLowerCase();
  const preferredTheme = /(goodnight|bedtime|sleep|晚安|睡觉)/.test(text) ? 'bedtime'
    : /(sing|song|唱|歌曲)/.test(text) ? 'greeting' : null;
  const licenses = new Map(library.licenses.map((license) => [license.id, license]));
  const candidates = library.songs
    .filter((song) => song.status === 'approved' && song.audioAsset === null
      && song.minAgeMonths <= ageMonths && song.maxAgeMonths >= ageMonths
      && licenses.has(song.licenseId))
    .sort((left, right) => Number(right.theme === preferredTheme) - Number(left.theme === preferredTheme)
      || left.id.localeCompare(right.id));
  const selected = candidates[0];
  if (!selected) return null;
  const license = licenses.get(selected.licenseId)!;
  return {
    id: selected.id,
    title: selected.title,
    language: selected.language,
    theme: selected.theme,
    license: {
      id: license.id,
      type: license.type,
      rightsHolder: license.rightsHolder,
      sourceRef: license.sourceRef,
    },
    audioPlayback: false,
    lyricsIncluded: false,
    providerCalls: 0,
    notMastery: true,
  };
}
