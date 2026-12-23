import { type ComponentChildren, createContext } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { readPreview } from '@/lib/pictures';
import type { Tile } from '@/lib/view';

interface Preview {
  url: string;
  width: number;
  height: number;
}
type Found = ReadonlyMap<string, Preview | null>;

const Previews = createContext<Found>(new Map());

async function load(id: string): Promise<Preview | null> {
  let url = '';
  try {
    const blob = await readPreview(id);
    if (!blob) return null;
    url = URL.createObjectURL(blob);
    const image = new Image();
    image.src = url;
    await image.decode();
    return { url, width: image.naturalWidth, height: image.naturalHeight };
  } catch (error) {
    if (url) URL.revokeObjectURL(url);
    console.warn('Could not show a preview', error);
    return null;
  }
}

/** Holds each preview for as long as its tile is kept, so it does not blink when the tile changes size. */
export function PreviewProvider({ tiles, children }: { tiles: Tile[]; children: ComponentChildren }) {
  const [found, setFound] = useState<Found>(new Map());
  const held = useRef(new Map<string, Preview | null>());
  const loading = useRef(new Set<string>());
  const latest = useRef(tiles);
  latest.current = tiles;

  async function find(id: string) {
    loading.current.add(id);
    let preview: Preview | null;
    let seen: Tile[];
    // The worker may store the preview after the tile. Look again if the tiles changed meanwhile.
    do {
      seen = latest.current;
      preview = await load(id);
    } while (!preview && seen !== latest.current);
    loading.current.delete(id);
    if (latest.current.some((tile) => tile.id === id)) {
      held.current.set(id, preview);
      setFound(new Map(held.current));
    } else if (preview) {
      URL.revokeObjectURL(preview.url);
    }
  }

  useEffect(() => {
    for (const { id, picture } of tiles) {
      if (picture && !held.current.get(id) && !loading.current.has(id)) void find(id);
    }
    for (const [id, preview] of held.current) {
      if (tiles.some((tile) => tile.id === id)) continue;
      if (preview) URL.revokeObjectURL(preview.url);
      held.current.delete(id);
    }
  }, [tiles]);

  useEffect(
    () => () => {
      latest.current = [];
      for (const preview of held.current.values()) if (preview) URL.revokeObjectURL(preview.url);
      held.current.clear();
    },
    [],
  );

  return <Previews.Provider value={found}>{children}</Previews.Provider>;
}

/** Undefined while looking. Null when there is none, and then the tile's words stand in. */
export function usePreview(tile: Tile): Preview | null | undefined {
  const preview = useContext(Previews).get(tile.id);
  return tile.picture ? preview : null;
}

const TINY = 120;

export function Picture({ tile, preview, thumb }: { tile: Tile; preview: Preview | undefined; thumb?: boolean }) {
  const name = thumb ? 'thumb' : 'picture';
  if (!preview) return <div class={name} />;
  const { url, width, height } = preview;
  return (
    <img
      class={Math.max(width, height) < TINY ? `${name} tiny` : name}
      src={url}
      width={width}
      height={height}
      alt={tile.page ? '' : tile.text || NAMELESS}
      draggable={false}
      decoding="sync"
    />
  );
}

export const NAMELESS = 'Saved picture';
