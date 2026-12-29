# SPEC: VoiceHighlight PDF Reader (Web/PWA)

## 1. Core Goal
A client-side PDF-to-speech reader where users can highlight the active PDF text via voice commands while listening. Zero backend required for MVP.

## 2. Recommended Tech Stack (Minimal Dependencies)
- **Framework:** React + TypeScript + Vite (or vanilla HTML/JS if targeting a single-file prototype)
- **PDF Rendering & Text Extraction:** `pdfjs-dist` (render canvas + extract text layer with exact bounding boxes/coordinates)
- **Text-to-Speech (TTS):** Web Speech API (`window.speechSynthesis`) — free, offline-capable, provides word/boundary callbacks
- **Voice Command Recognition (STT):** Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) in continuous listening mode
- **Export / Persistence:** `localStorage` for highlights JSON; `pdf-lib` (Phase 2) to bake annotations into a downloadable PDF

## 3. Core Data Model (`types.ts`)
Keep coordinates normalized (0–1 or scaled to unzoomed viewport) so highlights stay aligned when resizing.

```ts
export interface TextSegment {
  id: string;              // e.g., "p1-par2-s3"
  pageIndex: number;       // 0-based
  paragraphIndex: number;  // 0-based within page
  sentenceIndex: number;   // 0-based global reading order
  text: string;
  rects: { x: number; y: number; w: number; h: number }[];
}

export interface Highlight {
  id: string;
  segmentIds: string[];
  color: string;           // default "#FFEB3B"
  createdAt: number;
}
```

## 4. Processing Pipeline
1. **Parse PDF:** Extract text items per page via `pdfjs-dist`. Group items into paragraphs (by vertical Y-gap) and split into sentences (regex `(?<=[.!?])\s+` handling basic abbreviations). Store as a flat `TextSegment[]` array.
2. **TTS Playback:** Read `TextSegment` items sequentially using `SpeechSynthesisUtterance`. Track `activeIndex` (current sentence). Visually dim/underline the active sentence overlay on the PDF canvas.
3. **Echo Prevention (Critical):** When TTS speaks, the mic may pick it up.
   - *MVP Strategy:* Run `SpeechRecognition` with short command matching only (fuzzy regex). On headphone use, keep continuous mic active. Provide a visible "Mic Active / Push-to-Talk" toggle for speaker use.

## 5. Voice Command Grammar
Match case-insensitively on interim/final transcripts with a 1.5s debounce per command to prevent duplicate triggers.

| Spoken Command | Regex / Trigger | Action |
| :--- | :--- | :--- |
| **"High"** | `/\b(high\|hi\|highlight)\b/i` | Highlight `segments[activeIndex]` (current sentence) |
| **"High Par"** | `/\b(high\s?par\|hi\s?par\|paragraph)\b/i` | Highlight all segments sharing `paragraphIndex` & `pageIndex` with `segments[activeIndex]` |
| **"High [N]"** | `/\b(?:high\|hi)\s+(\d+\|one\|two\|three\|four\|five\|six\|seven\|eight\|nine\|ten)\b/i` | Highlight last `N` sentences: `segments[Math.max(0, activeIndex - N + 1) .. activeIndex]` |
| **"Pause" / "Stop"** | `/\b(pause\|stop)\b/i` | Pause TTS playback |
| **"Resume" / "Play"** | `/\b(resume\|play)\b/i` | Resume TTS playback |

*Note on STT quirk:* Speech engines often transcribe "High" as **"Hi"**. Always alias both in the matcher.

## 6. UI Layout (Keep Minimal)
- **Top Bar:** Upload PDF button, Play/Pause, Reading Speed (`0.75x`–`2x`), Mic Toggle (status dot), Export Highlights (JSON/Markdown).
- **Main Area:** Scrollable PDF canvas with two SVG/DIV overlay layers:
  1. Active reading cursor (light blue underline/tint)
  2. Saved highlights (semi-transparent yellow)
- **Side Drawer (Collapsible):** List of highlighted snippets with page numbers, click-to-jump, and delete button.

## 7. Build Order for Agent (Execute Step-by-Step)
- **Step 1:** Scaffold project + PDF upload & `pdfjs-dist` canvas rendering with text segmentation into `TextSegment[]`.
- **Step 2:** Wire up `speechSynthesis` reader tracking `activeIndex` + visual active-sentence highlight overlay.
- **Step 3:** Add `SpeechRecognition` hook + command parser (`High`, `High Par`, `High N`) + highlight state/persistence in `localStorage`.
- **Step 4:** Add collapsible highlights sidebar + Markdown/JSON export.
- **Step 5 (Optional):** Add `pdf-lib` export to save highlights directly inside the PDF file.