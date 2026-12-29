import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface PdfPageProps {
  doc: PDFDocumentProxy;
  pageIndex: number;
  width: number;
  /** Normalized rects to mark as the sentence being read. */
  activeRects?: Rect[];
  /** Normalized rects of saved highlights on this page. */
  highlightRects?: Rect[];
}

/** Render one PDF page to a canvas at the given CSS width. */
export function PdfPage({
  doc,
  pageIndex,
  width,
  activeRects = [],
  highlightRects = [],
}: PdfPageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel: () => void } | null = null;

    async function render() {
      try {
        const page = await doc.getPage(pageIndex + 1);
        if (cancelled) return;

        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: width / base.width });
        const canvas = canvasRef.current;
        if (!canvas) return;

        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * ratio);
        canvas.height = Math.floor(viewport.height * ratio);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const context = canvas.getContext('2d');
        if (!context) return;
        context.setTransform(ratio, 0, 0, ratio, 0, 0);

        const params = {
          canvasContext: context,
          viewport,
          canvas,
        } as unknown as Parameters<typeof page.render>[0];

        const task = page.render(params);
        renderTask = task;
        await task.promise;
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : 'Could not render this page.');
      }
    }

    render();

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, pageIndex, width]);

  return (
    <div className="page">
      {error ? (
        <p className="empty error">Page {pageIndex + 1}: {error}</p>
      ) : (
        <canvas ref={canvasRef} aria-label={`Page ${pageIndex + 1}`} />
      )}
      {!error && highlightRects.length > 0 && (
        <div className="overlay" aria-hidden="true">
          {highlightRects.map((rect, index) => (
            <span
              key={index}
              className="saved-highlight"
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.w * 100}%`,
                height: `${rect.h * 100}%`,
              }}
            />
          ))}
        </div>
      )}
      {!error && activeRects.length > 0 && (
        <div className="overlay" aria-hidden="true">
          {activeRects.map((rect, index) => (
            <span
              key={index}
              className="active-sentence"
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.w * 100}%`,
                height: `${rect.h * 100}%`,
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}
