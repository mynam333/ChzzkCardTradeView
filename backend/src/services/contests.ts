import { createHash, randomUUID } from 'node:crypto';
import { contestDb, rows, write, type ContestQuery } from './contestDb';
import { contestOwner, verifyContestStickers } from './contestImages';
import { contestNotices, votingNotice, withContestNotifications } from './contestNotifications';
import type { NotificationRecipient } from '../repositories/interfaces';
import { stickerImage, type StickerImage } from './stickerPack';

type Award = { name: string; seats: number; prize: string; special: boolean };
type Winner = { award_index: number; entry_id: string };
type ContestRow = {
  id: string; title: string; description: string; submit_start: number; submit_end: number;
  pack_limit: number; awards_json: string; vote_start: number | null; vote_end: number | null;
  vote_limit: number | null; published_at: number | null; closed_at: number | null; winners_json: string | null;
};
type EntryRow = {
  id: string; user_id: string; author: string | null; name: string; description: string; stickers_json: string;
  submitted_at: number; consented_at: number; status: 'pending' | 'approved' | 'rejected'; reason: string;
};
type Input = Record<string, unknown>;
const DAY = 86_400_000;
const REVISIT = 30 * 60_000;
const CONSENT_VERSION = 1;
export class ContestError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

function check(value: unknown, message: string, status = 400): asserts value {
  if (!value) throw new ContestError(message, status);
}
function text(value: unknown, field: string, max: number, optional = false) {
  if (optional && value == null) return '';
  check(typeof value === 'string' && (optional || value.trim()) && value.trim().length <= max && !value.includes('\0'),
    `${field} 항목은 ${max}자 이내로 입력해야 합니다.`);
  return value.trim();
}
function integer(value: unknown, max: number, field: string, min = 1) {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max,
    `${field} 항목은 ${min} 이상 ${max} 이하의 정수여야 합니다.`);
  return value;
}
const timestamp = (value: unknown) => integer(value, 8640000000000000, '일시');
const optionalTime = (t: number | null) => t === null ? null : Number(t);
function settings(input: Input) {
  const title = text(input.title, '공모전 이름', 64);
  const description = text(input.description, '안내', 2000, true);
  const start = timestamp(input.submit_start);
  const end = timestamp(input.submit_end);
  check(start < end && end > Date.now(), '접수 종료 시각은 현재와 시작 시각보다 늦어야 합니다.');
  const limit = integer(input.pack_limit, 24, '팩당 스티커 수');
  check(Array.isArray(input.awards) && input.awards.length >= 1 && input.awards.length <= 20, '상은 1개에서 20개까지 등록할 수 있습니다.');
  const awards: Award[] = input.awards.map(a => ({
    name: text(a?.name, '상 이름', 40), seats: integer(a?.seats, 100, '수상 인원'),
    prize: text(a?.prize, '상품', 200), special: a?.special === true
  }));
  check(new Set(awards.map(a => a.name)).size === awards.length, '상 이름이 중복됩니다.');
  return { title, description, start, end, limit, awards };
}
function phase(c: ContestRow, now: number) {
  if (c.published_at !== null) return 'published';
  if (now < c.submit_start) return 'upcoming';
  if (now < c.submit_end) return 'submission';
  if (c.vote_start === null || c.vote_end === null) return 'review';
  if (now < c.vote_start) return 'scheduled';
  return now < c.vote_end ? 'voting' : 'tally';
}
function summary(c: ContestRow, now: number) {
  return {
    id: c.id, title: c.title, description: c.description, phase: phase(c, now),
    submit_start: Number(c.submit_start), submit_end: Number(c.submit_end), pack_limit: Number(c.pack_limit),
    awards: JSON.parse(c.awards_json) as Award[], vote_start: optionalTime(c.vote_start), vote_end: optionalTime(c.vote_end),
    vote_limit: optionalTime(c.vote_limit), published_at: optionalTime(c.published_at), closed_at: optionalTime(c.closed_at)
  };
}
const winnersOf = (c: ContestRow): Winner[] => c.published_at ? JSON.parse(c.winners_json || '[]') : [];
function* getContest(id: string, lock = false): ContestQuery<ContestRow> {
  const [row] = yield* rows<ContestRow>('SELECT * FROM sticker_contests WHERE id = ?' + (lock ? ' FOR UPDATE' : ''), id);
  check(row, '공모전을 찾을 수 없습니다.', 404);
  return row;
}
export function contestMenuStatus() {
  return contestDb(false, function* () {
    // Publication keeps the winners visible in navigation until an explicit close.
    const [row] = yield* rows<{ opens: number | null }>(
      'SELECT MIN(submit_start) AS opens FROM sticker_contests WHERE closed_at IS NULL'
    );
    const delay = row.opens === null ? null : Number(row.opens) - Date.now();
    return { active: delay !== null && delay <= 0, startsInMs: delay !== null && delay > 0 ? delay : null };
  });
}

export function closeContest(id: string) {
  return contestDb(true, function* () {
    const c = yield* getContest(id, true);
    check(c.published_at !== null, '수상작 발표 후에 공모전을 닫을 수 있습니다.', 409);
    if (c.closed_at === null) yield* write('UPDATE sticker_contests SET closed_at=? WHERE id=?', Date.now(), id);
    return { ok: true };
  });
}

export function listContests() {
  return contestDb(false, function* () {
    const result = yield* rows<ContestRow>('SELECT * FROM sticker_contests ORDER BY created_ms DESC, id');
    const now = Date.now();
    return result.map(row => summary(row, now));
  });
}

export function saveContest(input: Input, currentId?: string) {
  const { title, description, start, end, limit, awards } = settings(input);
  return contestDb(true, function* () {
    const id = currentId ?? randomUUID();
    if (currentId) {
      const c = yield* getContest(id, true);
      const now = Date.now();
      check(now < c.submit_end && now < end, '접수 종료 후에는 설정을 변경할 수 없습니다.', 409);
      check(now < c.submit_start || start === Number(c.submit_start), '접수 시작 시각은 변경할 수 없습니다.', 409);
      const larger = yield* rows('SELECT id FROM sticker_contest_entries WHERE contest_id = ? AND sticker_count > ? LIMIT 1', id, limit);
      check(!larger.length, '기존 제출작보다 적은 수로 제한할 수 없습니다.', 409);
      yield* write(`UPDATE sticker_contests SET title=?, description=?, submit_start=?, submit_end=?,
        pack_limit=?, awards_json=? WHERE id=?`, title, description, start, end, limit, JSON.stringify(awards), id);
    } else {
      yield* write(`INSERT INTO sticker_contests
        (id, title, description, submit_start, submit_end, pack_limit, awards_json, created_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, title, description, start, end, limit, JSON.stringify(awards), Date.now());
    }
    return { id };
  });
}
export function contestUploadLimit(id: string) {
  return contestDb(false, function* () {
    const c = yield* getContest(id);
    check(phase(c, Date.now()) === 'submission', '접수 기간이 아닙니다.', 409);
    return Number(c.pack_limit);
  });
}
export function submittedContestImages(id: string, owner: string) {
  return contestDb(false, function* () {
    const [entry] = yield* rows<EntryRow>('SELECT stickers_json FROM sticker_contest_entries WHERE contest_id=? AND owner_key=?', id, owner);
    return entry ? (JSON.parse(entry.stickers_json) as StickerImage[]).map(s => s.image_url) : [];
  });
}
export async function canReadContestImage(id: string, owner: string, file: string, userId: string, admin: boolean) {
  if (owner === contestOwner(id, userId)) return true;
  return contestDb(false, function* () {
    const [row] = yield* rows<ContestRow & { entry_id: string; status: string; stickers_json: string }>(`
      SELECT c.vote_start, c.published_at, c.winners_json, e.id AS entry_id, e.status, e.stickers_json
      FROM sticker_contests c JOIN sticker_contest_entries e ON e.contest_id=c.id
      WHERE c.id=? AND e.owner_key=?`, id, owner);
    if (!row) return false;
    if (!admin) {
      if (row.status !== 'approved' || !row.vote_start || Date.now() < row.vote_start) return false;
      if (row.published_at && !winnersOf(row).some(w => w.entry_id === row.entry_id)) return false;
    }
    return (JSON.parse(row.stickers_json) as StickerImage[]).some(s =>
      s.image_url.endsWith('/' + file) || (s.animated && s.image_url.replace(/\.webp$/, '-still.webp').endsWith('/' + file)));
  });
}

export async function submitEntry(id: string, user: string, input: Input) {
  check(input.owns_rights === true && input.agrees_to_use === true, '이미지 권리 보유와 수상 시 스티커 이용 동의가 모두 필요합니다.');
  const name = text(input.name, '스티커 팩 이름', 40);
  const description = text(input.description, '작품 설명', 500, true);
  const limit = await contestUploadLimit(id);
  check(Array.isArray(input.stickers) && input.stickers.length && input.stickers.length <= limit, `스티커는 1종에서 ${limit}종까지 제출할 수 있습니다.`);
  const stickers = await verifyContestStickers(id, user, input.stickers);
  check(stickers?.length, '직접 업로드한 이미지와 스티커 이름을 확인해야 합니다.');
  return contestDb(true, function* () {
    const c = yield* getContest(id, true);
    const now = Date.now();
    check(phase(c, now) === 'submission', '접수 기간이 아닙니다.', 409);
    check(stickers.length <= c.pack_limit, '스티커 수가 공모전 제한을 초과합니다.');
    const [previous] = yield* rows<EntryRow>('SELECT id FROM sticker_contest_entries WHERE contest_id=? AND user_id=?', id, user);
    const fields = [name, description, JSON.stringify(stickers), stickers.length, now, CONSENT_VERSION, now];
    if (previous) {
      yield* write(`UPDATE sticker_contest_entries SET name=?,description=?,stickers_json=?,sticker_count=?,
        submitted_at=?,consent_version=?,consented_at=?,owns_rights=1,agrees_to_use=1 WHERE id=?`, ...fields, previous.id);
    } else {
      yield* write(`INSERT INTO sticker_contest_entries (name,description,stickers_json,sticker_count,
        submitted_at,consent_version,consented_at,owns_rights,agrees_to_use,id,contest_id,user_id,owner_key,reason)
        VALUES (?,?,?,?,?,?,?,1,1,?,?,?,?,'')`, ...fields, randomUUID(), id, user, contestOwner(id, user));
    }
    return { ok: true };
  });
}
export function withdrawEntry(id: string, user: string) {
  return contestDb(true, function* () {
    const c = yield* getContest(id, true);
    check(phase(c, Date.now()) === 'submission', '접수 기간에만 취소할 수 있습니다.', 409);
    yield* write('DELETE FROM sticker_contest_entries WHERE contest_id=? AND user_id=?', id, user);
    return { ok: true };
  });
}

export function reviewEntry(id: string, input: Input) {
  return withContestNotifications(function* () {
    const c = yield* getContest(id, true);
    check(phase(c, Date.now()) === 'review', '검수 기간이 아닙니다.', 409);
    const entry = text(input.entry_id, '출품작', 36);
    check(input.status === 'approved' || input.status === 'rejected', '승인 또는 반려를 선택해야 합니다.');
    const reason = input.status === 'rejected' ? text(input.reason, '반려 사유', 300, true) : '';
    const [found] = yield* rows<EntryRow>('SELECT user_id,name,status,reason FROM sticker_contest_entries WHERE id=? AND contest_id=?', entry, id);
    check(found, '출품작을 찾을 수 없습니다.', 404);
    if (found.status === input.status && found.reason === reason) return [];
    yield* write('UPDATE sticker_contest_entries SET status=?,reason=? WHERE id=? AND contest_id=?', input.status, reason, entry, id);
    const approved = input.status === 'approved';
    const decision = approved ? '승인' : '반려';
    const body = `「${c.title}」에 제출하신 ‘${found.name}’ 스티커 팩이 ${decision}되었습니다.`
      + (reason ? ` 반려 사유는 다음과 같습니다. ${reason}` : '');
    return yield* contestNotices(id, 'review', `공모전 출품작 ${decision}`, [{ user_id: found.user_id, body }]);
  });
}

export function scheduleVoting(id: string, input: Input) {
  return withContestNotifications(function* () {
    const c = yield* getContest(id, true);
    const now = Date.now();
    check(phase(c, now) === 'review', '검수 단계에서만 투표를 설정할 수 있습니다.', 409);
    const start = timestamp(input.vote_start);
    const end = timestamp(input.vote_end);
    check(start >= now && start < end, '투표는 현재 이후에 시작하고 시작 시각보다 늦게 종료되어야 합니다.');
    const entries = yield* rows<EntryRow>("SELECT status,user_id FROM sticker_contest_entries WHERE contest_id=? AND status<>'rejected'", id);
    check(entries.length && entries.every(r => r.status === 'approved'), '모든 출품작을 검수하고 한 작품 이상 승인해야 합니다.', 409);
    const limit = integer(input.vote_limit, entries.length, '투표권 수');
    yield* write('UPDATE sticker_contests SET vote_start=?,vote_end=?,vote_limit=? WHERE id=?', start, end, limit, id);
    const body = votingNotice(c.title, start, end, limit);
    return yield* contestNotices(id, 'schedule', '공모전 투표 일정 확정', entries.map(({ user_id }) => ({ user_id, body })));
  });
}

export function publishWinners(id: string, input: Input) {
  return withContestNotifications(function* () {
    const c = yield* getContest(id, true);
    check(phase(c, Date.now()) === 'tally', '집계 중에만 수상작을 발표할 수 있습니다.', 409);
    const awards: Award[] = JSON.parse(c.awards_json);
    const selected = awards.map(() => new Set<string>());
    check(Array.isArray(input.winners) && input.winners.length > 0, '수상작을 선택해야 합니다.');
    const entries = yield* rows<EntryRow>("SELECT id,user_id,name FROM sticker_contest_entries WHERE contest_id=? AND status='approved'", id);
    const eligible = new Set(entries.map(e => e.id));
    const winners: Winner[] = input.winners.map(w => {
      const index = integer(w?.award_index, awards.length - 1, '시상 항목', 0);
      const entry = text(w?.entry_id, '수상작', 36);
      check(eligible.has(entry), '승인된 작품만 선정할 수 있습니다.');
      check(!selected[index].has(entry) && selected[index].size < awards[index].seats, '수상 인원 또는 중복 선정을 확인해야 합니다.');
      selected[index].add(entry);
      return { award_index: index, entry_id: entry };
    });
    yield* write('UPDATE sticker_contests SET winners_json=?,published_at=? WHERE id=?', JSON.stringify(winners), Date.now(), id);
    const recipients: NotificationRecipient[] = [];
    const others: NotificationRecipient[] = [];
    for (const entry of entries) {
      const prizes = awards.filter((_, i) => selected[i].has(entry.id)).map(a => `${a.name}(${a.prize})`);
      if (prizes.length) {
        recipients.push({ user_id: entry.user_id,
          body: `「${c.title}」에서 ‘${entry.name}’ 스티커 팩이 수상작으로 선정되었습니다. ${prizes.join(' · ')}` });
      } else {
        others.push({ user_id: entry.user_id, body: `「${c.title}」 수상작이 공개되었습니다. 참여해 주셔서 감사합니다.` });
      }
    }
    const notices = yield* contestNotices(id, 'result', '공모전 수상을 축하합니다!', recipients);
    return notices.concat(yield* contestNotices(id, 'result', '공모전 결과 발표', others));
  });
}

type Reaction = { emoji: string; count: number };
type Interaction = { entry_id: string; voted_at: number | null; bookmarked: number; emoji: string | null; first_view: number | null; revisited: number };
function* reactionCounts(id: string, entry?: string) {
  const groups = yield* rows<{ entry_id: string; emoji: string; total: number }>(`SELECT entry_id, emoji, COUNT(*) AS total
    FROM sticker_contest_activity WHERE contest_id=? AND emoji IS NOT NULL` + (entry ? ' AND entry_id=?' : '') +
    ' GROUP BY entry_id, emoji ORDER BY total DESC, emoji', id, ...(entry ? [entry] : []));
  const result = new Map<string, Reaction[]>();
  for (const row of groups) {
    const list = result.get(row.entry_id) ?? [];
    list.push({ emoji: row.emoji, count: Number(row.total) });
    result.set(row.entry_id, list);
  }
  return result;
}

// An emoji can contain multiple code points (skin tones, flags, families).
const singleEmoji = new RegExp('^\\p{RGI_Emoji}$', 'v');
function emojiValue(value: unknown) {
  if (value === null) return null;
  check(typeof value === 'string' && value.length <= 64, '이모지 한 개를 선택해야 합니다.');
  const emoji = singleEmoji.test(value) ? value : value + '\ufe0f';
  check(singleEmoji.test(emoji), '이모지 한 개를 선택해야 합니다.');
  return emoji;
}

export function interact(id: string, entry: string, user: string, action: string, input: Input) {
  return contestDb(true, function* () {
    // Serialize a single account's writes, including simultaneous votes on
    // different packs. Independent voters never wait on a shared contest row.
    const actor = yield* rows('SELECT id FROM users WHERE id=? FOR UPDATE', user);
    check(actor.length, '로그인이 필요합니다.', 401);
    const c = yield* getContest(id);
    const [pack] = yield* rows<EntryRow>("SELECT user_id FROM sticker_contest_entries WHERE id=? AND contest_id=? AND status='approved'", entry, id);
    check(pack, '작품을 찾을 수 없습니다.', 404);
    check(pack.user_id !== user, '본인 작품은 참여 집계에서 제외됩니다.', 403);
    const [prior] = yield* rows<Interaction>('SELECT * FROM sticker_contest_activity WHERE entry_id=? AND user_id=?', entry, user);
    const now = Date.now();
    check(phase(c, now) === 'voting', '투표 기간이 아닙니다.', 409);
    const state = prior ?? { first_view: null, revisited: 0, voted_at: null, bookmarked: 0, emoji: null };
    if (action === 'vote') {
      check(input.active === true, '확정한 투표는 취소하거나 옮길 수 없습니다.', 409);
      check(state.voted_at === null, '이미 투표한 작품입니다.', 409);
      const [cast] = yield* rows<{ total: number }>('SELECT COUNT(*) AS total FROM sticker_contest_activity WHERE contest_id=? AND user_id=? AND voted_at IS NOT NULL', id, user);
      check(Number(cast.total) < Number(c.vote_limit), '투표권을 모두 사용했습니다.', 409);
      state.voted_at = now;
    } else if (action === 'view') {
      if (state.first_view === null) state.first_view = now;
      else if (!state.revisited && now - Number(state.first_view) >= REVISIT) state.revisited = 1;
      else return { ok: true };
    } else if (action === 'bookmark') {
      check(typeof input.active === 'boolean', '관심 등록 여부가 필요합니다.');
      state.bookmarked = input.active ? 1 : 0;
    } else if (action === 'reaction') {
      state.emoji = emojiValue(input.emoji);
    } else throw new ContestError('지원하지 않는 요청입니다.', 404);
    const values = [state.first_view, state.revisited, state.voted_at, state.bookmarked, state.emoji, entry, user];
    if (prior) {
      yield* write(`UPDATE sticker_contest_activity SET first_view=?, revisited=?, voted_at=?, bookmarked=?, emoji=?
        WHERE entry_id=? AND user_id=?`, ...values);
    } else {
      yield* write(`INSERT INTO sticker_contest_activity (first_view,revisited,voted_at,bookmarked,emoji,entry_id,user_id,contest_id)
        VALUES (?,?,?,?,?,?,?,?)`, ...values, id);
    }
    if (action === 'reaction') return { ok: true, reactions: (yield* reactionCounts(id, entry)).get(entry) ?? [] };
    return { ok: true };
  });
}

type Counts = { entry_id: string; votes: number; latest: number; views: number; bookmarks: number; revisits: number };
function* totals(id: string, admin: boolean) {
  const stats = yield* rows<Counts>(`SELECT entry_id, COUNT(voted_at) AS votes, MAX(voted_at) AS latest
    ${admin ? ', COUNT(first_view) AS views, SUM(revisited) AS revisits, SUM(bookmarked) AS bookmarks' : ''}
    FROM sticker_contest_activity WHERE contest_id=? GROUP BY entry_id`, id);
  return new Map(stats.map(r => [r.entry_id, r]));
}
function ordered(entries: EntryRow[], counts: Map<string, Counts>) {
  return [...entries].sort((a, b) => {
    const left = counts.get(a.id), right = counts.get(b.id);
    return Number(right?.votes ?? 0) - Number(left?.votes ?? 0)
      || Number(left?.latest ?? 0) - Number(right?.latest ?? 0)
      || a.id.localeCompare(b.id);
  });
}
const entrySelect = `SELECT e.*, u.username AS author FROM sticker_contest_entries e
  LEFT JOIN users u ON u.id=e.user_id WHERE e.contest_id=?`;
function pack(e: EntryRow) {
  return { id: e.id, name: e.name, description: e.description, author: e.author || '탈퇴한 사용자',
    // Older entries may have been saved with a shop effect.
    stickers: (JSON.parse(e.stickers_json) as StickerImage[]).map(stickerImage) };
}
function privatePack(e: EntryRow) {
  return { ...pack(e), status: e.status, reason: e.reason };
}

export function adminContestDetail(id: string) {
  return contestDb(false, function* () {
    const c = yield* getContest(id);
    const entries = yield* rows<EntryRow>(entrySelect + ' ORDER BY e.submitted_at, e.id', id);
    const counts = yield* totals(id, true);
    const reactions = yield* reactionCounts(id);
    const now = Date.now();
    return {
      now, contest: summary(c, now), winners: winnersOf(c),
      entries: (c.vote_start ? ordered(entries, counts) : entries).map(e => {
        const stats = counts.get(e.id);
        return {
          ...privatePack(e), user_id: e.user_id, submitted_at: Number(e.submitted_at), consented_at: Number(e.consented_at),
          views: Number(stats?.views ?? 0), revisits: Number(stats?.revisits ?? 0),
          bookmarks: Number(stats?.bookmarks ?? 0), votes: Number(stats?.votes ?? 0),
          reactions: reactions.get(e.id) ?? []
        };
      })
    };
  });
}

export function publicContestDetail(id: string, user: string) {
  return contestDb(false, function* () {
    const c = yield* getContest(id);
    const [own] = yield* rows<EntryRow>(entrySelect + ' AND e.user_id=?', id, user);
    const mine = own ? privatePack(own) : null;
    const winners = winnersOf(c);
    if (!c.vote_start || Date.now() < c.vote_start) {
      const now = Date.now();
      return { now, contest: summary(c, now), mine, entries: [], ranking: null, winners: [] };
    }
    const approved = yield* rows<EntryRow>(entrySelect + " AND e.status='approved'", id);
    const won = new Set(winners.map(w => w.entry_id));
    const visible = c.published_at ? approved.filter(e => won.has(e.id)) : approved;
    // A stable, per-viewer shuffle prevents the gallery order leaking ranks.
    const deck = visible.map(e => ({ e, key: createHash('sha256').update(user + ':' + e.id).digest('hex') }))
      .sort((a, b) => a.key.localeCompare(b.key));
    const actions = yield* rows<Interaction>('SELECT entry_id, voted_at, bookmarked, emoji FROM sticker_contest_activity WHERE contest_id=? AND user_id=?', id, user);
    const personal = new Map(actions.map(row => [row.entry_id, row]));
    const reactions = yield* reactionCounts(id);
    const cutoff = Number(c.vote_end) - DAY;
    const counts = Date.now() < cutoff ? yield* totals(id, false) : null;
    const now = Date.now();
    const ranking = counts && now < cutoff && phase(c, now) === 'voting'
      ? ordered(visible, counts).map((e, i) => ({
        entry_id: e.id, rank: i + 1, ...(i < 3 ? { votes: Number(counts.get(e.id)?.votes ?? 0) } : {})
      })) : null;
    return {
      now, contest: summary(c, now), mine, winners, ranking,
      entries: deck.map(({ e }) => {
        const activity = personal.get(e.id);
        return {
          ...pack(e), mine: e.user_id === user, voted: activity?.voted_at != null,
          bookmarked: Boolean(activity?.bookmarked), reaction: activity?.emoji ?? null,
          reactions: reactions.get(e.id) ?? []
        };
      })
    };
  });
}
