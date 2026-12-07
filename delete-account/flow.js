// The calls behind the account-deletion web page. Kept apart from the page
// so they can be tested without a browser: see flow.test.mjs.
//
// Each call answers { ok: true, ... } or { ok: false, problem }, where
// problem is one of: 'offline', 'too_many', 'wrong_code', 'signed_out',
// 'code_too_old', 'server'. Nothing here throws.

export function createClient({ url, key, fetch: send = globalThis.fetch }) {
  const base = url.replace(/\/+$/, '');

  async function call(method, path, { token, body } = {}) {
    let response;
    try {
      response = await send(base + path, {
        method,
        headers: {
          apikey: key,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      return { status: 0, json: null };
    }
    let json = null;
    try {
      json = await response.json();
    } catch {
      // An empty answer is fine.
    }
    return { status: response.status, json };
  }

  const good = (status) => status >= 200 && status < 300;

  function problemOf(status) {
    if (status === 0 || status >= 500) return 'offline';
    if (status === 429) return 'too_many';
    if (status === 401) return 'signed_out';
    return 'server';
  }

  return {
    /// Emails a sign-in code to an address that already has an account.
    /// An address with no account is answered the same way, so the page
    /// never says whether someone has an account. It never makes one.
    async sendCode(email) {
      const { status } = await call('POST', '/auth/v1/otp', {
        body: { email, create_user: false },
      });
      if (good(status) || status === 400 || status === 422) return { ok: true };
      return { ok: false, problem: problemOf(status) };
    },

    /// Exchanges the emailed code for a sign-in that lasts this page only.
    async verify(email, code) {
      const { status, json } = await call('POST', '/auth/v1/verify', {
        body: { type: 'email', email, token: code },
      });
      const token = json?.access_token;
      const userId = json?.user?.id;
      if (good(status) && typeof token === 'string' && typeof userId === 'string') {
        return { ok: true, token, userId, email: json.user.email ?? email };
      }
      if (status === 0 || status >= 500) return { ok: false, problem: 'offline' };
      if (status === 429) return { ok: false, problem: 'too_many' };
      return { ok: false, problem: 'wrong_code' };
    },

    /// The username of the signed-in person, or null if they never chose one.
    async handle(token, userId) {
      const query = `?id=eq.${encodeURIComponent(userId)}&select=handle`;
      const { status, json } = await call('GET', '/rest/v1/profiles' + query, { token });
      if (!good(status)) return { ok: false, problem: problemOf(status) };
      const handle = Array.isArray(json) && typeof json[0]?.handle === 'string' ? json[0].handle : null;
      return { ok: true, handle };
    },

    /// Deletes the signed-in person's account. There is nothing to pass
    /// that could name anyone else's.
    async deleteAccount(token) {
      const { status, json } = await call('POST', '/rest/v1/rpc/delete_my_account', {
        token,
        body: {},
      });
      if (good(status)) return { ok: true };
      // The service only deletes for a code typed in the last 15 minutes.
      if (String(json?.message ?? '').includes('recent_code_required')) {
        return { ok: false, problem: 'code_too_old' };
      }
      return { ok: false, problem: problemOf(status) };
    },
  };
}

/// What to tell the person for each problem, at each step.
export const messages = {
  offline: 'We could not reach the service. Check your connection and try again.',
  too_many: 'Too many tries in a short time. Wait a few minutes and try again.',
  wrong_code: 'That code is wrong or has run out. Check it, or ask for a new one.',
  signed_out: 'That sign-in has run out, so nothing has been deleted. Start again.',
  code_too_old: 'That code was typed too long ago, so nothing has been deleted. Start again for a new one.',
  server: 'Something went wrong on our side. Nothing has been deleted. Try again later.',
};

export function isEmail(text) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text.trim());
}
