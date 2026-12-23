import { beforeEach, expect, it } from 'vitest';
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { type Connection, forgetConnection, readConnection, writeConnection } from './vault';

const connection: Connection = {
  origin: 'http://127.0.0.1:8093',
  issuer: 'http://127.0.0.1:8093',
  clientId: 'client',
  accessToken: 'access',
  refreshToken: 'refresh',
  expiresAt: 1,
};

beforeEach(() => fakeBrowser.reset());

it('keeps the connection on this device and forgets it completely', async () => {
  await writeConnection(connection);
  expect(await readConnection()).toEqual(connection);
  expect(await browser.storage.sync.get()).toEqual({});

  await forgetConnection();
  expect(await readConnection()).toBeNull();
  expect(await browser.storage.local.get()).toEqual({});
});
