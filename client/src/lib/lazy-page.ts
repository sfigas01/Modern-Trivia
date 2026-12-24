import { lazy, type ComponentType } from 'react';

type PageModule<P> = { default: ComponentType<P> };

const RELOAD_KEY = 'lazy-page-reloaded-at';
const RELOAD_COOLDOWN_MS = 10_000;

// A deploy replaces the hashed page files, so a tab opened before it can ask for
// a file that no longer exists. Reloading picks up the new version. The cooldown
// stops a reload loop when the file is unavailable for another reason.
function reloadOnce(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < RELOAD_COOLDOWN_MS) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

export async function loadPage<P>(load: () => Promise<PageModule<P>>): Promise<PageModule<P>> {
  try {
    return await load();
  } catch (error) {
    // Stay on the loading screen while the browser reloads.
    if (reloadOnce()) return new Promise<PageModule<P>>(() => undefined);
    throw error;
  }
}

/** A page that downloads when first shown, or earlier through `preload()`. */
export function lazyPage<P = object>(load: () => Promise<PageModule<P>>) {
  return Object.assign(
    lazy(() => loadPage(load)),
    {
      // Best effort: a failed preload must not interrupt the current page.
      preload: () => {
        load().catch(() => undefined);
      },
    }
  );
}
