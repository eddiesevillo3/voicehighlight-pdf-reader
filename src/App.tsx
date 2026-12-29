import { useCallback, useEffect, useState } from 'react';
import type { ChangeEvent } from 'react';
import { PdfPage } from './components/PdfPage';
import { getPageGeometries, loadPdf } from './lib/pdf';
import type { LoadedPdf } from './lib/pdf';
import { buildAnnotatedPdf } from './lib/exportPdf';
import { extractSegments } from './lib/textSegmentation';
import { useSpeechReader } from './hooks/useSpeechReader';
import { useVoiceCommands } from './hooks/useVoiceCommands';
import { useHighlights } from './hooks/useHighlights';
import type { ParsedVoiceCommand } from './lib/voiceCommands';
import type { TextSegment } from './types';

const PAGE_WIDTH = 760;
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

export default function App() {
  const [pdf, setPdf] = useState<LoadedPdf | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [segments, setSegments] = useState<TextSegment[]>([]);
  const [status, setStatus] = useState<string>('No PDF loaded.');
  const [error, setError] = useState<string | null>(null);
  const [rate, setRate] = useState(1);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exportNote, setExportNote] = useState<string | null>(null);
  const reader = useSpeechReader(segments, rate);
  const highlights = useHighlights();

  const activeSegment = reader.activeIndex >= 0 ? segments[reader.activeIndex] : null;

  const handleCommand = useCallback(
    (command: ParsedVoiceCommand) => {
      const index = reader.activeIndex;
      if (index < 0) {
        setVoiceNote(`"${command.transcript}" ignored: no sentence is being read.`);
        return;
      }
      const current = segments[index];
      if (!current) return;

      let targets: TextSegment[];
      if (command.type === 'high') {
        targets = [current];
      } else if (command.type === 'high-par') {
        targets = segments.filter(
          (segment) =>
            segment.pageIndex === current.pageIndex &&
            segment.paragraphIndex === current.paragraphIndex,
        );
      } else {
        targets = segments.slice(Math.max(0, index - command.count + 1), index + 1);
      }

      const added = highlights.add(targets);
      setVoiceNote(
        added === 0
          ? `"${command.transcript}": those ${targets.length} sentence(s) are already highlighted.`
          : `"${command.transcript}": highlighted ${added} sentence(s).`,
      );
    },
    [reader.activeIndex, segments, highlights],
  );

  const voice = useVoiceCommands(handleCommand);

  useEffect(() => {
    return () => {
      pdf?.destroy();
    };
  }, [pdf]);

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setError(null);
    setExportNote(null);
    setStatus('Reading PDF...');
    setSegments([]);
    setFileName(file.name);

    try {
      const loaded = await loadPdf(file);
      setPdf(loaded);
      setStatus(`Extracting text from ${loaded.doc.numPages} page(s)...`);
      const extracted = await extractSegments(loaded.doc);
      setSegments(extracted);
      setStatus(`Ready: ${loaded.doc.numPages} page(s), ${extracted.length} text segment(s).`);
    } catch (err) {
      setPdf(null);
      setSegments([]);
      setError(err instanceof Error ? err.message : 'Could not open this PDF.');
      setStatus('No PDF loaded.');
    }
  }

  function handlePlayPause() {
    if (reader.isPlaying) reader.pause();
    else reader.play();
  }

  async function handleExport() {
    if (!pdf || !fileName) return;
    setExporting(true);
    setExportNote(null);
    setError(null);
    try {
      const pageGeometries = await getPageGeometries(pdf.doc);
      const annotated = await buildAnnotatedPdf({
        bytes: pdf.bytes,
        highlights: highlights.highlights,
        segments,
        pageGeometries,
      });
      const blob = new Blob([new Uint8Array(annotated)], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${fileName.replace(/\.pdf$/i, '')}-highlighted.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportNote(
        highlights.count > 0
          ? `Exported ${highlights.count} highlight(s).`
          : 'Exported a copy with no highlights.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not export the PDF.');
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <h1>VoiceHighlight PDF Reader</h1>
        <label className="upload">
          Upload PDF
          <input type="file" accept="application/pdf,.pdf" onChange={handleFile} />
        </label>
        <button
          type="button"
          onClick={handlePlayPause}
          disabled={segments.length === 0 || !reader.supported}
        >
          {reader.isPlaying ? 'Pause' : reader.isPaused ? 'Resume' : 'Play'}
        </button>
        <button
          type="button"
          onClick={reader.stop}
          disabled={segments.length === 0 || reader.activeIndex < 0}
        >
          Stop
        </button>
        <button
          type="button"
          onClick={handleExport}
          disabled={!pdf || exporting}
          title="Download a copy of this PDF with the saved highlights inside"
        >
          {exporting ? 'Exporting...' : 'Export Annotated PDF'}
        </button>
        <label className="speed">
          Speed
          <select
            value={rate}
            onChange={(event) => setRate(Number(event.target.value))}
            aria-label="Reading speed"
          >
            {SPEEDS.map((value) => (
              <option key={value} value={value}>
                {value}x
              </option>
            ))}
          </select>
        </label>
        <span className="mic">
          <button
            type="button"
            className={voice.mode === 'active' ? 'on' : ''}
            onClick={voice.startActive}
            disabled={!voice.supported}
            aria-pressed={voice.mode === 'active'}
            title="Keep the microphone open for voice commands"
          >
            {voice.mode === 'active' ? 'Mic Active' : 'Mic Off'}
          </button>
          <button
            type="button"
            className={voice.mode === 'ptt' ? 'on' : ''}
            onPointerDown={voice.startPushToTalk}
            onPointerUp={voice.stopPushToTalk}
            onPointerLeave={voice.stopPushToTalk}
            disabled={!voice.supported}
            title="Hold to listen for one voice command"
          >
            Push to Talk
          </button>
          <span
            className={voice.listening ? 'dot listening' : 'dot'}
            title={voice.listening ? 'Listening' : 'Not listening'}
          />
        </span>
        <span className="meta">{fileName ? `${fileName} - ${status}` : status}</span>
        {segments.length > 0 && (
          <span className="meta">
            {segments.length} sentence(s) ready to read
            {reader.activeIndex >= 0
              ? ` - reading ${reader.activeIndex + 1} of ${segments.length}`
              : ''}
            {reader.isPaused && reader.activeIndex >= 0 ? ' - paused' : ''}
          </span>
        )}
        {!reader.supported && segments.length > 0 && (
          <span className="meta error">This browser has no speech synthesis.</span>
        )}
        {reader.error && <span className="meta error">{reader.error}</span>}
        {error && <span className="meta error">{error}</span>}
        {segments.length > 0 && highlights.count > 0 && (
          <span className="meta">{highlights.count} saved highlight(s)</span>
        )}
        {voiceNote && <span className="meta">{voiceNote}</span>}
        {exportNote && <span className="meta">{exportNote}</span>}
        {voice.transcript && voice.mode !== 'off' && (
          <span className="meta">heard "{voice.transcript}"</span>
        )}
        {!voice.supported && segments.length > 0 && (
          <span className="meta error">This browser has no voice recognition.</span>
        )}
        {voice.error && <span className="meta error">{voice.error}</span>}
      </header>

      {pdf ? (
        <main className="pages">
          {Array.from({ length: pdf.doc.numPages }, (_, pageIndex) => (
            <PdfPage
              key={pageIndex}
              doc={pdf.doc}
              pageIndex={pageIndex}
              width={PAGE_WIDTH}
              activeRects={
                activeSegment && activeSegment.pageIndex === pageIndex
                  ? activeSegment.rects
                  : []
              }
              highlightRects={highlights.rectsForPage(pageIndex)}
            />
          ))}
        </main>
      ) : (
        <section className="empty">
          <p>Upload a PDF to read it in the browser. The file stays on this computer.</p>
          <p>
            Press Play to hear the sentences in order. The sentence being read gets a light blue
            mark on the page.
          </p>
        </section>
      )}
    </div>
  );
}
