# AGENTS.md

## Source of Truth
- Follow `SPEC.md` for data models, pipeline stages, voice commands, and UI requirements.
- Treat completed steps as locked unless a compiler/runtime error requires a targeted fix.

## Scope Control
- Implement **only** the step explicitly named in the user prompt.
- Do not scaffold future-phase features (such as `pdf-lib` export during Steps 1–4).
- Keep changes minimal and avoid renaming existing types or hooks without stating why.

## Technical Invariants
- **Coordinates:** Store `TextSegment.rects` normalized or scaled consistently to an unzoomed viewport so overlays survive zoom and resize.
- **TTS & STT:** Clean up `SpeechSynthesisUtterance` listeners on stop/seek; keep `SpeechRecognition` command matching case-insensitive with `high`/`hi` aliases and a `1.5s` per-command debounce.
- **Echo safety:** Preserve a visible Mic Active / Push-to-Talk control so speaker playback does not self-trigger highlights.

## Verification
- Run TypeScript check and Vite build (`tsc --noEmit` / `npm run build`) after edits when dependencies allow.
- Report exact files changed, assumptions made, and any remaining manual browser checks.