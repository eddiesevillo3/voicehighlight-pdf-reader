import { useCallback, useEffect, useRef, useState } from 'react';
import type { TextSegment } from '../types';

export interface SpeechReader {
  /** Index of the sentence being read, or -1 when idle. */
  activeIndex: number;
  isPlaying: boolean;
  isPaused: boolean;
  /** False when the browser has no speech synthesis. */
  supported: boolean;
  /** Last speech engine error, shown in the UI. */
  error: string | null;
  play: () => void;
  pause: () => void;
  stop: () => void;
}

/** Pick an English voice, preferring a local one. getVoices() can be empty at first. */
export function pickEnglishVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null;
  const english = voices.filter((voice) => voice.lang?.toLowerCase().startsWith('en'));
  if (english.length === 0) return voices[0];
  const local = english.filter((voice) => voice.localService);
  const pool = local.length > 0 ? local : english;
  return (
    pool.find((voice) => voice.lang.toLowerCase() === 'en-us') ??
    pool.find((voice) => voice.default) ??
    pool[0]
  );
}

/**
 * Read TextSegment texts in sentenceIndex order with the Web Speech API.
 * Pause stops the current utterance and remembers the sentence. Resume speaks
 * that sentence again, because pause/resume of the synthesiser is unreliable.
 */
export function useSpeechReader(segments: TextSegment[], rate = 1): SpeechReader {
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const [activeIndex, setActiveIndex] = useState(-1);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const segmentsRef = useRef(segments);
  segmentsRef.current = segments;
  const indexRef = useRef(-1);
  const playingRef = useRef(false);
  /**
   * Hold the live utterance. Chrome may drop an utterance that has no
   * JavaScript reference, and then onend/onerror never fire.
   */
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const voiceRef = useRef<SpeechSynthesisVoice | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  // Read the rate at speak time, so a change does not restart playback.
  const rateRef = useRef(rate);
  rateRef.current = rate;

  // Load voices now and again when the browser finishes loading them.
  useEffect(() => {
    if (!supported) return;
    const load = () => {
      voiceRef.current = pickEnglishVoice(window.speechSynthesis.getVoices());
    };
    load();
    window.speechSynthesis.addEventListener('voiceschanged', load);
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', load);
    };
  }, [supported]);

  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    playingRef.current = false;
    indexRef.current = -1;
    utteranceRef.current = null;
    clearRestartTimer();
    if (supported) window.speechSynthesis.cancel();
    setIsPlaying(false);
    setIsPaused(false);
    setActiveIndex(-1);
  }, [supported, clearRestartTimer]);

  const speak = useCallback(
    (startIndex: number) => {
      if (!supported) return;
      const list = segmentsRef.current;
      if (list.length === 0) return;

      const synth = window.speechSynthesis;
      const needsCancel = synth.speaking || synth.pending || synth.paused;

      clearRestartTimer();
      playingRef.current = true;
      setError(null);

      // A fresh utterance reference; the old one must not answer onend any more.
      utteranceRef.current = null;
      if (needsCancel) {
        synth.cancel();
      }

      const speakAt = (index: number) => {
        if (!playingRef.current) return;
        if (index >= list.length) {
          playingRef.current = false;
          indexRef.current = -1;
          utteranceRef.current = null;
          setIsPlaying(false);
          setIsPaused(false);
          setActiveIndex(-1);
          return;
        }

        const segment = list[index];
        const utterance = new SpeechSynthesisUtterance(segment.text);

        if (!voiceRef.current) {
          voiceRef.current = pickEnglishVoice(synth.getVoices());
        }
        const voice = voiceRef.current;
        if (voice) {
          utterance.voice = voice;
          utterance.lang = voice.lang;
        } else {
          utterance.lang = 'en-US';
        }
        utterance.rate = rateRef.current;

        utteranceRef.current = utterance;
        indexRef.current = index;
        setActiveIndex(index);

        utterance.onstart = () => {
          console.info(`[speech] start ${index + 1}/${list.length}:`, segment.text);
        };

        // Only the awaited utterance may move playback forward.
        utterance.onend = () => {
          if (utteranceRef.current !== utterance) return;
          console.info(`[speech] end ${index + 1}/${list.length}`);
          utteranceRef.current = null;
          speakAt(index + 1);
        };

        utterance.onerror = (event) => {
          if (utteranceRef.current !== utterance) return;
          utteranceRef.current = null;
          // cancel() reports these errors; playback already stopped.
          if (event.error === 'interrupted' || event.error === 'canceled') return;
          console.error('[speech] error:', event.error, event);
          playingRef.current = false;
          setIsPlaying(false);
          setIsPaused(false);
          setError(
            event.error === 'not-allowed'
              ? 'Speech was blocked. Click Play again.'
              : `Speech engine error: ${event.error}.`,
          );
        };

        console.info(
          `[speech] speak ${index + 1}/${list.length} at ${rateRef.current}x with voice "${voice?.name ?? 'default'}"`,
        );
        // Clear a synthesiser left in the paused state by the browser.
        synth.resume();
        synth.speak(utterance);
      };

      const begin = () => {
        restartTimerRef.current = null;
        if (!playingRef.current) return;
        setIsPlaying(true);
        setIsPaused(false);
        speakAt(startIndex);
      };

      if (needsCancel) {
        // Chrome drops a speak() that comes right after cancel(). Yield first.
        restartTimerRef.current = window.setTimeout(begin, 120);
      } else {
        begin();
      }
    },
    [supported, clearRestartTimer],
  );

  const play = useCallback(() => {
    const start = indexRef.current >= 0 ? indexRef.current : 0;
    speak(start);
  }, [speak]);

  const pause = useCallback(() => {
    if (!supported || !playingRef.current) return;
    playingRef.current = false;
    utteranceRef.current = null;
    clearRestartTimer();
    window.speechSynthesis.cancel();
    setIsPlaying(false);
    setIsPaused(true);
    // activeIndex stays on the sentence that resume will read.
  }, [supported, clearRestartTimer]);

  // New segments make the old reading position invalid.
  useEffect(() => {
    stop();
    setError(null);
  }, [segments, stop]);

  useEffect(() => {
    return () => {
      playingRef.current = false;
      utteranceRef.current = null;
      if (supported) window.speechSynthesis.cancel();
    };
  }, [supported]);

  return { activeIndex, isPlaying, isPaused, supported, error, play, pause, stop };
}
