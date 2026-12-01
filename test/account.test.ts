// Account deletion (a Google Play requirement for apps that create accounts).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { loadConfig } from '../src/config';

const app = await createApp({ ...loadConfig({}), corsOrigins: ['*'] });
let url = '';
beforeAll(async () => {
  url = `http://localhost:${await app.listen(0)}`;
});
afterAll(() => app.close());

const http = async (method: string, path: string, body?: unknown, token?: string) => {
  const res = await fetch(url + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
};

describe('deleting an account', () => {
  it('needs the token and the password, then removes the account for good', async () => {
    const reg = await http('POST', '/auth/register', { email: 'del@example.com', password: 'delete me please', name: 'Del' });
    const token = reg.body.token as string;

    expect((await http('POST', '/auth/delete', { password: 'delete me please' })).status).toBe(401);
    const wrong = await http('POST', '/auth/delete', { password: 'not my password' }, token);
    expect(wrong).toEqual({ status: 401, body: { ok: false, error: 'bad_credentials' } });
    expect((await http('GET', '/auth/me', undefined, token)).status).toBe(200);

    expect(await http('POST', '/auth/delete', { password: 'delete me please' }, token)).toEqual({ status: 200, body: { ok: true } });
    // The old token stops working and the email can't sign in any more...
    expect((await http('GET', '/auth/me', undefined, token)).status).toBe(401);
    expect((await http('POST', '/auth/login', { email: 'del@example.com', password: 'delete me please' })).status).toBe(401);
    // ...but is free to sign up again.
    expect((await http('POST', '/auth/register', { email: 'del@example.com', password: 'a new start', name: 'Del' })).status).toBe(201);
  });
});
