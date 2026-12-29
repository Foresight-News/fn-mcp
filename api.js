const { createFilters } = require('./filters');
const { z } = require('zod');

// Keep editorial timing qualifiers alongside UTC values. Strip other fields,
// including contacts, even if the upstream schema grows.
const summary = z.object({
  id: z.int().positive(),
  headline: z.string(),
  startDateInUtc: z.string().nullable(),
  endDateInUtc: z.string().nullish(),
  startDateHasTime: z.boolean(),
  endDateHasTime: z.boolean().optional(),
  monthTbc: z.boolean(),
  yearTbc: z.boolean(),
  embargoDate: z.string().nullish(),
  isTopStoryUK: z.boolean().optional(),
  isTopStoryUSA: z.boolean().optional(),
  updatedDate: z.string().nullish()
});
const details = summary.extend({
  content: z.string().nullish(),
  address: z.string().nullish()
});
const collection = z.object({
  totalFound: z.int().nonnegative(),
  events: z.array(summary)
});

const { ApiError, apiRoot, createSession } = require('./auth');

class HttpError extends ApiError {
  constructor(status, message) {
    super(message + ' (HTTP ' + status + ')');
    this.status = status;
  }
}

function createApi(options) {
  const root = apiRoot(options.baseUrl);
  const session = createSession(options, root);
  const request = options.request ?? fetch;

  async function read(path, schema) {
    const get = token => request(new URL(path, root), {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000)
    });
    const token = await session.access();
    let response = await get(token);
    if (response.status === 401) {
      await response.body?.cancel();
      response = await get(await session.refresh(token));
    }
    if (!response.ok) {
      await response.body?.cancel();
      const messages = {
        401: 'Access token rejected or expired. Replace the token and restart.',
        403: 'Access denied for this account.',
        404: 'Foresight News resource not found.',
        429: 'Rate limit reached. Try again later.'
      };
      throw new HttpError(response.status, messages[response.status] ?? 'Foresight News API request failed.');
    }
    return schema.parse(await response.json());
  }

  async function list(path, limit) {
    const { totalFound, events } = await read(path, collection);
    const results = events.slice(0, limit);
    return { totalFound, returned: results.length, truncated: totalFound > results.length, events: results };
  }

  return {
    ...createFilters(read, list),
    async search({ query, limit }) {
      const params = new URLSearchParams({ Text: query });
      try {
        return await list('events/freetext/v1/?' + params, limit);
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 500) throw error;
        // Filter uses a different ordering and starts at today. Surface both differences.
        try {
          const result = await list('events/filter/v1/?' + params, limit);
          return { ...result, fallback: 'Freetext HTTP 500. Filter results from today, in website order.' };
        } catch (failure) {
          const reason = failure instanceof ApiError ? failure.message : 'Invalid or unavailable response.';
          throw new ApiError('Freetext HTTP 500. Filter failed. ' + reason);
        }
      }
    },
    onDate: ({ date, limit }) => list('events/date/v1/' + date.replaceAll('-', ''), limit),
    latest: ({ hours, limit }) => list('events/latest/v1/' + hours, limit),
    get: ({ eventId }) => read('v1/' + eventId, details)
  };
}

module.exports = { createApi, ApiError };
