// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { lazyPage, loadPage } from './lazy-page';

const page = { default: () => null };
const reload = vi.fn();

beforeEach(() => {
  sessionStorage.clear();
  reload.mockClear();
  vi.stubGlobal('location', { ...window.location, reload });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('loadPage', () => {
  it('returns the page without reloading when it downloads', async () => {
    await expect(loadPage(async () => page)).resolves.toBe(page);
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads once when the page file is gone, then reports the error', async () => {
    const missing = () => Promise.reject(new Error('gone'));

    void loadPage(missing);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));

    await expect(loadPage(missing)).rejects.toThrow('gone');
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('lazyPage().preload', () => {
  it('ignores a failed download instead of reloading the current page', async () => {
    const load = vi.fn(() => Promise.reject(new Error('offline')));

    lazyPage(load).preload();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(load).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });
});
