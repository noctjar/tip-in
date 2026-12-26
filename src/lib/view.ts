import type { Reach } from './server-address';
import type { Source } from './clip';

/**
 * What the side panel and setup page may know. The worker writes these to
 * storage.local under the same names and the pages watch them. No keys here.
 */
export interface Account {
  origin: string;
  reach: Reach;
  personId: string;
  personName: string;
  workspaces: { id: string; name: string }[];
}

export interface Place {
  workspaceId: string;
  workspaceName: string;
  pageId: string;
  title: string;
  /** Set when each clip becomes a row of its own. Otherwise clips go on the page. */
  kind?: 'database';
  /** Titles of the pages it sits inside, outermost first. */
  path?: string[];
}

/** Where a new page would go. The panel always says who will see it. */
export interface Home {
  workspaceId: string;
  workspaceName: string;
  /** Private pages are seen by nobody but their maker. */
  kind: 'teamspace' | 'page' | 'private';
  /** The teamspace or parent page. Empty when private. */
  id: string;
  name: string;
}

export type FieldValue = string | number | boolean | string[] | null;

/** One column of a database, as far as the panel can edit it. */
export interface Field {
  id: string;
  name: string;
  type: 'text' | 'number' | 'select' | 'multi_select' | 'status' | 'date' | 'checkbox' | 'url';
  /** For the three kinds of choice. Values are option ids. */
  options?: { id: string; name: string }[];
  /** Dates are YYYY-MM-DD. */
  value: FieldValue;
}

/** What can be changed about a saved clip. */
/** What Leafen shows under a picture, and what it says to those who cannot see it. */
export interface PictureWords {
  caption: string;
  alt: string;
}

export interface Details {
  title: string;
  /** Only for a saved picture that is still in its place. */
  picture?: PictureWords;
  /** Empty on a page, where the title is a heading above the clip. */
  fields: Field[];
}

/** Where something saved is now. Gone can also mean that the person lost access to it. */
export type Missing = 'trash' | 'gone';

export interface Tile {
  /** The clip id. Every request for this save is derived from it. */
  id: string;
  place: Place;
  /** Plain text for the tile, at most 280 characters. May be empty for a picture. */
  text: string;
  /** A picture, whose preview is in the picture store under the tile's id. */
  picture?: 'original' | 'screen';
  source: Source;
  savedAt: number;
  /** The title given to it, once somebody has. */
  title?: string;
  /** The fields filled in from the panel, in words. */
  facts?: { name: string; value: string }[];
  /** The picture's file and words as last saved from here, so Undo can tell if they changed. */
  pictureMark?: string;
  /** A whole page. Open is the id of the page made for it, when it got one. */
  page?: { open?: string };
  /** How far a long save is, in words. Present only while saving. */
  progress?: string;
  /** Pictures the site would not share, so the article links to them. */
  linked?: number;
  /** How many blocks were sent, so Undo can name each one. */
  blocks?: number;
  /** Absent while it is where it was saved, as far as the last check could tell. */
  missing?: Missing;
  status: 'saving' | 'saved' | 'failed';
  /** A sentence for the person, present only when failed. */
  problem?: string;
  /** Failed only because Leafen did not answer, so Tip-In tries again by itself. */
  waiting?: true;
}

export interface View {
  account: Account | null;
  place: Place | null;
  /** Newest first. */
  tiles: Tile[];
  /** The latest thing to tell the person that belongs to no tile. */
  notice: { text: string; at: number } | null;
  /** Databases, by page id, whose details open by themselves after a save. */
  asking: string[];
  /** Whether a whole page gets a page of its own, or goes at the end of the chosen one. */
  pagesGo: 'own' | 'end';
  /** Set when the last check did not find the chosen page. */
  placeMissing: { pageId: string; how: Missing } | null;
}

/** Sent by extension pages only. The worker refuses every other sender. */
export type Request =
  /** The one time a key is in a message: typed in the setup page, on its way to the worker. */
  | { type: 'connect'; origin: string; key?: string }
  | { type: 'disconnect' }
  /** Empty query lists recent places. Null workspace means all of them. */
  | { type: 'places'; query: string; workspaceId: string | null }
  /** Best guess first. */
  | { type: 'homes' }
  /** Makes the page and saves there from now on. The same id again makes no second page. */
  | { type: 'new-page'; id: string; title: string; home: Home }
  | { type: 'set-place'; place: Place }
  | { type: 'save-selection'; windowId: number }
  | { type: 'save-page'; windowId: number }
  | { type: 'save-drop'; windowId: number; clip: unknown }
  /** Picture names bytes the panel already stored. Url is for a drag that brought none. */
  | { type: 'save-picture'; windowId: number; alt: string; picture?: string; url?: string }
  | { type: 'retry'; id: string }
  /** Takes a finished save back out of Leafen and off the shelf. */
  | { type: 'undo'; id: string }
  /** Looks whether saved clips are still in Leafen: one, or all on the chosen page and that page too. */
  | { type: 'check'; id?: string }
  /** Takes a failed or missing clip off the shelf. Leafen is not told. */
  | { type: 'discard'; id: string }
  | { type: 'details'; id: string }
  /** Values holds only the fields that changed. Was is the title the form opened with. */
  | { type: 'save-details'; id: string; was: string; title: string; values: Record<string, FieldValue>; picture?: { was: PictureWords; now: PictureWords } }
  | { type: 'set-asking'; pageId: string; asking: boolean }
  | { type: 'set-pages-go'; to: View['pagesGo'] };

export interface Replies {
  connect: { oldEndedOnServer: boolean };
  /** False when the server could not be told, so its key may still work there. */
  disconnect: { endedOnServer: boolean };
  places: Place[];
  homes: Home[];
  'new-page': null;
  'set-place': null;
  'save-selection': null;
  'save-page': null;
  'save-drop': null;
  'save-picture': null;
  retry: null;
  undo: null;
  check: null;
  discard: null;
  details: Details;
  'save-details': null;
  'set-asking': null;
  'set-pages-go': null;
}

export type Reply<T> = { ok: true; value: T } | { ok: false; problem: string; signedOut: boolean };
