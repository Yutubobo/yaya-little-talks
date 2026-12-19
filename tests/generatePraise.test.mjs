import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { generatePraise, normalizePraiseText, validatePraiseLibrary } from '../scripts/generate-praise.mjs';

const stored = JSON.parse(readFileSync(new URL('../content/praise.json', import.meta.url), 'utf8'));
const additions = {
  said_target: ['You said {word} during your turn!', 'I heard your target word: {word}!'],
  said_other: ['You chose {word} for this turn!', 'I heard the other word: {word}!'],
  vocalized: ['You made a fresh sound!', 'Your voice joined again!'],
  pointed: ['You pointed to the picture again!', 'You showed me the picture just now!'],
  persisted: ['You listened until the last word!', 'You stayed with the whole sentence!'],
};

function fullLibrary() {
  const library = structuredClone(stored);
  for (const [category, texts] of Object.entries(additions)) {
    for (const text of texts) {
      library[category].push({ id: `${category.replaceAll('_', '-')}-test-${library[category].length + 1}`, text });
    }
  }
  return library;
}

test('generator discards normalized duplicates and vague praise without a real network call', async () => {
  const existing = fullLibrary();
  existing.vocalized = structuredClone(stored.vocalized);
  const requests = [];
  const fetchImpl = async (url, options) => {
    const body = JSON.parse(options.body);
    requests.push({ url, body });
    assert.equal(body.model, 'qwen4-max');
    assert.match(body.messages[0].content, /分类：vocalized/);
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ items: [
          stored.vocalized[0].text.toUpperCase().replace('!', '!!!'),
          'You are amazing!',
          ...additions.vocalized,
        ] }) } }],
      }),
    };
  };

  const { library, discarded } = await generatePraise({
    config: { apiKey: 'test-key', workspaceId: 'test-workspace', region: 'cn-beijing' },
    existing,
    fetchImpl,
  });
  assert.equal(requests.length, 1, '已经够 8 条的分类不再请求');
  assert.deepEqual(validatePraiseLibrary(library), []);
  assert.equal(library.vocalized.length, 8);
  assert.equal(discarded.length, 2);
  assert.equal(new Set(library.vocalized.map((entry) => normalizePraiseText(entry.text))).size, 8);
  assert.equal(library.vocalized.some((entry) => /amazing/i.test(entry.text)), false);
});
