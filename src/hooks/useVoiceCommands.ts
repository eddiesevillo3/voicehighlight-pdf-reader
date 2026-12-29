import { useCallback, useEffect, useRef, useState } from 'react';
import { COMMAND_DEBOUNCE_MS, parseVoiceCommand } from '../lib/voiceCommands';
import type { ParsedVoiceCommand } from '../lib/voiceCommands';

export type MicMode = 'off' | 'active' | 'ptt';

export interface VoiceCommands {
  /** False when the browser has no SpeechRecognition. */
  supported: boolean;
  mode: MicMode;
  /** True while the browser is really listening. */
  listening: boolean;
  error: string | null;
  /** Text of the newest transcript, for user feedback. */
  transcript: string | null;
  startActive: () => void;
  startPushToTalk: () => void;
  stopPushToTalk: () => void;
  stop: () => void;
}

/* Minimal local types: lib.dom has the event types but not the recognition itself. */
interface RecognitionResult {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: { transcript: string } | undefined;
}

interface RecognitionResultEvent {
  readonly resultIndex: number;
  readonly results: { readonly length: number; [index: number]: RecognitionResult | undefined };
}

interface RecognitionErrorEvent {
  readonly error: string;
  readonly message?: string;
}

interface RecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: (() => void) | null;
  onresult: ((event: RecognitionResultEvent) => void) | null;
  onerror: ((event: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
}

type RecognitionCtor = new () => RecognitionInstance;

function getRecognitionCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const scope = window as unknown as {
    SpeechRecognition?: RecognitionCtor;
    webkitSpeechRecognition?: RecognitionCtor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

function describeError(error: string): string | null {
  switch (error) {
    case 'no-speech':
    case 'aborted':
      return null;
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone access was blocked. Allow the mic in the browser, then try again.';
    case 'audio-capture':
      return 'No microphone was found.';
    case 'network':
      return 'The speech service is unreachable.';
    default:
      return `Speech recognition error: ${error}.`;
  }
}

/**
 * Listen for voice commands. Mic Active keeps the mic open; Push-to-Talk
 * listens only while the button is held. The visible control lets the user
 * keep the mic off while the speakers play, so the reader does not hear itself.
 */
export function useVoiceCommands(
  onCommand: (command: ParsedVoiceCommand) => void,
): VoiceCommands {
  const supported = getRecognitionCtor() !== null;
  const [mode, setMode] = useState<MicMode>('off');
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<string | null>(null);

  const onCommandRef = useRef(onCommand);
  onCommandRef.current = onCommand;
  const recognitionRef = useRef<RecognitionInstance | null>(null);
  const modeRef = useRef<MicMode>('off');
  const restartTimerRef = useRef<number | null>(null);
  /** Set after a fatal error, so onend does not restart the mic. */
  const blockedRef = useRef(false);
  const lastCommandRef = useRef<{ key: string; at: number }>({ key: '', at: 0 });

  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    modeRef.current = 'off';
    setMode('off');
    setListening(false);
    clearRestartTimer();
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    if (recognition) {
      recognition.onstart = null;
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      try {
        recognition.abort();
      } catch {
        // Already stopped.
      }
    }
  }, [clearRestartTimer]);

  const run = useCallback(
    (nextMode: 'active' | 'ptt') => {
      const Ctor = getRecognitionCtor();
      if (!Ctor) return;
      // One engine at a time: close the old instance without letting onend restart it.
      if (recognitionRef.current) {
        const old = recognitionRef.current;
        recognitionRef.current = null;
        old.onstart = null;
        old.onresult = null;
        old.onerror = null;
        old.onend = null;
        try {
          old.abort();
        } catch {
          // Already stopped.
        }
      }
      clearRestartTimer();

      const recognition = new Ctor();
      recognition.lang = 'en-US';
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;

      modeRef.current = nextMode;
      setMode(nextMode);
      setError(null);
      blockedRef.current = false;

      recognition.onstart = () => {
        if (recognitionRef.current !== recognition) return;
        setListening(true);
      };

      recognition.onresult = (event) => {
        if (recognitionRef.current !== recognition) return;
        const results = event.results;
        if (!results || results.length === 0) return;
        const last = results[results.length - 1];
        const spoken = last?.[0]?.transcript?.trim() ?? '';
        if (!spoken) return;
        setTranscript(spoken);

        const command = parseVoiceCommand(spoken);
        if (!command) return;

        const now = Date.now();
        const previous = lastCommandRef.current;
        if (previous.key === command.key && now - previous.at < COMMAND_DEBOUNCE_MS) {
          console.info('[mic] ignored duplicate command', command.key);
          return;
        }
        lastCommandRef.current = { key: command.key, at: now };
        console.info('[mic] command', command.key, spoken);
        onCommandRef.current(command);
      };

      recognition.onerror = (event) => {
        if (recognitionRef.current !== recognition) return;
        console.warn('[mic] error', event.error);
        const message = describeError(event.error);
        if (message) setError(message);
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          blockedRef.current = true;
          modeRef.current = 'off';
          setMode('off');
        }
      };

      recognition.onend = () => {
        if (recognitionRef.current !== recognition) return;
        setListening(false);
        // Continuous listening ends on silence; start again until the user turns it off.
        if (nextMode === 'active' && !blockedRef.current && modeRef.current === 'active') {
          restartTimerRef.current = window.setTimeout(() => {
            restartTimerRef.current = null;
            if (modeRef.current === 'active') run('active');
          }, 300);
        }
      };

      recognitionRef.current = recognition;
      try {
        recognition.start();
      } catch (err) {
        recognitionRef.current = null;
        modeRef.current = 'off';
        setMode('off');
        setError(
          err instanceof Error ? `Could not start the microphone: ${err.message}` : 'Could not start the microphone.',
        );
      }
    },
    [clearRestartTimer],
  );

  const startActive = useCallback(() => {
    if (modeRef.current === 'active') {
      stop();
      return;
    }
    run('active');
  }, [run, stop]);

  const startPushToTalk = useCallback(() => {
    if (modeRef.current === 'ptt') return;
    run('ptt');
  }, [run]);

  const stopPushToTalk = useCallback(() => {
    if (modeRef.current === 'ptt') stop();
  }, [stop]);

  // Close the mic on unmount.
  useEffect(() => {
    return () => {
      if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      if (recognition) {
        recognition.onstart = null;
        recognition.onresult = null;
        recognition.onerror = null;
        recognition.onend = null;
        try {
          recognition.abort();
        } catch {
          // Already stopped.
        }
      }
    };
  }, []);

  return {
    supported,
    mode,
    listening,
    error,
    transcript,
    startActive,
    startPushToTalk,
    stopPushToTalk,
    stop,
  };
}
