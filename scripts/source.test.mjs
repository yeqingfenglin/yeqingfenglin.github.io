import assert from 'node:assert/strict';
import test from 'node:test';
import { format } from 'node:util';
import { readProfile, TemporarySourceError } from './source.mjs';

const profile = {
  profileId: 'dengjie', displayName: 'Test name', updatedAt: '2026-12-23T15:17:11Z',
  files: [], aboutHtml: '', researchHtml: '', publicationsHtml: '', educationHtml: '', teachingHtml: ''
};
const regions = ['ap-northeast-2', 'ap-northeast-1', null];
const sensitive = 'https://example.invalid/file?q-signature=secret-test-value';

function mockSource(t, respond) {
  // TestContext restores all mocks after each test. Skip only the retry delays.
  t.mock.method(globalThis, 'setTimeout', (callback, _ms, ...args) => setImmediate(callback, ...args));
  const messages = [];
  for (const level of ['debug', 'log', 'info', 'warn', 'error']) {
    t.mock.method(console, level, (...args) => messages.push(format(...args)));
  }
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({
      path: new URL(url).pathname, method: options.method, body: JSON.parse(options.body),
      region: new Headers(options.headers).get('x-region')
    });
    return respond(calls.length);
  });
  return (expectedRegions, error) => {
    assert.deepEqual(calls, expectedRegions.map(region => ({
      path: '/functions/v1/cos-content', method: 'POST',
      body: { action: 'get-public-profile', profileId: 'dengjie' }, region
    })));
    const output = [...messages, format(error)].join('\n');
    assert.ok(!/https?:\/\/|sb_publishable_|bearer |q-signature|secret-test-value/i.test(output),
      'Source diagnostics must omit URLs and credentials');
  };
}

test('public profile falls back from Seoul to Tokyo to automatic routing', async t => {
  const verify = mockSource(t, attempt => {
    if (attempt === 1) throw new DOMException(sensitive, 'TimeoutError');
    if (attempt === 2) return new Response(sensitive, { status: 503 });
    return Response.json({ profile });
  });
  assert.deepEqual(await readProfile('dengjie'), profile);
  verify(regions);
});

test('a forbidden profile does not retry', async t => {
  const verify = mockSource(t, () => new Response(sensitive, { status: 403 }));
  await assert.rejects(readProfile('dengjie'), error => {
    verify(regions.slice(0, 1), error);
    return !(error instanceof TemporarySourceError) && /403/.test(error.message);
  });
});

test('network errors stop after three attempts with safe temporary diagnostics', async t => {
  const verify = mockSource(t, () => {
    throw new TypeError('Failed to fetch ' + sensitive + ' sb_publishable_secret-test-value',
      { cause: { code: 'ECONNRESET' } });
  });
  await assert.rejects(readProfile('dengjie'), error => {
    verify(regions, error);
    return error instanceof TemporarySourceError;
  });
});
