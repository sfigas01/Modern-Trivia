import { useState } from 'react';
import { VALID_CATEGORIES, type Category } from '@shared/constants/categories';
import { PUB_QUESTION_COUNT_OPTIONS, type PubSnapshot } from '@shared/models/pub';

import type { UsePubRoomResult } from '@/hooks/use-pub-room';
import {
  PixelButton,
  PixelCategoryGrid,
  PixelFrame,
  PixelPageHeader,
  PixelRoundPicker,
} from '@/components/pixel/Pixel';

/** Sets up another game in the same room. Everyone in it goes back to the lobby. */
export function PubNewGame({
  snapshot,
  newGame,
  onCancel,
}: {
  snapshot: PubSnapshot;
  newGame: UsePubRoomResult['newGame'];
  onCancel: () => void;
}) {
  // None picked means all of them, as when hosting a first game.
  const [selected, setSelected] = useState<Category[]>(() =>
    VALID_CATEGORIES.filter((category) => snapshot.categories.includes(category))
  );
  const [questionCount, setQuestionCount] = useState(snapshot.questionCount);

  function toggle(name: string) {
    setSelected(
      VALID_CATEGORIES.filter(
        (category) => name !== 'All' && selected.includes(category) !== (category === name)
      )
    );
  }

  return (
    <>
      <PixelPageHeader title="New Game" />
      <p className="tc-tagline">Everyone here stays in. More people can join next.</p>
      <PixelFrame title="Category">
        <p className="tc-hint">Choose one or more topics.</p>
        <PixelCategoryGrid
          categories={[...VALID_CATEGORIES]}
          selected={selected}
          onToggle={toggle}
          disabled={newGame.isPending}
        />
      </PixelFrame>
      <PixelFrame title="Number of Questions">
        <PixelRoundPicker
          options={PUB_QUESTION_COUNT_OPTIONS}
          value={questionCount}
          onChange={setQuestionCount}
          disabled={newGame.isPending}
          unit="questions"
        />
      </PixelFrame>
      <PixelButton
        variant="red"
        size="lg"
        block
        disabled={newGame.isPending}
        onClick={() =>
          newGame.mutate({ categories: selected.length > 0 ? selected : ['All'], questionCount })
        }
      >
        {newGame.isPending ? 'Opening…' : 'Open the Lobby'}
      </PixelButton>
      <PixelButton variant="stone" block onClick={onCancel}>
        Back to Results
      </PixelButton>
    </>
  );
}
