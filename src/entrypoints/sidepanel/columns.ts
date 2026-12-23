import type { Tile } from '@/lib/view';

const PICTURE_LINES = 9.5;

/**
 * Splits tiles, newest first, into two columns of about equal height. Filled
 * from the oldest up, so a new tile never moves an old one to the other side.
 */
export function columns(tiles: Tile[]): [Tile[], Tile[]] {
  const left: Tile[] = [];
  const right: Tile[] = [];
  let leftHeight = 0;
  let rightHeight = 0;
  for (const tile of tiles.toReversed()) {
    // In lines of text: a short tile has a minimum height, a long one is cut at 8.
    // Pictures load later, so they all count the same or tiles would change sides.
    const height = tile.picture
      ? PICTURE_LINES
      : Math.max(5.4, 2.7 + Math.min(8, Math.ceil((tile.title || tile.text).length / 14)));
    if (leftHeight <= rightHeight) {
      left.unshift(tile);
      leftHeight += height;
    } else {
      right.unshift(tile);
      rightHeight += height;
    }
  }
  return [left, right];
}
