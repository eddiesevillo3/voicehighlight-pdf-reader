import {
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFString,
} from 'pdf-lib';
import type { PDFRef } from 'pdf-lib';
import type { PageGeometry } from './pdf';
import type { StoredHighlight } from '../hooks/useHighlights';
import type { Rect } from '../hooks/useHighlights';
import type { TextSegment } from '../types';

export interface ExportInput {
  /** Original uploaded PDF bytes. */
  bytes: Uint8Array;
  highlights: StoredHighlight[];
  segments: TextSegment[];
  pageGeometries: PageGeometry[];
}

interface Quad {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface Matrix {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

/** Invert a PDF matrix [a b c d e f] (x' = a*x + c*y + e, y' = b*x + d*y + f). */
function invert(matrix: number[]): Matrix {
  const [a, b, c, d, e, f] = matrix;
  const det = a * d - b * c;
  if (!det) return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  return {
    a: d / det,
    b: -b / det,
    c: -c / det,
    d: a / det,
    e: (c * f - d * e) / det,
    f: (b * e - a * f) / det,
  };
}

function apply(matrix: Matrix, x: number, y: number): { x: number; y: number } {
  return {
    x: matrix.a * x + matrix.c * y + matrix.e,
    y: matrix.b * x + matrix.d * y + matrix.f,
  };
}

/**
 * Turn a normalized, top-left box into a PDF user-space box (bottom-left).
 * The page transform already carries rotation, crop box offset and unit scale.
 */
function toUserSpace(rect: Rect, page: PageGeometry, inverse: Matrix): Quad {
  const left = rect.x * page.width;
  const top = rect.y * page.height;
  const right = (rect.x + rect.w) * page.width;
  const bottom = (rect.y + rect.h) * page.height;

  const corners = [
    apply(inverse, left, top),
    apply(inverse, right, top),
    apply(inverse, left, bottom),
    apply(inverse, right, bottom),
  ];
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Parse "#FFEB3B" (or "#FFF") into 0-1 RGB parts. */
function parseColor(value: string): { r: number; g: number; b: number } {
  const hex = value.replace('#', '').trim();
  const full =
    hex.length === 3
      ? hex
          .split('')
          .map((part) => part + part)
          .join('')
      : hex.padEnd(6, '0').slice(0, 6);
  const number = Number.parseInt(full, 16);
  if (!Number.isFinite(number)) return { r: 1, g: 0.9216, b: 0.2314 };
  return {
    r: ((number >> 16) & 0xff) / 255,
    g: ((number >> 8) & 0xff) / 255,
    b: (number & 0xff) / 255,
  };
}

function pdfDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `D:${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}+00'00'`
  );
}

/** Add the yellow appearance stream that viewers draw for the highlight. */
function addAppearance(
  doc: PDFDocument,
  annot: PDFDict,
  quads: Quad[],
  color: { r: number; g: number; b: number },
): void {
  const context = doc.context;
  const minX = Math.min(...quads.map((quad) => quad.x));
  const minY = Math.min(...quads.map((quad) => quad.y));
  const maxX = Math.max(...quads.map((quad) => quad.x + quad.w));
  const maxY = Math.max(...quads.map((quad) => quad.y + quad.h));
  const width = Math.max(maxX - minX, 0.01);
  const height = Math.max(maxY - minY, 0.01);

  const boxes = quads
    .map((quad) => {
      const x = quad.x - minX;
      const y = quad.y - minY;
      return `${x.toFixed(2)} ${y.toFixed(2)} ${quad.w.toFixed(2)} ${quad.h.toFixed(2)} re\n`;
    })
    .join('');
  const content = `q\n/GS0 gs\n${color.r.toFixed(4)} ${color.g.toFixed(4)} ${color.b.toFixed(4)} rg\n${boxes}f\nQ\n`;

  const stream = context.stream(content, {
    Type: 'XObject',
    Subtype: 'Form',
    FormType: 1,
    BBox: [0, 0, width, height],
    Resources: {
      ExtGState: {
        GS0: { Type: 'ExtGState', BM: 'Multiply', ca: 1, CA: 1 },
      },
    },
  });

  annot.set(PDFName.of('AP'), context.obj({ N: context.register(stream) }));
}

/**
 * Write real /Highlight annotations into a copy of the loaded PDF.
 * The returned bytes are a new file; the original is not changed.
 */
export async function buildAnnotatedPdf({
  bytes,
  highlights,
  segments,
  pageGeometries,
}: ExportInput): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const context = doc.context;
  const pages = doc.getPages();
  const textById = new Map(segments.map((segment) => [segment.id, segment.text]));
  const now = pdfDate(new Date());

  for (const highlight of highlights) {
    // One annotation per page keeps the Comments list readable.
    const rectsByPage = new Map<number, Rect[]>();
    for (const mark of highlight.marks) {
      const list = rectsByPage.get(mark.pageIndex) ?? [];
      for (const rect of mark.rects) list.push(rect);
      rectsByPage.set(mark.pageIndex, list);
    }

    for (const [pageIndex, rects] of rectsByPage) {
      const page = pages[pageIndex];
      const geometry = pageGeometries[pageIndex];
      if (!page || !geometry) continue;

      const inverse = invert(geometry.transform);
      const quads = rects
        .map((rect) => toUserSpace(rect, geometry, inverse))
        .filter((quad) => quad.w > 0 && quad.h > 0);
      if (quads.length === 0) continue;

      const x1 = Math.min(...quads.map((quad) => quad.x));
      const y1 = Math.min(...quads.map((quad) => quad.y));
      const x2 = Math.max(...quads.map((quad) => quad.x + quad.w));
      const y2 = Math.max(...quads.map((quad) => quad.y + quad.h));

      const quadPoints: number[] = [];
      for (const quad of quads) {
        // Upper-left, upper-right, lower-left, lower-right.
        quadPoints.push(
          quad.x,
          quad.y + quad.h,
          quad.x + quad.w,
          quad.y + quad.h,
          quad.x,
          quad.y,
          quad.x + quad.w,
          quad.y,
        );
      }

      const text =
        highlight.marks
          .filter((mark) => mark.pageIndex === pageIndex)
          .map((mark) => textById.get(mark.segmentId) ?? '')
          .filter(Boolean)
          .join(' ')
          .slice(0, 900) || 'VoiceHighlight highlight';
      const color = parseColor(highlight.color);

      const annot = context.obj({
        Type: PDFName.of('Annot'),
        Subtype: PDFName.of('Highlight'),
        Rect: [x1, y1, x2, y2],
        QuadPoints: quadPoints,
        C: [color.r, color.g, color.b],
        CA: 1,
        // Print flag, so the marks appear in printed copies.
        F: 4,
        NM: PDFHexString.fromText(`vh-${highlight.id}-p${pageIndex + 1}`),
        M: PDFString.of(now),
        T: PDFHexString.fromText('VoiceHighlight'),
        Subj: PDFHexString.fromText('Highlight'),
        Contents: PDFHexString.fromText(text),
        P: page.ref,
      });

      addAppearance(doc, annot, quads, color);

      const annotRef: PDFRef = context.register(annot);
      const annots = page.node.Annots();
      if (annots) annots.push(annotRef);
      else page.node.set(PDFName.of('Annots'), context.obj([annotRef]));
    }
  }

  return doc.save();
}
