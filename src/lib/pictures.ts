/**
 * Picture bytes, kept apart from storage.local, which is small and copies
 * everything on each change. Websites and page scripts cannot open it.
 */
const ORIGINALS = 'originals';
const PREVIEWS = 'previews';
const UNCLAIMED_FOR = 60 * 60_000;

type Kept = { blob: Blob; at: number };

function settle<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let opening: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  if (!opening) {
    const request = indexedDB.open('pictures', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(ORIGINALS);
      request.result.createObjectStore(PREVIEWS);
    };
    opening = settle(request);
    opening.catch(() => {
      opening = null;
    });
  }
  return opening;
}

async function store(name: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return (await open()).transaction(name, mode).objectStore(name);
}

async function read(name: string, key: string): Promise<Blob | null> {
  const kept = await settle<Kept | undefined>((await store(name, 'readonly')).get(key));
  return kept?.blob ?? null;
}

async function put(name: string, key: string, blob: Blob): Promise<void> {
  await settle((await store(name, 'readwrite')).put({ blob, at: Date.now() } satisfies Kept, key));
}

/** Returns the name to put in the clip. */
export async function keepOriginal(blob: Blob): Promise<string> {
  const picture = crypto.randomUUID();
  await put(ORIGINALS, picture, blob);
  return picture;
}
export const readOriginal = (picture: string) => read(ORIGINALS, picture);

export const keepPreview = (tileId: string, blob: Blob) => put(PREVIEWS, tileId, blob);
export const readPreview = (tileId: string) => read(PREVIEWS, tileId);

export async function clearPictures(): Promise<void> {
  for (const name of [ORIGINALS, PREVIEWS]) await settle((await store(name, 'readwrite')).clear());
}

/** Drops what no clip or tile names any more. New ones may not be named yet. */
export async function prunePictures(pictures: Set<string>, tileIds: Set<string>): Promise<void> {
  for (const [name, used] of [[ORIGINALS, pictures], [PREVIEWS, tileIds]] as const) {
    const cursor = (await store(name, 'readwrite')).openCursor();
    await new Promise<void>((resolve, reject) => {
      cursor.onerror = () => reject(cursor.error);
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (!at) return resolve();
        const old = Date.now() - (at.value as Kept).at > UNCLAIMED_FOR;
        if (old && !used.has(String(at.key))) at.delete();
        at.continue();
      };
    });
  }
}
