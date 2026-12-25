// Feature-flagged, read-only Phase 5 song metadata service. No audio files are
// served or synthesized here; only validated original lyrics + license records.
import { readFileSync } from 'node:fs';
import { isV2FeatureEnabled } from '../shared/featureFlags.mjs';
import {
  listApprovedSongsV2,
  suggestApprovedSongV2,
  validateSongLibraryV2,
} from '../shared/songLibraryV2.ts';

const LIBRARY_PATH = new URL('../content/songLibraryV2.json', import.meta.url);

function errorBody(code, message) {
  return { error: { code, message } };
}
function response(status, body) {
  return { status, body };
}

export function createSongLibraryService(getEnv, options = {}) {
  let library = null;
  let unavailable = false;

  function enabled() {
    return isV2FeatureEnabled('songs', { YAYA_SONGS_V2_ENABLED: getEnv('YAYA_SONGS_V2_ENABLED') });
  }

  function load() {
    if (library) return library;
    if (unavailable) throw new Error('song_library_unavailable');
    try {
      const raw = options.library !== undefined
        ? options.library
        : JSON.parse(readFileSync(LIBRARY_PATH, 'utf8'));
      const checked = validateSongLibraryV2(raw);
      if (!checked.ok) throw new Error('song_library_invalid');
      library = checked.value;
      return library;
    } catch {
      unavailable = true;
      throw new Error('song_library_unavailable');
    }
  }

  function list() {
    if (!enabled()) return response(503, errorBody('songs_disabled', '歌曲库 2.0 尚未开启。'));
    try {
      return response(200, listApprovedSongsV2(load()));
    } catch {
      return response(503, errorBody('song_library_unavailable', '歌曲授权库暂时不可用；本轮不会播放或编造歌曲。'));
    }
  }

  function suggestionFor(input = {}) {
    if (!enabled()) return null;
    try {
      return suggestApprovedSongV2(load(), input);
    } catch {
      return null;
    }
  }

  return { list, suggestionFor, enabled };
}

export function createSongLibraryHandler(service) {
  return function songLibraryHandler(_req, res) {
    try {
      const result = service.list();
      res.status(result.status).json(result.body);
    } catch {
      res.status(503).json(errorBody('song_library_unavailable', '歌曲授权库暂时不可用。'));
    }
  };
}
