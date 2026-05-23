import express from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ── Hoisted mocks ──────────────────────────────────────────────
const {
  mockGetHermesProfile,
  mockUpdateHermesProfile,
  mockGetPrimaryWebUIUser,
  mockFindById,
  mockGenerateToken,
} = vi.hoisted(() => ({
  mockGetHermesProfile: vi.fn(),
  mockUpdateHermesProfile: vi.fn(),
  mockGetPrimaryWebUIUser: vi.fn(),
  mockFindById: vi.fn(),
  mockGenerateToken: vi.fn(async () => 'mock-jwt-token'),
}));

vi.mock('@process/webserver/auth/repository/UserRepository', () => ({
  UserRepository: {
    hasUsers: vi.fn(),
    countUsers: vi.fn(),
    findByUsername: vi.fn(),
    updateLastLogin: vi.fn(),
    getSystemUser: vi.fn(),
    setSystemUserCredentials: vi.fn(),
    createUser: vi.fn(),
    findById: mockFindById,
    listUsers: vi.fn(),
    updatePassword: vi.fn(),
    updateUsername: vi.fn(),
    getHermesProfile: mockGetHermesProfile,
    updateHermesProfile: mockUpdateHermesProfile,
    getPrimaryWebUIUser: mockGetPrimaryWebUIUser,
  },
}));

vi.mock('@process/webserver/auth/service/AuthService', () => ({
  AuthService: {
    constantTimeVerify: vi.fn(),
    generateToken: mockGenerateToken,
    blacklistToken: vi.fn(),
    hashPassword: vi.fn(),
    validatePassword: vi.fn(),
  },
}));

vi.mock('@process/webserver/auth/middleware/TokenMiddleware', () => ({
  TokenUtils: {
    extractFromRequest: vi.fn(),
  },
  createAuthMiddleware: vi.fn(() => vi.fn((_req: express.Request, _res: express.Response, next: express.NextFunction) => next())),
}));

vi.mock('@process/bridge/webuiQR', () => ({
  verifyQRTokenDirect: vi.fn(),
}));

vi.mock('@process/webserver/middleware/errorHandler', () => ({
  createAppError: vi.fn((message: string, status: number) => ({ message, status })),
}));

const passThroughMiddleware = (
  _req: express.Request,
  _res: express.Response,
  next: express.NextFunction
) => next();

vi.mock('@process/webserver/middleware/security', () => ({
  authRateLimiter: passThroughMiddleware,
  authenticatedActionLimiter: passThroughMiddleware,
  apiRateLimiter: passThroughMiddleware,
}));

vi.mock('@process/webserver/config/constants', () => ({
  AUTH_CONFIG: {
    COOKIE: { NAME: 'auth' },
    TOKEN: { COOKIE_MAX_AGE: 3600000 },
  },
  getCookieOptions: vi.fn(() => ({})),
}));

// ── Helpers ────────────────────────────────────────────────────

function makeRes(): any {
  const res: any = {
    json: vi.fn(() => res),
    status: vi.fn(() => res),
    cookie: vi.fn(() => res),
    clearCookie: vi.fn(() => res),
  };
  return res;
}

function makeReq(overrides: Record<string, any> = {}): express.Request {
  return {
    body: {},
    params: {},
    user: { userId: 'admin_user', username: 'admin' },
    ...overrides,
  } as unknown as express.Request;
}

async function waitForAssertion(assertion: () => void, maxMs = 2000): Promise<void> {
  let lastError: unknown;
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    try {
      assertion();
      return;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  throw lastError;
}

/** Extract the route handler (last handler in the stack) from the express app */
function getHandler(app: express.Express, method: string, path: string): express.RequestHandler {
  const layer = app.router.stack.find(
    (entry: any) => entry.route?.path === path && entry.route?.methods?.[method]
  );
  if (!layer?.route) throw new Error(`Route ${method.toUpperCase()} ${path} not found`);
  const stack = layer.route.stack;
  // Return the last handler (the actual route handler, after middleware)
  return stack[stack.length - 1].handle;
}

/** Call handler directly — simulates authenticated user via req.user */
async function callHandler(
  handler: express.RequestHandler,
  reqOverrides: Record<string, any> = {}
) {
  const req = makeReq(reqOverrides);
  const res = makeRes();
  const next = vi.fn();

  // Call handler — may be sync or async
  const result = handler(req, res, next);
  if (result && typeof result.catch === 'function') {
    await result.catch(() => {}); // swallow unhandled rejections
  }

  return { req, res, next };
}

// ── Tests ──────────────────────────────────────────────────────

describe('registerAuthRoutes Hermes Profile endpoints', () => {
  let app: express.Express;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockGetPrimaryWebUIUser.mockResolvedValue({ id: 'admin_user', username: 'admin' });

    const { registerAuthRoutes } = await import('@process/webserver/routes/authRoutes');
    app = express();
    registerAuthRoutes(app);
  });

  // ── GET /api/auth/hermes-profile ───────────────────────────

  describe('GET /api/auth/hermes-profile', () => {
    it('returns the current user profile when set', async () => {
      mockGetHermesProfile.mockResolvedValue('alice');
      const handler = getHandler(app, 'get', '/api/auth/hermes-profile');

      const { res } = await callHandler(handler);

      await waitForAssertion(() => {
        expect(mockGetHermesProfile).toHaveBeenCalledWith('admin_user');
        expect(res.json).toHaveBeenCalledWith({ success: true, hermesProfile: 'alice' });
      });
    });

    it('returns null when no profile is set', async () => {
      mockGetHermesProfile.mockResolvedValue(null);
      const handler = getHandler(app, 'get', '/api/auth/hermes-profile');

      const { res } = await callHandler(handler);

      await waitForAssertion(() => {
        expect(res.json).toHaveBeenCalledWith({ success: true, hermesProfile: null });
      });
    });

    it('returns 401 when user is not authenticated', async () => {
      mockGetHermesProfile.mockResolvedValue(null);
      const handler = getHandler(app, 'get', '/api/auth/hermes-profile');

      const { res } = await callHandler(handler, { user: undefined });

      await waitForAssertion(() => {
        expect(res.status).toHaveBeenCalledWith(401);
      });
    });

    it('returns 500 when repository throws', async () => {
      mockGetHermesProfile.mockRejectedValue(new Error('db error'));
      const handler = getHandler(app, 'get', '/api/auth/hermes-profile');

      const { res } = await callHandler(handler);

      await waitForAssertion(() => {
        expect(res.status).toHaveBeenCalledWith(500);
      });
    });
  });

  // ── PUT /api/auth/hermes-profile ───────────────────────────

  describe('PUT /api/auth/hermes-profile', () => {
    it('updates profile with a valid name and re-issues token', async () => {
      mockUpdateHermesProfile.mockResolvedValue(undefined);
      mockFindById.mockResolvedValue({ id: 'admin_user', username: 'admin', hermes_profile: 'alice' });
      const handler = getHandler(app, 'put', '/api/auth/hermes-profile');

      const { res } = await callHandler(handler, { body: { hermesProfile: 'alice' } });

      await waitForAssertion(() => {
        expect(mockUpdateHermesProfile).toHaveBeenCalledWith('admin_user', 'alice');
        expect(mockGenerateToken).toHaveBeenCalled();
        expect(res.cookie).toHaveBeenCalled();
        expect(res.json).toHaveBeenCalledWith(
          expect.objectContaining({ success: true, hermesProfile: 'alice' })
        );
      });
    });

    it('clears profile when hermesProfile is null', async () => {
      mockUpdateHermesProfile.mockResolvedValue(undefined);
      mockFindById.mockResolvedValue({ id: 'admin_user', username: 'admin' });
      const handler = getHandler(app, 'put', '/api/auth/hermes-profile');

      const { res } = await callHandler(handler, { body: { hermesProfile: null } });

      await waitForAssertion(() => {
        expect(mockUpdateHermesProfile).toHaveBeenCalledWith('admin_user', null);
      });
    });

    it('clears profile when hermesProfile is whitespace-only', async () => {
      mockUpdateHermesProfile.mockResolvedValue(undefined);
      mockFindById.mockResolvedValue({ id: 'admin_user', username: 'admin' });
      const handler = getHandler(app, 'put', '/api/auth/hermes-profile');

      const { res } = await callHandler(handler, { body: { hermesProfile: '   ' } });

      await waitForAssertion(() => {
        expect(mockUpdateHermesProfile).toHaveBeenCalledWith('admin_user', null);
      });
    });

    it('rejects absolute paths', async () => {
      const handler = getHandler(app, 'put', '/api/auth/hermes-profile');
      const { res } = await callHandler(handler, { body: { hermesProfile: '/etc/passwd' } });

      await waitForAssertion(() => {
        expect(res.status).toHaveBeenCalledWith(400);
        expect(res.json).toHaveBeenCalledWith(
          expect.objectContaining({ message: expect.stringContaining('absolute path') })
        );
        expect(mockUpdateHermesProfile).not.toHaveBeenCalled();
      });
    });

    it('rejects path traversal with ..', async () => {
      const handler = getHandler(app, 'put', '/api/auth/hermes-profile');
      const { res } = await callHandler(handler, { body: { hermesProfile: '../../../etc' } });

      await waitForAssertion(() => {
        expect(res.status).toHaveBeenCalledWith(400);
        expect(mockUpdateHermesProfile).not.toHaveBeenCalled();
      });
    });

    it('rejects profile names with special characters', async () => {
      const handler = getHandler(app, 'put', '/api/auth/hermes-profile');
      const { res } = await callHandler(handler, { body: { hermesProfile: 'user;rm -rf /' } });

      await waitForAssertion(() => {
        expect(res.status).toHaveBeenCalledWith(400);
        expect(mockUpdateHermesProfile).not.toHaveBeenCalled();
      });
    });

    it('rejects profile names exceeding 64 characters', async () => {
      const handler = getHandler(app, 'put', '/api/auth/hermes-profile');
      const { res } = await callHandler(handler, { body: { hermesProfile: 'a'.repeat(65) } });

      await waitForAssertion(() => {
        expect(res.status).toHaveBeenCalledWith(400);
        expect(mockUpdateHermesProfile).not.toHaveBeenCalled();
      });
    });

    it('accepts profile names with dots, hyphens, underscores', async () => {
      mockUpdateHermesProfile.mockResolvedValue(undefined);
      mockFindById.mockResolvedValue({ id: 'admin_user', username: 'admin' });
      const handler = getHandler(app, 'put', '/api/auth/hermes-profile');

      const { res } = await callHandler(handler, { body: { hermesProfile: 'my-profile_v2.0' } });

      await waitForAssertion(() => {
        expect(mockUpdateHermesProfile).toHaveBeenCalledWith('admin_user', 'my-profile_v2.0');
      });
    });

    it('rejects non-string, non-null values', async () => {
      const handler = getHandler(app, 'put', '/api/auth/hermes-profile');
      const { res } = await callHandler(handler, { body: { hermesProfile: 123 } });

      await waitForAssertion(() => {
        expect(res.status).toHaveBeenCalledWith(400);
        expect(mockUpdateHermesProfile).not.toHaveBeenCalled();
      });
    });
  });

  // ── Admin GET /api/auth/users/:userId/hermes-profile ──────

  describe('GET /api/auth/users/:userId/hermes-profile (admin)', () => {
    it('returns profile when requester is admin', async () => {
      mockGetHermesProfile.mockResolvedValue('bob');
      const handler = getHandler(app, 'get', '/api/auth/users/:userId/hermes-profile');

      const { res } = await callHandler(handler, { params: { userId: 'other_user' } });

      await waitForAssertion(() => {
        expect(mockGetHermesProfile).toHaveBeenCalledWith('other_user');
        expect(res.json).toHaveBeenCalledWith({ success: true, hermesProfile: 'bob' });
      });
    });

    it('returns 403 when requester is not admin', async () => {
      const handler = getHandler(app, 'get', '/api/auth/users/:userId/hermes-profile');
      const { res } = await callHandler(handler, {
        params: { userId: 'other_user' },
        user: { userId: 'regular_user', username: 'regular' },
      });

      await waitForAssertion(() => {
        expect(res.status).toHaveBeenCalledWith(403);
        expect(mockGetHermesProfile).not.toHaveBeenCalled();
      });
    });

    it('returns 403 when getPrimaryWebUIUser throws', async () => {
      mockGetPrimaryWebUIUser.mockRejectedValue(new Error('db error'));
      const handler = getHandler(app, 'get', '/api/auth/users/:userId/hermes-profile');

      const { res } = await callHandler(handler, { params: { userId: 'other_user' } });

      await waitForAssertion(() => {
        expect(res.status).toHaveBeenCalledWith(403);
      });
    });
  });

  // ── Admin PUT /api/auth/users/:userId/hermes-profile ──────

  describe('PUT /api/auth/users/:userId/hermes-profile (admin)', () => {
    it('updates profile when requester is admin', async () => {
      mockUpdateHermesProfile.mockResolvedValue(undefined);
      const handler = getHandler(app, 'put', '/api/auth/users/:userId/hermes-profile');

      const { res } = await callHandler(handler, {
        params: { userId: 'other_user' },
        body: { hermesProfile: 'bob' },
      });

      await waitForAssertion(() => {
        expect(mockUpdateHermesProfile).toHaveBeenCalledWith('other_user', 'bob');
        expect(res.json).toHaveBeenCalledWith({ success: true, hermesProfile: 'bob' });
      });
    });

    it('returns 403 when requester is not admin', async () => {
      const handler = getHandler(app, 'put', '/api/auth/users/:userId/hermes-profile');
      const { res } = await callHandler(handler, {
        params: { userId: 'other_user' },
        body: { hermesProfile: 'bob' },
        user: { userId: 'regular_user', username: 'regular' },
      });

      await waitForAssertion(() => {
        expect(res.status).toHaveBeenCalledWith(403);
        expect(mockUpdateHermesProfile).not.toHaveBeenCalled();
      });
    });

    it('validates profile name even for admin requests', async () => {
      const handler = getHandler(app, 'put', '/api/auth/users/:userId/hermes-profile');
      const { res } = await callHandler(handler, {
        params: { userId: 'other_user' },
        body: { hermesProfile: '/etc/passwd' },
      });

      await waitForAssertion(() => {
        expect(res.status).toHaveBeenCalledWith(400);
        expect(mockUpdateHermesProfile).not.toHaveBeenCalled();
      });
    });
  });
});
