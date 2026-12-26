# Modern Trivia

Modern Trivia is a browser-based multiplayer trivia party game designed for local teams (2-6 teams) playing together. It features automatic answer verification with fuzzy matching, a comprehensive scoring system, and 200 built-in trivia questions with Canadian-focused content and global general knowledge.

## Project Origins and Commentary

This project was created using ChatGPT, Replit, and Codex. The original prototype was designed by ChatGPT and built in Replit using the App Connector, and the initial README was created using Codex.

Ongoing development uses AI coding agents working concurrently: **Claude Code**, **Codex**, and **Antigravity**. Each agent reads from `AGENTS.md` / `CLAUDE.md` (kept in sync) for shared operating rules. The app was hosted on Replit until it moved to Railway in 2026 (STE-219).

## Features

### Game Features

- **Team-Based Gameplay**: 2-6 teams with custom names
- **200 Trivia Questions**: Organized by category, difficulty, and regional focus
- **Category Selection**: Filter by Geography, Science, History, Music, and more, or select "All"
- **Intelligent Answer Verification**: Fuzzy matching with 80% similarity threshold
  - Handles punctuation, articles, number words, and case-insensitivity
- **Difficulty-Based Scoring**:
  - Easy questions: ±1 point
  - Medium questions: ±2 points
  - Hard questions: ±3 points
- **Round System**: Teams rotate after every 4 questions, with round score displays
- **Pub mode**: up to 20 people answer at once on their phones, with a shared screen for a laptop or TV (see `docs/guides/pub_mode.md`)
- **State Machine Architecture**: Ensures consistent game flow (see `docs/guides/game_state_machine.md`)

### Authentication & Admin Features

- **Google sign-in**: any Google account can sign in as a player; admin rights come from the `admin_roles` table
- **Dispute System**: Challenge question answers with explanations during gameplay
- **Admin Panel**:
  - Add, edit, and delete custom questions (stored in local storage)
  - View and manage dispute logs (requires admin role)
  - Grant/revoke admin roles
- **Role-Based Access Control**: Admin-only features protected by database roles

### User Experience

- **Responsive Design**: Mobile-friendly interface with Tailwind CSS
- **Smooth Animations**: Framer Motion transitions throughout
- **Modern UI**: Radix UI components with accessible, polished design
- **Custom Questions**: Add your own questions via the admin panel

## Tech Stack

### Frontend

- **React 19** with TypeScript
- **Vite** for fast development and optimized builds
- **Tailwind CSS v4** for styling
- **Radix UI** component library
- **Framer Motion** for animations
- **React Query** (@tanstack/react-query) for server state management
- **Wouter** for lightweight routing
- **React Hook Form** + **Zod** for form validation

### Backend

- **Node.js 22** with TypeScript
- **Express.js** web framework
- **Drizzle ORM** for type-safe database queries
- **PostgreSQL 16** database
- **Google sign-in** (OpenID Connect via `openid-client`) for authentication
- **Express Session** with PostgreSQL session store

### Libraries & Utilities

- **string-similarity** for fuzzy answer matching
- **canvas-confetti** for celebration effects
- **Lucide React** for icons

## Getting Started

### Prerequisites

- **Node.js 22** (see `.nvmrc`)
- **PostgreSQL database**
- **npm** or **yarn**

### Environment Variables

Use `.env.example` as the template, then create your local `.env`:

```bash
cp .env.example .env
```

- Never commit `.env` files or real API keys.
- Store production values in Railway service variables (see `docs/guides/railway_deployment.md`).

Required variables:

```bash
DATABASE_URL=postgresql://user:password@host:port/database
SESSION_SECRET=your-session-secret-here  # Generate with: openssl rand -hex 32
GOOGLE_CLIENT_ID=...      # Google OAuth web client (needed for sign-in)
GOOGLE_CLIENT_SECRET=...
```

Optional variables:

```bash
PORT=5000
PUBLIC_URL=http://localhost:5000   # required in production
LINEAR_API_KEY=your-linear-api-key-here
AI_INTEGRATIONS_OPENAI_API_KEY=...
```

### Install

```bash
npm install
```

### Database Setup

1. Provision a PostgreSQL instance (local, Railway, Neon, etc.).
2. Verify connectivity:

```bash
npm run db:check
```

3. Push the database schema:

```bash
npm run db:push
```

This creates the required tables:

- `sessions` - Session storage
- `users` - User accounts
- `disputes` - Question dispute logs
- `admin_roles` - Admin access control
- `app_config` - Admin configuration values

### Development

Run the Express API and Vite client together:

```bash
npm run dev
```

The app serves on `http://localhost:5000` by default.

For client-only development (UI work):

```bash
npm run dev:client
```

### Production Build

```bash
npm run build
npm start
```

The build process:

1. Compiles the React app with Vite → `dist/public/`
2. Bundles the Express server with esbuild → `dist/index.cjs`
3. Optimizes and minifies for production

### Quality loop

Two free checks, with no AI calls ([guide](docs/guides/quality_loop.md)):

```bash
npm run eval:marking   # does the game accept fair answers and refuse wrong ones?
npm run check:rules    # does any live question break a basic rule?
```

### Question Quality Audit

Run the static audit on a question file (`--input <file>`; the default is the old bundled set, not the live library):

```bash
npm run audit:questions
```

This generates:

- `reports/question-quality-report.json`
- `reports/question-quality-report.md`

For CI-style enforcement (fail if any high-severity findings are detected):

```bash
npm run audit:questions:strict
```

## Project Structure

```
Modern-Trivia/
├── client/              # React frontend application
│   └── src/
│       ├── components/  # UI components (including shadcn/ui library)
│       ├── hooks/       # Custom React hooks (auth, admin, disputes)
│       ├── lib/         # Utilities, store, questions.json (200 questions)
│       └── pages/       # Route pages (Home, Game, Admin)
├── server/              # Express backend
│   ├── index.ts         # Main server setup
│   ├── routes.ts        # API routes (disputes, admin)
│   ├── health.ts        # GET /health (Railway healthcheck)
│   └── auth/            # Google sign-in, sessions, email matching
├── shared/              # Shared code between client & server
│   ├── schema.ts        # Drizzle ORM database schema
│   └── models/          # User and session models
├── docs/
│   ├── PRODUCT_ROADMAP.md         # High-level roadmap
│   └── guides/
│       ├── game_state_machine.md  # Game state flow documentation
│       └── admin_setup.md         # Admin role setup instructions
└── script/
    └── build.ts         # Production build script
```

## Game Flow

The game follows a state machine pattern with these states:

1. **SETUP** → Add teams and configure game settings
2. **QUESTION** → Display question and accept team answer
3. **VERIFYING** → Normalize and compare answer (transient)
4. **REVEAL** → Show result and correct answer
5. **SCORE_UPDATE** → Apply points and rotate teams (transient)
6. **ROUND_SCORE** → Display scores after each complete round
7. **GAME_OVER** → Final scoreboard and winner announcement

See `docs/guides/game_state_machine.md` for detailed state transitions.

## Admin Setup

To grant admin access to users:

1. Ensure the user has logged in at least once (creates user record)
2. See `docs/guides/admin_setup.md` for instructions on granting admin roles
3. Admin users can:
   - View and clear dispute logs
   - Add/edit/delete custom questions
   - Grant/revoke admin roles for other users

## API Endpoints

### Authentication

- `GET /api/login` - Start Google sign-in (503 if Google credentials are not configured)
- `GET /api/callback` - Google redirect target; signs the user in and redirects to `/`
- `GET /api/logout` - Sign out and redirect to `/`
- `GET /api/auth/user` - Get current authenticated user
- `GET /health` - Healthcheck: 200 when the server is up and the database answers, 503 otherwise

### Disputes

- `POST /api/disputes` - Submit question dispute (public gameplay endpoint)
- `GET /api/disputes` - View all disputes (requires admin)
- `DELETE /api/disputes` - Clear all disputes (requires admin)

### Admin

- `POST /api/admin/grant` - Grant admin role (requires admin)
- `DELETE /api/admin/revoke/:userId` - Revoke admin role (requires admin)
- `GET /api/admin/check` - Check if current user is admin

## Questions Database

The game includes 200 built-in trivia questions organized by:

- **Categories**: Geography, Science, History, Music, Sports, Pop Culture, and more
- **Difficulty Levels**: Easy, Medium, Hard
- **Regional Tags**: Canada (CA), United States (US), Global
- **Content Pillars**:
  - **TimeCapsule**: Historical events and cultural moments
  - **GlobalEh**: International knowledge with Canadian perspective
  - **FreshPrints**: Recent events and modern culture
  - **GreatOutdoors**: Nature, geography, and wildlife

Questions are stored in `client/src/lib/questions.json` and can be supplemented with custom questions via the admin panel (stored in browser local storage).

## Deployment

Production runs on [Railway](https://railway.com) at https://superquestly.up.railway.app and deploys automatically from `main`. A `preview` environment with its own database is available for testing branches.

- **Build:** `npm run build`
- **Pre-deploy:** `npm run db:bootstrap` (creates the base schema only when the database is empty)
- **Start:** `npm run start` — applies pending SQL migrations (`runMigrations()`), then listens on `PORT` (5000)
- **Healthcheck:** `GET /health`

Full setup, variables, and runbooks: [`docs/guides/railway_deployment.md`](docs/guides/railway_deployment.md).

## Notes

- Custom questions added in the Admin panel are saved in browser local storage
- Players can submit disputes without signing in; dispute review and management require admin access
- Admin roles are managed in the PostgreSQL database
- Answer verification uses fuzzy matching with an 80% similarity threshold to handle minor typos and formatting differences
- `DATABASE_URL` and `SESSION_SECRET` are required to start the server; sign-in also needs `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and (in production) `PUBLIC_URL`

## License

MIT
