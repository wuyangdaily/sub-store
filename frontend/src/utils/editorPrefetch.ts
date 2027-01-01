// Idle prefetch of the editor route chunks.
//
// The three editor pages (Sub/File/Share) are lazy routes; the first
// tap on edit/add otherwise waits on their chunks plus the shared
// CodeMirror chunk they statically pull in. There is no offline
// precache, so warm the HTTP cache during idle time after first
// load instead: the chunks
// are hashed/immutable, so the later navigation reuses them.
//
// Guards: never on Save-Data or a 2g-class connection, only once,
// and only from requestIdleCallback (setTimeout fallback) so first
// paint and tab data are never competing with ~200KB gzip of editor
// code. Failures are ignored -- navigation retries the import.

type Loader = () => Promise<unknown>;

const defaultLoaders: Loader[] = [
  () => import('@/views/SubEditor.vue'),
  () => import('@/views/FileEditor.vue'),
  () => import('@/views/share/ShareEditorPage.vue'),
];

interface ConnectionLike {
  saveData?: boolean;
  effectiveType?: string;
}

export interface EditorPrefetchOptions {
  loaders?: Loader[];
  connection?: ConnectionLike | null;
  scheduleIdle?: (callback: () => void) => void;
}

let scheduled = false;

const defaultScheduleIdle = (callback: () => void) => {
  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    window.requestIdleCallback(callback, { timeout: 3000 });
  } else {
    setTimeout(callback, 1500);
  }
};

/** Returns true when a prefetch was scheduled. */
export function scheduleEditorPrefetch(
  options: EditorPrefetchOptions = {},
): boolean {
  if (scheduled) return false;

  const connection =
    options.connection ??
    (typeof navigator !== 'undefined'
      ? (navigator as Navigator & { connection?: ConnectionLike }).connection
      : undefined);
  if (
    connection?.saveData ||
    connection?.effectiveType === 'slow-2g' ||
    connection?.effectiveType === '2g'
  ) {
    return false;
  }

  scheduled = true;
  const loaders = options.loaders ?? defaultLoaders;
  const scheduleIdle = options.scheduleIdle ?? defaultScheduleIdle;
  scheduleIdle(() => {
    void (async () => {
      // Sequential: the editors share the CodeMirror chunk, so later
      // imports are mostly cache hits and never burst the network.
      for (const load of loaders) {
        try {
          await load();
        } catch {
          // Offline or a stale deploy: the real navigation surfaces
          // the dynamic-import error dialog; prefetch stays silent.
        }
      }
    })();
  });
  return true;
}
