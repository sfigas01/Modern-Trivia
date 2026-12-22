import express, { type Express } from 'express';
import fs from 'fs';
import type { ServerResponse } from 'http';
import path from 'path';

const NO_CACHE = 'no-cache';

function noCacheForHtml(res: ServerResponse, filePath: string) {
  if (filePath.endsWith('.html')) res.setHeader('Cache-Control', NO_CACHE);
}

export function serveStatic(app: Express, distPath = path.resolve(__dirname, 'public')) {
  if (!fs.existsSync(distPath)) {
    throw new Error(
      `Could not find the build directory: ${distPath}, make sure to build the client first`
    );
  }

  // Vite puts a content hash in every filename under /assets, so a file never
  // changes once published and browsers can keep it for good.
  app.use(
    '/assets',
    express.static(path.join(distPath, 'assets'), {
      immutable: true,
      maxAge: '1y',
      index: false,
      redirect: false,
    })
  );
  // A missing asset is one from an earlier deploy. Answer 404 rather than falling
  // through to index.html, so the client can tell it has to reload.
  app.use('/assets', (_req, res) => {
    res.status(404).set('Cache-Control', 'no-store').type('text').send('Not found');
  });

  app.use(express.static(distPath, { index: false, setHeaders: noCacheForHtml }));

  // Everything else gets index.html. It names the current assets, so browsers
  // must check for a new version on every visit.
  app.use((_req, res) => {
    res.sendFile(path.resolve(distPath, 'index.html'), {
      cacheControl: false,
      headers: { 'Cache-Control': NO_CACHE },
    });
  });
}
