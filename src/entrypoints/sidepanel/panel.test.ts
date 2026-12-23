// @vitest-environment happy-dom
import { expect, test } from 'vitest';
import type { Tile } from '@/lib/view';
import { daysAgo } from '@/ui/words';
import { columns } from './columns';
import { blocksFromDrop } from './drop';

const tile = (id: string, text = 'words'): Tile => ({
  id,
  text,
  place: { workspaceId: 'w', workspaceName: 'W', pageId: 'p', title: 'P' },
  source: null,
  savedAt: 0,
  status: 'saved',
});

test('plain text becomes one paragraph for each blank-line-separated chunk', () => {
  expect(blocksFromDrop('', 'one\nstill one\r\n\r\n  \n two \n\n')).toEqual([
    { type: 'paragraph', spans: [{ text: 'one\nstill one' }] },
    { type: 'paragraph', spans: [{ text: 'two' }] },
  ]);
  expect(blocksFromDrop('', '  \n ')).toEqual([]);
});

test('a new tile leaves the others in their columns', () => {
  const old = [tile('c', 'x'.repeat(90)), tile('b'), tile('a', 'x'.repeat(200))];
  const [left, right] = columns(old);
  const [nextLeft, nextRight] = columns([tile('d'), ...old]);
  expect([nextLeft, nextRight].map((side) => side.filter((t) => t.id !== 'd'))).toEqual([left, right]);
});

test('counts nights, not hours', () => {
  const now = new Date(2026, 11, 22, 1).getTime();
  expect(daysAgo(new Date(2026, 11, 22, 0, 5).getTime(), now)).toBe('today');
  expect(daysAgo(new Date(2026, 11, 21, 23).getTime(), now)).toBe('yesterday');
  expect(daysAgo(new Date(2026, 11, 12, 9).getTime(), now)).toBe('10 days ago');
});
