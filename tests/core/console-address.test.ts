import { describe, expect, it } from 'vitest';
import { publicAddress } from '../../src/console/address';

const PUB = 'https://stockwell.pages.dev';
const OLD = 'https://stockwell-console.stockwell-bbsr.workers.dev';
const get = (u: string, method = 'GET') => new Request(u, { method, body: method === 'POST' ? '{}' : undefined });

describe('console: the website answers on its public address', () => {
  it('sends pages opened on the old workers.dev address to the public one, keeping path and query', () => {
    expect(publicAddress(get(`${OLD}/`), PUB)).toBe(`${PUB}/`);
    expect(publicAddress(get(`${OLD}/register?x=1`), PUB)).toBe(`${PUB}/register?x=1`);
    expect(publicAddress(get(`${OLD}/console`, 'HEAD'), PUB)).toBe(`${PUB}/console`);
  });
  it('never moves the API, so copies reporting to the old address keep working', () => {
    expect(publicAddress(get(`${OLD}/api/report`, 'POST'), PUB)).toBeNull();
    expect(publicAddress(get(`${OLD}/api/console-key`), PUB)).toBeNull();
    expect(publicAddress(get(`${OLD}/register`, 'POST'), PUB)).toBeNull();
  });
  it('leaves the public address, local test servers and a missing or bad setting alone', () => {
    expect(publicAddress(get(`${PUB}/`), PUB)).toBeNull();
    expect(publicAddress(get('http://127.0.0.1:8787/'), PUB)).toBeNull();
    expect(publicAddress(get(`${OLD}/`), undefined)).toBeNull();
    expect(publicAddress(get(`${OLD}/`), 'not a url')).toBeNull();
    expect(publicAddress(get(`${OLD}/`), 'http://stockwell.pages.dev')).toBeNull();
  });
});
