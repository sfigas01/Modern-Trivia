/**
 * Production admin API access shared by the scripts that write questions:
 * script/apply-decisions.ts and script/load-questions.ts, and by script/close-disputes.ts.
 */
import { existsSync, readFileSync } from 'fs';
import { chmod, writeFile } from 'fs/promises';
import path from 'path';

import type { CurrentQuestion } from '../server/lib/apply-decisions';
import type { DisputeState } from '../server/lib/close-disputes';

export function parseFlags(argv: string[]): Map<string, string | true> {
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags.set(token.slice(2), next);
      i++;
    } else flags.set(token.slice(2), true);
  }
  return flags;
}

export function loadEnvLocal(): Record<string, string> {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!existsSync(envPath)) throw new Error('Missing .env.local (ADMIN_API_KEY and PROD_URL).');
  const env: Record<string, string> = {};
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('#') || !t.includes('=')) continue;
    const eq = t.indexOf('=');
    env[t.slice(0, eq).trim()] = t
      .slice(eq + 1)
      .trim()
      .replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

/** The app allows about 100 requests a minute; on 429, wait as told (or back off) and retry. */
async function withRetry(send: () => Promise<Response>): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const res = await send();
    if (res.status !== 429 || attempt >= 8) return res;
    const retryAfter = Number(res.headers.get('retry-after'));
    const waitMs = retryAfter > 0 ? retryAfter * 1000 : Math.min(2 ** attempt * 5000, 60_000);
    console.log(`  rate limited; waiting ${Math.round(waitMs / 1000)}s`);
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

export function client(baseUrl: string, apiKey: string) {
  const root = baseUrl.replace(/\/$/, '');
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
  return {
    /**
     * Every question, any status. The admin list sorts by createdAt only, and many rows share a
     * timestamp, so one paging can skip rows; page several ways and merge by id.
     */
    async allQuestions(): Promise<Map<string, CurrentQuestion>> {
      // A row's values come from the LAST page it was seen on, which is the newest read.
      const byId = new Map<string, CurrentQuestion>();
      let total = Infinity;
      for (const size of [200, 150, 100, 75, 50, 40, 30, 25, 20, 10]) {
        for (let offset = 0; ; offset += size) {
          const res = await withRetry(() =>
            fetch(`${root}/api/admin/questions?status=all&limit=${size}&offset=${offset}`, {
              headers,
            })
          );
          if (!res.ok) throw new Error(`GET /api/admin/questions returned HTTP ${res.status}`);
          const page = (await res.json()) as { questions: CurrentQuestion[]; total: number };
          total = page.total;
          for (const q of page.questions) byId.set(q.id, q);
          if (page.questions.length < size) break;
        }
        if (byId.size >= total) return byId;
      }
      throw new Error(`Could only read ${byId.size} of ${total} questions. Nothing was written.`);
    },
    /** Adds one question. The caller checks first that its id is not in use. */
    async createQuestion(question: { id: string }): Promise<void> {
      const res = await withRetry(() =>
        fetch(`${root}/api/questions`, { method: 'POST', headers, body: JSON.stringify(question) })
      );
      // Status only: an error body could repeat the question and its answer.
      if (!res.ok) throw new Error(`POST ${question.id.slice(0, 8)} returned HTTP ${res.status}`);
    },
    async patchField(id: string, field: string, value: unknown): Promise<void> {
      const res = await withRetry(() =>
        fetch(`${root}/api/admin/questions/${encodeURIComponent(id)}/field`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify({ field, value, aiSuggested: field !== 'status' }),
        })
      );
      if (!res.ok)
        throw new Error(`PATCH ${field} on ${id.slice(0, 8)} returned HTTP ${res.status}`);
    },
    async allDisputes(): Promise<Map<string, DisputeState>> {
      const res = await withRetry(() => fetch(`${root}/api/disputes`, { headers }));
      if (!res.ok) throw new Error(`GET /api/disputes returned HTTP ${res.status}`);
      return new Map(((await res.json()) as DisputeState[]).map((d) => [d.id, d]));
    },
    async patchDispute(
      id: string,
      change: { status: string; resolutionNote: string | null }
    ): Promise<void> {
      const res = await withRetry(() =>
        fetch(`${root}/api/disputes/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers,
          body: JSON.stringify(change),
        })
      );
      if (!res.ok) throw new Error(`PATCH dispute ${id} returned HTTP ${res.status}`);
    },
  };
}

export async function writePrivate(file: string, content: string): Promise<void> {
  await writeFile(file, content, { mode: 0o600 });
  await chmod(file, 0o600);
}
