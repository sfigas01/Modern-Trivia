import { describe, expect, it, vi } from 'vitest';

import { MIN_SUBJECTS, buildTopicPrompt, readTopics, suggestTopics } from './topic-suggestions';

const subjects = (n: number) => Array.from({ length: n }, (_, i) => `Subject number ${i + 1}`);
const topic = (over: Record<string, unknown> = {}) => ({
  topic: 'Snacks from the school lunchbox',
  reason: 'Everyone traded them and has a favourite.',
  pillar: 'TimeCapsule',
  subjects: subjects(MIN_SUBJECTS),
  ...over,
});
const reply = (...topics: unknown[]) => JSON.stringify({ topics });

describe('readTopics', () => {
  it('returns the topic and reason, never the subjects', () => {
    expect(readTopics(reply(topic()), 5)).toEqual([
      {
        topic: 'Snacks from the school lunchbox',
        reason: 'Everyone traded them and has a favourite.',
        pillar: 'TimeCapsule',
      },
    ]);
  });

  it('drops a topic that is too narrow, counting repeats once', () => {
    const repeated = [...subjects(MIN_SUBJECTS - 1), 'SUBJECT number 1!'];
    expect(readTopics(reply(topic({ subjects: repeated })), 5)).toEqual([]);
  });

  it('drops a reason that names one of the subjects, which could be an answer', () => {
    const spoiler = topic({ reason: 'Who could forget Subject number 3?' });
    expect(readTopics(reply(spoiler), 5)).toEqual([]);
  });

  it('drops repeats, topics to avoid, unknown pillars and broken rows', () => {
    const topics = readTopics(
      reply(
        topic(),
        topic(),
        topic({ topic: 'Old one' }),
        topic({ topic: 'X', pillar: '?' }),
        null
      ),
      5,
      ['old one']
    );
    expect(topics).toHaveLength(1);
  });

  it('returns no more than asked', () => {
    expect(readTopics(reply(topic(), topic({ topic: 'Another' })), 1)).toHaveLength(1);
  });
});

describe('suggestTopics', () => {
  const now = () => new Date('2026-12-22T00:00:00Z');

  it('sharpens an idea, or starts from scratch without one', () => {
    const library = [{ question: 'Which goose lived in the lobby?' }];
    const withIdea = buildTopicPrompt({ idea: 'snacks', library }, 5, now());
    expect(withIdea).toContain('"snacks"');
    expect(withIdea).toContain('Which goose lived in the lobby?');
    expect(buildTopicPrompt({ library: [] }, 5, now())).toContain('has no idea yet');
  });

  it('asks for extras and returns the number wanted', async () => {
    const strong = vi.fn(async () => reply(topic(), topic({ topic: 'B' }), topic({ topic: 'C' })));
    expect(await suggestTopics({ library: [], count: 2 }, { strong, now })).toHaveLength(2);
    expect(strong).toHaveBeenCalledWith(expect.stringContaining('Offer 4 topics'), 'medium');
  });
});
