import { pubSnapshotSchema, type PubSnapshot } from '@shared/models/pub';

// Sample messages for tests. Each is checked against the real message format, so
// they can't drift from what the server is allowed to send.

export const HOST_ID = '10000000-0000-4000-8000-000000000001';
export const PLAYER_ID = '10000000-0000-4000-8000-000000000002';
export const OTHER_ID = '10000000-0000-4000-8000-000000000003';

const base = {
  mode: 'pub',
  code: 'K7MPX',
  version: 3,
  categories: ['All'],
  questionCount: 20,
  players: [
    { id: HOST_ID, nickname: 'Hana', isHost: true, presence: 'online' },
    { id: PLAYER_ID, nickname: 'Pat', isHost: false, presence: 'online' },
    { id: OTHER_ID, nickname: 'Olu', isHost: false, presence: 'online' },
  ],
  viewer: { playerId: PLAYER_ID, isHost: false, isPlaying: true },
};
const openQuestion = {
  id: 'q-7',
  category: 'History & Geography',
  difficulty: 'Medium',
  maxPoints: 200,
  question: 'Example question?',
};

function timed(remainingMs: number, durationMs: number) {
  return { ...base, questionIndex: 6, timer: { remainingMs, durationMs, paused: false } };
}
function standing(rank: number, playerId: string, nickname: string, score: number) {
  return { rank, playerId, nickname, score, correctCount: 2 };
}
const standings = [
  standing(1, OTHER_ID, 'Olu', 1120),
  standing(2, PLAYER_ID, 'Pat', 920),
  standing(3, HOST_ID, 'Hana', 0),
];

const samples = {
  LOBBY: { ...base, step: 'LOBBY' },
  GET_READY: { ...timed(10_000, 10_000), step: 'GET_READY', question: openQuestion },
  QUESTION: {
    ...timed(18_000, 30_000),
    step: 'QUESTION',
    question: openQuestion,
    answeredCount: 1,
    lockedIn: false,
  },
  REVEAL: {
    ...base,
    questionIndex: 6,
    step: 'REVEAL',
    question: { ...openQuestion, answer: 'Sample answer', explanation: 'Sample explanation.' },
    correctPlayerIds: [OTHER_ID],
    top: standings,
    myResult: { submittedAnswer: 'my guess', verdict: 'CORRECT', points: 170, answerMs: 16_000 },
    myStanding: standings[1],
    wrongAnswerGroups: null,
  },
  LEADERBOARD: {
    ...timed(10_000, 10_000),
    step: 'LEADERBOARD',
    top: standings,
    myStanding: standings[1],
  },
  FINAL_RESULTS: { ...base, step: 'FINAL_RESULTS', standings, myStanding: standings[1] },
};

export const AS_HOST = { viewer: { playerId: HOST_ID, isHost: true, isPlaying: true } };
export const AS_HOST_ONLY = { viewer: { playerId: HOST_ID, isHost: true, isPlaying: false } };

export function sampleSnapshot(
  step: PubSnapshot['step'],
  overrides: Record<string, unknown> = {}
): PubSnapshot {
  return pubSnapshotSchema.parse({ ...samples[step], sentAt: Date.now(), ...overrides });
}

export function sampleTimer(remainingMs: number, paused = false) {
  return { timer: { remainingMs, durationMs: 30_000, paused } };
}

/** A live stream the test writes to. Aborting the request ends it, as in a browser. */
export function fakeStream(signal?: AbortSignal | null) {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(created) {
      controller = created;
    },
  });
  let isOpen = true;
  signal?.addEventListener('abort', () => {
    if (isOpen) controller.error(new DOMException('Aborted', 'AbortError'));
    isOpen = false;
  });
  const write = (text: string) => controller.enqueue(encoder.encode(text));
  return {
    response: new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    write,
    send: (snapshot: PubSnapshot) =>
      write(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`),
    drop: () => {
      if (isOpen) controller.close();
      isOpen = false;
    },
    signal,
  };
}
