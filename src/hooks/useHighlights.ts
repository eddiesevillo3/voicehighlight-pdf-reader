import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Highlight, TextSegment } from '../types';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One saved sentence inside a highlight, with its normalized page rects. */
export interface HighlightMark {
  segmentId: string;
  pageIndex: number;
  /** Normalized to the page box (0-1), so marks survive resize and zoom. */
  rects: Rect[];
}

/** A Highlight plus the stored geometry, so marks render without the PDF. */
export interface StoredHighlight extends Highlight {
  marks: HighlightMark[];
}

export const HIGHLIGHT_COLOR = '#FFEB3B';
export const HIGHLIGHTS_STORAGE_KEY = 'voicehighlight.highlights.v1';

function isRect(value: unknown): value is Rect {
  const rect = value as Partial<Rect> | null;
  if (!rect) return false;
  const numbers = [rect.x, rect.y, rect.w, rect.h];
  if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) return false;
  return (
    rect.x! >= 0 &&
    rect.x! <= 1 &&
    rect.y! >= 0 &&
    rect.y! <= 1 &&
    rect.w! > 0 &&
    rect.h! > 0
  );
}

function isMark(value: unknown): value is HighlightMark {
  const mark = value as Partial<HighlightMark> | null;
  if (!mark) return false;
  if (typeof mark.segmentId !== 'string') return false;
  if (typeof mark.pageIndex !== 'number') return false;
  return Array.isArray(mark.rects) && mark.rects.length > 0 && mark.rects.every(isRect);
}

function isHighlight(value: unknown): value is StoredHighlight {
  const item = value as Partial<StoredHighlight> | null;
  if (!item) return false;
  return (
    typeof item.id === 'string' &&
    typeof item.color === 'string' &&
    typeof item.createdAt === 'number' &&
    Array.isArray(item.segmentIds) &&
    item.segmentIds.every((id) => typeof id === 'string') &&
    Array.isArray(item.marks) &&
    item.marks.every(isMark)
  );
}

function loadHighlights(): StoredHighlight[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(HIGHLIGHTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isHighlight);
  } catch (err) {
    console.warn('[highlights] could not read saved highlights', err);
    return [];
  }
}

function makeId(): string {
  const random = Math.random().toString(36).slice(2, 8);
  return `h-${Date.now().toString(36)}-${random}`;
}

export interface HighlightStore {
  highlights: StoredHighlight[];
  count: number;
  /** Normalized rects to paint on one page, from every saved highlight. */
  rectsForPage: (pageIndex: number) => Rect[];
  /** Save these segments as one new highlight. Returns the number of new marks. */
  add: (segments: TextSegment[]) => number;
}

/** Highlight state that persists to localStorage as normalized geometry. */
export function useHighlights(): HighlightStore {
  const [highlights, setHighlights] = useState<StoredHighlight[]>(loadHighlights);
  const highlightsRef = useRef(highlights);
  highlightsRef.current = highlights;

  useEffect(() => {
    try {
      window.localStorage.setItem(HIGHLIGHTS_STORAGE_KEY, JSON.stringify(highlights));
    } catch (err) {
      console.warn('[highlights] could not save highlights', err);
    }
  }, [highlights]);

  const add = useCallback((segments: TextSegment[]) => {
    const known = new Set<string>();
    for (const highlight of highlightsRef.current) {
      for (const id of highlight.segmentIds) known.add(id);
    }
    const fresh = segments.filter((segment) => !known.has(segment.id));
    if (fresh.length === 0) return 0;

    const next: StoredHighlight = {
      id: makeId(),
      segmentIds: fresh.map((segment) => segment.id),
      color: HIGHLIGHT_COLOR,
      createdAt: Date.now(),
      marks: fresh.map((segment) => ({
        segmentId: segment.id,
        pageIndex: segment.pageIndex,
        rects: segment.rects.map((rect) => ({ ...rect })),
      })),
    };
    setHighlights((previous) => {
      const updated = [...previous, next];
      highlightsRef.current = updated;
      return updated;
    });
    return fresh.length;
  }, []);

  const rectsByPage = useMemo(() => {
    const map = new Map<number, Rect[]>();
    for (const highlight of highlights) {
      for (const mark of highlight.marks) {
        const list = map.get(mark.pageIndex) ?? [];
        for (const rect of mark.rects) list.push(rect);
        map.set(mark.pageIndex, list);
      }
    }
    return map;
  }, [highlights]);

  const rectsForPage = useCallback(
    (pageIndex: number) => rectsByPage.get(pageIndex) ?? [],
    [rectsByPage],
  );

  return { highlights, count: highlights.length, rectsForPage, add };
}
