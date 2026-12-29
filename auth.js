class ApiError extends Error {}

function apiRoot(baseUrl) {
  const root = new URL(baseUrl);
  if (root.protocol !== 'https:' || root.username || root.password || root.search || root.hash) {
    throw new Error('Invalid API root');
  }
  if (!root.pathname.endsWith('/')) root.pathname += '/';
  return root;
}

function credentials(env) {
  return {
    baseUrl: env.FN_API_BASE_URL,
    token: env.FN_API_ACCESS_TOKEN,
    refreshToken: env.FN_API_REFRESH_TOKEN,
    email: env.FN_API_EMAIL,
    password: env.FN_API_PASSWORD
  };
}

function valid(value) {
  return typeof value === 'string' && value.length > 0 && !/\s/.test(value);
}

function createSession({ token, refreshToken, email, password, request = fetch }, root) {
  const login = email !== undefined || password !== undefined;
  if (login ? (!email?.trim() || !password || token !== undefined || refreshToken !== undefined)
            : (!valid(token) || (refreshToken !== undefined && !valid(refreshToken)))) {
    throw new Error('Supply one complete credential set.');
  }

  async function post(action, body) {
    const response = await request(new URL('authentication/' + action + '/v1/', root), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 403) throw new ApiError('Account lacks Foresight News API access.');
      if (response.status === 429) throw new ApiError('Rate limit reached. Try again later.');
      if (response.status === 401) throw new ApiError(action === 'refresh'
        ? 'Session expired. Sign in again.' : 'Login rejected. Check account credentials.');
      throw new ApiError('Authentication failed (HTTP ' + response.status + ').');
    }
    // ASP.NET can return a string as text/plain or as a JSON string.
    const text = (await response.text()).trim();
    if (action === 'refresh' && response.headers.get('content-type')?.startsWith('text/plain')) return text;
    try { return JSON.parse(text); }
    catch { throw new ApiError('Invalid authentication response.'); }
  }

  async function update() {
    if (!token) {
      const result = await post('authenticate', { email, password });
      if (!valid(result?.accessToken) || !valid(result.refreshToken)) {
        throw new ApiError('Invalid login response.');
      }
      token = result.accessToken;
      refreshToken = result.refreshToken;
      password = undefined;
    } else {
      if (!refreshToken) throw new ApiError('Access token rejected. Supply a fresh token.');
      const next = await post('refresh', refreshToken);
      if (!valid(next)) throw new ApiError('Invalid refresh response.');
      token = next;
    }
    return token;
  }

  // Share one in-flight login or renewal across concurrent tool calls.
  let pending;
  function renew() {
    pending ??= update().finally(() => { pending = undefined; });
    return pending;
  }
  return {
    access: () => pending ?? token ?? renew(),
    refresh: rejected => rejected === token ? renew() : pending ?? token,
    snapshot: () => ({ token, refreshToken })
  };
}

module.exports = { ApiError, apiRoot, credentials, createSession };
