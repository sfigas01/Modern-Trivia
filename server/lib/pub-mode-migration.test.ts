import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import pg from 'pg';
import { describe, expect, it } from 'vitest';

const databaseUrl = process.env.THEME_RELIABILITY_MIGRATION_TEST_DATABASE_URL;
const readMigration = (name: string) =>
  readFile(new URL(`../../migrations/${name}`, import.meta.url), 'utf8');

describe('pub mode migration contract', () => {
  it('only adds things', async () => {
    const sql = (await readMigration('0025_pub_mode.sql')).replace(/--.*$/gm, '');

    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "mode" "room_mode" DEFAULT 'turns' NOT NULL/);
    expect(sql).not.toMatch(/\b(DROP|TRUNCATE|RENAME|UPDATE|INSERT|DELETE\s+FROM|ALTER COLUMN)\b/i);
  });
});

describe.runIf(Boolean(databaseUrl))('pub mode migration on PostgreSQL', () => {
  it('keeps existing rooms as turns and enforces the pub rules', async () => {
    const client = new pg.Client({ connectionString: databaseUrl });
    const schema = `pub_mode_${randomUUID().replaceAll('-', '')}`;
    // Keep types inside the disposable schema too.
    const inSchema = (sql: string) => sql.replaceAll('"public".', `"${schema}".`);
    const roomsSql = inSchema(await readMigration('0003_create_rooms.sql'));
    const pubSql = inSchema(await readMigration('0025_pub_mode.sql'));
    const revealSql = await readMigration('0026_pub_host_paced_reveal.sql');

    await client.connect();
    try {
      await client.query(`CREATE SCHEMA ${schema}`);
      await client.query(`SET search_path TO ${schema}`);
      await client.query(roomsSql);

      const roomId = randomUUID();
      const playerId = randomUUID();
      await client.query(
        `INSERT INTO rooms (id, code, category, num_rounds) VALUES ($1, 'K7MPX', 'All', 10)`,
        [roomId]
      );
      await client.query(
        `INSERT INTO room_players (id, room_id, nickname, token, join_order)
         VALUES ($1, $2, 'Player', 'token', 0)`,
        [playerId, roomId]
      );

      await client.query(pubSql);
      await client.query(pubSql);
      await client.query(revealSql);
      await client.query(revealSql);

      const existing = await client.query(`SELECT mode FROM rooms`);
      expect(existing.rows).toEqual([{ mode: 'turns' }]);

      await client.query(`INSERT INTO pub_games (room_id) VALUES ($1)`, [roomId]);
      const game = await client.query(`SELECT * FROM pub_games`);
      expect(game.rows).toEqual([
        {
          room_id: roomId,
          step: 'LOBBY',
          step_deadline_at: null,
          paused_remaining_ms: null,
          question_count: 20,
          host_plays: true,
        },
      ]);

      const setGame = (values: string) => client.query(`UPDATE pub_games SET ${values}`);
      await setGame(`step = 'QUESTION', step_deadline_at = now()`);
      await setGame(`step_deadline_at = NULL, paused_remaining_ms = 5000`);
      const timing = { constraint: 'pub_games_step_timing' };
      await expect(setGame(`step_deadline_at = now()`)).rejects.toMatchObject(timing);
      await expect(setGame(`paused_remaining_ms = NULL`)).rejects.toMatchObject(timing);
      await expect(setGame(`step = 'FINAL_RESULTS'`)).rejects.toMatchObject(timing);
      // The reveal waits for the host. The app from before STE-346 sets a deadline.
      await setGame(`step = 'REVEAL'`);
      await setGame(`paused_remaining_ms = NULL`);
      await expect(setGame(`step = 'QUESTION'`)).rejects.toMatchObject(timing);

      const answer = (questionId: string) =>
        client.query(
          `INSERT INTO pub_answers (room_id, question_id, player_id, answer_text, answer_ms, verdict)
           VALUES ($1, $2, $3, 'Example', 4000, 'INCORRECT')`,
          [roomId, questionId, playerId]
        );
      await answer('q-1');
      await answer('q-2');
      await expect(answer('q-1')).rejects.toMatchObject({
        constraint: 'uq_pub_answers_room_question_player',
      });

      await client.query(`DELETE FROM rooms`);
      const left = await client.query(
        `SELECT (SELECT count(*) FROM pub_games)::int AS games,
                (SELECT count(*) FROM pub_answers)::int AS answers`
      );
      expect(left.rows).toEqual([{ games: 0, answers: 0 }]);
    } finally {
      await client.query('RESET search_path').catch(() => {});
      await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
      await client.end();
    }
  });
});
