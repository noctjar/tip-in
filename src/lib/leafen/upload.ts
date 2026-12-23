import { Problem } from '@/lib/problem';
import { type createRequest, FILE_GONE, type Json, Refusal, type Sending } from './request';

/** Leafen takes up to this much at once, and cuts anything larger into parts of this size. */
const PART = 8 * 1024 * 1024;
const MAX_BYTES = 25 * 1024 * 1024;
const MAX_NAME = 60;
const MAX_ATTEMPTS = 10;
const TOO_LARGE = 'This picture is too large for Leafen. Save a smaller one.';
const NO_WRITING =
  'You cannot add pictures to that page. You may only be allowed to view it, or it may be gone. Choose another page.';
const SENDING: Sending = {
  timeout: 120_000,
  problems: {
    413: TOO_LARGE,
    // What Leafen answers to someone who may look but not add.
    LEAFEN_WORKSPACE_NOT_FOUND: NO_WRITING,
    LEAFEN_FILE_UPLOAD_NOT_FOUND: NO_WRITING,
    LEAFEN_FILE_CONTENT_TYPE_INVALID: 'Leafen does not take this kind of picture. Save it as a PNG or JPEG and drop that in the panel.',
  },
};
/** Answers after which the same request id can never give a file again. */
const SPENT: unknown[] = [
  FILE_GONE,
  'LEAFEN_FILE_UPLOAD_EXPIRED',
  'LEAFEN_FILE_UPLOAD_REQUEST_ID_REUSED',
];

type Send = ReturnType<typeof createRequest>;
type Target = { workspaceId: string; pageId: string };

/**
 * Returns the file's id. The same key gives the same file, so a retry makes no
 * second one. Leafen deletes a file that no page took after about a day, yet
 * remembers its request id, so the next id in a fixed order is tried then.
 */
export async function upload(
  request: Send,
  { workspaceId, pageId }: Target,
  key: string,
  picture: Blob,
  alt: string,
): Promise<string> {
  if (picture.size > MAX_BYTES) {
    throw new Problem('This picture is over 25 MB, which is the most that can be saved. Make a smaller copy and drop that in the panel.');
  }
  const send = picture.size > PART ? sendParts : sendWhole;
  for (let attempt = 0; ; attempt++) {
    const about = { requestId: attempt ? `${key}:${attempt}` : key, workspaceId, pageId };
    try {
      const { id } = await send(request, about, picture, fileName(alt, picture.type));
      if (typeof id !== 'string' || !id) {
        throw new Problem('Leafen sent an answer we could not read. Try again.');
      }
      return id;
    } catch (error) {
      const spent = error instanceof Refusal && SPENT.includes(error.code);
      if (!spent || attempt + 1 === MAX_ATTEMPTS) throw error;
    }
  }
}

type About = Target & { requestId: string };

async function sendWhole(request: Send, about: About, picture: Blob, name: string): Promise<Json> {
  const form = new FormData();
  for (const [field, value] of Object.entries(about)) form.append(field, value);
  form.append('file', picture, name);
  return request('/files', form, SENDING);
}

async function sendParts(request: Send, about: About, picture: Blob, name: string): Promise<Json> {
  const { size, type: contentType } = picture;
  const { uploadId, nextPart } = await request(
    '/files/uploads',
    JSON.stringify({ ...about, name, size, contentType }),
    SENDING,
  );
  const path = `/files/uploads/${encodeURIComponent(String(uploadId))}`;
  // After a lost answer Leafen names the first part it does not have yet.
  for (let part = Number(nextPart); part * PART < size; part++) {
    const bytes = picture.slice(part * PART, (part + 1) * PART);
    await request(`${path}/parts/${part}`, bytes, {
      ...SENDING,
      method: 'PUT',
      headers: { 'X-Leafen-Part-SHA256': await sha256(await bytes.arrayBuffer()) },
    });
  }
  const done = await request(`${path}/complete`, JSON.stringify({ requestId: about.requestId }), SENDING);
  return (done.file ?? {}) as Json;
}

export async function sha256(bytes: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function fileName(alt: string, type: string): string {
  const words = alt
    .trim()
    .replace(/\.(png|jpe?g|gif|webp|svg|avif)$/i, '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}_-]+/gu, ' ');
  const name = [...words.trim()].slice(0, MAX_NAME).join('').trim() || 'picture';
  const kind = /^image\/([a-z0-9]+)/.exec(type)?.[1];
  return kind ? `${name}.${kind === 'jpeg' ? 'jpg' : kind}` : name;
}
