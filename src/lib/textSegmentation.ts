import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { TextSegment } from '../types';

/** A text run from the PDF text layer, in page points (top-left origin). */
interface Fragment {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
  pageWidth: number;
  pageHeight: number;
}

interface Line {
  text: string;
  /** Char range of this line inside the paragraph text. */
  start: number;
  end: number;
  rects: { x: number; y: number; w: number; h: number }[];
  top: number;
  bottom: number;
  left: number;
  right: number;
}

const ABBREVIATION_END =
  /(?:\b(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|e\.g|i\.e|fig|figs|no|vol|pp|inc|ltd|co|al|approx|dept|est)\.|(?:\b[A-Z]\.){2,})$/i;

const OPEN_TAIL = /[(\[{]$/;

interface PdfTextItem {
  str: string;
  width: number;
  height: number;
  transform: number[];
}

function isTextItem(item: unknown): item is PdfTextItem {
  const candidate = item as Partial<PdfTextItem>;
  return typeof candidate.str === 'string' && Array.isArray(candidate.transform);
}

/**
 * Read one page and return its text fragments in top-left point coordinates.
 * The PDF origin is bottom-left, so Y is flipped with the unzoomed page height.
 */
async function readPageFragments(
  doc: PDFDocumentProxy,
  pageIndex: number,
): Promise<Fragment[]> {
  const page = await doc.getPage(pageIndex + 1);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const fragments: Fragment[] = [];

  for (const item of content.items) {
    if (!isTextItem(item)) continue;
    const text = item.str.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const [, , , , x, baseline] = item.transform;
    const size = Math.abs(item.height) || 10;
    fragments.push({
      str: text,
      x,
      y: viewport.height - baseline - size,
      w: Math.abs(item.width),
      h: size,
      pageWidth: viewport.width,
      pageHeight: viewport.height,
    });
  }

  return fragments;
}

/** Group fragments into visual lines, then lines into paragraphs. */
function groupFragments(fragments: Fragment[]): Fragment[][][] {
  const sorted = [...fragments].sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: Fragment[][] = [];

  for (const fragment of sorted) {
    const line = lines[lines.length - 1];
    if (line) {
      const reference = line[0];
      const tolerance = Math.max(2, Math.min(6, Math.min(reference.h, fragment.h) * 0.5));
      if (Math.abs(fragment.y - reference.y) <= tolerance) {
        line.push(fragment);
        continue;
      }
    }
    lines.push([fragment]);
  }

  for (const line of lines) line.sort((a, b) => a.x - b.x);

  const paragraphs: Fragment[][][] = [];
  let previous: Fragment[] | null = null;
  for (const line of lines) {
    if (previous) {
      const prevBottom = Math.max(...previous.map((f) => f.y + f.h));
      const prevTop = Math.min(...previous.map((f) => f.y));
      const prevHeight = Math.max(1, prevBottom - prevTop);
      const prevLeft = Math.min(...previous.map((f) => f.x));
      const top = Math.min(...line.map((f) => f.y));
      const left = Math.min(...line.map((f) => f.x));
      const gap = top - prevBottom;
      const indentChanged = Math.abs(left - prevLeft) > prevHeight * 1.2;
      if (gap > prevHeight * 0.9 || indentChanged) {
        paragraphs.push([line]);
      } else {
        paragraphs[paragraphs.length - 1].push(line);
      }
    } else {
      paragraphs.push([line]);
    }
    previous = line;
  }

  return paragraphs;
}

/** Build one joined line record with its paragraph-relative char range. */
function buildLine(group: Fragment[], offset: number): Line {
  let text = '';
  const rects: { x: number; y: number; w: number; h: number }[] = [];

  for (const fragment of group) {
    if (text) text += ' ';
    text += fragment.str;
    rects.push({
      x: fragment.x / fragment.pageWidth,
      y: fragment.y / fragment.pageHeight,
      w: fragment.w / fragment.pageWidth,
      h: fragment.h / fragment.pageHeight,
    });
  }

  return {
    text,
    start: offset,
    end: offset + text.length,
    rects,
    top: Math.min(...group.map((f) => f.y)) / group[0].pageHeight,
    bottom: Math.max(...group.map((f) => f.y + f.h)) / group[0].pageHeight,
    left: Math.min(...group.map((f) => f.x)) / group[0].pageWidth,
    right: Math.max(...group.map((f) => f.x + f.w)) / group[0].pageWidth,
  };
}

/**
 * Split paragraph text into sentences and keep exact char ranges.
 * A split after a known abbreviation is merged back into the same sentence.
 */
function splitSentences(text: string): { text: string; start: number; end: number }[] {
  const cuts: { start: number; end: number }[] = [];
  const terminator = /[.!?]+[)"'\]”’]?(?=\s)/g;
  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = terminator.exec(text)) !== null) {
    const end = match.index + match[0].length;
    cuts.push({ start: last, end });
    last = end;
  }
  cuts.push({ start: last, end: text.length });

  const merged: { start: number; end: number }[] = [];
  for (const cut of cuts) {
    const previous = merged[merged.length - 1];
    if (previous) {
      const previousText = text.slice(previous.start, previous.end).trim();
      if (ABBREVIATION_END.test(previousText) || OPEN_TAIL.test(previousText)) {
        previous.end = cut.end;
        continue;
      }
    }
    merged.push({ ...cut });
  }

  return merged
    .map((cut) => {
      let start = cut.start;
      let end = cut.end;
      while (start < end && /\s/.test(text[start])) start += 1;
      while (end > start && /\s/.test(text[end - 1])) end -= 1;
      return { text: text.slice(start, end), start, end };
    })
    .filter((sentence) => /[A-Za-z0-9]/.test(sentence.text));
}

/** Clip a line box to the part of the line that belongs to a sentence. */
function clipLine(
  line: Line,
  from: number,
  to: number,
): { x: number; y: number; w: number; h: number } | null {
  const lineLength = line.end - line.start;
  if (lineLength <= 0) return null;
  const leftRatio = (from - line.start) / lineLength;
  const rightRatio = (to - line.start) / lineLength;
  const x = line.left + (line.right - line.left) * leftRatio;
  const w = (line.right - line.left) * Math.max(0, rightRatio - leftRatio);
  const h = Math.max(line.bottom - line.top, 0.005);
  if (w <= 0) return null;
  return { x, y: line.top, w, h };
}

/**
 * Extract a flat, reading-order list of sentences with normalized rectangles.
 * Coordinates are 0-1 against the unzoomed page box, so they survive zoom.
 */
export async function extractSegments(doc: PDFDocumentProxy): Promise<TextSegment[]> {
  const segments: TextSegment[] = [];
  let sentenceIndex = 0;

  for (let pageIndex = 0; pageIndex < doc.numPages; pageIndex += 1) {
    const fragments = await readPageFragments(doc, pageIndex);
    if (fragments.length === 0) continue;
    const paragraphs = groupFragments(fragments);

    paragraphs.forEach((paragraph, paragraphIndex) => {
      const lines: Line[] = [];
      let offset = 0;
      for (const group of paragraph) {
        const line = buildLine(group, offset);
        lines.push(line);
        offset = line.end + 1; // +1 for the joining space
      }

      const paragraphText = lines
        .map((line) => line.text)
        .join(' ')
        .replace(/\s+/g, ' ');

      // Rebuild line ranges against the collapsed paragraph text.
      let cursor = 0;
      for (const line of lines) {
        line.start = cursor;
        line.end = cursor + line.text.length;
        cursor = line.end + 1;
      }

      const sentences = splitSentences(paragraphText);

      sentences.forEach((sentence, sentenceInParagraph) => {
        const rects = [];
        for (const line of lines) {
          const from = Math.max(sentence.start, line.start);
          const to = Math.min(sentence.end, line.end);
          if (to <= from) continue;
          const rect = clipLine(line, from, to);
          if (rect) rects.push(rect);
        }
        if (rects.length === 0) return;
        segments.push({
          id: `p${pageIndex + 1}-par${paragraphIndex}-s${sentenceInParagraph + 1}`,
          pageIndex,
          paragraphIndex,
          sentenceIndex,
          text: sentence.text,
          rects,
        });
        sentenceIndex += 1;
      });
    });
  }

  return segments;
}
