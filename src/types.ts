export interface TextSegment {
  id: string;
  pageIndex: number;
  paragraphIndex: number;
  sentenceIndex: number;
  text: string;
  /** Normalized to the page box (0-1), top-left origin. */
  rects: { x: number; y: number; w: number; h: number }[];
}

export interface Highlight {
  id: string;
  segmentIds: string[];
  color: string;
  createdAt: number;
}
