import type { Clip, ClipBlock, ImageBlock, Source, Span, TextBlock } from '@/lib/clip';
import { Problem } from '@/lib/problem';
import type { Details, FieldValue, Home, Missing, PictureWords, Place, Tile } from '@/lib/view';
import { languageOf } from './code-language';
import { canFill, change, factsOf, readDetails, toCell } from './details';
import {
  createRequest,
  IN_TRASH,
  type Json,
  LOCKED,
  PAGE_BUSY,
  Refusal,
  type Store,
  VIEW_ONLY,
} from './request';
import { sha256, upload } from './upload';

type Workspace = { id: string; name: string };

interface SavedClip {
  id: string;
  title: string;
  savedAt: number;
  blocks: ClipBlock[];
  source: Source;
  page?: Clip['page'];
}

interface TableTop {
  type: 'table';
  header: boolean;
  width: number;
}
/** Under names the table before it in the list. */
interface TableRow {
  type: 'table_row';
  cells: Span[][];
  under: number;
}

/** A block as Leafen can take it: a picture is a file there by now, and a table's rows are blocks too. */
type ReadyBlock = TextBlock | TableTop | TableRow | (ImageBlock & { fileId: string });

const MAX_OPERATIONS = 1000;
const MAX_ABOVE = 10;
const CHECKS_AT_ONCE = 4;
const MAX_CHANGE_CHARS = 200_000;
const MAX_CELL_PIECES = 100;
const MAX_UPLOADS = 3;
const MAX_PATHS = 50;
const MAX_PLACES = 20;
const MAX_QUERY = 256;
const MAX_ASKS = 5;
const CHANGED =
  'This clip was changed in Leafen after it was saved, so it was left there. Delete it in Leafen if you no longer want it.';
const TITLE_CHANGED =
  'The title was changed in Leafen after it was saved, so it was left as it is. Change it in Leafen.';

const TOO_OLD = 'This Leafen server is too old for Tip-In. Update it to version 0.10.2 or newer, then connect again.';
const PICTURE_CHANGED =
  'The caption or alt text was changed in Leafen meanwhile, so it was left as it is. Open the details again.';
const PICTURE_MISSING = 'The picture for this clip is no longer here. Save it again from its page.';

const pagePath = (id: string) => `/pages/${encodeURIComponent(id)}`;

export function createClient(store: Store & { readPicture(name: string): Promise<Blob | null> }) {
  const request = createRequest(store);

  async function recentIn(workspace: Workspace) {
    const mine = list(await request(`${workspacePath(workspace)}/recent-edits`), 'edits');
    if (mine.length > 0) {
      return mine.map((edit) => ({
        editedAt: Date.parse(String(edit.editedAt)) || 0,
        place: toPlace(workspace, edit.pageId, edit.title, edit.pageKind),
      }));
    }
    return (await searchIn(workspace, 'sort=edited_desc')).map((page) => ({
      editedAt: Date.parse(String(page.updatedAt)) || 0,
      place: toPlace(workspace, page.id, page.title, page.kind),
    }));
  }

  /** The pages found, best first, without the ones nothing can be added to. */
  async function searchIn(workspace: Workspace, what: string): Promise<Json[]> {
    const path = `${workspacePath(workspace)}/search?${what}&limit=12`;
    let answer = await request(path);
    // A server still reading new pages answers in parts. One more ask is enough while typing.
    if (answer.indexing && typeof answer.indexCursor === 'string') {
      const more = `${path}&indexCursor=${encodeURIComponent(answer.indexCursor)}`;
      answer = await request(more).catch((error: unknown) => {
        if (hasCode(error, 'LEAFEN_WORKSPACE_SEARCH_CURSOR_INVALID')) return answer;
        throw error;
      });
    }
    const seen = new Set<unknown>();
    return list(answer, 'results').flatMap((result) => {
      const page = (result.page ?? {}) as Json;
      const isTemplate = (result.row as Json | undefined)?.template;
      const isInline = result.database && page.kind !== 'database';
      if (!page.id || page.isLocked || page.inTrash || isTemplate || isInline || seen.has(page.id)) {
        return [];
      }
      seen.add(page.id);
      return [page];
    });
  }

  async function teamspacesIn(workspace: Workspace): Promise<Home[]> {
    const homes: Home[] = [];
    let cursor = '';
    for (let asks = 0; asks < MAX_ASKS; asks++) {
      const answer = await request(`${workspacePath(workspace)}/teamspaces${cursor}`);
      const open = new Set(
        list(answer, 'decisions')
          .filter(({ joined, pageRole }) => joined && (pageRole === 'edit' || pageRole === 'full_access'))
          .map(({ teamspaceId }) => teamspaceId),
      );
      for (const { id, name, archivedAt } of list(answer, 'teamspaces')) {
        if (archivedAt || !open.has(id)) continue;
        homes.push({
          workspaceId: workspace.id,
          workspaceName: workspace.name,
          kind: 'teamspace',
          id: String(id),
          name: String(name || 'Untitled'),
        });
      }
      if (typeof answer.nextCursor !== 'string') break;
      cursor = `?cursor=${encodeURIComponent(answer.nextCursor)}`;
    }
    return homes;
  }

  async function readGraph(pageId: string, what: string) {
    const items: Json[] = [];
    let revision: unknown;
    let cursor = '';
    do {
      const answer = await request(
        `${pagePath(pageId)}/content-graph?rows=none&limit=1000${what}${cursor}`,
      );
      items.push(...list(answer, 'items'));
      revision = answer.snapshotRevision;
      cursor =
        answer.hasMore && typeof answer.nextCursor === 'string'
          ? `&cursor=${encodeURIComponent(answer.nextCursor)}`
          : '';
    } while (cursor);
    const values = (kind: string) =>
      items.filter((item) => item.kind === kind).map((item) => item.value as Json);
    return { values, revision };
  }

  async function mutate(pageId: string, mutationId: string, change: Json): Promise<Json> {
    return request(
      `${pagePath(pageId)}/content-graph/mutations`,
      JSON.stringify({ mutationId, ...change }),
    );
  }

  /** For changes that belong to one clip, so an id Leafen has seen means it is already saved. */
  async function mutateOnce(pageId: string, mutationId: string, change: Json): Promise<void> {
    try {
      await mutate(pageId, mutationId, change);
    } catch (error) {
      if (!hasCode(error, 'LEAFEN_GRAPH_MUTATION_ID_REUSED')) throw error;
    }
  }

  async function uploadPictures(place: Place, { id, blocks }: SavedClip, onSent: () => void): Promise<ReadyBlock[]> {
    const pictures = blocks.flatMap((block, index) => (block.type === 'image' ? [{ ...block, index }] : []));
    const fileIds = new Map<number, string>();
    for (let start = 0; start < pictures.length; start += MAX_UPLOADS) {
      await Promise.all(
        pictures.slice(start, start + MAX_UPLOADS).map(async ({ picture, alt, index }) => {
          const bytes = await store.readPicture(picture);
          if (!bytes) throw new Problem(PICTURE_MISSING);
          fileIds.set(index, await upload(request, place, `clip:${id}:file:${index}`, bytes, alt));
          onSent();
        }),
      );
    }
    const ready: ReadyBlock[] = [];
    for (const [index, block] of blocks.entries()) {
      if (block.type === 'image') ready.push({ ...block, fileId: fileIds.get(index) ?? '' });
      else if (block.type === 'table') {
        const under = ready.length;
        ready.push({ type: 'table', header: block.header, width: block.rows[0]?.length ?? 1 });
        ready.push(...block.rows.map((cells): TableRow => ({ type: 'table_row', cells, under })));
      } else ready.push(block);
    }
    return ready;
  }

  async function append(pageId: string, { id, source }: SavedClip, blocks: ReadyBlock[]): Promise<number> {
    const all = source ? [...blocks, sourceLine(source)] : blocks;
    const ready = await Promise.all(
      all.map(async (block, index) => ({ ...block, id: await blockId(id, index, wordsOf(block)) })),
    );
    for (const [number, part] of inParts(ready).entries()) {
      await mutateOnce(pageId, `clip:${id}:body:${number}`, {
        // With no afterId each block goes last, so they land in this order.
        operations: part.map((block) => ({
          kind: 'upsertBlock',
          block: {
            id: block.id,
            parentId: block.type === 'table_row' ? ready[block.under]?.id : null,
            afterId: null,
            type: block.type,
            content: contentOf(block),
          },
        })),
        textUpdates: part.flatMap((block) =>
          'spans' in block ? [{ blockId: block.id, spans: block.spans }] : [],
        ),
      });
    }
    return ready.length;
  }

  /** The same id again makes no second page. */
  async function createPage(id: string, title: string, home: Home): Promise<Place> {
    const parentId = home.kind === 'page' ? home.id.trim() : '';
    const teamspaceId = home.kind === 'teamspace' ? home.id.trim() : '';
    // Leafen makes a page private when it is told no place.
    if (home.kind !== 'private' && !parentId && !teamspaceId) {
      throw new Problem('Choose where the new page should go first.');
    }
    try {
      const answer = await request(
        '/pages',
        JSON.stringify({
          requestId: id,
          pageId: id,
          workspaceId: home.workspaceId,
          title: title.trim(),
          parentId,
          ...(teamspaceId && { teamspaceId }),
        }),
      );
      const page = (answer.page ?? {}) as Json;
      return toPlace({ id: home.workspaceId, name: home.workspaceName }, page.id ?? id, page.title, page.kind);
    } catch (error) {
      if (!hasCode(error, 'LEAFEN_PERMISSION_DENIED')) throw error;
      throw new Problem('You cannot add pages there. Choose another place for the new page.');
    }
  }

  /** Changes a page itself, not what is on it. */
  async function changePage(pageId: string, { cursor }: Json, change: Json): Promise<void> {
    await request(
      `${pagePath(pageId)}/metadata`,
      JSON.stringify({ mutationId: crypto.randomUUID(), baseCursor: cursor, ...change }),
      { method: 'PATCH' },
    );
  }

  async function exists(pageId: string): Promise<boolean> {
    try {
      await request(`${pagePath(pageId)}?accessOnly=1`);
      return true;
    } catch (error) {
      if (hasCode(error, 'LEAFEN_PAGE_NOT_FOUND')) return false;
      throw error;
    }
  }

  /** A page inside one in the Trash does not say so itself, so this looks upward too. */
  function standings() {
    const known = new Map<string, Promise<Missing | 'here'>>();
    const look = async (pageId: string, above: number): Promise<Missing | 'here'> => {
      let page: Json;
      try {
        page = await request(pagePath(pageId));
      } catch (error) {
        if (hasCode(error, 'LEAFEN_PAGE_NOT_FOUND')) return 'gone';
        throw error;
      }
      if (page.inTrash) return 'trash';
      if (typeof page.parentId !== 'string' || !page.parentId || above === 0) return 'here';
      // The person may be unable to see a page above one that is shared with them.
      return (await find(page.parentId, above - 1)) === 'trash' ? 'trash' : 'here';
    };
    const find = (pageId: string, above = MAX_ABOVE): Promise<Missing | 'here'> => {
      const looked = known.get(pageId) ?? look(pageId, above);
      known.set(pageId, looked);
      return looked;
    };
    return find;
  }

  async function addRow(databaseId: string, rowId: string, clip: SavedClip): Promise<void> {
    const { values } = await readGraph(databaseId, '');
    const table = values('dataSource').find(
      ({ pageId, sourceInTrash }) => (!pageId || pageId === databaseId) && !sourceInTrash,
    );
    if (!table) {
      throw new Problem(
        'That database only shows rows kept in another one. Choose the database that holds them.',
      );
    }
    const columns = values('property')
      .filter(({ dataSourceId, access }) => dataSourceId === table.id && canFill(access))
      .sort((a, b) => (String(a.position) < String(b.position) ? -1 : 1));
    const cells: Record<string, { type: string; value: string }> = {};
    const fill = (type: string, value: string | undefined) => {
      const column = columns.find((candidate) => candidate.type === type);
      if (column && value) cells[String(column.id)] = { type, value };
    };
    fill('title', clip.title.trim() || clip.source?.title.trim());
    fill('url', clip.source?.url);

    await mutateOnce(databaseId, `clip:${clip.id}:row`, {
      operations: [
        {
          kind: 'upsertRow',
          row: {
            id: rowId,
            dataSourceId: table.id,
            subitemParentId: null,
            // Compared as text. Leafen's own positions start well below a run of '~'.
            position: '~'.repeat(32) + String(clip.savedAt).padStart(15, '0'),
            values: cells,
          },
        },
      ],
    });
  }

  /** A clip as it now stands on its page: its title heading, and its blocks in the clip's order. */
  async function findClip(pageId: string, clipId: string, count: number) {
    const [{ values, revision }, headingId, ids] = await Promise.all([
      readGraph(pageId, '&text=blocks'),
      headingIdOf(clipId, ''),
      Promise.all(Array.from({ length: count }, (_, index) => blockId(clipId, index, ''))),
    ]);
    const onPage = values('block');
    const bySlot = new Map(onPage.map((block) => [slotOf(String(block.id)), block]));
    return {
      onPage,
      revision,
      heading: bySlot.get(slotOf(headingId)),
      blocks: ids.flatMap((id): Json[] => {
        const block = bySlot.get(slotOf(id));
        return block ? [block] : [];
      }),
    };
  }

  /** The picture a clip was saved for is always its first block. */
  async function findPicture(pageId: string, clipId: string) {
    const { revision, blocks } = await findClip(pageId, clipId, 1);
    return { revision, block: blocks.find(({ type }) => type === 'image') };
  }

  async function setHeading(
    pageId: string,
    clipId: string,
    count: number,
    was: string,
    title: string,
  ): Promise<void> {
    const { onPage, revision, heading, blocks } = await findClip(pageId, clipId, count);
    if (heading && !(await isOurs(heading, clipId, was))) throw new Problem(TITLE_CHANGED);
    // Deleting it would take whatever was put inside it along.
    if (heading && onPage.some(({ parentId }) => parentId === heading.id)) throw new Problem(TITLE_CHANGED);

    const operations: Json[] = [];
    const id = await headingIdOf(clipId, title);
    const isNew = title !== '' && heading?.id !== id;
    if (title) {
      const [first] = blocks;
      if (!first) {
        throw new Problem('This clip is no longer on its page in Leafen, so it cannot be given a title. Save it again if you still need it.');
      }
      const { parentId, afterId } = first;
      if (isNew) {
        // Leafen puts a block with no afterId last, unless its position is a0.
        const spot = { parentId, afterId, ...(!afterId && { position: 'a0' }) };
        operations.push({ kind: 'upsertBlock', block: { id, ...spot, type: 'heading_3', content: {} } });
      } else if (afterId !== id) {
        operations.push({ kind: 'moveBlock', move: { blockId: id, parentId, afterId } });
      }
    }
    // Leafen only takes words for an empty block, so a changed title is a new heading.
    if (heading && heading.id !== id) {
      operations.push({ kind: 'deleteBlock', deletion: { blockId: heading.id } });
    }
    if (operations.length === 0) return;
    await mutate(pageId, `clip:${clipId}:title:${crypto.randomUUID()}`, {
      baseGraphRevision: revision,
      operations,
      ...(isNew && { textUpdates: [{ blockId: id, spans: [{ text: title }] }] }),
    });
  }

  async function removeBlocks(pageId: string, clipId: string, count: number, title: string, pictureMark?: string): Promise<void> {
    const { onPage, revision, heading, blocks } = await findClip(pageId, clipId, count);
    const ours = heading ? [heading, ...blocks] : blocks;
    const ids = new Set(ours.map(({ id }) => id));
    // Deleting a block takes everything nested in it along.
    const nested = onPage.some(({ id, parentId }) => ids.has(parentId) && !ids.has(id));
    const intact = await Promise.all(
      blocks.map(async (block) =>
        block.type === 'image' && pictureMark !== undefined && sameWords(textOf(block), pictureMark)
          ? true
          : marksWords(String(block.id), textOf(block)),
      ),
    );
    if (nested || intact.includes(false) || (heading && !(await isOurs(heading, clipId, title)))) {
      throw new Problem(CHANGED);
    }

    const roots = ours.filter(({ parentId }) => !ids.has(parentId));
    let base = revision;
    for (let start = 0; start < roots.length; start += MAX_OPERATIONS) {
      // A new id each time: this only names blocks that are there now, so it cannot repeat harm.
      const receipt = await mutate(pageId, `clip:${clipId}:undo:${crypto.randomUUID()}`, {
        baseGraphRevision: base,
        operations: roots.slice(start, start + MAX_OPERATIONS).map(({ id }) => ({
          kind: 'deleteBlock',
          deletion: { blockId: id },
        })),
      });
      base = receipt.graphRevision;
    }
  }

  async function readRow(rowId: string) {
    let answer: Json;
    try {
      answer = await request(`/database-rows/${rowId}/page?options=all&limit=1`);
    } catch (error) {
      if (!hasCode(error, 'LEAFEN_DATABASE_ROW_PAGE_NOT_FOUND')) throw error;
      throw new Problem('The row for this clip is gone, or you no longer have access to it. Save it again if you still need it.');
    }
    if ((answer.row as Json | undefined)?.trashedAt) {
      throw new Problem('The row for this clip is in the Trash. Restore it in Leafen, then try again.');
    }
    if (answer.accessRole !== 'edit' && answer.accessRole !== 'full_access') {
      throw new Problem('You can view the row for this clip but not change it. Ask the owner of the database for access.');
    }
    return readDetails(answer);
  }

  /** Where the clip came from, read from its last line. */
  async function linksIn(rowId: string, clipId: string, count: number): Promise<unknown[]> {
    const { blocks } = await findClip(rowId, clipId, count);
    const { rich } = (blocks.at(-1)?.content ?? {}) as Json;
    return Array.isArray(rich) ? (rich as Json[]).map(({ link }) => link) : [];
  }

  async function fillRow(
    rowId: string,
    clipId: string,
    count: number,
    was: string,
    title: string,
    values: Record<string, FieldValue>,
  ) {
    if (!title) throw new Problem('A row needs a title. Type one, then save again.');
    const row = await readRow(rowId);
    const now = row.title.trim();
    const renames = title !== was && title !== now;
    if (renames && now !== was) throw new Problem(TITLE_CHANGED);
    const fields = change(row.fields, values);
    const links = fields.some(({ type, value }) => type === 'url' && value)
      ? await linksIn(rowId, clipId, count)
      : [];
    const cells = Object.fromEntries(
      fields.filter(({ id }) => Object.hasOwn(values, id)).map((field) => [field.id, toCell(field)]),
    );
    // An untouched title is not sent, as that would strip its formatting.
    if (renames) cells[row.titleId] = { type: 'title', value: title };
    if (Object.keys(cells).length > 0) {
      await request(
        `/database-rows/${rowId}/page/values`,
        JSON.stringify({ mutationId: crypto.randomUUID(), values: cells }),
      );
    }
    return factsOf(fields, links);
  }

  async function trashRow(databaseId: string, rowId: string): Promise<void> {
    try {
      await request(
        `/database-rows/${rowId}/page/trash`,
        // asHeld: a row already in the Trash stays there and this still succeeds.
        JSON.stringify({ requestId: crypto.randomUUID(), asHeld: true }),
      );
    } catch (error) {
      if (!hasCode(error, 'LEAFEN_DATABASE_ROW_PAGE_NOT_FOUND')) throw error;
      // The row counts as gone only while we can still see where it was.
      await request(`${pagePath(databaseId)}?accessOnly=1`);
    }
  }

  return {
    async profile(): Promise<{ id: string; name: string }> {
      const { id, displayName, email } = await request('/account/profile');
      return { id: String(id), name: String(displayName || email || 'You') };
    },

    async workspaces(): Promise<Workspace[]> {
      const answer = await request('/mcp/connections/current/workspaces').catch((error: unknown) => {
        // Leafen refuses a route it does not know as if it needed more rights.
        const missing = ['LEAFEN_USER_KEY_SCOPE', 'LEAFEN_API_ROUTE_NOT_FOUND'].some((code) => hasCode(error, code));
        throw missing ? new Problem(TOO_OLD) : error;
      });
      return list(answer, 'workspaces').map(({ id, name }) => ({
        id: String(id),
        name: String(name || 'Untitled'),
      }));
    },

    /** An empty query lists what was edited last. */
    async places(workspaces: Workspace[], query: string): Promise<Place[]> {
      const words = [...query.trim()].slice(0, MAX_QUERY).join('');
      if (!words) {
        const found = await Promise.all(workspaces.map(recentIn));
        return found
          .flat()
          .sort((a, b) => b.editedAt - a.editedAt)
          .slice(0, MAX_PLACES)
          .map(({ place }) => place);
      }
      try {
        const found = await Promise.all(
          workspaces.map(async (workspace) =>
            (await searchIn(workspace, `q=${encodeURIComponent(words)}`)).map((page) =>
              toPlace(workspace, page.id, page.title, page.kind),
            ),
          ),
        );
        return found.flat();
      } catch (error) {
        // Leafen refuses a query with no letters or digits in it.
        if (hasCode(error, 'LEAFEN_WORKSPACE_SEARCH_INVALID')) return [];
        throw error;
      }
    },

    /** Adds the pages each place sits inside, so two with one title can be told apart. */
    async withPaths(places: Place[]): Promise<Place[]> {
      const byWorkspace = Map.groupBy(places, ({ workspaceId }) => workspaceId);
      const answers = await Promise.all(
        [...byWorkspace].map(async ([workspaceId, group]) => {
          const ids = group.slice(0, MAX_PATHS).map(({ pageId }) => encodeURIComponent(pageId));
          const answer = await request(
            `/workspaces/${encodeURIComponent(workspaceId)}/page-paths?ids=${ids.join(',')}`,
          );
          return (answer.paths ?? {}) as Record<string, Json[]>;
        }),
      );
      const paths: Record<string, Json[]> = Object.assign({}, ...answers);
      return places.map((place) => {
        // A database's source is a layer the person does not see as a page.
        const above = (paths[place.pageId] ?? []).filter(({ kind }) => kind !== 'source');
        return { ...place, path: above.map(({ title }) => String(title || 'Untitled')) };
      });
    },

    /** Where a new page may go: joined teamspaces, then a private home for each workspace. */
    async homes(workspaces: Workspace[]): Promise<Home[]> {
      const teamspaces = await Promise.all(workspaces.map(teamspacesIn));
      const alone = workspaces.map(
        ({ id, name }): Home => ({
          workspaceId: id,
          workspaceName: name,
          kind: 'private',
          id: '',
          name: 'Private',
        }),
      );
      return [...teamspaces.flat(), ...alone];
    },

    createPage,

    async checkPlace({ pageId, kind }: Place): Promise<void> {
      const [access, lock] = await Promise.all([
        request(`${pagePath(pageId)}?accessOnly=1`),
        // A locked database still takes new rows.
        kind === 'database' ? null : request(`${pagePath(pageId)}/lock`),
      ]);
      if (access.busy) throw new Problem(PAGE_BUSY);
      if (!access.canEdit) {
        const { inTrash } = await request(pagePath(pageId));
        throw new Problem(inTrash ? IN_TRASH : VIEW_ONLY);
      }
      if (lock?.locked && !lock.unlockedForMe) throw new Problem(LOCKED);
    },

    /** Returns how many blocks were sent, which undo needs. */
    async save(place: Place, clip: SavedClip, onSent: () => void = () => {}): Promise<number> {
      const { workspaceId, workspaceName, pageId, kind, title } = place;
      // Before the row or page is made, so that a refused picture leaves no empty one.
      const blocks = await uploadPictures(place, clip, onSent);
      if (kind !== 'database') {
        if (!clip.page) return append(pageId, clip, blocks);
        if (!clip.page.own) {
          const heading: ReadyBlock = { type: 'heading_1', spans: [{ text: clip.page.title }] };
          // Added in front, so each table's rows now follow a table one further down.
          const moved = blocks.map((block) => (block.type === 'table_row' ? { ...block, under: block.under + 1 } : block));
          return append(pageId, clip, [heading, ...moved]);
        }
        const own = await ownPageOf(clip.id);
        // One from an earlier try is left as it is, wherever it was moved since.
        if (!(await exists(own))) {
          await createPage(own, clip.page.title, { workspaceId, workspaceName, kind: 'page', id: pageId, name: title });
        }
        return append(own, clip, blocks);
      }
      const row = await rowIdOf(clip.id);
      // A row from an earlier try is left as it is, whatever became of the database since.
      if (!(await exists(row))) await addRow(pageId, row, clip);
      return append(row, clip, blocks);
    },

    /** Takes one clip back out: its blocks are deleted, or its row goes to the Trash. */
    async undo(
      { pageId, kind }: Place,
      clipId: string,
      blocks: number,
      title: string | undefined,
      pictureMark?: string,
    ): Promise<void> {
      if (kind === 'database') await trashRow(pageId, await rowIdOf(clipId));
      else await removeBlocks(pageId, clipId, blocks, title ?? '', pictureMark);
    },

    /** Where each clip is now, and the page, when one is given. Throws when Leafen cannot tell. */
    async standing(clips: Pick<Tile, 'id' | 'place' | 'page' | 'blocks'>[], pageId?: string) {
      const find = standings();
      const slots = new Map<string, Promise<Set<unknown>>>();
      const slotsOn = (page: string) => {
        const read = slots.get(page) ?? readGraph(page, '').then(({ values }) => new Set(values('block').map(({ id }) => slotOf(String(id)))));
        slots.set(page, read);
        return read;
      };
      async function whereIs({ id, place, page, blocks = 0 }: (typeof clips)[number]): Promise<Missing | 'here'> {
        if (page?.open) return find(page.open);
        if (place.kind === 'database') return find(await rowIdOf(id));
        const home = await find(place.pageId);
        if (home !== 'here') return home;
        const there = await slotsOn(place.pageId);
        const ids = await Promise.all(Array.from({ length: blocks }, (_, index) => blockId(id, index, '')));
        return ids.some((block) => there.has(slotOf(block))) ? 'here' : 'gone';
      }
      const found = new Map<string, Missing | 'here'>();
      const waiting = [...clips];
      const work = async () => {
        for (let clip = waiting.shift(); clip; clip = waiting.shift()) found.set(clip.id, await whereIs(clip));
      };
      const page = pageId === undefined ? 'here' : await find(pageId);
      await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, work));
      return { found, page };
    },

    /** Puts an article that has a page of its own in the Trash, where it can be restored. */
    async trashOwnPage({ pageId }: Place, clipId: string): Promise<void> {
      const own = await ownPageOf(clipId);
      let page: Json;
      try {
        page = await request(pagePath(own));
      } catch (error) {
        if (!hasCode(error, 'LEAFEN_PAGE_NOT_FOUND')) throw error;
        // It counts as gone only while we can still see where it was.
        await request(`${pagePath(pageId)}?accessOnly=1`);
        return;
      }
      if (!page.inTrash) await changePage(own, page, { inTrash: true });
    },

    async ownPageTitle(clipId: string): Promise<string> {
      return String((await request(pagePath(await ownPageOf(clipId)))).title ?? '');
    },

    async renameOwnPage(clipId: string, was: string, title: string): Promise<void> {
      const next = title.trim();
      if (!next) throw new Problem('A page needs a title. Type one, then save again.');
      const own = await ownPageOf(clipId);
      const page = await request(pagePath(own));
      const now = String(page.title ?? '').trim();
      if (next === now || next === was.trim()) return;
      if (now !== was.trim()) throw new Problem(TITLE_CHANGED);
      await changePage(own, page, { title: next });
    },

    async details(
      { pageId, kind }: Place,
      clipId: string,
      title: string | undefined,
      isPicture = false,
    ): Promise<Details> {
      const isRow = kind === 'database';
      const page = isRow ? await rowIdOf(clipId) : pageId;
      const [row, found] = await Promise.all([
        isRow ? readRow(page) : { title: title ?? '', fields: [] },
        isPicture ? findPicture(page, clipId) : null,
      ]);
      return {
        title: row.title,
        fields: row.fields,
        ...(found?.block && { picture: pictureWords(found.block) }),
      };
    },

    /** Changes only what the person changed. Returns the words as they now stand. */
    async describePicture(
      { pageId, kind }: Place,
      clipId: string,
      { was, now }: { was: PictureWords; now: PictureWords },
    ): Promise<PictureWords & { mark: string }> {
      const page = kind === 'database' ? await rowIdOf(clipId) : pageId;
      const { revision, block } = await findPicture(page, clipId);
      if (!block) throw new Problem('This picture is no longer on its page in Leafen, so it cannot be described. Save it again if you still need it.');
      const there = pictureWords(block);
      const content = { ...(block.content as Json) };
      const next = { ...there };
      for (const key of ['caption', 'alt'] as const) {
        const words = now[key].trim();
        if (words === was[key].trim() || words === there[key].trim()) continue;
        if (there[key] !== was[key]) throw new Problem(PICTURE_CHANGED);
        next[key] = words;
        if (key === 'alt') content.altText = words;
        else content.caption = words ? [{ text: words }] : [];
      }
      if (next.caption !== there.caption || next.alt !== there.alt) {
        const { id, parentId, afterId, type } = block;
        await mutate(page, `clip:${clipId}:picture:${crypto.randomUUID()}`, {
          baseGraphRevision: revision,
          operations: [{ kind: 'upsertBlock', block: { id, parentId, afterId, type, content } }],
        });
      }
      return { ...next, mark: textOf({ type: 'image', content }) };
    },

    /** Returns what the tile should show. On a page the title is a heading above the clip. */
    async saveDetails(
      { pageId, kind }: Place,
      clipId: string,
      blocks: number,
      { was, title, values }: { was: string | undefined; title: string; values: Record<string, FieldValue> },
    ): Promise<{ name: string; value: string }[]> {
      const next = title.trim();
      if (kind === 'database') return fillRow(await rowIdOf(clipId), clipId, blocks, (was ?? '').trim(), next, values);
      await setHeading(pageId, clipId, blocks, was ?? '', next);
      return [];
    },
  };
}

const workspacePath = ({ id }: Workspace) => `/workspaces/${encodeURIComponent(id)}`;

const hasCode = (error: unknown, code: string) => error instanceof Refusal && error.code === code;

function toPlace(workspace: Workspace, id: unknown, title: unknown, kind: unknown): Place {
  return {
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    pageId: String(id),
    title: (typeof title === 'string' && title.trim()) || 'Untitled',
    ...(kind === 'database' && { kind }),
  };
}

function sourceLine({ title, url }: NonNullable<Source>): TextBlock {
  const link: Span = { text: title.trim() || url, link: url };
  return { type: 'paragraph', spans: [{ text: 'From ' }, link] };
}

function contentOf(block: ReadyBlock): Json {
  switch (block.type) {
    case 'image':
      return { fileId: block.fileId, altText: block.alt, ...(block.caption && { caption: [{ text: block.caption }] }) };
    case 'table':
      return { tableWidth: block.width, hasColumnHeader: block.header, hasRowHeader: false };
    case 'table_row':
      return { cells: block.cells.map((cell) => (cell.length > MAX_CELL_PIECES ? [{ text: joined(cell) }] : cell)) };
    case 'code':
      return { language: languageOf(block.language) };
    default:
      return {};
  }
}

const joined = (spans: { text?: unknown }[]) => spans.map(({ text }) => text).join('');

/** For a picture, its file and description stand in for words. */
function wordsOf(block: ReadyBlock): string {
  if (block.type === 'image') return block.fileId + block.alt + (block.caption ?? '');
  if (block.type === 'table') return '';
  return block.type === 'table_row' ? block.cells.map(joined).join('') : joined(block.spans);
}

/** Leafen limits both how many blocks and how much text one change may hold. */
function inParts<T extends ReadyBlock>(blocks: T[]): T[][] {
  const parts: T[][] = [];
  let part: T[] = [];
  let chars = 0;
  for (const block of blocks) {
    const more = wordsOf(block).length;
    if (part.length === MAX_OPERATIONS || (part.length > 0 && chars + more > MAX_CHANGE_CHARS)) {
      parts.push(part);
      part = [];
      chars = 0;
    }
    part.push(block);
    chars += more;
  }
  return part.length > 0 ? [...parts, part] : parts;
}

/**
 * The same clip always gets the same ids, so a retry cannot save it twice. The
 * first half says which block of the clip it is, the second half marks its
 * words, so undo can see whether the person has written in it since.
 */
async function blockId(clipId: string, index: number, words: string): Promise<string> {
  const [slot, mark] = await Promise.all([hashOf(`${clipId}:${index}`), hashOf(plain(words))]);
  return uuid(slot.slice(0, 16) + mark.slice(0, 16));
}

/** Leafen may store an accent or a space in another form than it was sent. */
const plain = (words: string) => words.normalize('NFKC').replace(/\s+/g, '');

const sameWords = (a: string, b: string) => plain(a) === plain(b);

/** The same as wordsOf, for a block read back. */
function textOf({ type, content }: Json): string {
  const { text, fileId, altText, caption, cells } = (content ?? {}) as Json;
  if (type === 'table_row') return Array.isArray(cells) ? cells.map((cell) => (Array.isArray(cell) ? joined(cell) : '')).join('') : '';
  if (type !== 'image') return String(text ?? '');
  return `${fileId ?? ''}${altText ?? ''}${Array.isArray(caption) ? joined(caption) : ''}`;
}

function pictureWords({ content }: Json): PictureWords {
  const { altText, caption } = (content ?? {}) as Json;
  return { caption: Array.isArray(caption) ? joined(caption) : '', alt: String(altText ?? '') };
}

const slotOf = (id: string) => id.slice(0, 18);

async function marksWords(id: string, words: string): Promise<boolean> {
  return id.slice(19) === (await blockId('', 0, words)).slice(19);
}

/** The page made for an article. The panel opens it, so its id must follow from the clip's. */
export const ownPageOf = async (clipId: string) => uuid(await hashOf(`${clipId}:page`));

const rowIdOf = async (clipId: string) => uuid(await hashOf(`${clipId}:row`));

/** Like a block's id, but marking the exact words, so that every change of title is a new heading. */
async function headingIdOf(clipId: string, title: string): Promise<string> {
  const [slot, mark] = await Promise.all([hashOf(`${clipId}:title`), hashOf(title)]);
  return uuid(slot.slice(0, 16) + mark.slice(0, 16));
}

/** Its id also vouches for a title we saved without hearing back. */
const isOurs = async (heading: Json, clipId: string, title: string) =>
  sameWords(textOf(heading), title) || heading.id === (await headingIdOf(clipId, textOf(heading)));

const hashOf = (text: string) => sha256(new TextEncoder().encode(text));

/** Version 8 and variant 8 mark a UUID with a custom recipe. */
const uuid = (hex: string) =>
  hex.slice(0, 32).replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, '$1-$2-8$3-8$4-$5');

function list(answer: Json, key: string): Json[] {
  const value = answer[key];
  if (!Array.isArray(value)) {
    throw new Problem('Leafen sent an answer we could not read. Try again.');
  }
  return value as Json[];
}
