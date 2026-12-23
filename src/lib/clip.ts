/** The neutral form every capture is turned into before it goes near Leafen. */
export interface Span {
  text: string;
  bold?: true;
  italic?: true;
  code?: true;
  strikethrough?: true;
  link?: string;
}

export const BLOCK_TYPES = [
  'paragraph',
  'heading_1',
  'heading_2',
  'heading_3',
  'quote',
  'bulleted_list_item',
  'numbered_list_item',
  'code',
] as const;

export interface TextBlock {
  type: (typeof BLOCK_TYPES)[number];
  spans: Span[];
  /** What the page calls the language of its code. */
  language?: string;
}

/** Every row has the same number of cells. */
export interface TableBlock {
  type: 'table';
  /** The first row names the columns. */
  header: boolean;
  rows: Span[][][];
}

export interface ImageBlock {
  type: 'image';
  /** Names the bytes in the picture store, where they wait until Leafen has them. */
  picture: string;
  /** What the page said it shows. May be empty. */
  alt: string;
  caption?: string;
}

export type ClipBlock = TextBlock | TableBlock | ImageBlock;

/** A picture in an article, before its bytes were read. */
export interface FoundPicture {
  type: 'picture';
  src: string;
  alt: string;
  caption: string;
}

export type PageBlock = TextBlock | TableBlock | FoundPicture;

/** What the page script hands over for a whole page. */
export interface CapturedPage {
  title: string;
  blocks: PageBlock[];
}

/** Null when the person dropped text from a page we may not look at. */
export type Source = { title: string; url: string } | null;

export interface Clip {
  blocks: ClipBlock[];
  source: Source;
  /** The picture is a crop of the screen, not the original. */
  cropped?: true;
  /** Set for a whole page: its title, and whether it gets a page of its own. */
  page?: { title: string; own: boolean };
}
