import type { Plugin } from 'vite';

/**
 * Vite plugin that moves the built stylesheet from <head> to the end of <body>.
 *
 * A stylesheet in <head> holds back the first paint until it has downloaded. Below
 * #root it no longer delays the inline loading screen in index.html, while the app
 * script still waits for it, so React never renders unstyled.
 */
export function lateStylesPlugin(): Plugin {
  return {
    name: 'vite-plugin-late-styles',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const links: string[] = [];
        const withoutLinks = html.replace(
          /[ \t]*<link rel="stylesheet"[^>]*href="\/assets\/[^>]*>\n?/g,
          (link) => {
            links.push(link.trim());
            return '';
          }
        );
        if (links.length === 0) return html;
        return withoutLinks.replace('</body>', () => `  ${links.join('\n    ')}\n  </body>`);
      },
    },
  };
}
