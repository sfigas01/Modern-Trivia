# Pub mode

Up to 20 people answer the same question at once by typing on their phones, while an optional laptop or TV shows the question, countdown and leaderboard. The agreed rules and design are in the [design spec](https://claude.ai/artifact/KgRePjffeiT2XPFxvJz4Gn) (STE-215). This guide covers running and testing it.

## How a question plays

| Step        | Lasts                        | What people see                                                                     |
| ----------- | ---------------------------- | ----------------------------------------------------------------------------------- |
| Read        | 10 seconds                   | The question on its own. Nobody can answer yet                                      |
| Answer      | 30 seconds                   | The question and an answer box. It ends early once everyone connected has answered  |
| Reveal      | Until the host taps **Next** | The answer and who got it right. The host can accept answers that were marked wrong |
| Leaderboard | 10 seconds                   | Every 5 questions, except after the last one                                        |

This replaces the 3-second "Get ready" and 8-second reveal in the original spec (STE-346). In the code, the read step is `GET_READY`.

At the final results the host can tap **New Game** to pick categories and a number of questions again (STE-347). Everyone still in the room goes back to its lobby with the same code, scores start from zero, and more people can join. A player who tapped "Back to Home" gets back in through the QR code or join link without choosing a nickname again.

## Switching it on or off

`VITE_PUB_MODE=true` shows pub mode. It is read when the client is built, so set it on the Railway service and redeploy. It is on in `preview` and `production` (STE-342).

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
- **The host leaves:** nobody takes over. The current question finishes, then the reveal waits for the host to come back on the same phone. So do a lobby and a paused game.
- **Leaving:** every phone has an **Exit** button until the final results. A player who leaves keeps their score and can come back with "Rejoin game" on the home page. Questions stop waiting for them after 20 seconds. The host can also end the game for everyone from there.
- **One copy of the app:** live updates are sent from the server's memory, so the service must stay at one replica.

## Keeping devices in step

Some browsers, mainly on iPhones, can hold a small live update back until more data arrives (STE-345). Three things keep every device together:

- The server sends a few padding comments in the second after each update, which push a held update out.
- Each update carries the server's time (`sentAt`). A phone uses its fastest delivery so far to work out how late an update is, and takes that off the countdown. It never relies on the phone's own clock being right.
- If a step should have ended and nothing has arrived, or updates have been arriving over a second late, the page asks for `GET /api/rooms/CODE/pub/state`, an ordinary request with the same contents as the stream.

## Tests

- `e2e/pub-mode.spec.ts` plays two whole games in browsers: one with a late joiner, a dropped phone and an accepted answer, and one with 20 phones on one address. A third, shorter game checks that every device shows each question within a second of the others, including a simulated phone that holds updates back, that a player can leave and return, and that the room can play again. To run it against `preview`, see [E2E testing](e2e_testing.md#running-against-preview).
- `e2e/pub-server.spec.ts`, `pub-host-join.spec.ts`, `pub-rejoin.spec.ts` and `pub-screen.spec.ts` cover the parts.
- `server/routes.pub.postgres.test.ts` covers rules and edge cases. CI skips it because it needs `THEME_RELIABILITY_MIGRATION_TEST_DATABASE_URL`.
