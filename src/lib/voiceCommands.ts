/**
 * Parse a spoken transcript into one highlight command.
 * Matching is case-insensitive and ignores extra punctuation.
 * "High" / "Hi" alone means the whole paragraph, because speech engines
 * often hear "High Par" as "High".
 */
export type VoiceCommand =
  | { type: 'high' }
  | { type: 'high-par' }
  | { type: 'high-n'; count: number };

export type ParsedVoiceCommand = VoiceCommand & {
  /** Stable key for the per-command debounce. */
  key: string;
  /** Transcript text that produced the command. */
  transcript: string;
};

/** One command may not trigger twice inside this window. */
export const COMMAND_DEBOUNCE_MS = 1500;

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

const COUNT_PATTERN =
  /\b(?:high|hi|highlight)\s+(\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i;
const PARAGRAPH_PATTERN = /\b(?:high\s?par|hi\s?par|paragraph)\b/i;
const HIGH_PATTERN = /\b(?:high|hi)\b/i;
const HIGHLIGHT_PATTERN = /\bhighlight\b/i;

/** Return the command in a transcript, or null when there is none. */
export function parseVoiceCommand(transcript: string): ParsedVoiceCommand | null {
  const raw = transcript.trim();
  if (!raw) return null;
  const text = raw.toLowerCase().replace(/\s+/g, ' ');

  const countMatch = text.match(COUNT_PATTERN);
  if (countMatch) {
    const word = countMatch[1];
    const count = /^\d+$/.test(word) ? Number(word) : NUMBER_WORDS[word];
    if (Number.isFinite(count) && count > 0) {
      const clamped = Math.min(10, Math.floor(count));
      return { type: 'high-n', count: clamped, key: `high-n:${clamped}`, transcript: raw };
    }
  }

  if (PARAGRAPH_PATTERN.test(text)) {
    return { type: 'high-par', key: 'high-par', transcript: raw };
  }

  if (HIGH_PATTERN.test(text)) {
    return { type: 'high-par', key: 'high-par', transcript: raw };
  }

  if (HIGHLIGHT_PATTERN.test(text)) {
    return { type: 'high', key: 'high', transcript: raw };
  }

  return null;
}
