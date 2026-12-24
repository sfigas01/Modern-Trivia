import { lazy, Suspense, useEffect, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { QUESTIONS_PER_TEAM_ROTATION } from '@/lib/store';
import { useSoloSetup } from '@/hooks/use-solo-setup';
import { useAccount } from '@/hooks/use-account';
import { clearRoomSession, listRoomSessions, type RoomSession } from '@/lib/room-session';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  X,
  Plus,
  Settings,
  Users,
  Zap,
  LogIn,
  LogOut,
  Shield,
  AlertTriangle,
  UserPlus,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { MULTIPLAYER, PIXEL_UI, PUB_MODE } from '@/lib/featureFlags';
import { isRoomCode } from '@/lib/room-code';

// The pixel redesign (STE-128) loads as its own chunk, so its styles and
// fonts are only fetched when VITE_PIXEL_UI is on.
const PixelModeChooser = lazy(() =>
  import('./HomePixel').then((m) => ({ default: m.PixelModeChooser }))
);
const PixelSoloSetup = lazy(() =>
  import('./HomePixel').then((m) => ({ default: m.PixelSoloSetup }))
);
const pixelFallback = <div className="min-h-screen bg-[#4aa3f7]" />;

type RoomCheck = 'open' | 'gone' | 'unknown';

async function checkTurnsRoom({ code, token }: RoomSession): Promise<RoomCheck> {
  try {
    const res = await fetch(`/api/rooms/${encodeURIComponent(code)}`, {
      headers: { 'X-Player-Token': token },
    });
    if (res.status === 404 || res.status === 401) return 'gone';
    if (!res.ok) return 'unknown';
    const data = await res.json();
    return data.status === 'abandoned' || data.status === 'finished' ? 'gone' : 'open';
  } catch {
    return 'unknown';
  }
}

// A pub room's state comes only from its live stream, so read one snapshot and
// hang up. The reader downloads on demand to keep it out of the first download.
async function checkPubRoom({ code, token }: RoomSession, signal: AbortSignal): Promise<RoomCheck> {
  const { openPubStream } = await import('@/lib/pub-stream');
  if (signal.aborted) return 'unknown';

  return new Promise((resolve) => {
    const finish = (result: RoomCheck) => {
      stream.close();
      resolve(result);
    };
    const stream = openPubStream({
      code,
      token,
      // After the final results the host may start another game, so keep the session.
      onSnapshot: ({ step }) => finish(step === 'FINAL_RESULTS' ? 'unknown' : 'open'),
      onDrop: () => finish('unknown'),
      onRefused: ({ status }) => finish(status === 401 || status === 404 ? 'gone' : 'unknown'),
    });
    signal.addEventListener('abort', () => finish('unknown'));
  });
}

// A stored room session may point at a room that has since been closed or
// expired. Validate against the server before offering it as a rejoin target.
function useRejoinableSession(enabled: boolean): RoomSession | null {
  const [session, setSession] = useState<RoomSession | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const leaving = new AbortController();

    // Check every saved room, so one that can't be rejoined doesn't hide another.
    for (const candidate of listRoomSessions()) {
      const isPub = candidate.mode === 'pub';
      if (isPub && !PUB_MODE) continue;

      (isPub ? checkPubRoom(candidate, leaving.signal) : checkTurnsRoom(candidate))
        .then((result) => {
          if (leaving.signal.aborted) return;
          if (result === 'gone') clearRoomSession(candidate.code);
          if (result === 'open') setSession((current) => current ?? candidate);
          // 'unknown' is a network error or a finished pub game: keep the session
          // and just don't offer it this time.
        })
        .catch(() => {
          // The stream reader failed to download; same as 'unknown'.
        });
    }

    return () => leaving.abort();
  }, [enabled]);

  return session;
}

function getInviteCode(): string | null {
  const code = new URLSearchParams(window.location.search).get('code')?.trim().toUpperCase();
  return code && isRoomCode(code) ? code : null;
}

export default function Home() {
  const [, setLocation] = useLocation();
  const [mode, setMode] = useState<'choose' | 'solo'>(MULTIPLAYER ? 'choose' : 'solo');
  const rejoinSession = useRejoinableSession(MULTIPLAYER);
  const inviteCode = MULTIPLAYER ? getInviteCode() : null;

  // A scanned room QR code opens `/?code=XXXXX`; forward to the join form
  // with the code pre-filled (STE-288).
  useEffect(() => {
    if (inviteCode) setLocation(`/join/${inviteCode}`, { replace: true });
  }, [inviteCode, setLocation]);

  if (inviteCode) return null;

  if (MULTIPLAYER && mode === 'choose') {
    const chooserProps: ModeChooserProps = {
      rejoinSession,
      onPlaySolo: () => setMode('solo'),
      onHost: () => setLocation('/host'),
      onJoin: () => setLocation('/join'),
    };
    return PIXEL_UI ? (
      <Suspense fallback={pixelFallback}>
        <PixelModeChooser {...chooserProps} />
      </Suspense>
    ) : (
      <ModeChooser {...chooserProps} />
    );
  }

  return PIXEL_UI ? (
    <Suspense fallback={pixelFallback}>
      {/* With the mode chooser on, the title takes solo setup back to it. */}
      <PixelSoloSetup onHome={MULTIPLAYER ? () => setMode('choose') : undefined} />
    </Suspense>
  ) : (
    <SoloSetup />
  );
}

export interface ModeChooserProps {
  rejoinSession: RoomSession | null;
  onPlaySolo: () => void;
  onHost: () => void;
  onJoin: () => void;
}

function ModeChooser({ rejoinSession, onPlaySolo, onHost, onJoin }: ModeChooserProps) {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-4 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-900 via-background to-background">
      <div className="absolute top-0 left-0 w-full h-full overflow-hidden pointer-events-none z-0">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-primary/20 rounded-full blur-[120px] opacity-50" />
        <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-blue-500/10 rounded-full blur-[120px] opacity-50" />
      </div>

      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md z-10 space-y-8"
      >
        <div className="text-center space-y-2">
          <h1 className="text-6xl font-extrabold tracking-tighter bg-gradient-to-br from-white to-white/50 bg-clip-text text-transparent drop-shadow-sm">
            SUPER
            <br />
            QUESTLY
          </h1>
          <p className="text-muted-foreground font-medium tracking-wide">
            TRIVIA THAT EVERYONE CAN PLAY
          </p>
        </div>

        <div className="flex flex-col w-full gap-4">
          {rejoinSession && (
            <Link href={`/room/${rejoinSession.code}`}>
              <Button
                variant="secondary"
                className="w-full h-12 text-base font-semibold rounded-2xl border border-primary/30 bg-primary/10 hover:bg-primary/20"
                data-testid="button-rejoin-room"
              >
                Rejoin game {rejoinSession.code}
              </Button>
            </Link>
          )}
          <Button
            className="w-full h-16 text-xl font-bold tracking-wide rounded-2xl shadow-[0_0_40px_-10px_var(--color-primary)] hover:shadow-[0_0_60px_-10px_var(--color-primary)] transition-all"
            onClick={onPlaySolo}
            data-testid="button-mode-solo"
          >
            <Users className="w-5 h-5 mr-2" />
            Play Solo
          </Button>
          <Button
            variant="outline"
            className="w-full h-16 text-xl font-bold tracking-wide rounded-2xl border-white/10 hover:bg-white/10"
            onClick={onHost}
            data-testid="button-mode-host"
          >
            <UserPlus className="w-5 h-5 mr-2" />
            Host a Game
          </Button>
          <Button
            variant="outline"
            className="w-full h-16 text-xl font-bold tracking-wide rounded-2xl border-white/10 hover:bg-white/10"
            onClick={onJoin}
            data-testid="button-mode-join"
          >
            <LogIn className="w-5 h-5 mr-2" />
            Join a Game
          </Button>
        </div>

        <AccountLinks />
      </motion.div>
    </div>
  );
}

// Sign In / Sign Out, plus Admin for admins (STE-239). Shown on the mode
// chooser and on solo setup so the landing screen always offers sign-in.
function AccountLinks() {
  const { isAuthenticated, isAdmin, accountName, logout, signIn, goToAdmin } = useAccount();

  return (
    <div className="flex justify-center gap-4 items-center flex-wrap">
      {isAdmin && (
        <Button
          variant="link"
          className="text-muted-foreground text-xs"
          onClick={goToAdmin}
          data-testid="link-admin"
        >
          <Shield className="w-3 h-3 mr-1" />
          Admin Panel
        </Button>
      )}

      {isAuthenticated ? (
        <Button
          variant="link"
          className="text-muted-foreground text-xs"
          onClick={() => logout()}
          data-testid="button-logout"
        >
          <LogOut className="w-3 h-3 mr-1" />
          Sign Out ({accountName})
        </Button>
      ) : (
        <Button
          variant="link"
          className="text-muted-foreground text-xs"
          onClick={signIn}
          data-testid="button-login"
        >
          <LogIn className="w-3 h-3 mr-1" />
          Sign In
        </Button>
      )}
    </div>
  );
}

function SoloSetup() {
  const {
    state,
    removeTeam,
    toggleCategory,
    setNumRounds,
    authLoading,
    newTeamName,
    setNewTeamName,
    categoryCounts,
    totalNeeded,
    availableCount,
    hasInsufficientQuestions,
    insufficientSubject,
    handleAddTeam,
    handleStart,
    statusLabel,
  } = useSoloSetup();

  return (
    <div className="min-h-screen flex flex-col items-center justify-center p-4 bg-[radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))] from-slate-900 via-background to-background">
      <div className="absolute top-0 left-0 w-full h-full overflow-hidden pointer-events-none z-0">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-primary/20 rounded-full blur-[120px] opacity-50" />
        <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-blue-500/10 rounded-full blur-[120px] opacity-50" />
      </div>

      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        className="w-full max-w-md z-10 space-y-8"
      >
        <div className="text-center space-y-2">
          <h1 className="text-6xl font-extrabold tracking-tighter bg-gradient-to-br from-white to-white/50 bg-clip-text text-transparent drop-shadow-sm">
            SUPER
            <br />
            QUESTLY
          </h1>
          <p className="text-muted-foreground font-medium tracking-wide">
            TRIVIA THAT EVERYONE CAN PLAY
          </p>
          <div className="flex justify-center">
            <Badge variant="outline" className="border-primary/40 text-primary">
              {statusLabel}
            </Badge>
          </div>
        </div>

        <Card className="border-white/10 bg-white/5 backdrop-blur-md shadow-2xl">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-xl">
              <Users className="w-5 h-5 text-primary" />
              Team Setup
            </CardTitle>
            <CardDescription>Add 2-6 teams to begin.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <form onSubmit={handleAddTeam} className="flex gap-2">
              <Input
                placeholder="Enter team name..."
                value={newTeamName}
                onChange={(e) => setNewTeamName(e.target.value)}
                className="bg-white/5 border-white/10 focus:border-primary/50 text-lg py-6"
                autoFocus
              />
              <Button
                type="submit"
                size="icon"
                className="h-12 w-12 shrink-0 rounded-xl"
                disabled={!newTeamName.trim() || state.teams.length >= 6}
              >
                <Plus className="w-6 h-6" />
              </Button>
            </form>

            <div className="space-y-2 max-h-[300px] overflow-y-auto pr-2 custom-scrollbar">
              <AnimatePresence mode="popLayout">
                {state.teams.map((team) => (
                  <motion.div
                    key={team.id}
                    layout
                    initial={{ opacity: 0, scale: 0.9 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    className="flex items-center justify-between p-3 rounded-lg bg-white/5 border border-white/5 group"
                  >
                    <span className="font-medium text-lg truncate px-2">{team.name}</span>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => removeTeam(team.id)}
                      className="opacity-0 group-hover:opacity-100 transition-opacity hover:bg-destructive/20 hover:text-destructive"
                    >
                      <X className="w-4 h-4" />
                    </Button>
                  </motion.div>
                ))}
              </AnimatePresence>

              {state.teams.length === 0 && (
                <div className="text-center py-8 text-muted-foreground italic border-2 border-dashed border-white/5 rounded-lg">
                  No teams added yet
                </div>
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="border-white/10 bg-white/5 backdrop-blur-md">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">Category</CardTitle>
            <CardDescription>Choose one or more topics for this round.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-2 max-h-[200px] overflow-y-auto pr-2 custom-scrollbar">
              <Button
                variant={state.selectedCategories.length === 0 ? 'default' : 'outline'}
                onClick={() => toggleCategory('All')}
                className={`border-white/10 hover:bg-white/10 ${
                  state.selectedCategories.length === 0
                    ? 'ring-2 ring-primary ring-offset-2 ring-offset-background'
                    : ''
                }`}
              >
                All ({categoryCounts['All'] || 0})
              </Button>
              {state.categories
                .filter((c) => c !== 'All')
                .map((category) => (
                  <Button
                    key={category}
                    variant={state.selectedCategories.includes(category) ? 'default' : 'outline'}
                    onClick={() => toggleCategory(category)}
                    className={`border-white/10 hover:bg-white/10 ${
                      state.selectedCategories.includes(category)
                        ? 'ring-2 ring-primary ring-offset-2 ring-offset-background'
                        : ''
                    }`}
                  >
                    {category} ({categoryCounts[category] || 0})
                  </Button>
                ))}
            </div>
          </CardContent>
        </Card>

        <Card className="border-white/10 bg-white/5 backdrop-blur-md">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Zap className="w-4 h-4 text-primary" />
              Number of Rounds
            </CardTitle>
            <CardDescription>How many questions to play.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-4 gap-2">
              {[5, 10, 15, 20].map((rounds) => (
                <Button
                  key={rounds}
                  variant={state.numRounds === rounds ? 'default' : 'outline'}
                  onClick={() => setNumRounds(rounds)}
                  className={`border-white/10 hover:bg-white/10 ${state.numRounds === rounds ? 'ring-2 ring-primary ring-offset-2 ring-offset-background' : ''}`}
                >
                  {rounds}
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>

        <div className="space-y-4">
          {hasInsufficientQuestions && (
            <div
              className="flex items-start gap-3 p-4 rounded-xl bg-yellow-500/10 border border-yellow-500/30 text-yellow-200 text-sm"
              data-testid="warning-insufficient-questions"
            >
              <AlertTriangle className="w-5 h-5 text-yellow-400 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-yellow-300">Not enough questions</p>
                <p className="mt-1">
                  {insufficientSubject} only <span className="font-bold">{availableCount}</span>{' '}
                  question
                  {availableCount !== 1 ? 's' : ''}, but your setup needs{' '}
                  <span className="font-bold">{totalNeeded}</span> ({state.numRounds} rounds ×{' '}
                  {state.teams.length} teams × {QUESTIONS_PER_TEAM_ROTATION} questions/turn). The
                  game will use all {availableCount} available.
                </p>
              </div>
            </div>
          )}
          <Button
            className="w-full h-16 text-xl font-bold tracking-wide rounded-2xl shadow-[0_0_40px_-10px_var(--color-primary)] hover:shadow-[0_0_60px_-10px_var(--color-primary)] transition-all"
            disabled={state.teams.length < 2 || authLoading}
            onClick={handleStart}
            data-testid="button-start-game"
          >
            START GAME
          </Button>

          <AccountLinks />
        </div>
      </motion.div>
    </div>
  );
}
