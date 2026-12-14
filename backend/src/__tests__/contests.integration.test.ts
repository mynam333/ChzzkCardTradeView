import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveContestImage } from '../services/contestImages';
import {
  adminContestDetail, closeContest, contestMenuStatus, interact, listContests, publicContestDetail, publishWinners,
  reviewEntry, saveContest, scheduleVoting, submitEntry, withdrawEntry
} from '../services/contests';
import { __setSqliteDbForTest } from '../services/db';

const day = 86_400_000;
const opens = Date.parse('2027-01-01T00:00:00+09:00');
const closes = opens + day;
const voteStart = closes + day;
const voteEnd = voteStart + 3 * day;
const settings = {
  title: '새해 공모전', description: '두 종류까지 접수합니다.',
  submit_start: opens, submit_end: closes, pack_limit: 2,
  awards: [
    { name: '대상', prize: '티켓 10장', seats: 1, special: false },
    { name: '특별상', prize: '티켓 1장', seats: 2, special: true }
  ]
};
const schedule = { vote_start: voteStart, vote_end: voteEnd, vote_limit: 2 };
const artists = ['alice', 'bob', 'claire', 'dan', 'eve'];

describe('스티커 공모전', () => {
  let db: Database.Database;
  let dir: string;
  let id: string;
  let now: number;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'contest-test-'));
    vi.stubEnv('UPLOADS_DIR', path.join(dir, 'uploads'));
    db = new Database(':memory:');
    db.exec(readFileSync(path.join(__dirname, '../../../init-db.sql'), 'utf8'));
    db.pragma('foreign_keys = ON');
    __setSqliteDbForTest(db);
    const insert = db.prepare('INSERT INTO users (id,username) VALUES (?,?)');
    for (const user of [...artists, 'one', 'two', 'three']) insert.run(user, user);
    now = opens - 1;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    id = (await saveContest(settings)).id;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    __setSqliteDbForTest(null);
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  async function draft(user: string) {
    const saved = await saveContestImage(id, user, { webp: Buffer.from(user) }, settings.pack_limit, async () => []);
    if (!saved) throw new Error('Could not store the test image');
    return {
      name: user + ' 팩', description: '첫 작품', owns_rights: true, agrees_to_use: true,
      stickers: [{ id: 'moon', name: '달', image_url: saved.image_url }]
    };
  }

  async function openReview() {
    now = opens;
    for (const user of artists) await submitEntry(id, user, await draft(user));
    now = closes;
    const entries = (await adminContestDetail(id)).entries;
    return artists.map(user => entries.find(e => e.user_id === user)!.id);
  }

  async function openVoting(limit = 2) {
    const ids = await openReview();
    for (const entry_id of ids) await reviewEntry(id, { entry_id, status: 'approved' });
    await scheduleVoting(id, { ...schedule, vote_limit: limit });
    now = voteStart;
    return ids;
  }

  const vote = (entry: string, user: string) => interact(id, entry, user, 'vote', { active: true });
  const view = (entry: string, user: string) => interact(id, entry, user, 'view', {});
  const react = (entry: string, user: string, emoji: string | null) => interact(id, entry, user, 'reaction', { emoji });

  function notices(event: 'review' | 'schedule' | 'result') {
    return db.prepare(`SELECT id, user_id, title || ' ' || COALESCE(body, '') AS message, link, is_read
      FROM notifications WHERE group_key = ? ORDER BY user_id`).all(`contest:${id}:${event}`) as {
      id: number; user_id: string; message: string; link: string; is_read: number;
    }[];
  }

  it('shows the menu from opening through publication until every overlapping contest is explicitly closed', async () => {
    const other = await saveContest({ ...settings, title: '두 번째 공모전', submit_start: voteEnd + 1, submit_end: voteEnd + day });
    expect(await contestMenuStatus()).toEqual({ active: false, startsInMs: 1 });
    now = opens;
    expect((await contestMenuStatus()).active).toBe(true);
    const ids = await openReview();
    expect((await contestMenuStatus()).active).toBe(true);
    for (const entry_id of ids) await reviewEntry(id, { entry_id, status: 'approved' });
    await scheduleVoting(id, schedule);
    expect((await contestMenuStatus()).active).toBe(true);
    now = voteStart;
    expect((await contestMenuStatus()).active).toBe(true);
    now = voteEnd;
    expect((await contestMenuStatus()).active).toBe(true);
    await expect(closeContest(id)).rejects.toMatchObject({ status: 409 });
    await publishWinners(id, { winners: [{ award_index: 0, entry_id: ids[0] }] });
    expect((await contestMenuStatus()).active).toBe(true);
    now++;
    await closeContest(id);
    expect((await contestMenuStatus()).active).toBe(true);

    id = other.id;
    await submitEntry(id, 'alice', await draft('alice'));
    now = voteEnd + day;
    const [entry] = (await adminContestDetail(id)).entries;
    await reviewEntry(id, { entry_id: entry.id, status: 'approved' });
    await scheduleVoting(id, { vote_start: now, vote_end: now + day, vote_limit: 1 });
    now += day;
    expect((await contestMenuStatus()).active).toBe(true);
    await publishWinners(id, { winners: [{ award_index: 0, entry_id: entry.id }] });
    expect((await contestMenuStatus()).active).toBe(true);
    await closeContest(id);
    expect(await contestMenuStatus()).toEqual({ active: false, startsInMs: null });
  });

  it('keeps the review reason private and refreshes the same notification only for a changed decision', async () => {
    const [entry_id] = await openReview();
    const rejected = { entry_id, status: 'rejected', reason: '이미지에 개인정보가 포함되어 있습니다.' };
    await reviewEntry(id, rejected);
    const [first] = notices('review');
    expect(first).toMatchObject({ user_id: 'alice', link: `contests?id=${id}`, is_read: 0 });
    expect(first.message).toContain('반려');
    expect(first.message).toContain(rejected.reason);
    expect(db.prepare('SELECT user_id FROM notifications').all()).toEqual([{ user_id: 'alice' }]);

    db.prepare('UPDATE notifications SET is_read=1 WHERE id=?').run(first.id);
    await reviewEntry(id, rejected);
    expect(notices('review')).toEqual([{ ...first, is_read: 1 }]);
    await reviewEntry(id, { entry_id, status: 'approved' });
    expect(notices('review')).toEqual([{ ...first, message: expect.stringContaining('승인') }]);
    expect(notices('review')[0].message).not.toContain(rejected.reason);
  });

  it('sends the voting schedule and one personalized result per approved artist, combining multiple awards', async () => {
    const [a, b, ...others] = await openReview();
    for (const entry_id of [a, b]) await reviewEntry(id, { entry_id, status: 'approved' });
    for (const entry_id of others) await reviewEntry(id, { entry_id, status: 'rejected' });
    await scheduleVoting(id, schedule);
    const scheduled = notices('schedule');
    expect(scheduled.map(n => n.user_id)).toEqual(['alice', 'bob']);
    for (const n of scheduled) {
      expect(n.link).toBe(`contests?id=${id}`);
      expect(n.message).toMatch(/KST|한국 시간/);
    }
    now = voteEnd;
    const winners = settings.awards.map((_, award_index) => ({ award_index, entry_id: a }));
    expect(notices('result')).toEqual([]);
    await publishWinners(id, { winners });
    await expect(publishWinners(id, { winners })).rejects.toMatchObject({ status: 409 });
    const results = notices('result');
    expect(results.map(n => n.user_id)).toEqual(['alice', 'bob']);
    for (const n of results) expect(n.link).toBe(`contests?id=${id}`);
    for (const { name, prize } of settings.awards) {
      expect(results[0].message).toContain(name);
      expect(results[0].message).toContain(prize);
      expect(results[1].message).not.toContain(prize);
    }
  });

  it('rolls back publication when a notification cannot be stored and supports retry', async () => {
    const [entry_id] = await openVoting();
    now = voteEnd;
    const winners = [{ award_index: 0, entry_id }];
    db.exec(`CREATE TRIGGER fail_notice BEFORE INSERT ON notifications WHEN NEW.user_id = 'bob'
      BEGIN SELECT RAISE(ABORT, 'notice unavailable'); END`);
    await expect(publishWinners(id, { winners })).rejects.toThrow('notice unavailable');
    expect(notices('result')).toEqual([]);
    expect(await publicContestDetail(id, 'one')).toMatchObject({ contest: { phase: 'tally' }, winners: [] });
    db.exec('DROP TRIGGER fail_notice');
    await publishWinners(id, { winners });
    expect(notices('result').map(n => n.user_id)).toEqual(artists);
  });

  it('discards effects on submit and edit, and omits legacy effects from every contest view', async () => {
    now = opens;
    const pack = await draft('alice');
    const stored = () => (db.prepare('SELECT stickers_json FROM sticker_contest_entries').get() as { stickers_json: string }).stickers_json;
    for (const effect of ['hologram', 'frost']) {
      await submitEntry(id, 'alice', { ...pack, stickers: [{ ...pack.stickers[0], effect }] });
      expect(JSON.parse(stored())).toEqual(pack.stickers);
    }
    const legacy = JSON.stringify([{ ...pack.stickers[0], effect: 'neon' }]);
    db.prepare('UPDATE sticker_contest_entries SET stickers_json=?').run(legacy);
    expect((await publicContestDetail(id, 'alice')).mine?.stickers).toEqual(pack.stickers);
    const [entry] = (await adminContestDetail(id)).entries;
    expect(entry.stickers).toEqual(pack.stickers);
    now = closes;
    await reviewEntry(id, { entry_id: entry.id, status: 'approved' });
    await scheduleVoting(id, { ...schedule, vote_limit: 1 });
    now = voteStart;
    expect((await publicContestDetail(id, 'bob')).entries[0].stickers).toEqual(pack.stickers);
    expect(stored()).toBe(legacy);
  });

  it('requires both consents and enforces the current contest limit on submission and replacement', async () => {
    const pack = await draft('alice');
    expect((await listContests())[0]).toMatchObject({ phase: 'upcoming', awards: settings.awards });
    await expect(submitEntry(id, 'alice', pack)).rejects.toMatchObject({ status: 409 });
    now = opens;
    const sticker = pack.stickers[0];
    for (const override of [
      { owns_rights: false }, { agrees_to_use: undefined }, { owns_rights: 'true' },
      { name: ' ' }, { stickers: [{ ...sticker, name: '' }] },
      { stickers: ['a', 'b', 'c'].map(key => ({ ...sticker, id: key })) }
    ]) {
      await expect(submitEntry(id, 'alice', { ...pack, ...override })).rejects.toMatchObject({ status: 400 });
    }
    await expect(submitEntry(id, 'bob', pack)).rejects.toMatchObject({ status: 400 });
    await submitEntry(id, 'alice', pack);
    const original = (await publicContestDetail(id, 'alice')).mine!;
    expect(original).toMatchObject({ name: pack.name, description: pack.description, status: 'pending' });
    expect(await publicContestDetail(id, 'bob')).toMatchObject({ mine: null, entries: [], ranking: null });
    now++;
    await expect(submitEntry(id, 'alice', { ...pack, agrees_to_use: false })).rejects.toMatchObject({ status: 400 });
    const updated = { name: '달과 별', description: '수정본', stickers: [sticker, { ...sticker, id: 'star', name: '별' }] };
    await submitEntry(id, 'alice', { ...pack, ...updated });
    expect((await adminContestDetail(id)).entries[0].consented_at).toBe(now);
    expect((await publicContestDetail(id, 'alice')).mine).not.toHaveProperty('consented_at');
    expect((await publicContestDetail(id, 'alice')).mine).toMatchObject({ id: original.id, ...updated });
    expect(db.prepare('SELECT owns_rights, agrees_to_use, consented_at FROM sticker_contest_entries').all())
      .toEqual([{ owns_rights: 1, agrees_to_use: 1, consented_at: now }]);
    await expect(saveContest({ ...settings, pack_limit: 1 }, id)).rejects.toMatchObject({ status: 409 });
    await withdrawEntry(id, 'alice');
    expect((await publicContestDetail(id, 'alice')).mine).toBeNull();
    await submitEntry(id, 'alice', pack);
    now = closes;
    await expect(withdrawEntry(id, 'alice')).rejects.toMatchObject({ status: 409 });
    await expect(submitEntry(id, 'alice', pack)).rejects.toMatchObject({ status: 409 });
  });

  it('requires complete review and a valid ticket budget, then freezes the ballot and hides rejections', async () => {
    const [first, second, ...others] = await openReview();
    await reviewEntry(id, { entry_id: first, status: 'approved' });
    await expect(scheduleVoting(id, { ...schedule, vote_limit: 1 })).rejects.toMatchObject({ status: 409 });
    await reviewEntry(id, { entry_id: second, status: 'approved' });
    for (const entry_id of others) await reviewEntry(id, { entry_id, status: 'rejected', reason: '검수 사유' });
    await expect(scheduleVoting(id, { ...schedule, vote_limit: 3 })).rejects.toMatchObject({ status: 400 });
    await scheduleVoting(id, schedule);
    expect(await publicContestDetail(id, 'one')).toMatchObject({ contest: { phase: 'scheduled' }, entries: [] });
    await expect(reviewEntry(id, { entry_id: first, status: 'rejected' })).rejects.toMatchObject({ status: 409 });
    await expect(vote(first, 'one')).rejects.toMatchObject({ status: 409 });
    now = voteStart;
    const detail = await publicContestDetail(id, 'one');
    expect(detail.entries.map(e => e.id).sort()).toEqual([first, second].sort());
    expect(JSON.stringify(detail)).not.toContain('검수 사유');
    expect((await publicContestDetail(id, 'eve')).mine).toMatchObject({ status: 'rejected', reason: '검수 사유' });
    await expect(vote(others[0], 'one')).rejects.toMatchObject({ status: 404 });
  });

  it('spends a ticket once and never cancels or moves a confirmed vote', async () => {
    const [a, b, c] = await openVoting();
    await expect(vote(a, 'alice')).rejects.toMatchObject({ status: 403 });
    await vote(a, 'one');
    await expect(vote(a, 'one')).rejects.toMatchObject({ status: 409 });
    await expect(interact(id, a, 'one', 'vote', { active: false })).rejects.toMatchObject({ status: 409 });
    const attempts = await Promise.allSettled([vote(b, 'one'), vote(c, 'one')]);
    expect(attempts.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.find(r => r.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
    await react(a, 'one', '👍');
    await react(a, 'one', null);
    await view(a, 'one');
    const voted = (await publicContestDetail(id, 'one')).entries.filter(e => e.voted);
    expect(voted).toHaveLength(2);
    expect(voted.map(e => e.id)).toContain(a);
    expect((await publicContestDetail(id, 'two')).entries.some(e => e.voted)).toBe(false);
  });

  it('isolates ballots, artwork and limits between concurrent contests', async () => {
    const otherId = (await saveContest({ ...settings, title: '두 번째 공모전', pack_limit: 1 })).id;
    now = opens;
    const first = await draft('alice');
    await submitEntry(id, 'alice', first);
    await expect(submitEntry(otherId, 'alice', first)).rejects.toMatchObject({ status: 400 });
    const second = await saveContestImage(otherId, 'alice', { webp: Buffer.from('other') }, 1, async () => []);
    const art = { ...first.stickers[0], image_url: second!.image_url };
    await expect(submitEntry(otherId, 'alice', { ...first, stickers: [art, { ...art, id: 'extra' }] }))
      .rejects.toMatchObject({ status: 400 });
    await submitEntry(otherId, 'alice', { ...first, stickers: [art] });
    now = closes;
    const ballot = async (contest: string) => {
      const [entry] = (await adminContestDetail(contest)).entries;
      await reviewEntry(contest, { entry_id: entry.id, status: 'approved' });
      await scheduleVoting(contest, { ...schedule, vote_limit: 1 });
      return entry.id;
    };
    const a = await ballot(id);
    const b = await ballot(otherId);
    now = voteStart;
    await expect(vote(b, 'one')).rejects.toMatchObject({ status: 404 });
    await vote(a, 'one');
    await interact(otherId, b, 'one', 'vote', { active: true });
    expect((await publicContestDetail(id, 'one')).ranking).toEqual([{ entry_id: a, rank: 1, votes: 1 }]);
    expect((await publicContestDetail(otherId, 'one')).ranking).toEqual([{ entry_id: b, rank: 1, votes: 1 }]);
  });

  it('counts a distinct viewer and a delayed return once, keeps private metrics out of the gallery and ranks reactions by count', async () => {
    const ids = await openVoting(1);
    const [a] = ids;
    await view(a, 'one');
    await view(a, 'two');
    await view(a, 'one');
    const stats = async () => (await adminContestDetail(id)).entries.find(e => e.id === a);
    expect(await stats()).toMatchObject({ views: 2, revisits: 0 });
    now += 30 * 60_000;
    await view(a, 'one');
    await view(a, 'one');
    await interact(id, a, 'two', 'bookmark', { active: true });
    for (const entry of ids) await react(entry, 'one', '👩‍🎨');
    await react(a, 'two', '👍');
    await react(a, 'three', '❤');
    await react(a, 'three', '👩‍🎨');
    await expect(react(a, 'one', '👍👍')).rejects.toMatchObject({ status: 400 });
    const reactions = [{ emoji: '👩‍🎨', count: 2 }, { emoji: '👍', count: 1 }];
    expect(await stats()).toMatchObject({ views: 2, revisits: 1, bookmarks: 1, votes: 0, reactions });
    const detail = await publicContestDetail(id, 'one');
    expect(detail.entries.every(e => e.reaction === '👩‍🎨')).toBe(true);
    expect(detail.entries.find(e => e.id === a)).toMatchObject({ reactions, bookmarked: false });
    expect(JSON.stringify(detail.entries)).not.toMatch(/"(views|revisits|bookmarks|votes|user_id|consented_at)":/);
  });

  it('publishes only three vote counts, then omits the entire ranking exactly 24 hours before the deadline', async () => {
    const [a, b, c, d] = await openVoting();
    await vote(b, 'one');
    now++;
    await vote(a, 'one');
    await vote(a, 'two');
    now++;
    await vote(c, 'two');
    now = voteEnd - day - 1;
    const detail = await publicContestDetail(id, 'one');
    expect(detail.ranking?.slice(0, 3)).toEqual([
      { entry_id: a, rank: 1, votes: 2 }, { entry_id: b, rank: 2, votes: 1 }, { entry_id: c, rank: 3, votes: 1 }
    ]);
    expect(detail.ranking).toHaveLength(5);
    for (const row of detail.ranking!.slice(3)) expect(row).not.toHaveProperty('votes');
    now++;
    await vote(d, 'three');
    const hidden = await publicContestDetail(id, 'one');
    expect(hidden.ranking).toBeNull();
    expect(hidden.entries.map(e => e.id)).toEqual(detail.entries.map(e => e.id));
    expect(JSON.stringify(hidden)).not.toContain('"votes":');
    expect((await adminContestDetail(id)).entries.find(e => e.id === d)?.votes).toBe(1);
  });

  it('closes voting at the deadline and only publishes eligible selections within award capacities', async () => {
    const [a, b, c] = await openVoting();
    const first = { award_index: 0, entry_id: a };
    const special = { award_index: 1, entry_id: c };
    const winners = [first, special, { award_index: 1, entry_id: a }];
    await expect(publishWinners(id, { winners })).rejects.toMatchObject({ status: 409 });
    now = voteEnd;
    await expect(vote(a, 'one')).rejects.toMatchObject({ status: 409 });
    await expect(react(a, 'one', '👍')).rejects.toMatchObject({ status: 409 });
    expect(await publicContestDetail(id, 'one')).toMatchObject({ contest: { phase: 'tally' }, ranking: null, winners: [] });
    for (const invalid of [[], [first, { ...first, entry_id: b }], [special, special], [{ ...special, entry_id: 'missing' }]]) {
      await expect(publishWinners(id, { winners: invalid })).rejects.toMatchObject({ status: 400 });
    }
    await publishWinners(id, { winners });
    const published = await publicContestDetail(id, 'one');
    expect(published).toMatchObject({ contest: { phase: 'published' }, ranking: null, winners });
    expect(published.entries.map(e => e.id).sort()).toEqual([a, c].sort());
    await expect(publishWinners(id, { winners })).rejects.toMatchObject({ status: 409 });
  });
});
