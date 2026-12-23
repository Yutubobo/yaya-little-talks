import test from 'node:test';
import assert from 'node:assert/strict';
import * as serverValidation from '../server/validation.mjs';
import * as functionsValidation from '../functions/validation.mjs';

let importSequence = 0;

async function loadModels(env) {
  const names = ['PLANNER_MODEL', 'TALKER_MODEL'];
  const previous = new Map(names.map((name) => [name, process.env[name]]));
  for (const name of names) {
    if (env[name] === undefined) delete process.env[name];
    else process.env[name] = env[name];
  }
  try {
    importSequence += 1;
    return await import(new URL(`../shared/models.mjs?test=${importSequence}`, import.meta.url));
  } finally {
    for (const name of names) {
      if (previous.get(name) === undefined) delete process.env[name];
      else process.env[name] = previous.get(name);
    }
  }
}

test('shared models preserve defaults and region entries', async () => {
  const models = await loadModels({ PLANNER_MODEL: undefined, TALKER_MODEL: undefined });
  assert.equal(models.REALTIME_MODEL, `${models.VISION_MODEL}-realtime`);
  assert.equal(models.TALKER_MODEL, models.PLANNER_MODEL);
  assert.equal(models.PLANNER_MODEL, 'qwen4-max');
  assert.equal(models.TTS_MODEL, 'qwen3-tts-flash');
  assert.deepEqual(Object.keys(models.REGIONS).sort(), ['ap-southeast-1', 'cn-beijing']);
});

test('planner and talker models accept trimmed environment overrides', async () => {
  const models = await loadModels({ PLANNER_MODEL: ' planner-test ', TALKER_MODEL: ' talker-test ' });
  assert.equal(models.PLANNER_MODEL, 'planner-test');
  assert.equal(models.TALKER_MODEL, 'talker-test');
});

test('server and function validation entries share one implementation', () => {
  for (const name of ['validateImageInput', 'extractMessageContent', 'normalizeIdentification', 'buildVisionRequest']) {
    assert.equal(serverValidation[name], functionsValidation[name]);
  }
  assert.equal(serverValidation.SUPPORTED_VOICES, functionsValidation.SUPPORTED_VOICES);
});
