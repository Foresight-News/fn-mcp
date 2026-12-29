const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { ApiError, apiRoot, credentials, createSession } = require('./auth');

async function smoke() {
  const options = credentials(process.env);
  const session = createSession(options, apiRoot(options.baseUrl));
  const first = await session.access();
  if (options.email) console.log('PASS login');
  if (session.snapshot().refreshToken) {
    await session.refresh(first);
    console.log('PASS refresh');
  } else {
    console.log('SKIP refresh (access token only)');
  }

  const { token, refreshToken } = session.snapshot();
  const client = new Client({ name: 'fn-smoke', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath, args: [require.resolve('./server')],
    env: { FN_API_BASE_URL: options.baseUrl, FN_API_ACCESS_TOKEN: token,
      ...(refreshToken && { FN_API_REFRESH_TOKEN: refreshToken }), NODE_PATH: process.env.NODE_PATH || '' }
  });
  try {
    await client.connect(transport);
    if (!await checkTools(client)) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

async function checkTools(client) {
  let ok = true;
  async function check(name, args, label = name) {
    try {
      const result = await client.callTool({ name, arguments: args });
      if (result.isError) throw new ApiError(result.content[0].text);
      const data = result.structuredContent;
      if (name === 'get_event' && data.id !== args.eventId) throw new ApiError('Unexpected event id.');
      console.log(data.fallback ? 'WARN' : 'PASS', label, data.totalFound === undefined ? '' : 'total ' + data.totalFound,
        data.fallback ?? '');
      if (data.fallback) ok = false;
      return data;
    } catch (error) {
      ok = false;
      console.error('FAIL', label, error instanceof ApiError ? error.message : 'MCP call failed.');
    }
  }
  const latest = await check('latest_events', { hours: 24, limit: 1 });
  const search = await check('search_events', { query: 'Bank of England', limit: 1 });
  const single = (!search || search.fallback)
    ? await check('search_events', { query: 'England', limit: 1 }, 'search_events (single word)')
    : undefined;
  const day = await check('events_on_date', { date: new Date().toISOString().slice(0, 10), limit: 1 });
  const eventId = [latest, search, single, day].find(data => data?.events?.length)?.events[0].id;
  if (eventId) await check('get_event', { eventId });
  else console.log('SKIP get_event (no results)');
  const countries = await check('list_filters', { kind: 'countries' }, 'countries');
  const countryId = countries?.filters?.[0]?.id;
  if (countryId) await check('list_filters', { kind: 'regions', countryId }, 'regions');
  else { console.error('FAIL regions (no country ID)'); ok = false; }
  const categories = await check('list_filters', { kind: 'categories' }, 'categories');
  await check('list_filters', { kind: 'eventTypes' }, 'event types');
  const now = Date.now();
  const range = { dateFrom: new Date(now).toISOString().slice(0, 10),
    dateTo: new Date(now + 6 * 86400000).toISOString().slice(0, 10), limit: 3 };
  const id = categories?.filters?.[0]?.id;
  if (id) await check('filter_events', { ...range, categoryIds: [id] }, 'category and date range');
  else { console.error('FAIL category search (no category ID)'); ok = false; }
  for (const flag of ['isTopStoryUK', 'isTopStoryUSA']) {
    const data = await check('filter_events', { ...range, [flag]: true }, flag);
    if (data?.events.some(event => event[flag] !== true)) {
      console.error('FAIL unexpected top-story flag', flag);
      ok = false;
    }
  }
  return ok;
}

module.exports = { checkTools };

if (require.main === module) smoke().catch(error => {
  console.error(error instanceof ApiError ? error.message :
    'Live check failed. Check credentials, connectivity and API configuration.');
  process.exitCode = 1;
});
