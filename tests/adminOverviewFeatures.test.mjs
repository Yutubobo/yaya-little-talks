import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from '../functions/handler.mjs';

const adminPassword = 'test-only-admin-feature-password';
const baseEnv = {
  DASHSCOPE_API_KEY: 'sk-admin-feature-test',
  DASHSCOPE_WORKSPACE_ID: 'llm-admin-feature-test',
  ADMIN_PASSWORD: adminPassword,
};
const origin = 'https://example.com';

async function overviewFor(env) {
  const handler = createHandler((name) => env[name]);
  const login = await handler(new Request(`${origin}/functions/v1/app/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ password: adminPassword }),
  }));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const response = await handler(new Request(`${origin}/functions/v1/app/admin/overview`, {
    headers: { Cookie: cookie },
  }));
  assert.equal(response.status, 200);
  return response.json();
}

test('serverless admin overview exposes the default-off flag snapshot only after login', async () => {
  const off = await overviewFor(baseEnv);
  assert.equal(off.v2Features.adminObservability, false);
  assert.equal(off.v2Features.tutor, false);
  assert.equal(typeof off.providerUsage, 'object');
  const rawOff = JSON.stringify(off);
  for (const forbidden of [baseEnv.DASHSCOPE_API_KEY, adminPassword]) {
    assert.equal(rawOff.includes(forbidden), false);
  }

  const on = await overviewFor({ ...baseEnv, YAYA_ADMIN_OBSERVABILITY_V2_ENABLED: '1' });
  assert.equal(on.v2Features.adminObservability, true);
  assert.equal(on.v2Features.knowledge, false);
  assert.equal(on.v2Features.tutor, false);
});
