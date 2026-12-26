import { expect, test, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { Problem } from '@/lib/problem';
import { send } from './bridge';

const worker = (answer: () => Promise<unknown>) =>
  vi.spyOn(browser.runtime, 'sendMessage').mockImplementation(answer as never);

test('unwraps a good reply', async () => {
  worker(async () => ({ ok: true, value: { endedOnServer: false } }));
  expect(await send<'disconnect'>({ type: 'disconnect' })).toEqual({ endedOnServer: false });
});

test('throws the worker sentence as a Problem', async () => {
  worker(async () => ({ ok: false, problem: 'Pick a page first.', signedOut: false }));
  await expect(send({ type: 'homes' })).rejects.toEqual(new Problem('Pick a page first.'));
});

test('says when the connection has ended', async () => {
  worker(async () => ({ ok: false, problem: 'Connect again.', signedOut: true }));
  await expect(send({ type: 'check' })).rejects.toMatchObject({ message: 'Connect again.', signedOut: true });
});

test('a silent worker is a Problem', async () => {
  worker(async () => undefined);
  await expect(send({ type: 'homes' })).rejects.toBeInstanceOf(Problem);
});

test('a missing worker is a Problem', async () => {
  worker(async () => {
    throw new Error('Receiving end does not exist.');
  });
  await expect(send({ type: 'homes' })).rejects.toBeInstanceOf(Problem);
});
