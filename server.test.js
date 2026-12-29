const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createServer } = require('./server');
const { createApi } = require('./api');

const config = { baseUrl: 'https://example.invalid/api', token: 'test-secret' };
const event = {
  id: 123, headline: 'Example', startDateInUtc: '2027-01-01T00:00:00Z',
  startDateHasTime: false, yearTbc: false, monthTbc: false, embargoDate: null,
  contacts: ['private'], content: 'Copy'
};

async function connect(t, request) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createServer(createApi({ ...config, request }));
  const client = new Client({ name: 'test', version: '1' });
  await server.connect(serverSide);
  await client.connect(clientSide);
  t.after(() => client.close());
  return (name, args) => client.callTool({ name, arguments: args });
}

test('real stdio process negotiates MCP and advertises six read-only tools', async t => {
  const client = new Client({ name: 'test', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [require.resolve('./server')],
    env: { FN_API_BASE_URL: config.baseUrl, FN_API_ACCESS_TOKEN: config.token,
      NODE_PATH: process.env.NODE_PATH || '' }
  });
  t.after(() => client.close());
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).sort(),
    ['events_on_date', 'filter_events', 'get_event', 'latest_events', 'list_filters', 'search_events']);
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint));
});

test('routes, authentication, response minimisation and limits', async t => {
  const requests = [];
  const call = await connect(t, async (url, options) => {
    requests.push([url.href, options.headers.Authorization, options.redirect]);
    return Response.json(url.pathname.endsWith('/123') ? event :
      { totalFound: 20, events: Array.from({ length: 12 }, (_, i) => ({ ...event, id: i + 1 })) });
  });
  const result = await call('search_events', { query: 'A & B', limit: 1 });
  assert.equal(result.structuredContent?.returned, 1, JSON.stringify(result.content));
  assert.equal(result.structuredContent.truncated, true);
  assert.equal(result.structuredContent.events[0].startDateHasTime, false);
  assert.doesNotMatch(JSON.stringify(result), /private|Copy/);
  assert.equal((await call('events_on_date', { date: '2028-02-29' })).structuredContent.returned, 10);
  await call('latest_events', { hours: 24 });
  const detail = await call('get_event', { eventId: 123 });
  assert.equal(detail.structuredContent.content, 'Copy');
  assert.doesNotMatch(JSON.stringify(detail), /private/);
  assert.deepEqual(requests, ['events/freetext/v1/?Text=A+%26+B', 'events/date/v1/20280229',
    'events/latest/v1/24', 'v1/123'].map(path => [config.baseUrl + '/' + path, 'Bearer test-secret', 'error']));
});

test('rejects invalid arguments before making requests', async t => {
  let count = 0;
  const call = await connect(t, () => { count++; });
  for (const [name, args] of [['events_on_date', { date: '2027-02-29' }],
    ['latest_events', { hours: 101 }], ['get_event', { eventId: 0 }],
    ['search_events', { query: ' ' }], ['search_events', { query: 'abc', limit: 26 }],
    ['get_event', { eventId: 1, url: 'https://example.invalid' }]]) {
    assert.equal((await call(name, args)).isError, true);
  }
  assert.equal(count, 0);
});

test('upstream failures and malformed responses do not leak secrets', async t => {
  for (const response of [new Response(config.token, { status: 401 }), Response.json({ error: config.token }), new Error(config.token)]) {
    const call = await connect(t, async () => {
      if (response instanceof Error) throw response;
      return response;
    });
    const result = await call('latest_events', { hours: 1 });
    assert.equal(result.isError, true);
    assert.doesNotMatch(JSON.stringify(result), /test-secret/);
  }
});

test('requires HTTPS and a token', () => {
  assert.throws(() => createApi({ ...config, baseUrl: 'http://example.invalid' }));
  assert.throws(() => createApi({ ...config, token: '' }));
});

test('HTTP 500 on freetext uses labelled filter results with the same query', async t => {
  const paths = [];
  const call = await connect(t, async url => {
    paths.push(url.pathname + url.search);
    return paths.length === 1 ? new Response('private', { status: 500 }) :
      Response.json({ totalFound: 1, events: [event] });
  });
  const result = await call('search_events', { query: 'Bank of England' });
  assert.deepEqual(paths, ['/api/events/freetext/v1/?Text=Bank+of+England',
    '/api/events/filter/v1/?Text=Bank+of+England']);
  assert.match(result.structuredContent.fallback, /HTTP 500/);
  assert.equal(result.structuredContent.events[0].id, 123);
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test('HTTP errors report status without leaking bodies or retrying client errors', async t => {
  for (const status of [400, 403, 429, 500]) {
    let count = 0;
    const call = await connect(t, async () => {
      count++;
      return new Response('private', { status });
    });
    const result = await call('search_events', { query: 'Bank of England' });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, new RegExp('HTTP ' + status));
    assert.doesNotMatch(result.content[0].text, /private/);
    assert.equal(count, status === 500 ? 2 : 1);
  }
});

test('live check continues after search failure and uses latest id for details', async t => {
  const { checkTools } = require('./smoke');
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const calls = [];
  const ok = await checkTools({ async callTool({ name, arguments: args }) {
    calls.push(args.query ?? args.eventId ?? args.kind ?? name);
    if (args.kind) return { structuredContent: { filters: [{ id: 12 }] } };
    if (name === 'filter_events') return { structuredContent: { events: [] } };
    if (args.query === 'Bank of England') return { isError: true, content: [{ text: 'HTTP 400' }] };
    return { structuredContent: name === 'get_event' ? event : { events: [event], totalFound: 1 } };
  }});
  assert.equal(ok, false);
  assert.deepEqual(calls, ['latest_events', 'Bank of England', 'England', 'events_on_date', 123,
    'countries', 'regions', 'categories', 'eventTypes', 'filter_events', 'filter_events', 'filter_events']);
});

test('discover country and region IDs, event types and paged category matches', async t => {
  const fixtures = {
    'countries': [{ id: 8, name: 'United Kingdom' }],
    'regions?countryId=8': [{ id: 9, name: 'London', countryId: 8 }],
    'eventTypes': [{ id: 11, name: 'Conference' }],
    'categories': [{ id: 2, name: 'Sport', parentId: null, internal: 'private' },
      { id: 3, name: 'Football', parentId: 2 }, { id: 4, name: 'Water sports', parentId: 2 }]
  };
  const call = await connect(t, async url => Response.json(fixtures[url.href.split('/api/filters/')[1]]));
  const options = async (kind, args = {}) => (await call('list_filters', { kind, ...args })).structuredContent;
  const countryId = (await options('countries')).filters[0].id;
  assert.deepEqual((await options('regions', { countryId })).filters[0], fixtures['regions?countryId=8'][0]);
  assert.equal((await options('eventTypes')).filters[0].id, 11);
  const first = await options('categories', { query: 'SPORT', limit: 1 });
  assert.equal(first.totalFound, 2);
  assert.equal(first.nextOffset, 1);
  assert.deepEqual(first.filters, [{ id: 2, name: 'Sport', parentId: null }]);
  const last = await options('categories', { query: 'sport', offset: first.nextOffset });
  assert.equal(last.filters[0].parentId, 2);
  assert.equal(last.nextOffset, null);
  assert.equal((await options('categories', { query: 'unmatched' })).totalFound, 0);
});

test('filter combines dates, encoded keywords, repeated IDs and explicit true and false', async t => {
  let request;
  const call = await connect(t, async url => {
    request = url;
    return Response.json({ totalFound: 2, events: [event, event] });
  });
  const result = await call('filter_events', {
    dateFrom: '2032-02-29', dateTo: '2032-03-01', query: 'A & B',
    categoryIds: [1, 2000, 1], regionIds: [2, 3], eventTypeIds: [1000],
    isTopStoryUK: false, isTopStoryUSA: true, limit: 1
  });
  assert.equal(request.pathname, '/api/events/filter/v1/');
  assert.deepEqual([...request.searchParams], [
    ['DateFrom', '20320229'], ['DateTo', '20320301'], ['Text', 'A & B'],
    ['CategoryIds', '1'], ['CategoryIds', '2000'], ['RegionIds', '2'], ['RegionIds', '3'],
    ['EventTypeIds', '1000'], ['IsTopStoryUK', 'false'], ['IsTopStoryUSA', 'true']
  ]);
  assert.equal(result.structuredContent.returned, 1);
  assert.equal(result.structuredContent.truncated, true);
  assert.doesNotMatch(JSON.stringify(result), /private|Copy/);
});

test('same-day and single-flag searches omit unspecified fields', async t => {
  const requests = [];
  const call = await connect(t, async url => {
    requests.push(url.search);
    return Response.json({ totalFound: 0, events: [] });
  });
  await call('filter_events', { dateFrom: '2099-01-01', dateTo: '2099-01-01' });
  await call('filter_events', { isTopStoryUSA: false });
  assert.deepEqual(requests, ['?DateFrom=20990101&DateTo=20990101', '?IsTopStoryUSA=false']);
});

test('invalid lookups, ranges and limits make no upstream calls', async t => {
  let requests = 0;
  const call = await connect(t, () => { requests++; });
  for (const args of [{ kind: 'regions' }, { kind: 'countries', countryId: 1 },
    { kind: '../events' }, { kind: 'eventTypes', offset: -1 }]) {
    assert.equal((await call('list_filters', args)).isError, true);
  }
  for (const args of [{}, { limit: 5 }, { dateFrom: '2031-02-29' }, { dateTo: '2000-01-01' },
    { dateFrom: '2099-04-04', dateTo: '2099-04-03' }, { categoryIds: [2001] },
    { eventTypeIds: [] }, { regionIds: [1001] }, { categoryIds: Array(51).fill(1) },
    { countryId: 1 }, { isTopStoryUK: 'true' }]) {
    assert.equal((await call('filter_events', args)).isError, true, JSON.stringify(args));
  }
  assert.equal(requests, 0);
});
