import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';
import { createVoiceHandler } from '../functions/voice.mjs';

const env = {
  DASHSCOPE_API_KEY: 'sk-test-only',
  DASHSCOPE_WORKSPACE_ID: 'llm-test-workspace',
  ADMIN_PASSWORD: 'test-only-admin-password',
};
const getEnv = (name) => env[name];
const designBody = {
  mode: 'design',
  model: 'qwen-audio-3.1-tts-plus',
  prompt: '甜美温柔的成年女声，英文放慢。',
  previewText: '这是苹果，apple。I eat an apple. 轮到你了。',
};

function voiceRequest(route, body) {
  return new Request(`https://example.com/functions/v1/app/admin/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function analysisResponse() {
  return Response.json({
    choices: [{ message: { content: JSON.stringify({
      voicePrompt: '温柔清晰、甜美自然的成年女声。',
      instruction: '中文亲切，英文放慢，留时间跟读。',
    }) } }],
  });
}

async function loginCookie(handler) {
  const response = await handler(new Request('https://example.com/functions/v1/app/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' },
    body: JSON.stringify({ password: env.ADMIN_PASSWORD }),
  }));
  assert.equal(response.status, 200);
  return response.headers.get('set-cookie').split(';')[0];
}

test('voice routes require configuration, an admin session, and same-origin writes', async () => {
  const unconfigured = createVoiceHandler(() => undefined);
  const missing = await unconfigured(voiceRequest('voice/create', designBody), 'voice/create');
  assert.equal(missing.status, 503);

  const handler = createHandler(getEnv, async () => { throw new Error('must not call upstream'); });
  const anonymous = await handler(voiceRequest('voice/create', designBody));
  assert.equal(anonymous.status, 401);
  const cookie = await loginCookie(handler);
  const crossOrigin = await handler(new Request('https://example.com/functions/v1/app/admin/voice/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://attacker.invalid', Cookie: cookie },
    body: JSON.stringify(designBody),
  }));
  assert.equal(crossOrigin.status, 403);

  const unknown = await handler(new Request('https://example.com/functions/v1/app/admin/voice/unknown', {
    method: 'POST', headers: { Cookie: cookie, Origin: 'https://example.com' }, body: '{}',
  }));
  assert.equal(unknown.status, 404);
});

test('voice design analyzes the request, creates a bound voice, and returns an audio preview', async () => {
  const calls = [];
  const handler = createVoiceHandler(getEnv, async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url: String(url), body, authorization: options.headers.Authorization });
    if (String(url).includes('/compatible-mode/')) return analysisResponse();
    if (body.input.action === 'create_voice') {
      return Response.json({ output: {
        voice_id: 'yaya-test-voice', target_model: designBody.model, status: 'DEPLOYING',
        preview_audio: { data: 'UklGRg==', response_format: 'wav' },
      } });
    }
    assert.equal(body.input.action, 'query_voice');
    return Response.json({ output: {
      voice_id: body.input.voice_id, target_model: designBody.model, status: 'OK',
    } });
  });
  const response = await handler(voiceRequest('voice/create', designBody), 'voice/create');
  const data = await response.json();
  assert.equal(response.status, 201);
  assert.equal(calls.length, 3);
  assert.ok(calls.every((call) => call.url.startsWith('https://llm-test-workspace.cn-beijing.maas.aliyuncs.com/')));
  assert.ok(calls.every((call) => call.authorization === 'Bearer sk-test-only'));
  assert.equal(calls[0].body.model, 'qwen3.8-omni-flash');
  assert.equal(calls[1].body.model, 'voice-enrollment');
  assert.equal(calls[1].body.input.action, 'create_voice');
  assert.equal(calls[1].body.input.target_model, designBody.model);
  assert.equal(calls[1].body.input.voice_prompt, '温柔清晰、甜美自然的成年女声。');
  assert.equal(calls[1].body.input.preview_text, designBody.previewText);
  assert.deepEqual(calls[1].body.input.language_hints, ['zh']);
  assert.equal(data.status, 'OK');
  assert.equal(data.targetModel, designBody.model);
  assert.equal(data.previewAudioUrl, 'data:audio/wav;base64,UklGRg==');
  assert.match(data.message, /不是对任何真人的复刻/);
  assert.equal(JSON.stringify(data).includes(env.DASHSCOPE_API_KEY), false);
  assert.equal(JSON.stringify(data).includes(env.DASHSCOPE_WORKSPACE_ID), false);
});

test('voice cloning requires authorized audio and never sends it for system-only models', async () => {
  let calls = 0;
  const handler = createVoiceHandler(getEnv, async () => { calls += 1; return analysisResponse(); });
  const missingRights = await handler(voiceRequest('voice/create', {
    ...designBody, mode: 'clone', audio: 'data:audio/wav;base64,UklGRg==', rightsConfirmed: false,
  }), 'voice/create');
  assert.equal(missingRights.status, 400);
  assert.match((await missingRights.json()).error, /有权使用/);
  const unsupported = await handler(voiceRequest('voice/create', {
    ...designBody, model: 'qwen3-tts-flash',
  }), 'voice/create');
  assert.equal(unsupported.status, 400);
  const arbitraryModel = await handler(voiceRequest('voice/create', {
    ...designBody, model: 'unapproved-model',
  }), 'voice/create');
  assert.equal(arbitraryModel.status, 400);
  assert.equal(calls, 0);
});

test('voice cloning accepts a confirmed sample and submits it to voice enrollment', async () => {
  const submissions = [];
  const audio = 'data:audio/wav;base64,UklGRg==';
  const handler = createVoiceHandler(getEnv, async (url, options) => {
    const body = JSON.parse(options.body);
    if (String(url).includes('/compatible-mode/')) return analysisResponse();
    submissions.push(body.input);
    if (body.input.action === 'create_voice') return Response.json({ output: { voice_id: 'clone-test', target_model: designBody.model } });
    return Response.json({ output: { voice_id: 'clone-test', target_model: designBody.model, status: 'DEPLOYING' } });
  });
  const response = await handler(voiceRequest('voice/create', {
    ...designBody, mode: 'clone', audio, rightsConfirmed: true,
  }), 'voice/create');
  assert.equal(response.status, 201);
  assert.equal(submissions[0].audio, audio);
  assert.equal(submissions[0].voice_prompt, undefined);
  assert.equal(submissions[0].target_model, designBody.model);
});

test('voice requests reject bodies over 15 MiB before JSON parsing or upstream calls', async () => {
  let called = false;
  const handler = createVoiceHandler(getEnv, async () => { called = true; return analysisResponse(); });
  const response = await handler(new Request('https://example.com/functions/v1/app/admin/voice/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: `{"audio":"${'A'.repeat(15 * 1024 * 1024)}"}`,
  }), 'voice/create');
  assert.equal(response.status, 413);
  assert.match((await response.json()).error, /太大/);
  assert.equal(called, false);
});

test('overlong design preview text is rejected instead of silently truncated', async () => {
  let called = false;
  const handler = createVoiceHandler(getEnv, async () => { called = true; return analysisResponse(); });
  const response = await handler(voiceRequest('voice/create', {
    ...designBody, previewText: '苹果'.repeat(101),
  }), 'voice/create');
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /不能超过 200/);
  assert.equal(called, false);
});

test('preview enforces system-voice allowlists and custom-voice model readiness', async () => {
  let synthesisCalls = 0;
  const handler = createVoiceHandler(getEnv, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.model === 'voice-enrollment') {
      return Response.json({ output: {
        voice_id: body.input.voice_id, target_model: 'qwen-audio-3.1-tts-plus', status: 'DEPLOYING',
      } });
    }
    synthesisCalls += 1;
    return Response.json({ output: { audio: { url: 'http://audio.example.aliyuncs.com/test.wav' } } });
  });
  const wrongSystem = await handler(voiceRequest('voice/preview', {
    model: designBody.model, voice: 'Momo', custom: false, text: '这是苹果，apple。',
  }), 'voice/preview');
  assert.equal(wrongSystem.status, 400);
  const deploying = await handler(voiceRequest('voice/preview', {
    model: designBody.model, voice: 'custom-test', custom: true, text: '这是苹果，apple。',
  }), 'voice/preview');
  assert.equal(deploying.status, 409);
  assert.equal(synthesisCalls, 0);
  const wrongModel = await handler(voiceRequest('voice/preview', {
    model: 'qwen-audio-3.1-tts-flash', voice: 'custom-test', custom: true, text: '这是苹果，apple。',
  }), 'voice/preview');
  assert.equal(wrongModel.status, 400);
  assert.match((await wrongModel.json()).error, /模型不匹配/);
  assert.equal(synthesisCalls, 0);
});

test('ready custom voices synthesize teaching text and force an Alibaba HTTPS audio URL', async () => {
  let synthesis;
  const handler = createVoiceHandler(getEnv, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.model === 'voice-enrollment') {
      return Response.json({ output: {
        voice_id: 'custom-test', target_model: designBody.model, status: 'OK',
      } });
    }
    synthesis = body;
    return Response.json({ output: { audio: { url: 'http://audio.example.aliyuncs.com/test.wav' } } });
  });
  const response = await handler(voiceRequest('voice/preview', {
    model: designBody.model, voice: 'custom-test', custom: true,
    text: '这是苹果，apple。I eat an apple.', instruction: '英文放慢，清楚停顿。',
  }), 'voice/preview');
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(synthesis.model, designBody.model);
  assert.equal(synthesis.input.instruction, '英文放慢，清楚停顿。');
  assert.equal(synthesis.input.voice, 'custom-test');
  assert.equal(synthesis.input.rate, undefined);
  assert.equal(data.audioUrl, 'https://audio.example.aliyuncs.com/test.wav');
  const untrusted = createVoiceHandler(getEnv, async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.model === 'voice-enrollment') return Response.json({ output: { target_model: designBody.model, status: 'OK' } });
    return Response.json({ output: { audio: { url: 'https://attacker.invalid/audio.wav' } } });
  });
  const rejected = await untrusted(voiceRequest('voice/preview', {
    model: designBody.model, voice: 'custom-test', custom: true, text: '这是苹果，apple。',
  }), 'voice/preview');
  assert.equal(rejected.status, 502);
});

test('native rate is validated for Qwen-Audio and never forwarded to Qwen3-TTS', async () => {
  const submissions = [];
  const handler = createVoiceHandler(getEnv, async (_url, options) => {
    submissions.push(JSON.parse(options.body));
    return Response.json({ output: { audio: { url: 'https://audio.example.aliyuncs.com/test.wav' } } });
  });
  const native = await handler(voiceRequest('voice/preview', {
    model: designBody.model, voice: 'longanlingxin_v3.1', custom: false,
    text: '这是苹果，apple。', instruction: '温柔清楚，英文放慢。', rate: 0.82,
  }), 'voice/preview');
  assert.equal(native.status, 200);
  assert.equal(submissions[0].input.rate, 0.82);
  assert.equal(submissions[0].input.instruction, '温柔清楚，英文放慢。');
  assert.equal(submissions[0].input.pitch, undefined);

  for (const rate of ['0.82', null, 0.49, 2.01]) {
    const invalid = await handler(voiceRequest('voice/preview', {
      model: designBody.model, voice: 'longanlingxin_v3.1', custom: false, text: '这是苹果，apple。', rate,
    }), 'voice/preview');
    assert.equal(invalid.status, 400);
  }
  const unsupported = await handler(voiceRequest('voice/preview', {
    model: 'qwen3-tts-flash', voice: 'Momo', custom: false, text: '这是苹果，apple。', rate: 0.82,
  }), 'voice/preview');
  assert.equal(unsupported.status, 400);
  assert.equal(submissions.length, 1);

  const pointRead = await handler(voiceRequest('voice/preview', {
    model: 'qwen3-tts-flash', voice: 'Momo', custom: false,
    text: '这是苹果，apple。', instruction: '不应透传。', pitch: 0.8,
  }), 'voice/preview');
  assert.equal(pointRead.status, 200);
  assert.equal(submissions[1].input.rate, undefined);
  assert.equal(submissions[1].input.instruction, undefined);
  assert.equal(submissions[1].input.pitch, undefined);
});

test('upstream errors redact API keys, workspace IDs, and encoded configuration values', async () => {
  const handler = createVoiceHandler(getEnv, async () => Response.json({
    message: `Failed for ${env.DASHSCOPE_API_KEY}, ${env.DASHSCOPE_WORKSPACE_ID}, ${encodeURIComponent(env.DASHSCOPE_WORKSPACE_ID)} and sk-another-secret`,
  }, { status: 400 }));
  const response = await handler(voiceRequest('voice/status', { voiceId: 'custom-test' }), 'voice/status');
  const raw = JSON.stringify(await response.json());
  assert.equal(response.status, 400);
  assert.match(raw, /已隐藏配置/);
  assert.equal(raw.includes(env.DASHSCOPE_API_KEY), false);
  assert.equal(raw.includes(env.DASHSCOPE_WORKSPACE_ID), false);
  assert.equal(raw.includes('sk-another-secret'), false);
});
