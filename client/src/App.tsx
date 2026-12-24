import { Suspense, useEffect } from 'react';
import { Switch, Route, useLocation } from 'wouter';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '@/lib/queryClient';
import { GameProvider } from '@/lib/store';
import { Toaster } from '@/components/ui/toaster';
import { Toaster as Sonner } from 'sonner';
import Home from '@/pages/Home';
import JoinGame from '@/pages/JoinGame';
import NotFound from '@/pages/not-found';
import { BootScreen } from '@/components/BootScreen';
import { MULTIPLAYER, PUB_MODE } from '@/lib/featureFlags';
import { lazyPage } from '@/lib/lazy-page';

// Home and Join stay in the first download because invite links open them.
// Every other page downloads when it is needed.
const Game = lazyPage(() => import('@/pages/Game'));
const HostGame = lazyPage(() => import('@/pages/HostGame'));
const Room = lazyPage(() => import('@/pages/Room'));
const PubScreen = lazyPage(() => import('@/pages/PubScreen'));
const Privacy = lazyPage(() => import('@/pages/privacy'));
const Admin = lazyPage(() => import('@/pages/Admin'));
const AdminStaging = lazyPage(() => import('@/pages/admin-staging'));
const AdminQuestions = lazyPage(() => import('@/pages/admin-questions'));
const AdminDisputes = lazyPage(() => import('@/pages/admin-disputes'));
const AdminSettings = lazyPage(() => import('@/pages/admin-settings'));
const AdminQualitySweep = lazyPage(() => import('@/pages/admin-quality-sweep'));

// Once a page is up, fetch the ones a player is likely to open next, so moving on
// is instant and a deploy mid-visit can't remove them first. This matters most for
// Game: a solo setup lives only in memory, so a reload at Start would lose it.
function usePreloadNextPages() {
  const [path] = useLocation();

  useEffect(() => {
    const timer = setTimeout(() => {
      if (MULTIPLAYER && (path === '/' || path.startsWith('/join'))) Room.preload();
      if (MULTIPLAYER && path === '/') HostGame.preload();
      if (path === '/') Game.preload();
    }, 1500);
    return () => clearTimeout(timer);
  }, [path]);
}

function Router() {
  return (
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/game" component={Game} />
      {MULTIPLAYER && <Route path="/host" component={HostGame} />}
      {MULTIPLAYER && <Route path="/join" component={JoinGame} />}
      {MULTIPLAYER && <Route path="/join/:code" component={JoinGame} />}
      {MULTIPLAYER && <Route path="/room/:code" component={Room} />}
      {MULTIPLAYER && PUB_MODE && <Route path="/room/:code/screen" component={PubScreen} />}
      <Route path="/privacy" component={Privacy} />
      <Route path="/admin" component={Admin} />
      <Route path="/admin/staging" component={AdminStaging} />
      <Route path="/admin/questions" component={AdminQuestions} />
      <Route path="/admin/disputes" component={AdminDisputes} />
      <Route path="/admin/settings" component={AdminSettings} />
      <Route path="/admin/quality-sweep" component={AdminQualitySweep} />
      <Route component={NotFound} />
    </Switch>
  );
}

function App() {
  usePreloadNextPages();

  return (
    <QueryClientProvider client={queryClient}>
      <GameProvider>
        <div className="min-h-screen bg-background text-foreground font-sans selection:bg-primary selection:text-primary-foreground">
          <Suspense fallback={<BootScreen />}>
            <Router />
          </Suspense>
          <Toaster />
          <Sonner theme="dark" />
        </div>
      </GameProvider>
    </QueryClientProvider>
  );
}

export default App;
