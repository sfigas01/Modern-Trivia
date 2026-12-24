import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import type { Request, RequestHandler } from 'express';
import type { AuthenticatedRequest } from '../types';

export const generalLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 100,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Too many requests, please try again later.' },
  keyGenerator: (req: Request) => ipKeyGenerator(req.ip ?? 'unknown'),
});

export const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: {
    message: 'AI analysis rate limit exceeded. Please wait before trying again.',
  },
  keyGenerator: (req: Request) => {
    const userId = (req as AuthenticatedRequest).user?.claims?.sub;
    if (userId) return userId;
    return ipKeyGenerator(req.ip ?? 'unknown');
  },
});

/** Requests a minute for one player token. Polling every 2 seconds uses 30. */
export const ROOM_PLAYER_LIMIT = 100;

/**
 * Room requests a minute for one address, across every player token on it. Two
 * full 20-player rooms polling every 2 seconds use 1,200, plus their actions.
 */
export const ROOM_ADDRESS_LIMIT = 1500;

// The shape routes.rooms.ts issues: 32 random bytes as base64url. Anything else
// can't be a real token, so it stays on the per-address general limit.
const PLAYER_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const ROOM_PATH_PATTERN = /^\/rooms\/[^/]+(?:\/|$)/i;
// Joining needs no token, so honoring one here would only let a made-up token
// raise the limit on guessing room codes.
const ROOM_JOIN_PATH_PATTERN = /^\/rooms\/[^/]+(?:\/pub)?\/join\/?$/i;

const roomPlayerLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: ROOM_PLAYER_LIMIT,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Too many requests, please try again later.' },
  keyGenerator: (req: Request) => req.get('X-Player-Token') ?? 'unknown',
});

const roomAddressLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: ROOM_ADDRESS_LIMIT,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Too many requests, please try again later.' },
  keyGenerator: (req: Request) => ipKeyGenerator(req.ip ?? 'unknown'),
});

function isRoomPlayerRequest(req: Request): boolean {
  return (
    ROOM_PATH_PATTERN.test(req.path) &&
    !ROOM_JOIN_PATH_PATTERN.test(req.path) &&
    PLAYER_TOKEN_PATTERN.test(req.get('X-Player-Token') ?? '')
  );
}

/**
 * Rate limit for everything under `/api` (mount it there). Players in a room
 * often share one address (a home or pub Wi-Fi), so their requests count per
 * player token (STE-335). The token isn't verified here, so a higher
 * per-address ceiling still stops a client that invents tokens. The token is
 * checked first so that one runaway phone, once refused, stops using up the
 * ceiling its neighbours share.
 */
export const apiLimiter: RequestHandler = (req, res, next) => {
  if (!isRoomPlayerRequest(req)) return generalLimiter(req, res, next);

  return roomPlayerLimiter(req, res, (error?: unknown) => {
    if (error) return next(error);
    return roomAddressLimiter(req, res, next);
  });
};
