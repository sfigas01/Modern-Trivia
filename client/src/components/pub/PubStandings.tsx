import type { PubStanding } from '@shared/models/pub';

import { ordinal } from './pub-format';

/** Ranked rows. Tied players share a rank, so ranks come from the server. */
export function PubStandings({
  standings,
  viewerId,
}: {
  standings: PubStanding[];
  viewerId?: string;
}) {
  return (
    <ol className="tc-stack tc-standings">
      {standings.map((standing) => (
        <li
          key={standing.playerId}
          className="tc-sub tc-standing"
          data-testid={`pub-standing-${standing.playerId}`}
        >
          <span className="tc-standing__rank">#{standing.rank}</span>
          <span className="tc-standing__name">
            {standing.nickname}
            {standing.playerId === viewerId && <span className="tc-player__note"> (you)</span>}
          </span>
          <span className="tc-standing__score">{standing.score.toLocaleString('en')}</span>
        </li>
      ))}
    </ol>
  );
}

export function PubMyRank({ standing, total }: { standing: PubStanding; total: number }) {
  return (
    <section className="tc-frame tc-pub-rank" data-testid="pub-my-rank">
      <p className="tc-pub-rank__place">{ordinal(standing.rank)}</p>
      <p className="tc-hint">
        of {total} · {standing.score.toLocaleString('en')} points · {standing.correctCount} correct
      </p>
    </section>
  );
}
