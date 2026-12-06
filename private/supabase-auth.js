import { requireThat, shape } from './events.js';

const jwt = /^[\w-]+\.[\w-]+\.[\w-]+$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const bearer = header => header?.match(/^Bearer (\S+)$/)?.[1] ?? '';

export function supabaseAuth({ url, key, fetcher = globalThis.fetch }) {
  const origin = new URL(url).origin;
  requireThat(key, 'missing_auth_configuration');
  async function request(path, options) {
    let response;
    try {
      response = await fetcher(origin + '/auth/v1/' + path, {
        ...options, headers: { ...options.headers, apikey: key }, redirect: 'error',
        signal: AbortSignal.timeout(3500),
      });
    } catch {
      requireThat(false, 'auth_unavailable', 503);
    }
    requireThat(response.status < 500, 'auth_unavailable', 503);
    requireThat(response.status !== 429, 'login_limited', 429);
    requireThat(response.ok, 'unauthenticated', 401);
    return response.json();
  }
  return {
    async identity(token) {
      requireThat(jwt.test(token), 'unauthenticated', 401);
      const user = await request('user', { headers: { Authorization: 'Bearer ' + token } });
      requireThat(uuid.test(user.id) && user.is_anonymous === false, 'unauthenticated', 401);
      return user.id;
    },
    async login(body) {
      shape(body, { username: value => typeof value === 'string' && value.length <= 254 && value.includes('@'),
        password: value => typeof value === 'string' && value.length <= 128 });
      requireThat(body.username && body.password);
      const result = await request('token?grant_type=password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: body.username, password: body.password }),
      });
      return { token: result.access_token };
    },
  };
}
