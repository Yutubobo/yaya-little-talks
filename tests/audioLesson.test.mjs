import test from 'node:test';
import assert from 'node:assert/strict';
import { Rating } from 'ts-fsrs';
import { UNITS, emptyCurriculumState, exposureGrade, recordSentenceExposure } from '../src/lib/curriculum.ts';
import { DEFAULT_SETTINGS } from '../src/lib/data.ts';
import { loadTutorSettings, saveTutorSettings } from '../src/lib/persona.ts';
import { isSessionRecord } from '../src/lib/sessions.ts';
import {
  DEFAULT_LESSON_SENTENCE_COUNT,
  LESSON_PAUSE_SECONDS,
  PREFETCH_WINDOW_SECONDS,
  beginAudioLessonSession,
  buildAudioLesson,
  createSilenceWav,
  finishAudioLessonSession,
  secondsUntilSentence,
  sentencesWithinPrefetchWindow,
} from '../src/lib/audioLesson.ts';
import { AudioLessonPlayer, OFFLINE_SPEECH_NOTICE, SLOW_NETWORK_SKIP_NOTICE } from '../src/lib/audioLessonPlayer.ts';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
}

function dailyPlan(count) {
  return {
    date: '2026-12-16',
    scenario: '早餐时间',
    sentences: Array.from({ length: count }, (_, index) => ({
      id: `sentence-${index + 1}`,
      en: `I can see item number ${index + 1}.`,
      zh: `我看见第${index + 1}个。`,
      isNew: index < 2,
      usedCount: 0,
    })),
    coreWords: [],
  };
}

function speechUrl(sentence) {
  return `https://audio.test/${encodeURIComponent(sentence.en)}`;
}

function fakeAudio() {
  const listeners = new Map();
  const sources = [];
  return {
    currentTime: 0,
    duration: 0,
    paused: true,
    playbackRate: 1,
    defaultPlaybackRate: 1,
    sources,
    get src() { return this.stored || ''; },
    set src(value) { this.stored = value; sources.push(value); },
    addEventListener(type, listener) {
      listeners.set(type, [...(listeners.get(type) || []), listener]);
    },
    removeEventListener(type, listener) {
      listeners.set(type, (listeners.get(type) || []).filter((item) => item !== listener));
    },
    play() {
      this.paused = false;
      return Promise.resolve();
    },
    pause() { this.paused = true; },
    emit(type) {
      for (const listener of [...(listeners.get(type) || [])]) listener();
    },
  };
}

function createLesson(manifest, { fail = [], networkError = false, fallback, cancel } = {}) {
  const audio = fakeAudio();
  const attempts = [];
  const exposures = [];
  const skips = [];
  const errors = [];
  const player = new AudioLessonPlayer({
    manifest,
    audio,
    pauseUrl: 'blob:silence',
    playbackRate: 0.82,
    loadSpeechUrl: async (sentence) => {
      attempts.push(sentence.en);
      if (fail.includes(sentence.en)) throw networkError ? new TypeError('Failed to fetch') : new Error('语音合成失败');
      return speechUrl(sentence);
    },
    fallbackSpeak: fallback,
    cancelFallbackSpeak: cancel,
    onExposure: (sentence) => exposures.push(sentence.en),
    onSkip: (sentence, reason) => skips.push({ en: sentence.en, reason }),
    onChange: () => {},
    onError: (message) => errors.push(message),
  });
  return { audio, attempts, exposures, skips, errors, player };
}

const flush = () => new Promise((resolve) => { setImmediate(resolve); });

async function playToEnd(player, audio) {
  const played = [];
  for (let guard = 0; guard < 400 && player.snapshot().status !== 'finished'; guard += 1) {
    played.push(audio.src);
    audio.emit('ended');
    await flush();
  }
  return played;
}

test('the lesson uses the sentence count from settings and orders model, pause, recast, pause', () => {
  const plan = dailyPlan(20);
  const lesson = buildAudioLesson(plan, 15);
  assert.equal(lesson.sentences.length, 15);
  assert.deepEqual(lesson.sentences.map((sentence) => sentence.id), plan.sentences.slice(0, 15).map((sentence) => sentence.id));
  assert.equal(lesson.segments.length, 15 * 4);
  assert.equal(lesson.segments.filter((segment) => segment.kind === 'pause').length, 15 * 2);
  assert.deepEqual(lesson.segments.slice(0, 8).map((segment) => segment.kind), ['model', 'pause', 'recast', 'pause', 'model', 'pause', 'recast', 'pause']);
  assert.deepEqual(lesson.segments.slice(0, 8).map((segment) => segment.sentenceIndex), [0, 0, 0, 0, 1, 1, 1, 1]);
  assert.ok(lesson.segments.every((segment) => segment.sentence.en && segment.sentence.zh && typeof segment.sentence.isNew === 'boolean'));
  assert.equal(buildAudioLesson(plan).sentences.length, DEFAULT_LESSON_SENTENCE_COUNT);
  assert.equal(buildAudioLesson(plan, 8).sentences.length, 8);
  assert.equal(buildAudioLesson(plan, 12).sentences.length, 12);
});

test('a short daily plan cycles up to the requested count without playing the same sentence twice in a row', () => {
  const lesson = buildAudioLesson(dailyPlan(5), 12);
  assert.equal(lesson.sentences.length, 12);
  for (let index = 1; index < lesson.sentences.length; index += 1) {
    assert.notEqual(lesson.sentences[index].en, lesson.sentences[index - 1].en);
  }
  assert.equal(lesson.segments.filter((segment) => segment.kind === 'pause').length, 12 * 2);
  assert.equal(buildAudioLesson(dailyPlan(5), 8).sentences.length, 8);
});

test('the pause clip is one silent PCM WAV between three and eight seconds', () => {
  assert.ok(LESSON_PAUSE_SECONDS >= 3 && LESSON_PAUSE_SECONDS <= 8);
  const wav = createSilenceWav(LESSON_PAUSE_SECONDS);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const ascii = (offset, length) => String.fromCharCode(...wav.subarray(offset, offset + length));
  assert.equal(ascii(0, 4), 'RIFF');
  assert.equal(ascii(8, 4), 'WAVE');
  assert.equal(ascii(12, 4), 'fmt ');
  assert.equal(ascii(36, 4), 'data');
  assert.equal(view.getUint16(20, true), 1);
  assert.equal(view.getUint16(22, true), 1);
  assert.equal(view.getUint32(24, true), 8000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), wav.length - 44);
  assert.equal(wav.length, 44 + LESSON_PAUSE_SECONDS * 8000 * 2);
  assert.ok(wav.subarray(44).every((byte) => byte === 0));
});

test('only sentences starting within thirty seconds are inside the prefetch window', () => {
  const lesson = buildAudioLesson(dailyPlan(15));
  const cursor = { segmentIndex: 0, elapsed: 0 };
  const within = sentencesWithinPrefetchWindow(lesson, cursor);
  assert.ok(within.length > 0 && within.length < lesson.sentences.length);
  for (const sentenceIndex of within) {
    assert.ok(secondsUntilSentence(lesson, cursor, sentenceIndex) <= PREFETCH_WINDOW_SECONDS);
  }
  const firstOutside = within[within.length - 1] + 1;
  assert.ok(secondsUntilSentence(lesson, cursor, firstOutside) > PREFETCH_WINDOW_SECONDS);
  assert.equal(secondsUntilSentence(lesson, cursor, 0), 0);
});

test('speech is synthesized sentence by sentence instead of fetching the whole queue up front', async () => {
  const manifest = buildAudioLesson(dailyPlan(15));
  const { player, attempts } = createLesson(manifest);
  assert.equal(player.canStart(), false);
  await player.prepare();
  assert.deepEqual(attempts, [manifest.sentences[0].en]);
  assert.equal(player.canStart(), true);
  assert.equal(player.start(), true);
  await flush();

  const within = sentencesWithinPrefetchWindow(manifest, { segmentIndex: 0, elapsed: 0 });
  const requested = new Set(attempts);
  for (const sentenceIndex of within) assert.ok(requested.has(manifest.sentences[sentenceIndex].en));
  for (let sentenceIndex = within[within.length - 1] + 1; sentenceIndex < manifest.sentences.length; sentenceIndex += 1) {
    assert.ok(!requested.has(manifest.sentences[sentenceIndex].en), `第 ${sentenceIndex + 1} 句不该提前合成`);
  }
  assert.ok(requested.size < manifest.sentences.length);

  const before = requested.size;
  for (let step = 0; step < 8; step += 1) await player.advance();
  await flush();
  assert.ok(new Set(attempts).size > before, '窗口往前推进后才合成后面的句子');
});

test('a sentence that fails synthesis is retried once, then skipped and recorded', async () => {
  const manifest = buildAudioLesson(dailyPlan(12));
  const failing = manifest.sentences[1];
  const { player, audio, attempts, skips, exposures } = createLesson(manifest, { fail: [failing.en] });
  await player.prepare();
  assert.equal(player.start(), true);
  await flush();

  assert.equal(attempts.filter((en) => en === failing.en).length, 2);
  assert.deepEqual(skips, [{ en: failing.en, reason: '语音合成失败' }]);
  assert.deepEqual(player.snapshot().skipped, [{ id: failing.id, en: failing.en, reason: '语音合成失败' }]);

  await player.advance();
  await player.advance();
  await player.advance();
  assert.equal(player.snapshot().sentenceIndex, 0);
  await player.advance();
  assert.equal(player.snapshot().sentenceIndex, 2);
  assert.equal(audio.src, speechUrl(manifest.sentences[2]));
  assert.deepEqual(exposures, [manifest.sentences[0].en]);
});

test('only sentences that finish playing count as exposures', async () => {
  const manifest = buildAudioLesson(dailyPlan(12));
  const { player, exposures } = createLesson(manifest);
  await player.prepare();
  player.start();
  await flush();

  await player.advance();
  await player.advance();
  assert.deepEqual(exposures, []);
  await player.advance();
  assert.deepEqual(exposures, [manifest.sentences[0].en]);

  await player.next();
  await player.advance();
  await player.advance();
  await player.next();
  assert.equal(player.snapshot().sentenceIndex, 2);
  assert.deepEqual(exposures, [manifest.sentences[0].en], '跳句不记暴露');
});

test('the queue runs on ended events and every pause reuses the same silent clip', async () => {
  const manifest = buildAudioLesson(dailyPlan(12));
  const { player, audio, attempts } = createLesson(manifest);
  await player.prepare();
  player.start();
  await flush();
  assert.equal(audio.playbackRate, 0.82);
  assert.equal(audio.defaultPlaybackRate, 0.82);

  const played = await playToEnd(player, audio);
  assert.equal(player.snapshot().status, 'finished');
  assert.equal(played.length, manifest.segments.length);
  assert.equal(played[0], speechUrl(manifest.sentences[0]));
  assert.equal(played[1], 'blob:silence');
  assert.equal(played[2], played[0], '重述复用同一段音频');
  assert.equal(played[3], 'blob:silence');
  assert.equal(played.filter((src) => src === 'blob:silence').length, manifest.sentences.length * 2);
  assert.equal(new Set(audio.sources.filter((src) => src === 'blob:silence')).size, 1);
  assert.equal(attempts.filter((en) => en === manifest.sentences[0].en).length, 1);
});

test('a finished audio lesson sentence adds one exposure without a participation signal', () => {
  const sentence = UNITS[0].targetSentences[0];
  const options = { childResponded: false, participationSignal: false };
  const state = recordSentenceExposure(emptyCurriculumState(), sentence, '2026-12-16T08:00:00.000Z', options);
  const record = state.records[0];
  assert.equal(record.exposureCount, 1);
  assert.equal(record.childRespondedCount, 0);
  assert.equal(exposureGrade(options), Rating.Good);
});

test('a whole lesson plays without asking for the microphone, the camera or a peer connection', async () => {
  const calls = [];
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalPeerConnection = globalThis.RTCPeerConnection;
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: () => {
          calls.push('getUserMedia');
          throw new Error('音频课不该申请媒体权限');
        },
      },
    },
  });
  globalThis.RTCPeerConnection = function RTCPeerConnectionSpy() {
    calls.push('RTCPeerConnection');
  };
  try {
    const manifest = buildAudioLesson(dailyPlan(12));
    const { player, audio, exposures, errors } = createLesson(manifest);
    await player.prepare();
    assert.equal(player.start(), true);
    await playToEnd(player, audio);
    assert.equal(player.snapshot().status, 'finished');
    assert.equal(exposures.length, manifest.sentences.length);
    assert.deepEqual(errors, []);
    assert.deepEqual(calls, []);
  } finally {
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else delete globalThis.navigator;
    globalThis.RTCPeerConnection = originalPeerConnection;
  }
});

test('the default play mode and the lesson sentence count persist and fall back safely', () => {
  const storage = memoryStorage();
  assert.equal(saveTutorSettings({ ...DEFAULT_SETTINGS, defaultMode: 'audio-lesson', lessonSentenceCount: 15 }, storage), true);
  const saved = loadTutorSettings(storage);
  assert.equal(saved.defaultMode, 'audio-lesson');
  assert.equal(saved.lessonSentenceCount, 15);

  storage.setItem('yaya-settings-v1', JSON.stringify({ defaultMode: 'party', lessonSentenceCount: 30 }));
  const fallback = loadTutorSettings(storage);
  assert.equal(fallback.defaultMode, 'realtime');
  assert.equal(fallback.lessonSentenceCount, 12);
});

test('a weak network skips only that sentence and shows the weak-network notice instead of failing the lesson', async () => {
  const manifest = buildAudioLesson(dailyPlan(12));
  const failing = manifest.sentences[1];
  const { player, audio, attempts, skips, exposures } = createLesson(manifest, { fail: [failing.en], networkError: true });
  await player.prepare();
  assert.equal(player.start(), true);
  await playToEnd(player, audio);

  assert.equal(player.snapshot().status, 'finished');
  assert.equal(attempts.filter((en) => en === failing.en).length, 2);
  assert.deepEqual(skips, [{ en: failing.en, reason: SLOW_NETWORK_SKIP_NOTICE }]);
  assert.equal(player.snapshot().notice, SLOW_NETWORK_SKIP_NOTICE);
  assert.equal(exposures.length, manifest.sentences.length - 1, '只跳过这一句，其余照常播完');
});

test('a sentence that cannot be synthesized is read by the browser fallback and labelled as offline', async () => {
  const manifest = buildAudioLesson(dailyPlan(12));
  const failing = manifest.sentences[1];
  const spoken = [];
  const { player, audio, attempts, skips, exposures } = createLesson(manifest, {
    fail: [failing.en],
    networkError: true,
    fallback: (sentence) => {
      spoken.push(sentence.en);
      return Promise.resolve(true);
    },
  });
  await player.prepare();
  assert.equal(player.start(), true);
  await playToEnd(player, audio);

  assert.equal(player.snapshot().status, 'finished');
  assert.equal(attempts.filter((en) => en === failing.en).length, 2, '合成失败只请求两次');
  assert.deepEqual(spoken, [failing.en, failing.en], '示范和重述都改用离线朗读');
  assert.deepEqual(skips, [], '能离线朗读就不算跳过');
  assert.equal(player.snapshot().offline, true);
  assert.equal(player.snapshot().notice, null);
  assert.equal(OFFLINE_SPEECH_NOTICE, '当前为离线朗读，锁屏后可能停止');
  assert.equal(exposures.length, manifest.sentences.length, '离线读完同样算一次完整播放');
});

test('a device that cannot read offline either skips the sentence with the same notice', async () => {
  const manifest = buildAudioLesson(dailyPlan(12));
  const failing = manifest.sentences[0];
  const spoken = [];
  const { player, audio, skips } = createLesson(manifest, {
    fail: [failing.en],
    networkError: true,
    fallback: (sentence) => {
      spoken.push(sentence.en);
      return Promise.resolve(false);
    },
  });
  assert.equal(await player.prepare(), true, '有离线朗读时第一句合成失败也允许开始');
  assert.equal(player.canStart(), true);
  assert.equal(player.start(), true);
  await playToEnd(player, audio);

  assert.deepEqual(spoken, [failing.en]);
  assert.deepEqual(skips, [{ en: failing.en, reason: SLOW_NETWORK_SKIP_NOTICE }]);
  assert.equal(player.snapshot().offline, false, '一句都没读出来就不能标注成离线朗读');
  assert.equal(player.snapshot().status, 'finished');
});

test('leaving the lesson stops playback and cancels the offline utterance', async () => {
  const manifest = buildAudioLesson(dailyPlan(12));
  const failing = manifest.sentences[0];
  let cancelled = 0;
  let settleSpeak = null;
  const { player, audio } = createLesson(manifest, {
    fail: [failing.en],
    networkError: true,
    fallback: () => new Promise((resolve) => { settleSpeak = resolve; }),
    cancel: () => { cancelled += 1; },
  });
  await player.prepare();
  assert.equal(player.start(), true);
  await flush();
  assert.equal(player.snapshot().status, 'playing');

  player.dispose();
  assert.equal(cancelled, 1, '切到实时对话时必须取消正在进行的离线朗读');
  assert.equal(audio.paused, true);
  assert.equal(player.snapshot().status, 'idle');

  settleSpeak(true);
  await flush();
  assert.equal(player.snapshot().status, 'idle', '过期的朗读结果不能把已经结束的课重新播起来');
});

test('ending the audio lesson early still saves a session record with the sentences that finished', () => {
  assert.equal(finishAudioLessonSession(null, Date.now()), null, '没开始播放过就不留记录');
  const session = beginAudioLessonSession(Date.parse('2026-12-16T08:00:00.000Z'));
  session.sentences = 3;
  const record = finishAudioLessonSession(session, Date.parse('2026-12-16T08:02:30.000Z'));
  assert.deepEqual(record, {
    startedAt: '2026-12-16T08:00:00.000Z',
    durationMs: 150_000,
    turns: 3,
    childUtterances: 0,
    mode: 'audio',
  });
  assert.equal('moveCounts' in record, false, '音频课不产生对话动作，不写动作统计');
  assert.equal(isSessionRecord(record), true);
});
