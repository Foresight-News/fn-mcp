const test = require('node:test');
const assert = require('node:assert/strict');
const { createApi } = require('./api');

const baseUrl = 'https://example.invalid/prefix/';
const login = { baseUrl, email: 'test@example.invalid', password: 'example' };
const tokens = { baseUrl, token: 'old', refreshToken: 'renew' };
const args = { hours: 1, limit: 1 };

test('concurrent reads share login and refresh, retry once with the new token', async () => {
  const calls = [];
  const api = createApi({ ...login, request: async (url, options) => {
    const path = url.href.slice(baseUrl.length);
    calls.push(path);
    assert.equal(options.redirect, 'error');
    if (options.method === 'POST') {
      assert.equal(options.headers.Authorization, undefined);
      assert.equal(options.headers['Content-Type'], 'application/json');
      if (path === 'authentication/authenticate/v1/') {
        assert.deepEqual(JSON.parse(options.body), { email: login.email, password: login.password });
        return Response.json({ accessToken: 'old', refreshToken: 'renew' });
      }
      assert.equal(path, 'authentication/refresh/v1/');
      assert.equal(options.body, '"renew"');
      return Response.json('new');
    }
    if (options.headers.Authorization === 'Bearer old') return new Response(null, { status: 401 });
    assert.equal(options.headers.Authorization, 'Bearer new');
    return Response.json({ events: [], totalFound: 0 });
  }});
  await Promise.all([api.latest(args), api.latest(args)]);
  await api.latest(args);
  assert.equal(calls.filter(path => path.startsWith('authentication/')).length, 2);
  assert.equal(calls.length, 7);
});

test('plain text renewal is accepted and repeated 401 stops after one retry', async () => {
  const calls = [];
  const api = createApi({ ...tokens, request: async (_, options) => {
    calls.push(options.headers.Authorization);
    if (options.method === 'POST') return new Response('next');
    return new Response(null, { status: 401 });
  }});
  await assert.rejects(api.latest(args), /rejected/);
  assert.deepEqual(calls, ['Bearer old', undefined, 'Bearer next']);
});

test('no refresh on forbidden or rate-limited reads', async () => {
  for (const status of [403, 429]) {
    let count = 0;
    const api = createApi({ ...tokens, request: async () => {
      count++;
      return new Response(null, { status });
    }});
    await assert.rejects(api.latest(args), /Access denied|Rate limit/);
    assert.equal(count, 1);
  }
});

test('expired refresh fails without reusing password or exposing upstream content', async () => {
  const api = createApi({ ...tokens, request: async () => new Response('secret', { status: 401 }) });
  await assert.rejects(api.latest(args), { message: 'Session expired. Sign in again.' });
});

test('reject ambiguous credentials and malformed login responses', async () => {
  assert.throws(() => createApi({ ...tokens, ...login }));
  assert.throws(() => createApi({ baseUrl, email: login.email }));
  const api = createApi({ ...login, request: async () => Response.json({ accessToken: 'secret' }) });
  await assert.rejects(api.latest(args), { message: 'Invalid login response.' });
});
