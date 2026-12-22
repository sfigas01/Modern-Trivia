import express from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { serveStatic } from './static';

describe('serveStatic', () => {
  let distPath: string;
  const app = express();

  beforeAll(() => {
    distPath = fs.mkdtempSync(path.join(os.tmpdir(), 'static-test-'));
    fs.mkdirSync(path.join(distPath, 'assets'));
    fs.writeFileSync(path.join(distPath, 'index.html'), '<div id="root"></div>');
    fs.writeFileSync(path.join(distPath, 'favicon.svg'), '<svg></svg>');
    fs.writeFileSync(path.join(distPath, 'assets', 'index-abc123.js'), 'export {};');
    serveStatic(app, distPath);
  });

  afterAll(() => {
    fs.rmSync(distPath, { recursive: true, force: true });
  });

  it('lets browsers keep hashed assets for a year', async () => {
    const res = await request(app).get('/assets/index-abc123.js').expect(200);

    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it('answers 404 for an asset from an earlier deploy', async () => {
    const res = await request(app).get('/assets/index-old999.js').expect(404);

    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.text).not.toContain('id="root"');
  });

  it.each(['/', '/index.html', '/join/ABCD2'])('revalidates the page at %s', async (url) => {
    const res = await request(app).get(url).expect(200);

    expect(res.headers['cache-control']).toBe('no-cache');
    expect(res.text).toContain('id="root"');
  });

  it('does not give unhashed public files a long lifetime', async () => {
    const res = await request(app).get('/favicon.svg').expect(200);

    expect(res.headers['cache-control']).toBe('public, max-age=0');
  });
});
