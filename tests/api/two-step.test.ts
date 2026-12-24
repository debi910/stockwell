// Two-step login (a code from a phone app after the password), on the PC server; the cloud runs the same code.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setup } from './helpers';
import { base32Decode, base32Encode, hotp, matchStep, otpauthUri, stepAt } from '../../src/server/totp';

describe('the codes match the published standard (RFC 6238, SHA-1)', () => {
  // The secret of the RFC's own test vectors: the ASCII text "12345678901234567890".
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  it('round-trips base32', () => {
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode(secret).toString()).toBe('12345678901234567890');
    expect(base32Decode('gezd gnbv-gy3t')).toEqual(base32Decode('GEZDGNBVGY3T'));
    expect(() => base32Decode('GEZ1')).toThrow();
  });
  it('gives the RFC codes (last 6 of the 8 digits)', () => {
    const vectors: [number, string][] = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];
    for (const [t, code] of vectors) expect(hotp(secret, stepAt(t * 1000))).toBe(code.slice(2));
  });
  it('allows a phone clock one step off, and never the same step twice', () => {
    const now = 1_800_000_000_000;
    const s = stepAt(now);
    expect(matchStep(secret, hotp(secret, s), now, 0)).toBe(s);
    expect(matchStep(secret, hotp(secret, s - 1), now, 0)).toBe(s - 1);
    expect(matchStep(secret, hotp(secret, s + 1), now, 0)).toBe(s + 1);
    expect(matchStep(secret, hotp(secret, s - 2), now, 0)).toBeNull();
    expect(matchStep(secret, hotp(secret, s), now, s)).toBeNull();
    expect(matchStep(secret, '12345', now, 0)).toBeNull();
    expect(matchStep(secret, 'abcdef', now, 0)).toBeNull();
    expect(otpauthUri(secret, 'Papa', 'Stockwell (Samal)')).toBe(`otpauth://totp/Stockwell%20(Samal)%3APapa?secret=${secret}&issuer=Stockwell%20(Samal)&algorithm=SHA1&digits=6&period=30`);
  });
});

describe('two-step login', () => {
  let ctx: Awaited<ReturnType<typeof setup>>;
  let now = Date.UTC(2026, 11, 4, 6, 0, 0);
  beforeEach(async () => {
    ctx = await setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
  });
  afterEach(() => vi.useRealTimers());
  const tick = (seconds: number) => { now += seconds * 1000; vi.setSystemTime(now); };

  const send = (token: string | null, method: string, url: string, payload?: unknown) =>
    ctx.app.inject({ method: method as never, url, payload: payload as never, headers: token ? { 'x-stockwell-token': token } : {} })
      .then((r) => ({ status: r.statusCode, body: r.body ? JSON.parse(r.body) : null }));
  const login = (name: string, password: string, code?: string) => send(null, 'POST', '/api/login', { name, password, ...(code !== undefined ? { code } : {}) });

  async function ownerWithTwoStep() {
    await ctx.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
    const token = (await login('Papa', 'secret1')).body.token as string;
    expect((await send(token, 'GET', '/api/two-step')).body).toEqual({ on: false, recoveryLeft: 0 });
    const start = (await send(token, 'POST', '/api/two-step/start')).body;
    expect(start.uri).toMatch(/^otpauth:\/\/totp\/Stockwell%20\(My%20Company\)%3APapa\?secret=[A-Z2-7]{32}&/);
    expect(start.qr).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(Buffer.from(start.qr.split(',')[1], 'base64').toString()).toContain('<svg');
    // Nothing changes until a code from the app confirms it.
    expect((await login('Papa', 'secret1')).body.user.two_step).toBe(0);
    const wrong = await send(token, 'POST', '/api/two-step/confirm', { code: '000000' === hotp(start.secret, stepAt(now)) ? '111111' : '000000' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toMatch(/not right/);
    const ok = await send(token, 'POST', '/api/two-step/confirm', { code: hotp(start.secret, stepAt(now)) });
    expect(ok.status).toBe(200);
    expect(ok.body.recoveryCodes).toHaveLength(8);
    for (const c of ok.body.recoveryCodes) expect(c).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    expect(new Set(ok.body.recoveryCodes).size).toBe(8);
    return { token, secret: start.secret as string, recovery: ok.body.recoveryCodes as string[] };
  }

  it('asks for the phone code after the right password, and takes each code once', async () => {
    const { token, secret } = await ownerWithTwoStep();
    expect((await send(token, 'GET', '/api/two-step')).body).toEqual({ on: true, recoveryLeft: 8 });
    // The secret is never handed out again, nor shown in the user list.
    const list = (await send(token, 'GET', '/api/users')).body;
    expect(list[0]).toEqual({ id: 1, name: 'Papa', role: 'owner', active: 1, two_step: 1, email: '', last_login_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) });
    expect(JSON.stringify(list)).not.toContain(secret);
    expect((await send(token, 'POST', '/api/two-step/start')).body.error).toMatch(/already on/);

    // Wrong password: the usual answer, no hint about a code.
    const bad = await login('Papa', 'nope');
    expect(bad.body).toEqual({ error: 'Wrong user name or password.' });
    // Right password, no code: asked for the code; no login yet.
    const ask = await login('Papa', 'secret1');
    expect(ask.status).toBe(400);
    expect(ask.body.code).toBe('two-step');
    expect(ask.body.token).toBeUndefined();
    // The code used to turn it on cannot be used again.
    expect((await login('Papa', 'secret1', hotp(secret, stepAt(now)))).body.error).toMatch(/not right/);
    tick(30);
    const good = await login('Papa', 'secret1', hotp(secret, stepAt(now)));
    expect(good.status).toBe(200);
    expect(good.body.user.two_step).toBe(1);
    // Seen over a shoulder and typed again a moment later: refused.
    expect((await login('Papa', 'secret1', hotp(secret, stepAt(now)))).body.code).toBe('two-step');
    // A code with spaces, as some apps show it, works.
    tick(30);
    const spaced = hotp(secret, stepAt(now)).replace(/(\d{3})/, '$1 ');
    expect((await login('Papa', 'secret1', spaced)).status).toBe(200);
    // A right code with a wrong password is still the wrong password.
    tick(30);
    expect((await login('Papa', 'wrong!', hotp(secret, stepAt(now)))).body.error).toBe('Wrong user name or password.');
  });

  it('counts wrong codes towards the lockout', async () => {
    const { secret } = await ownerWithTwoStep();
    for (let i = 0; i < 5; i++) expect((await login('Papa', 'secret1', '000001')).status).toBe(400);
    tick(30);
    const locked = await login('Papa', 'secret1', hotp(secret, stepAt(now)));
    expect(locked.body.error).toMatch(/Too many wrong tries/);
    tick(61);
    expect((await login('Papa', 'secret1', hotp(secret, stepAt(now)))).status).toBe(200);
    const audit = ctx.books.db.prepare(`SELECT data FROM audit WHERE entity='login' AND action='failed'`).all() as { data: string }[];
    expect(audit.filter((a) => JSON.parse(a.data).reason === 'code').length).toBe(5);
  });

  it('lets a recovery code in once, when the phone is lost', async () => {
    const { recovery } = await ownerWithTwoStep();
    const r = await login('Papa', 'secret1', recovery[3].toLowerCase().replace('-', ' '));
    expect(r.status).toBe(200);
    expect((await send(r.body.token, 'GET', '/api/two-step')).body).toEqual({ on: true, recoveryLeft: 7 });
    expect((await login('Papa', 'secret1', recovery[3])).body.code).toBe('two-step');
    expect((await login('Papa', 'secret1', recovery[4].replace(/O/g, '0').replace(/I/g, '1'))).status).toBe(200);
    const audit = ctx.books.db.prepare(`SELECT data FROM audit WHERE entity='login' AND action='login'`).all() as { data: string }[];
    expect(audit.filter((a) => JSON.parse(a.data).recoveryCode).map((a) => JSON.parse(a.data).recoveryLeft)).toEqual([7, 6]);
  });

  it('is switched off by the user with the password, or by another Owner for a lost phone', async () => {
    const { token } = await ownerWithTwoStep();
    expect((await send(token, 'POST', '/api/two-step/off', { password: 'wrong' })).body.error).toBe('Wrong password.');
    expect((await send(token, 'POST', '/api/two-step/off', { password: 'secret1' })).body.two_step).toBe(0);
    expect((await login('Papa', 'secret1')).status).toBe(200);

    // Another Owner switches off Mummy's two-step: her open logins end too.
    await send(token, 'POST', '/api/users', { name: 'Mummy', role: 'owner', password: 'secret2' });
    const m = (await login('Mummy', 'secret2')).body.token;
    const st = (await send(m, 'POST', '/api/two-step/start')).body;
    await send(m, 'POST', '/api/two-step/confirm', { code: hotp(st.secret, stepAt(now)) });
    tick(30);
    const m2 = (await login('Mummy', 'secret2', hotp(st.secret, stepAt(now)))).body.token;
    expect((await send(token, 'PUT', '/api/users/2', { twoStep: true })).body.error).toMatch(/for themselves/);
    expect((await send(token, 'PUT', '/api/users/2', { twoStep: false })).body.two_step).toBe(0);
    expect((await send(m2, 'GET', '/api/ledgers')).status).toBe(401);
    expect((await login('Mummy', 'secret2')).status).toBe(200);
  });

  it('can be used by a Billing operator for their own login, and needs a login', async () => {
    await ctx.call('POST', '/api/users', { name: 'Papa', role: 'owner', password: 'secret1' });
    const owner = (await login('Papa', 'secret1')).body.token;
    await send(owner, 'POST', '/api/users', { name: 'Bill', role: 'operator', password: 'bill123' });
    const op = (await login('Bill', 'bill123')).body.token;
    const st = (await send(op, 'POST', '/api/two-step/start')).body;
    expect((await send(op, 'POST', '/api/two-step/confirm', { code: hotp(st.secret, stepAt(now)) })).status).toBe(200);
    // An operator still cannot switch off anyone's (that is user management).
    expect((await send(op, 'PUT', '/api/users/2', { twoStep: false })).status).toBe(403);
    expect((await send(null, 'POST', '/api/two-step/start')).status).toBe(401);
  });

  it('needs a login on the main PC before logins exist', async () => {
    const r = await send(null, 'POST', '/api/two-step/start');
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/Log in first/);
  });
});
