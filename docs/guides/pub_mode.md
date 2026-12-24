# Pub mode

Up to 20 people answer the same question at once by typing on their phones, while an optional laptop or TV shows the question, countdown and leaderboard. The agreed rules and design are in the [design spec](https://claude.ai/artifact/KgRePjffeiT2XPFxvJz4Gn) (STE-215). This guide covers running and testing it.

## Switching it on or off

`VITE_PUB_MODE=true` shows pub mode. It is read when the client is built, so set it on the Railway service and redeploy. It is on in `preview` and off in `production` until the owner approves (STE-342).

To switch it off, remove the variable and redeploy. No data changes are needed. The switch hides the screens only: the server routes stay available, and a game in progress can no longer be joined or shown on a shared screen.

## Pages

| Address             | What it is                                                         |
| ------------------- | ------------------------------------------------------------------ |
| `/host`             | Choose **Pub mode**, the number of questions, and who the host is  |
| `/?code=CODE`       | What the QR code opens. A phone that already joined goes back in   |
| `/room/CODE`        | A player's or host's phone                                         |
| `/room/CODE/screen` | The shared screen. Read-only, and needs no sign-in or player token |

## What to know when running a game

- **Shared Wi-Fi:** players in a room have their own request limits, but opening the page and joining don't. Those share 100 requests a minute for each internet address, and each phone uses about 3. A full room of 20 joining within one minute uses about 65; two full rooms on one Wi-Fi joining in the same minute would go over, and the phones refused can try again a minute later.
- **Restarts and deploys:** the game's deadlines are saved in the database, so a game carries on after a restart. Phones and the shared screen reconnect by themselves. A question's clock keeps running meanwhile, so avoid merging to `main` during a real game.
- **The host leaves:** the game keeps running, but nobody takes over. A lobby or a paused game waits for the host to come back on the same phone.
- **One copy of the app:** live updates are sent from the server's memory, so the service must stay at one replica.

## Tests

- `e2e/pub-mode.spec.ts` plays two whole games in browsers: one with a late joiner, a dropped phone and an accepted answer, and one with 20 phones on one address. To run it against `preview`, see [E2E testing](e2e_testing.md#running-against-preview).
- `e2e/pub-server.spec.ts`, `pub-host-join.spec.ts`, `pub-rejoin.spec.ts` and `pub-screen.spec.ts` cover the parts.
- `server/routes.pub.postgres.test.ts` covers rules and edge cases. CI skips it because it needs `THEME_RELIABILITY_MIGRATION_TEST_DATABASE_URL`.
