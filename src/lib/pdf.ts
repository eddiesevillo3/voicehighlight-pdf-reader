import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

export type { PDFDocumentProxy };

export interface LoadedPdf {
  doc: PDFDocumentProxy;
  /** The original file bytes, kept so the export can copy the real PDF. */
  bytes: Uint8Array;
  /** Stop the worker and free the document. */
  destroy: () => Promise<void>;
}

/** Geometry of one page viewport at scale 1, used to map back to PDF space. */
export interface PageGeometry {
  width: number;
  height: number;
  /** pdf.js viewport transform: PDF user space -> top-left viewport pixels. */
  transform: number[];
}

/** Open a PDF file fully in the browser. The file is not sent to a server. */
export async function loadPdf(file: File): Promise<LoadedPdf> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  // pdf.js may take ownership of the buffer, so it gets its own copy.
  const task = pdfjs.getDocument({ data: bytes.slice() });
  const doc = await task.promise;
  return { doc, bytes, destroy: () => task.destroy() };
}

/** Read the scale-1 viewport of every page, for coordinate conversion. */
export async function getPageGeometries(doc: PDFDocumentProxy): Promise<PageGeometry[]> {
  const geometries: PageGeometry[] = [];
  for (let index = 0; index < doc.numPages; index += 1) {
    const page = await doc.getPage(index + 1);
    const viewport = page.getViewport({ scale: 1 });
    geometries.push({
      width: viewport.width,
      height: viewport.height,
      transform: [...viewport.transform],
    });
  }
  return geometries;
}
