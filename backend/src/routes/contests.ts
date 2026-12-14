import { Router, type RequestHandler } from 'express';
import { adminMiddleware, type AuthenticatedRequest } from '../middlewares/admin';
import { banCheckMiddleware } from '../middlewares/banCheck';
import { accountInteractionRestrictionMiddleware } from '../middlewares/accountInteractionRestriction';
import { rateLimit } from '../middlewares/rateLimit';
import { publishRealtimeEvent } from '../services/realtimeStream';
import { contestImageMultipart, getContestImage, uploadContestImage } from '../controllers/contestImagesController';
import * as contest from '../services/contests';

function handle(work: (req: AuthenticatedRequest, userId: string) => Promise<unknown>): RequestHandler {
  return async (req: AuthenticatedRequest, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!req.user) return res.status(401).json({ message: '로그인이 필요합니다.' });
    try {
      return res.json(await work(req, req.user.id));
    } catch (error) {
      if (error instanceof contest.ContestError) return res.status(error.status).json({ message: error.message });
      console.error('[contests]', error);
      return res.status(500).json({ message: '공모전 정보를 처리하지 못했습니다.' });
    }
  };
}

// Only the menu state is public. Entries, dates and judging data use the authenticated router.
let pendingMenu: ReturnType<typeof contest.contestMenuStatus> | undefined;
export const getContestMenu: RequestHandler = async (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const pending = pendingMenu ??= contest.contestMenuStatus();
  try {
    const { active, startsInMs } = await pending;
    res.json({ active, startsInMs: startsInMs !== null && startsInMs < 60_000 ? startsInMs : null });
  } catch (error) {
    next(error);
  } finally {
    if (pendingMenu === pending) pendingMenu = undefined;
  }
};

function menuChange(work: (req: AuthenticatedRequest) => Promise<unknown>) {
  return handle(async req => {
    const result = await work(req);
    pendingMenu = undefined;
    publishRealtimeEvent('contests');
    return result;
  });
}

const change = [accountInteractionRestrictionMiddleware,
  rateLimit({ windowMs: 60_000, max: 120, key: 'contest-change', keyByUser: true })];
export const contestRouter = Router();
contestRouter.use(banCheckMiddleware);
contestRouter.get('/', handle(() => contest.listContests()));
contestRouter.get('/:id', handle((r, u) => contest.publicContestDetail(r.params.id, u)));
contestRouter.post('/:id/images', accountInteractionRestrictionMiddleware,
  rateLimit({ windowMs: 60_000, max: 50, key: 'contest-upload', keyByUser: true }),
  contestImageMultipart, uploadContestImage);
contestRouter.get('/:id/images/:owner/:file', getContestImage);
contestRouter.put('/:id/entry', ...change, handle((r, u) => contest.submitEntry(r.params.id, u, r.body ?? {})));
contestRouter.delete('/:id/entry', ...change, handle((r, u) => contest.withdrawEntry(r.params.id, u)));
contestRouter.post('/:id/entries/:entry/:action', ...change,
  handle((r, u) => contest.interact(r.params.id, r.params.entry, u, r.params.action, r.body ?? {})));

export const contestAdminRouter = Router();
contestAdminRouter.use(adminMiddleware);
contestAdminRouter.get('/', handle(() => contest.listContests()));
contestAdminRouter.get('/:id', handle(r => contest.adminContestDetail(r.params.id)));
contestAdminRouter.post('/', menuChange(r => contest.saveContest(r.body ?? {})));
contestAdminRouter.put('/:id', menuChange(r => contest.saveContest(r.body ?? {}, r.params.id)));
contestAdminRouter.post('/:id/close', menuChange(r => contest.closeContest(r.params.id)));
contestAdminRouter.post('/:id/review', handle(r => contest.reviewEntry(r.params.id, r.body ?? {})));
contestAdminRouter.post('/:id/schedule', handle(r => contest.scheduleVoting(r.params.id, r.body ?? {})));
contestAdminRouter.post('/:id/publish', handle(r => contest.publishWinners(r.params.id, r.body ?? {})));
