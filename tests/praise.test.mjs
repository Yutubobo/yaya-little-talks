import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PRAISE_CATEGORIES, PRAISE_LIBRARY, pickPraise, pickSpeechPraise } from '../src/lib/praise.ts';
import { normalizePraiseText, praiseTextError, validatePraiseLibrary } from '../scripts/generate-praise.mjs';

const stored = JSON.parse(readFileSync(new URL('../content/praise.json', import.meta.url), 'utf8'));

test('praise content has six concrete entries in every category', () => {
  assert.deepEqual(validatePraiseLibrary(stored), []);
  for (const category of PRAISE_CATEGORIES) assert.equal(stored[category].length, 6);
  const target = pickSpeechPraise('Apple!', ['apple'], [], () => 0);
  assert.equal(target.category, 'said_target');
  assert.equal(target.text, 'You said apple!');
  assert.match(target.text, /apple/);
  assert.doesNotMatch(target.text, /真棒|厉害|聪明|太棒了|good job|great/i);
});

test('speech praise distinguishes target words, other words, and vocalization', () => {
  assert.equal(pickSpeechPraise('Apple!', ['apple'], [], () => 0).category, 'said_target');
  const other = pickSpeechPraise('Banana!', ['apple'], [], () => 0);
  assert.equal(other.category, 'said_other');
  assert.match(other.text, /banana/);
  const vocalized = pickSpeechPraise('嗯，啊', ['apple'], [], () => 0);
  assert.equal(vocalized.category, 'vocalized');
  assert.equal(vocalized.text, PRAISE_LIBRARY.vocalized[0].text);
});

test('a session uses every entry once before starting a freshly shuffled round', () => {
  const used = [];
  const takeRound = (random) => {
    const round = [];
    for (let index = 0; index < PRAISE_LIBRARY.vocalized.length; index += 1) {
      const selected = pickPraise('vocalized', used, random);
      assert.ok(selected);
      assert.equal(round.includes(selected.id), false, '同一轮不能重复');
      round.push(selected.id);
      used.push(selected.id);
    }
    return round;
  };

  const first = takeRound(() => 0);
  const second = takeRound(() => 0.999);
  assert.deepEqual(new Set(first), new Set(PRAISE_LIBRARY.vocalized.map((entry) => entry.id)));
  assert.deepEqual(new Set(second), new Set(first));
  assert.notDeepEqual(second, first, '新一轮允许复用，但顺序重新随机');
  assert.equal(used.length, PRAISE_LIBRARY.vocalized.length * 2);
});

test('a missing category falls back to vocalized without consuming unrelated ids', () => {
  const selected = pickPraise('not_a_category', ['said-target-01'], () => 0);
  assert.deepEqual(selected, PRAISE_LIBRARY.vocalized[0]);
});

test('deduplication ignores case and punctuation, and vague praise is rejected', () => {
  assert.equal(normalizePraiseText(' You made a sound!!! '), normalizePraiseText('you MADE a sound.'));
  assert.match(praiseTextError('vocalized', 'You are amazing!'), /空泛|夸张/);
  assert.match(praiseTextError('vocalized', '你真棒！'), /空泛|夸张/);
  assert.match(praiseTextError('pointed', 'You pointed to the right picture!'), /对错/);
  assert.match(praiseTextError('pointed', 'You pointed, so I will give you a sticker!'), /奖励/);
  assert.match(praiseTextError('said_target', 'You said apple!'), /占位符/);

  const duplicated = structuredClone(stored);
  duplicated.vocalized[1].text = stored.vocalized[0].text.toUpperCase().replace('!', '!!!');
  assert.ok(validatePraiseLibrary(duplicated).some((error) => error.includes('重复')));
});
