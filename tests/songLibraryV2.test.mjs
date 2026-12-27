import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createSongLibraryHandler, createSongLibraryService } from '../server/songLibraryService.mjs';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import {
  listApprovedSongsV2,
  suggestApprovedSongV2,
  validateSongLibraryV2,
} from '../shared/songLibraryV2.ts';

const catalogPath = fileURLToPath(new URL('../content/songLibraryV2.json', import.meta.url));
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'));

test('the committed song catalog is valid, original-metadata-only, and never grants audio playback', () => {
  const checked = validateSongLibraryV2(catalog);
  assert.equal(checked.ok, true, checked.ok ? '' : JSON.stringify(checked.errors));
  assert.equal(catalog.licenses.length, 1);
  assert.equal(catalog.licenses[0].type, 'project-owned-original');
  assert.equal(catalog.licenses[0].clearedForAudioPlayback, false);
  assert.equal(catalog.songs.every((song) => song.audioAsset === null), true);
  assert.equal(catalog.songs.every((song) => song.status === 'approved'), true);
  const listed = listApprovedSongsV2(checked.value);
  assert.equal(listed.providerCalls, 0);
  assert.equal(listed.audioPlaybackAvailable, false);
  assert.equal(listed.totalApproved, 2);
  assert.equal(listed.songs.map((song) => song.id).includes('song:hello-little-hands'), true);
  assert.equal(listed.songs.map((song) => song.id).includes('song:goodnight-little-window'), true);
  assert.equal(listed.licenses[0].clearedForAudioPlayback, false);
});

test('song catalog validation fails closed on license, audio, duplicate, age and unsafe lyric violations', () => {
  const valid = validateSongLibraryV2(catalog);
  assert.equal(valid.ok, true);

  const scenarios = [
    ['missing license', (value) => { value.songs[0].licenseId = 'license:not-present'; }, 'licenseId_missing'],
    ['audio without clearance', (value) => { value.songs[0].audioAsset = { url: 'https://example.invalid/song.mp3' }; }, 'audioAsset_not_supported'],
    ['license claims playback', (value) => { value.licenses[0].clearedForAudioPlayback = true; }, 'audio_not_cleared'],
    ['unsupported license type', (value) => { value.licenses[0].type = 'cc-by-4.0'; }, 'type_unsupported'],
    ['duplicate song id', (value) => { value.songs[1].id = value.songs[0].id; }, 'id_duplicate'],
    ['age range inverted', (value) => { value.songs[0].minAgeMonths = 40; value.songs[0].maxAgeMonths = 23; }, 'ageRange_invalid'],
    ['unsafe markup in lyrics', (value) => { value.songs[0].lyrics[0] = '<script>alert(1)</script>'; }, 'lyrics[0]_invalid'],
    ['too many lyric lines', (value) => { value.songs[0].lyrics = Array.from({ length: 7 }, () => 'A short line.'); }, 'lyrics_invalid'],
    ['unknown extra media field', (value) => { value.songs[0].recordingUrl = 'https://example.invalid/song.mp3'; }, 'songs[0]_invalid'],
    ['placeholder source reference', (value) => { value.licenses[0].sourceRef = 'replace-with-license-proof'; }, 'sourceRef_invalid'],
  ];
  for (const [name, mutate, expected] of scenarios) {
    const bad = structuredClone(catalog);
    mutate(bad);
    const result = validateSongLibraryV2(bad);
    assert.equal(result.ok, false, name);
    assert.ok(result.errors.some((error) => error.includes(expected)), `${name}: ${JSON.stringify(result.errors)}`);
  }
});

test('song service is default-off, filters only approved songs, and selects age-appropriate metadata deterministically', () => {
  const off = createSongLibraryService(() => undefined, { library: catalog });
  const offList = off.list();
  assert.equal(offList.status, 503);
  assert.equal(offList.body.error.code, 'songs_disabled');
  assert.equal(off.suggestionFor({ ageMonths: 23, text: '唱歌' }), null);

  const on = createSongLibraryService((name) => ({ YAYA_SONGS_V2_ENABLED: '1' }[name]), { library: catalog });
  const listed = on.list();
  assert.equal(listed.status, 200);
  assert.equal(listed.body.totalApproved, 2);
  assert.equal(listed.body.audioPlaybackAvailable, false);
  assert.equal(listed.body.songs.every((song) => song.audioAsset === null), true);
  const greeting = on.suggestionFor({ ageMonths: 23, text: '唱歌' });
  assert.equal(greeting.id, 'song:hello-little-hands');
  assert.equal(greeting.theme, 'greeting');
  assert.equal(greeting.audioPlayback, false);
  assert.equal(greeting.lyricsIncluded, false);
  assert.equal(greeting.license.clearedForAudioPlayback, undefined);
  assert.equal('lyrics' in greeting, false);
  const bedtime = on.suggestionFor({ ageMonths: 36, text: 'sing a song goodnight' });
  assert.equal(bedtime.id, 'song:goodnight-little-window');
  assert.equal(bedtime.theme, 'bedtime');
  assert.equal(on.suggestionFor({ ageMonths: 12, text: '唱歌' }), null);

  const draftCatalog = structuredClone(catalog);
  draftCatalog.songs[1].status = 'draft';
  const approved = listApprovedSongsV2(validateSongLibraryV2(draftCatalog).value);
  assert.equal(approved.songs.some((song) => song.id === 'song:goodnight-little-window'), false);
  assert.equal(validateSongLibraryV2(draftCatalog).ok, true);
  const draftSuggestion = suggestApprovedSongV2(validateSongLibraryV2(draftCatalog).value, { ageMonths: 36, text: 'goodnight' });
  assert.equal(draftSuggestion.id, 'song:hello-little-hands');
});

test('corrupt catalog never leaks records and HTTP GET /api/songs uses the read-only service contract', async (t) => {
  const badCatalog = structuredClone(catalog);
  badCatalog.songs[0].audioAsset = { url: 'https://example.invalid/not-allowed.mp3' };
  const invalid = createSongLibraryService((name) => ({ YAYA_SONGS_V2_ENABLED: '1' }[name]), { library: badCatalog });
  const failed = invalid.list();
  assert.equal(failed.status, 503);
  assert.equal(failed.body.error.code, 'song_library_unavailable');
  assert.equal(JSON.stringify(failed.body).includes('Hello, Little Hands'), false);
  assert.equal(invalid.suggestionFor({ ageMonths: 23, text: '唱歌' }), null);

  const service = createSongLibraryService((name) => ({ YAYA_SONGS_V2_ENABLED: '1' }[name]), { library: catalog });
  const app = express();
  app.get('/api/songs', createSongLibraryHandler(service));
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const response = await fetch(`http://127.0.0.1:${port}/api/songs`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.totalApproved, 2);
  assert.equal(body.providerCalls, 0);
  assert.equal(body.audioPlaybackAvailable, false);
  assert.equal(body.songs.every((song) => song.audioAsset === null), true);
});

function songRequest(text, ageMonths = 23) {
  return {
    learnerId: 'learner-song',
    sessionId: 'song-session',
    input: { type: 'text', text },
    context: { ageMonths, concepts: [], knowledgeStates: [] },
  };
}

test('Tutor V2 song requests keep honest no-audio guidance and attach approved metadata only when enabled', async () => {
  const env = {
    YAYA_TUTOR_V2_ENABLED: '1',
    YAYA_SONGS_V2_ENABLED: '1',
  };
  const library = createSongLibraryService((name) => env[name], { library: catalog });
  const off = createTutorV2Service((name) => env[name], { now: () => new Date('2026-12-25T08:00:00.000Z') });
  const on = createTutorV2Service((name) => env[name], {
    songLibrary: library,
    now: () => new Date('2026-12-25T08:00:00.000Z'),
  });
  const offTurn = await off.turn(songRequest('唱歌'));
  const onTurn = await on.turn(songRequest('唱歌'));
  assert.equal(offTurn.status, 200);
  assert.equal(onTurn.status, 200);
  assert.equal(onTurn.body.action, 'encourage');
  assert.equal(onTurn.body.decision.strategyId, 'chat-song-unavailable');
  assert.match(onTurn.body.responseText, /can't play a song yet/i);
  assert.equal('songSuggestion' in offTurn.body, false);
  assert.equal(onTurn.body.responseText, offTurn.body.responseText);
  assert.equal(onTurn.body.difficulty, offTurn.body.difficulty);
  assert.deepEqual(onTurn.body.decision, offTurn.body.decision);
  const { songSuggestion, ...onCore } = onTurn.body;
  assert.deepEqual(onCore, offTurn.body);
  assert.equal(songSuggestion.id, 'song:hello-little-hands');
  assert.equal(songSuggestion.audioPlayback, false);
  assert.equal(songSuggestion.lyricsIncluded, false);
  assert.equal(songSuggestion.providerCalls, 0);
  assert.equal(songSuggestion.notMastery, true);
  assert.equal(JSON.stringify(songSuggestion).includes('Hello, little hands'), false);
  assert.equal(JSON.stringify(onTurn.body).includes('clap, clap, clap'), false);
  assert.equal(onTurn.body.decision.retrieval.requested, false);

  const bedtime = await on.turn(songRequest('sing a song goodnight', 36));
  assert.equal(bedtime.body.action, 'encourage');
  assert.equal(bedtime.body.decision.strategyId, 'chat-song-unavailable');
  assert.equal(bedtime.body.songSuggestion.id, 'song:goodnight-little-window');
  const nonSong = await on.turn(songRequest('你好', 23));
  assert.equal(nonSong.body.action, 'encourage');
  assert.equal('songSuggestion' in nonSong.body, false);
});
