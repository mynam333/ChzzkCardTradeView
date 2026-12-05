import { NextFunction, Response } from 'express';
import jwt from 'jsonwebtoken';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../repositories', () => ({
  userRepository: {
    findById: vi.fn(),
    updateLastSeen: vi.fn()
  }
}));

vi.mock('../services/authSessionService', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/authSessionService')>(),
  getRequestSessionToken: vi.fn(),
  verifyAuthSessionToken: vi.fn()
}));

import { userRepository } from '../repositories';
import { SupabaseUserRepository } from '../repositories/supabase/user.repository';
import * as db from '../services/db';
import {
  AuthSessionLookupTimeoutError,
  InvalidAuthSessionError,
  getRequestSessionToken,
  verifyAuthSessionToken
} from '../services/authSessionService';
import { AuthenticatedRequest } from '../middlewares/admin';
import { __resetAuthCachesForTest, authMiddleware } from '../middlewares/auth';

const findUserById = vi.mocked(userRepository.findById);
const updateLastSeen = vi.mocked(userRepository.updateLastSeen);
const getSessionToken = vi.mocked(getRequestSessionToken);
const verifySessionToken = vi.mocked(verifyAuthSessionToken);

const createResponse = () => {
  const response = {
    status: vi.fn(),
    json: vi.fn(),
    setHeader: vi.fn()
  };
  response.status.mockReturnValue(response);
  response.json.mockReturnValue(response);
  return response as unknown as Response;
};

const runMiddleware = async () => {
  const request = { headers: {}, cookies: {} } as unknown as AuthenticatedRequest;
  const response = createResponse();
  const next = vi.fn() as NextFunction;
  await authMiddleware(request, response, next);
  return { request, response, next };
};

describe('authMiddleware session validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    __resetAuthCachesForTest();
    getSessionToken.mockReturnValue('session-token');
    verifySessionToken.mockResolvedValue({ id: 'user-1', jti: 'session-1' } as any);
    updateLastSeen.mockResolvedValue(undefined as never);
  });

  it('loads the current user only after the database session is validated', async () => {
    const user = { id: 'user-1', role: 'USER' };
    findUserById.mockResolvedValue(user as never);

    const { request, response, next } = await runMiddleware();

    expect(verifySessionToken).toHaveBeenCalledWith('session-token');
    expect(findUserById).toHaveBeenCalledWith('user-1');
    expect(request.user).toBe(user);
    expect(next).toHaveBeenCalledOnce();
    expect(response.status).not.toHaveBeenCalled();
  });

  it('fails closed when an expired user-cache entry cannot be refreshed', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-08-01T00:00:00.000Z'));
    findUserById.mockResolvedValueOnce({ id: 'user-1', role: 'USER' } as never);
    await runMiddleware();

    vi.setSystemTime(new Date('2026-08-01T00:00:16.000Z'));
    findUserById.mockRejectedValueOnce(new Error('AuthUserLookupTimeout'));
    const { response, next } = await runMiddleware();

    expect(next).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '3');
  });

  it.each([
    new InvalidAuthSessionError(),
    new jwt.TokenExpiredError('jwt expired', new Date()),
    new jwt.JsonWebTokenError('invalid signature')
  ])('rejects a confirmed invalid session before consulting a cached user (%s)', async (error) => {
    verifySessionToken.mockRejectedValueOnce(error);

    const { response, next } = await runMiddleware();

    expect(findUserById).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(401);
  });

  it('returns 401 for a confirmed missing user', async () => {
    findUserById.mockResolvedValueOnce(null);
    const { response, next } = await runMiddleware();
    expect(next).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(401);
  });

  it('distinguishes a missing Supabase row from a failed profile query', async () => {
    const failure = { code: 'PGRST003', message: 'connection pool timed out' };
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn()
        .mockResolvedValueOnce({ data: null, error: failure })
        .mockResolvedValueOnce({ data: null, error: null })
    };
    const client = vi.spyOn(db, 'getSupabaseClient').mockReturnValue({ from: () => query } as never);
    try {
      const repository = new SupabaseUserRepository();
      await expect(repository.findById('user-1')).rejects.toBe(failure);
      await expect(repository.findById('user-1')).resolves.toBeNull();
    } finally {
      client.mockRestore();
    }
  });

  it.each(['session', 'user'])('fails closed and retries after a %s database error', async (lookup) => {
    const failure = Object.assign(new Error('pool connection timeout'), { code: 'CONNECT_TIMEOUT' });
    if (lookup === 'session') verifySessionToken.mockRejectedValueOnce(failure);
    else findUserById.mockRejectedValueOnce(failure);
    const { response, next } = await runMiddleware();
    expect(next).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '3');
    findUserById.mockResolvedValueOnce({ id: 'user-1' } as never);
    expect((await runMiddleware()).next).toHaveBeenCalledOnce();
  });

  it('returns a retryable error when the session store cannot be checked in time', async () => {
    verifySessionToken.mockRejectedValueOnce(new AuthSessionLookupTimeoutError());

    const { response, next } = await runMiddleware();

    expect(findUserById).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
    expect(response.status).toHaveBeenCalledWith(503);
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '3');
  });
});
