import { useCallback, useEffect, useRef, useState } from 'react';

const MAX_HISTORY = 60;
const COALESCE_MS = 600;

export interface UndoControls<T> {
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Clear history and treat `snapshot` (the freshly loaded state) as the
   *  new baseline. The next change to `current` is absorbed, not recorded. */
  reset: (snapshot: T) => void;
}

// Wrap an externally-owned `current` snapshot with undo/redo. The hook
// observes changes to `current` via effect and pushes the *previous* value
// onto a history stack. `apply` is the way the hook hands control back to
// the parent when undo/redo is invoked.
//
// Same-burst edits inside COALESCE_MS replace the most recent entry instead
// of stacking (so typing 50 chars isn't 50 undo steps).
export function useHistory<T>(
  current: T,
  apply: (snapshot: T) => void,
): UndoControls<T> {
  const past = useRef<T[]>([]);
  const future = useRef<T[]>([]);
  const prev = useRef<T>(current);
  const lastPushAt = useRef(0);
  const skipNext = useRef(false);
  const initialized = useRef(false);
  const [, force] = useState(0);
  const rerender = useCallback(() => force((n) => n + 1), []);

  useEffect(() => {
    if (!initialized.current) {
      initialized.current = true;
      prev.current = current;
      return;
    }
    if (skipNext.current) {
      // The change came from undo/redo itself — don't record it.
      skipNext.current = false;
      prev.current = current;
      return;
    }
    const now = Date.now();
    if (now - lastPushAt.current >= COALESCE_MS || past.current.length === 0) {
      past.current.push(prev.current);
      if (past.current.length > MAX_HISTORY) past.current.shift();
    }
    // else: within the coalesce window, the existing top of `past` is still
    // the right state to revert to, so we leave it alone.
    future.current = [];
    lastPushAt.current = now;
    prev.current = current;
    rerender();
  }, [current, rerender]);

  const undo = useCallback(() => {
    if (!past.current.length) return;
    const target = past.current.pop()!;
    future.current.unshift(prev.current);
    skipNext.current = true;
    apply(target);
    rerender();
  }, [apply, rerender]);

  const redo = useCallback(() => {
    if (!future.current.length) return;
    const target = future.current.shift()!;
    past.current.push(prev.current);
    skipNext.current = true;
    apply(target);
    rerender();
  }, [apply, rerender]);

  const reset = useCallback((snapshot: T) => {
    past.current = [];
    future.current = [];
    prev.current = snapshot;
    lastPushAt.current = 0;
    initialized.current = true;
    // The caller is about to push `snapshot` into `current` (e.g. after
    // loading a different board). Don't record the previous board's state
    // as an undo step — undoing would paste it into the new board.
    skipNext.current = true;
    rerender();
  }, [rerender]);

  return {
    undo,
    redo,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
    reset,
  };
}
