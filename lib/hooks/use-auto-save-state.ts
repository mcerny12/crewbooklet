'use client';

import { useEffect, useRef, useState } from 'react';

/** Lifecycle of one debounced auto-save, for the `SaveIndicator` UI. */
export type SaveState = 'idle' | 'saving' | 'saved';

/** Unchanged from the hand-rolled effects this hook replaces. */
const DEBOUNCE_MS = 1000;
/** How long "Saved" stays up before fading out. */
const SAVED_VISIBLE_MS = 1500;

interface UseAutoSaveStateOptions<T> {
  /** Local draft the detail pane edits. */
  draft: T;
  /** The persisted entity the draft is compared against. */
  persisted: T;
  /** Called with the draft once it has been dirty for `DEBOUNCE_MS`. */
  onSave: (draft: T) => void | Promise<void>;
  /** Entity id — switching records drops any stale "Saved" from the previous one. */
  resetKey?: string;
}

/**
 * The 1000ms debounced auto-save used by the person / organization / project
 * detail panes, plus the save state their headers show.
 *
 * Timing is deliberately identical to the per-pane effects this replaces: one
 * timer, reset on every draft change, deep-compare before writing. The only
 * addition is that the store action's promise — previously discarded — is
 * awaited so the pane can report progress.
 */
export function useAutoSaveState<T>({
  draft,
  persisted,
  onSave,
  resetKey,
}: UseAutoSaveStateOptions<T>): SaveState {
  const [state, setState] = useState<SaveState>('idle');

  // Latest-callback ref: keeps `onSave` out of the debounce effect's deps, so an
  // inline arrow at the call site can't restart the timer on every render.
  const onSaveRef = useRef(onSave);
  useEffect(() => {
    onSaveRef.current = onSave;
  }, [onSave]);

  // The "Saved" → "idle" timer lives in a ref rather than in the debounce
  // effect's cleanup: saving updates the store, which changes `persisted` and
  // re-runs that effect, which would otherwise clear the fade immediately.
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearFade = () => {
    if (fadeTimerRef.current) {
      clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
  };

  // Bumped per save so a slow earlier write can't report "Saved" over a newer one.
  const saveIdRef = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (JSON.stringify(draft) === JSON.stringify(persisted)) return;

      const saveId = ++saveIdRef.current;
      clearFade();
      setState('saving');

      const settle = () => {
        if (saveId !== saveIdRef.current) return;
        setState('saved');
        fadeTimerRef.current = setTimeout(() => {
          fadeTimerRef.current = null;
          setState('idle');
        }, SAVED_VISIBLE_MS);
      };

      // The stores catch their own failures and resolve either way, so both
      // paths settle the same; the rejection handler is only a safety net.
      void Promise.resolve(onSaveRef.current(draft)).then(settle, settle);
    }, DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [draft, persisted]);

  const lastResetKeyRef = useRef(resetKey);
  useEffect(() => {
    if (lastResetKeyRef.current === resetKey) return;
    lastResetKeyRef.current = resetKey;
    saveIdRef.current++;
    clearFade();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState('idle');
  }, [resetKey]);

  useEffect(() => clearFade, []);

  return state;
}
