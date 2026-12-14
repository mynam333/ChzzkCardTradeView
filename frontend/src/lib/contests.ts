import type { StickerImage } from './stickers';

export type ContestPhase = 'upcoming' | 'submission' | 'review' | 'scheduled' | 'voting' | 'tally' | 'published';
export type ContestAward = { name: string; seats: number; prize: string; special: boolean };
export type ContestSettings = {
  title: string;
  description: string;
  submit_start: number;
  submit_end: number;
  pack_limit: number;
  awards: ContestAward[];
};
export type Contest = ContestSettings & {
  id: string;
  phase: ContestPhase;
  vote_start: number | null;
  vote_end: number | null;
  vote_limit: number | null;
  published_at: number | null;
  closed_at: number | null;
};

export const contestNotificationEvent = 'chikapo:contest-notification';

export function selectContest(items: readonly Pick<Contest, 'id' | 'phase' | 'closed_at'>[], requested: string | null) {
  if (requested !== null) return items.find(c => c.id === requested)?.id;
  return (items.find(c => c.phase === 'voting' || c.phase === 'submission')
    ?? items.find(c => c.phase !== 'upcoming' && c.closed_at == null)
    ?? items[0])?.id;
}

export type ContestEntry = {
  id: string;
  name: string;
  description: string;
  author: string;
  stickers: StickerImage[];
};
export type MyEntry = ContestEntry & {
  status: 'pending' | 'approved' | 'rejected';
  reason: string;
};
export type PublicEntry = ContestEntry & {
  mine: boolean;
  voted: boolean;
  bookmarked: boolean;
  reaction: string | null;
  reactions: { emoji: string; count: number }[];
};
export type AdminEntry = MyEntry & {
  submitted_at: number;
  consented_at: number;
  user_id: string;
  votes: number;
  views: number;
  revisits: number;
  bookmarks: number;
  reactions: { emoji: string; count: number }[];
};
export type ContestWinner = { award_index: number; entry_id: string };
export type ContestRank = { entry_id: string; rank: number; votes?: number };
export type ContestDetail = {
  now: number;
  contest: Contest;
  mine: MyEntry | null;
  entries: PublicEntry[];
  ranking: ContestRank[] | null;
  winners: ContestWinner[];
};
export type AdminContestDetail = {
  now: number;
  contest: Contest;
  entries: AdminEntry[];
  winners: ContestWinner[];
};
