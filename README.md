# Foresight News MCP server

Local, read-only MCP bridge to the Foresight News v1 API. Run one stdio process per authorised account. Any client connected to that process can read data using that account. Use only with an approved client and licensed content. There is no remote listener, shared session, or disk persistence.

## Run locally

Use Node.js 22 or later. From the project directory, run `npm install` and then `npm test`. The tests use synthetic content and require no API credentials. Review and retain the generated lockfile before deployment.

For a live test on macOS, run `./live-check.zsh` from this folder. It prompts for an API-enabled Piano email and password (hidden), authenticates at https://api.foresightnews.com/, immediately exercises refresh and uses the resulting access token for MCP reads. It checks recent updates, a Bank of England search, today's UTC date and the first available event. It then checks all four filter catalogues, a seven-day category search and both top-story editions. It prints status and counts only. The script does not save credentials or tokens to disk.

For unattended use set `FN_API_BASE_URL` to the trusted HTTPS API root and supply one credential set via your MCP client's environment or secret manager.

- `FN_API_EMAIL` and `FN_API_PASSWORD` for login on first use.
- `FN_API_ACCESS_TOKEN` without the Bearer prefix and optionally `FN_API_REFRESH_TOKEN` from the same session.

Run `node smoke.js` to test those environment settings without prompts. Access-token-only mode skips refresh.

The [API controller](https://github.com/Foresight-News/api-foresightnews/blob/HEAD/Api/ForesightNews.Api/Controllers/V1/AuthController.cs) issues 15-minute access tokens and one-day refresh tokens at login. On HTTP 401 the server shares one refresh across concurrent calls and retries each read once. Refresh sends a JSON string and returns only a new access token. If the session expires, restart with login credentials or a fresh token pair. HTTP 403 and 429 do not trigger renewal.

For a local MCP client that inherits the environment settings, use the following configuration, adjusting the path for your checkout. Use the absolute Node executable path if the desktop client has a different PATH.

```json
{
  "mcpServers": {
    "foresight-news": {
      "command": "node",
      "args": ["/Users/jrtangen/Source/GitHub/ForesightNews/fn-mcp/server.js"]
    }
  }
}
```

Launch Node directly so stdout carries only MCP messages.

## Tools

| Tool | Example arguments | GET route |
| --- | --- | --- |
| search_events | `{"query":"Bank of England","limit":5}` | events/freetext/v1/?Text=… |
| events_on_date | `{"date":"2027-01-15"}` | events/date/v1/20270115 |
| latest_events | `{"hours":24}` | events/latest/v1/24 |
| get_event | `{"eventId":123}` | v1/123 |
| list_filters | `{"kind":"categories","query":"sport"}` | filters/{kind} |
| filter_events | `{"dateFrom":"2027-01-11","dateTo":"2027-01-17","isTopStoryUK":true}` | events/filter/v1/ |

Routes follow the [public API controller](https://github.com/Foresight-News/api-foresightnews/blob/HEAD/Api/ForesightNews.Api/Controllers/V1/EventsController.cs). The single-event route omits the events prefix. Use the calendar id from a list result.

Lists preserve upstream ordering. The server limits output locally to 10 events by default, configurable from 1 to 25. Compare returned with totalFound before drawing conclusions. The upstream response can itself be partial. Event results have no pagination.

Preserve tentative dates, time precision and embargo information. The server passes through embargo metadata and relies on the API for access decisions. It does not enforce publication timing. Only get_event returns editorial copy and address. Contact and link fields are excluded.

Before hosting for multiple customers, implement per-user authorisation, token lifecycle management, entitlement checks and usage auditing. Never share this process's bearer token across customers.

## Finding and combining filters

Call `list_filters` with `categories`, `eventTypes` or `countries` as the kind. For `regions`, supply a countryId from countries (currently UK and US). Country IDs are only for region lookup. Filter names support case-insensitive substring matching with query. Pass nextOffset as offset until it is null. Each page defaults to 50 entries, up to 100.

Use the returned IDs in `filter_events` as categoryIds, regionIds and eventTypeIds. Each list accepts up to 50 IDs. Selecting a parent category includes its children. Add query for keywords. Results follow website order. Use search_events for relevance ranking.

Use inclusive calendar dates, preserving the API's local display days and multi-day event rules. The API moves omitted or past starts to today. The bridge rejects reversed ranges and end dates before today in UTC. For a single day with filters, set both dates to the same day.

The optional isTopStoryUK and isTopStoryUSA flags select editorial editions independently of geography. Set false to exclude that edition's top stories. Both flags together require both conditions. To find top stories in either edition, run separate searches and deduplicate by event ID.

## Search diagnostics

If free-text search returns HTTP 500, the server tries the same Text query once on the filter endpoint. The fallback field identifies results starting today in website order. These can differ from relevance-ranked matches. Other statuses do not trigger this fallback.

The live check reports HTTP status without printing response bodies. If the phrase search fails or uses the fallback, it also tests England alone. WARN means the fallback returned results. WARN and FAIL both produce a nonzero exit after the remaining checks run.
