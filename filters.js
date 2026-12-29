const { z } = require('zod');
const { ApiError } = require('./auth');

const option = z.object({ id: z.int().positive(), name: z.string() });
const catalogues = {
  countries: option,
  regions: option.extend({ countryId: z.int().positive() }),
  categories: option.extend({ parentId: z.int().nullish() }),
  eventTypes: option
};

function registerFilters(register, api, limit) {
  register('list_filters', 'Discover IDs for filter_events. Look up countries first for region discovery. Countries are not event filters. Use query to match part of a name, or follow nextOffset for more results.', {
    kind: z.enum(Object.keys(catalogues)),
    countryId: z.int().positive().max(2147483647).optional().describe('Required only for regions.'),
    query: z.string().trim().min(1).max(200).optional(),
    offset: z.int().nonnegative().default(0),
    limit: z.int().min(1).max(100).default(50)
  }, api.listFilters);

  const ids = max => z.array(z.int().min(1).max(max)).min(1).max(50).optional();
  const date = z.iso.date().optional();
  register('filter_events', 'Find upcoming events in website order. Use inclusive YYYY-MM-DD calendar dates. The API starts at today for missing or past start dates. Use list_filters for IDs. Parent categories include children. UK and US top-story flags are editorial selections, not locations. Supplying both requires both conditions.', {
    dateFrom: date, dateTo: date,
    query: z.string().trim().min(1).max(1000).optional(),
    categoryIds: ids(2000), regionIds: ids(1000), eventTypeIds: ids(1000),
    isTopStoryUK: z.boolean().optional(), isTopStoryUSA: z.boolean().optional(),
    limit
  }, api.filterEvents);
}

function createFilters(read, list) {
  async function listFilters({ kind, countryId, query, offset, limit }) {
    if ((kind === 'regions') !== (countryId !== undefined)) {
      throw new ApiError('Provide countryId only for regions. Use list_filters with kind countries to find it.');
    }
    const suffix = kind === 'regions' ? '?countryId=' + countryId : '';
    const options = await read('filters/' + kind + suffix, z.array(catalogues[kind]));
    const needle = query?.toLowerCase();
    const matches = needle ? options.filter(item => item.name.toLowerCase().includes(needle)) : options;
    const filters = matches.slice(offset, offset + limit);
    const next = offset + filters.length;
    return { kind, totalFound: matches.length, returned: filters.length, filters,
      nextOffset: next < matches.length ? next : null };
  }

  async function filterEvents({ dateFrom, dateTo, query, categoryIds, regionIds, eventTypeIds,
    isTopStoryUK, isTopStoryUSA, limit }) {
    if (dateFrom && dateTo && dateFrom > dateTo) throw new ApiError('dateFrom must be on or before dateTo.');
    if (dateTo && dateTo < new Date().toISOString().slice(0, 10)) {
      throw new ApiError('Historical searches are unavailable. Use an end date of today (UTC) or later.');
    }
    const params = new URLSearchParams();
    if (dateFrom) params.set('DateFrom', dateFrom.replaceAll('-', ''));
    if (dateTo) params.set('DateTo', dateTo.replaceAll('-', ''));
    if (query) params.set('Text', query);
    for (const [key, values] of Object.entries({ CategoryIds: categoryIds, RegionIds: regionIds, EventTypeIds: eventTypeIds })) {
      for (const id of new Set(values)) params.append(key, id);
    }
    if (isTopStoryUK !== undefined) params.set('IsTopStoryUK', isTopStoryUK);
    if (isTopStoryUSA !== undefined) params.set('IsTopStoryUSA', isTopStoryUSA);
    if (!params.size) throw new ApiError('Supply at least one date, keyword, filter ID or top-story flag.');
    return list('events/filter/v1/?' + params, limit);
  }

  return { listFilters, filterEvents };
}

module.exports = { createFilters, registerFilters };
