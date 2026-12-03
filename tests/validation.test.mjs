import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVisionRequest,
  extractMessageContent,
  normalizeIdentification,
  validateImageInput,
} from '../server/validation.mjs';

const pixel = 'data:image/jpeg;base64,/9j/2Q==';

test('accepts a JPEG frame and a normalized point', () => {
  const input = validateImageInput({ image: pixel, point: { x: 0.25, y: 0.75 } });
  assert.deepEqual(input.point, { x: 0.25, y: 0.75 });
  assert.equal(input.task, undefined);
  const request = buildVisionRequest(input);
  assert.equal(request.model, 'qwen3.8-omni-flash');
  assert.equal(request.reasoning_effort, 'none');
  assert.deepEqual(request.modalities, ['text']);
  assert.equal(request.response_format.type, 'json_object');
  assert.match(request.messages[1].content[0].text, /0.250, 0.750/);
  assert.equal(request.messages[1].content[1].image_url.url, pixel);
});

test('validates optional task identity without adding it to the vision prompt', () => {
  const task = { taskId: 'identify_session-a_1', sessionId: 'session-a', captureSeq: 1 };
  const input = validateImageInput({ image: pixel, point: null, ...task });
  assert.deepEqual(input.task, task);
  assert.doesNotMatch(JSON.stringify(buildVisionRequest(input)), /identify_session-a_1/);
  assert.throws(() => validateImageInput({ image: pixel, taskId: 'task-only' }), /任务标识/);
  assert.throws(() => validateImageInput({ image: pixel, ...task, captureSeq: 0 }), /任务标识/);
  assert.throws(() => validateImageInput({ image: pixel, ...task, sessionId: 'bad session' }), /任务标识/);
});

test('rejects invalid images and out-of-range points', () => {
  assert.throws(() => validateImageInput({ image: 'https://example.com/a.jpg', point: null }), /格式/);
  assert.throws(() => validateImageInput({ image: pixel, point: { x: 2, y: 0.5 } }), /位置/);
  assert.throws(() => validateImageInput({ image: pixel, point: { x: Number.NaN, y: 0.5 } }), /位置/);
});

test('automatic object changes normalize exclusions and include them in the vision prompt', () => {
  const input = validateImageInput({
    image: pixel,
    point: null,
    excludeEnglish: [' Apple ', 'apple', 'Red Pencil'],
  });
  assert.deepEqual(input.excludeEnglish, ['apple', 'red pencil']);
  const request = buildVisionRequest(input);
  const prompt = request.messages[1].content[0].text;
  assert.match(prompt, /自动换物任务/);
  assert.match(prompt, /apple, red pencil/);
  assert.doesNotMatch(buildVisionRequest(validateImageInput({ image: pixel })).messages[1].content[0].text, /自动换物任务/);
});

test('rejects malformed automatic-change exclusion lists', () => {
  assert.throws(() => validateImageInput({ image: pixel, excludeEnglish: 'apple' }), /排除物品/);
  assert.throws(() => validateImageInput({ image: pixel, excludeEnglish: Array(13).fill('apple') }), /排除物品/);
  assert.throws(() => validateImageInput({ image: pixel, excludeEnglish: ['苹果'] }), /排除物品/);
});

test('normalizes a complete identification and bounding box', () => {
  const result = normalizeIdentification(JSON.stringify({
    status: 'ok', chinese: '苹果', english: 'apple',
    example: 'I eat an apple.', exampleChinese: '我吃一个苹果。',
    bbox: [0.1, 0.2, 0.6, 0.9],
  }));
  assert.equal(result.english, 'apple');
  assert.deepEqual(result.bbox, { x: 0.1, y: 0.2, width: 0.5, height: 0.7 });
});

test('accepts JSON fences but does not invent a bounding box', () => {
  const result = normalizeIdentification('```json\n{"status":"ok","chinese":"书","english":"book","example":"I read a book.","exampleChinese":"我读一本书。"}\n```');
  assert.equal(result.chinese, '书');
  assert.equal(result.bbox, undefined);
});

test('passes through an honest unclear result', () => {
  const result = normalizeIdentification('{"status":"unclear","message":"请再靠近一点。"}');
  assert.equal(result.status, 'unclear');
  assert.equal(result.message, '请再靠近一点。');
});

test('rejects incomplete or malformed model responses', () => {
  assert.throws(() => normalizeIdentification('not json'), /格式/);
  assert.throws(() => normalizeIdentification('{"status":"ok","english":"apple"}'), /不完整/);
  assert.throws(() => extractMessageContent({ choices: [] }), /没有返回/);
});

test('reads text from OpenAI-compatible content arrays', () => {
  const content = extractMessageContent({ choices: [{ message: { content: [{ type: 'text', text: '{"status":"unclear"}' }] } }] });
  assert.match(content, /unclear/);
});
