'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Award, CalendarDays, Check, ChevronDown, LockKeyhole, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { contestRequest } from './contestRequest';
import type { AdminContestDetail, AdminEntry, Contest, ContestAward, ContestPhase, ContestSettings, ContestWinner } from '@/lib/contests';
import { useApp } from './AppContext';
import { StickerArt } from './StickerArt';
import { StickerSheet } from './StickerPackDialog';

const phases: Record<ContestPhase, string> = {
  upcoming: '접수 예정', submission: '접수 중', review: '검수 중', scheduled: '투표 예정',
  voting: '투표 중', tally: '집계 중', published: '결과 공개'
};
const statuses = { pending: '검수 대기', approved: '승인', rejected: '반려' };
const card = 'min-w-0 space-y-4 rounded-2xl border border-border bg-card p-4 shadow-sm sm:p-5';
const heading = 'flex items-center gap-2 text-sm font-black';
const label = 'grid min-w-0 content-start gap-1.5 text-xs font-bold';
const field = 'w-full min-w-0 rounded-lg border border-border bg-card px-2.5 py-2 text-sm font-normal disabled:bg-muted disabled:text-muted-foreground';
const note = 'text-xs leading-relaxed text-muted-foreground';
const button = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-bold disabled:cursor-not-allowed disabled:opacity-50';
const primary = button + ' bg-primary text-primary-foreground';
const secondary = button + ' border border-border bg-card hover:bg-secondary';
const dateText = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const kstInput = (ms: number) => new Date(ms + 9 * 3600000).toISOString().slice(0, 16);
const kstValue = (data: FormData, key: string) => Date.parse(data.get(key) + '+09:00');
const read = (data: FormData, key: string) => String(data.get(key) ?? '').trim();
const message = (error: unknown) => error instanceof Error ? error.message : '공모전 요청을 처리하지 못했습니다.';

type Save = (path: string, body: unknown, success: string, method?: 'PUT' | 'POST') => Promise<boolean>;

function Settings({ detail, save, cancel }: {
  detail: AdminContestDetail | null; save: Save; cancel?: () => void;
}) {
  const { toast } = useApp();
  const contest = detail?.contest;
  const fixedStart = contest?.phase === 'submission';
  const minLimit = detail?.entries.reduce((max, e) => Math.max(max, e.stickers.length), 1) ?? 1;
  const [awards, setAwards] = useState(() => (contest?.awards ?? [
    { name: '대상', prize: '', seats: 1, special: false },
  ]).map((award, id) => ({ ...award, id })));
  const nextId = useRef(awards.length);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const body: ContestSettings = {
      title: read(form, 'title'), description: read(form, 'description'),
      submit_start: fixedStart ? contest.submit_start : kstValue(form, 'submit_start'),
      submit_end: kstValue(form, 'submit_end'), pack_limit: Number(form.get('pack_limit')),
      awards: awards.map(({ id }) => ({
        name: read(form, 'award' + id), prize: read(form, 'prize' + id),
        special: form.has('special' + id), seats: Number(form.get('seats' + id)),
      })),
    };
    if (!body.title || body.awards.some(a => !a.name || !a.prize)) return toast('공모전명과 각 상의 이름, 상품을 입력해야 합니다.', 'error');
    if (new Set(body.awards.map(a => a.name)).size !== body.awards.length) return toast('상 이름은 중복할 수 없습니다.', 'error');
    if (!(body.submit_end > body.submit_start)) return toast('접수 마감 시각은 시작 시각보다 늦어야 합니다.', 'error');
    if (contest) {
      await save('/' + contest.id, body, '공모전 설정을 저장했습니다.', 'PUT');
    } else await save('', body, '공모전을 등록했습니다.');
  }
  return (
    <form className={card} onSubmit={submit}>
      <h3 className={heading}><CalendarDays size={17} />{contest ? '공모전 설정 수정' : '새 스티커 공모전'}</h3>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
        <label className={label}>공모전명
          <input className={field} name="title" maxLength={64} required defaultValue={contest?.title} />
        </label>
        <label className={label}>한 팩당 최대 스티커 수
          <input className={field} name="pack_limit" type="number" min={minLimit} max={24} required defaultValue={contest?.pack_limit ?? 12} />
          <span className={note}>{minLimit}~24개로 설정할 수 있습니다.</span>
        </label>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>접수 시작 (KST)
          <input type="datetime-local" className={field} name="submit_start" required disabled={fixedStart}
            defaultValue={contest ? kstInput(contest.submit_start) : ''} />
        </label>
        <label className={label}>접수 마감 (KST)
          <input type="datetime-local" className={field} name="submit_end" required defaultValue={contest ? kstInput(contest.submit_end) : ''} />
        </label>
      </div>
      <label className={label}>참가 안내
        <textarea name="description" className={field} rows={3} maxLength={2000} defaultValue={contest?.description} />
      </label>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className={heading}><Award size={17} />시상 내역</h4>
        <button className={secondary} type="button" disabled={awards.length >= 20}
          onClick={() => setAwards([...awards, { id: nextId.current++, name: '', seats: 1, special: false, prize: '' }])}>
          <Plus size={14} />상 추가
        </button>
      </div>
      <div className="space-y-2">
        {awards.map((award, index) => (
          <div className="grid grid-cols-[minmax(0,1fr)_5rem] items-end gap-2 rounded-xl bg-secondary/30 p-3 lg:grid-cols-[minmax(0,1fr)_5rem_minmax(0,1.5fr)_auto]" key={award.id}>
            <label className={label}>상 이름
              <input className={field} name={'award' + award.id} required maxLength={40} defaultValue={award.name} />
            </label>
            <label className={label}>인원
              <input className={field} name={'seats' + award.id} required type="number" min={1} max={100} defaultValue={award.seats} />
            </label>
            <label className={label + ' col-span-full lg:col-span-1'}>상품
              <input className={field} name={'prize' + award.id} required maxLength={200} defaultValue={award.prize} />
            </label>
            <div className="col-span-full flex items-center justify-between gap-3 lg:col-span-1">
              <label className="flex items-center gap-1.5 text-xs font-bold">
                <input className="size-4 accent-primary" type="checkbox" name={'special' + award.id} defaultChecked={award.special} />특별상
              </label>
              <button type="button" disabled={awards.length === 1} className={button + ' text-destructive hover:bg-destructive/10'}
                aria-label={(index + 1) + '번째 상 삭제'} onClick={() => setAwards(awards.filter(a => a.id !== award.id))}>
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        ))}
      </div>
      <p className={note}>시상 내역은 참가자에게 공개되며 상품은 관리자가 별도로 지급합니다. 투표 기간과 투표권 수는 검수를 마친 뒤 설정합니다.</p>
      <div className="flex justify-end gap-2">
        {cancel && <button type="button" className={secondary} onClick={cancel}>취소</button>}
        <button className={primary} type="submit">{contest ? '설정 저장' : '공모전 등록'}</button>
      </div>
    </form>
  );
}

function Schedule({ detail, save }: { detail: AdminContestDetail; save: Save }) {
  const { toast } = useApp();
  const { entries, contest } = detail;
  const approved = entries.filter(e => e.status === 'approved').length;
  const pending = entries.filter(e => e.status === 'pending').length;
  const [end, setEnd] = useState('');
  const [start, setStart] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const vote_start = kstValue(form, 'vote_start');
    const vote_end = kstValue(form, 'vote_end');
    const vote_limit = Number(form.get('vote_limit'));
    if (!(vote_end > vote_start)) return toast('투표 마감 시각은 시작 시각보다 늦어야 합니다.', 'error');
    if (!window.confirm(`승인작 ${approved}개에 대해 1인당 ${vote_limit}표로 투표를 예약합니다.\n${dateText.format(vote_start)} ~ ${dateText.format(vote_end)} (KST)\n확정 후에는 검수 결과와 투표 설정을 변경할 수 없습니다.`)) return;
    await save('/' + contest.id + '/schedule', { vote_start, vote_end, vote_limit }, '투표 일정을 확정했습니다.');
  }
  const hiddenAt = Date.parse(end + '+09:00') - 86400000;
  return (
    <form className={card} onSubmit={submit}>
      <h3 className={heading}><CalendarDays size={17} />투표 설정</h3>
      {pending || !approved ? <p className={note}>
        {pending ? `검수 대기 중인 작품이 ${pending}개 있습니다. 모든 작품을 검수하면 투표를 설정할 수 있습니다.` : '승인한 작품이 있어야 투표를 설정할 수 있습니다.'}
      </p> : <>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_9rem]">
          <label className={label}>투표 시작 (KST)
            <input type="datetime-local" name="vote_start" className={field} required value={start} onChange={e => setStart(e.target.value)} />
          </label>
          <label className={label}>투표 마감 (KST)
            <input type="datetime-local" name="vote_end" className={field} required value={end} onChange={e => setEnd(e.target.value)} />
          </label>
          <label className={label}>1인당 투표권
            <input type="number" name="vote_limit" className={field} required min={1} max={approved} defaultValue={1} />
          </label>
        </div>
        <p className={note}>투표권은 1~{approved}표로 설정할 수 있습니다. {Number.isFinite(hiddenAt) && start
          ? hiddenAt <= Date.parse(start + '+09:00') ? '투표 기간이 24시간 이하여서 처음부터 순위가 공개되지 않습니다.' : `${dateText.format(hiddenAt)} (KST)부터 순위가 비공개로 전환됩니다.`
          : '투표 마감 24시간 전부터 순위가 비공개로 전환됩니다.'}</p>
        <div className="flex justify-end"><button className={primary} type="submit">투표 일정 확정</button></div>
      </>}
    </form>
  );
}

function EntryDialog({ entry, contest, save, close, error }: {
  entry: AdminEntry; contest: Contest; save: Save; close: () => void; error: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState(entry.reason);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  async function review(status: 'approved' | 'rejected') {
    const ok = await save('/' + contest.id + '/review', {
      entry_id: entry.id, status, reason: status === 'rejected' ? reason.trim() : '',
    }, status === 'approved' ? '출품작을 승인했습니다.' : '출품작을 반려했습니다.');
    if (ok) close();
  }
  return (
    <dialog ref={dialog} aria-labelledby="contest-review-title" onCancel={close}
      onClick={e => { if (e.target === e.currentTarget) close(); }}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[min(92vw,38rem)] overflow-hidden rounded-3xl border border-border bg-card p-0 text-foreground shadow-2xl backdrop:bg-black/60">
      <div className="flex max-h-[89dvh] flex-col">
        <header className="flex items-start justify-between gap-3 p-4">
          <div className="min-w-0 break-words">
            <h3 id="contest-review-title" className="text-base font-black">{entry.name}</h3>
            <p className={note}>{entry.author} · {entry.stickers.length}종 · {statuses[entry.status]}</p>
            <p className={note}>접수 {dateText.format(entry.submitted_at)} (KST)</p>
          </div>
          <button type="button" aria-label="작품 상세 닫기" className={secondary} onClick={close}><X size={16} /></button>
        </header>
        <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-4 pb-4 text-sm">
          {entry.description && <p className="whitespace-pre-wrap break-words">{entry.description}</p>}
          <StickerSheet stickers={entry.stickers} />
          <p className={note + ' break-all'}>참가자 ID · {entry.user_id}</p>
          <p className={note}>권리 보유 확인 및 이용 동의 · {dateText.format(entry.consented_at)} (KST)</p>
          {entry.reactions.length > 0 && <div className="flex flex-wrap gap-2">{entry.reactions.map(r =>
            <span key={r.emoji} className="rounded-full bg-secondary px-2.5 py-1 text-xs font-bold">{r.emoji} {r.count}</span>,
          )}</div>}
          {entry.reason && <p className={note + ' break-words'}>반려 사유 · {entry.reason}</p>}
        </div>
        {contest.phase === 'review' && <div className="space-y-2 border-t border-border p-4">
          <label className={label}>반려 사유 (선택)
            <textarea value={reason} rows={2} maxLength={300} onChange={e => setReason(e.target.value)} className={field} />
          </label>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={secondary + ' text-destructive'} onClick={() => void review('rejected')}>반려</button>
            <button type="button" className={primary} onClick={() => void review('approved')}><Check size={15} />승인</button>
          </div>
        </div>}
      </div>
    </dialog>
  );
}

const metrics = {
  votes: '득표', views: '열람자', revisits: '재열람자', returnRate: '재열람률', bookmarks: '관심 등록', reactions: '반응',
};
function metric(entry: AdminEntry, key: string) {
  if (key === 'votes' || key === 'views' || key === 'revisits' || key === 'bookmarks') return entry[key];
  if (key === 'returnRate') return entry.views ? (entry.revisits / entry.views) * 100 : 0;
  if (key === 'reactions') return entry.reactions.reduce((total, r) => total + r.count, 0);
  return entry.reactions.find(r => r.emoji === key)?.count ?? 0;
}

function Entries({ detail, open }: { detail: AdminContestDetail; open: (entry: AdminEntry) => void }) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState('votes');
  const { entries, contest } = detail;
  const stats = !!contest.vote_start;
  const approved = entries.filter(e => e.status === 'approved');
  const emoji = [...new Set(approved.flatMap(e => e.reactions.map(r => r.emoji)))];
  const term = search.trim().toLowerCase();
  const rows = (stats ? approved : entries).filter(e =>
    (stats || !filter || filter === e.status) && [e.name, e.author, e.user_id].some(s => s.toLowerCase().includes(term)),
  );
  if (stats) rows.sort((a, b) => metric(b, sort) - metric(a, sort));
  const extra = emoji.includes(sort);
  return (
    <section className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={heading}>{stats ? <><LockKeyhole size={16} />관리자 전용 집계</> : '출품작 검수'}</h3>
        <span className={note}>{stats ? '승인작 ' + approved.length + '개' :
          `전체 ${entries.length}개 · 검수 대기 ${entries.filter(e => e.status === 'pending').length}개 · 승인 ${approved.length}개`}</span>
      </div>
      {stats ? <p className={note}>열람자는 작품별로 한 번만 집계합니다. 재열람자는 첫 열람 후 30분 이상 지나 다시 본 사람입니다. 재열람률은 전체 열람자 중 재열람자의 비율입니다.</p>
        : contest.phase !== 'review' && <p className={note}>{dateText.format(contest.submit_end)} (KST)에 접수가 마감되면 검수할 수 있습니다.</p>}
      {entries.length > 0 && <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
        <input type="search" aria-label="출품작 검색" placeholder="팩 이름 또는 참가자" className={field} value={search} onChange={e => setSearch(e.target.value)} />
        {stats ? <select className={field} aria-label="집계 정렬" value={sort} onChange={e => setSort(e.target.value)}>
          {Object.entries(metrics).map(([key, name]) => <option key={key} value={key}>{name}순</option>)}
          {emoji.map(symbol => <option key={symbol} value={symbol}>{symbol} 반응순</option>)}
        </select> : <select className={field} aria-label="검수 상태" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="">전체</option>
          {Object.entries(statuses).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>}
      </div>}
      {!rows.length ? <p className={note + ' py-5 text-center'}>{entries.length ? '조건에 맞는 작품이 없습니다.' : '접수된 작품이 없습니다.'}</p> :
        <div className="max-h-[58dvh] overflow-auto">
          <table className="w-full text-right text-xs tabular-nums">
            <thead className="sticky top-0 z-10 whitespace-nowrap bg-muted text-muted-foreground">
              <tr>
                <th scope="col" className="p-2 text-left">스티커 팩 · 참가자</th>
                {stats ? <>
                  {extra && <th scope="col" className="p-2 text-primary">{sort}</th>}
                  {Object.entries(metrics).map(([key, name]) =>
                    <th scope="col" className={'p-2 ' + (sort === key ? 'text-primary' : '')} key={key}>{name}</th>,
                  )}
                </> : <th scope="col" className="p-2">검수 상태</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(entry => <tr key={entry.id} className="border-b border-border/70 hover:bg-secondary/30">
                <th scope="row" className="text-left">
                  <button type="button" className="flex w-full min-w-32 items-center gap-2 py-2 pr-1 text-left hover:text-primary"
                    aria-label={entry.name + ' 상세 보기'} onClick={() => open(entry)}>
                    <span className="size-9 shrink-0"><StickerArt sticker={entry.stickers[0]} /></span>
                    <span className="min-w-0 break-all">
                      <span className="block font-bold">{entry.name}</span>
                      <span className={note}>{entry.author} · {entry.stickers.length}종</span>
                    </span>
                  </button>
                </th>
                {stats ? <>
                  {extra && <td className="p-2 font-bold text-primary">{metric(entry, sort)}</td>}
                  {Object.keys(metrics).map(key => <td key={key} className={'whitespace-nowrap p-2 ' + (sort === key ? 'font-black text-primary' : '')}>
                    {key === 'returnRate' ? metric(entry, key).toFixed(1) + '%' : metric(entry, key).toLocaleString()}
                  </td>)}
                </> : <td className="whitespace-nowrap p-2">
                  <button type="button" onClick={() => open(entry)} className={button + (entry.status === 'approved' ? ' bg-secondary text-primary' : entry.status === 'rejected' ? ' bg-destructive/10 text-destructive' : ' bg-muted')}>
                    {statuses[entry.status]}<ChevronDown size={13} />
                  </button>
                </td>}
              </tr>)}
            </tbody>
          </table>
        </div>}
    </section>
  );
}

function Prize({ award }: { award: ContestAward }) {
  return (
    <div className="min-w-0">
      <p className="break-words text-sm font-bold">
        {award.special && <span className="mr-2 rounded-md bg-secondary px-1.5 py-0.5 text-xs text-primary">특별상</span>}
        {award.name} · {award.seats}명
      </p>
      <p className={note + ' break-words'}>{award.prize}</p>
    </div>
  );
}

function Winners({ detail, save, open }: { detail: AdminContestDetail; save: Save; open: (entry: AdminEntry) => void }) {
  const { contest, entries } = detail;
  const published = contest.phase === 'published';
  const approved = entries.filter(e => e.status === 'approved');
  const [draft, setDraft] = useState<ContestWinner[]>([]);
  const winners = published ? detail.winners : draft;
  async function closeContest() {
    if (!window.confirm('「' + contest.title + '」 공모전을 닫으시겠습니까? 수상작은 알림과 직접 링크에서 계속 확인할 수 있습니다.')) return;
    await save('/' + contest.id + '/close', {}, '공모전을 닫았습니다.');
  }
  async function publish() {
    const preview = contest.awards.map((a, i) => {
      const names = draft.filter(w => w.award_index === i).map(w => approved.find(e => e.id === w.entry_id)?.name);
      return `${a.name} · ${names.join(', ') || '선정작 없음'}`;
    });
    if (!window.confirm(preview.join('\n') + '\n\n수상작을 공개하면 수정할 수 없습니다. 상품은 별도로 지급해야 합니다.')) return;
    await save('/' + contest.id + '/publish', { winners: draft }, '수상작을 공개했습니다.');
  }
  return (
    <section className={card}>
      <h3 className={heading}><Award size={17} />{published ? '공개한 수상작' : '수상작 선정'}</h3>
      {!published && <p className={note}>상별로 정원 이내에서 수상작을 선택합니다. 같은 작품을 서로 다른 상에 선정할 수 있습니다. 상품은 별도로 지급해야 합니다.</p>}
      {contest.awards.map((award, i) => {
        const selected = winners.filter(w => w.award_index === i).map(w => w.entry_id);
        return (
          <div key={i} className="grid gap-2 border-t border-border pt-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
            <Prize award={award} />
            <div className="min-w-0 space-y-2">
              {!published && selected.length < award.seats &&
                <select className={field} value="" aria-label={award.name + ' 수상작 추가'}
                  onChange={e => setDraft([...draft, { award_index: i, entry_id: e.target.value }])}>
                  <option value="" disabled>수상작 추가 ({selected.length}/{award.seats})</option>
                  {approved.map(e => <option key={e.id} value={e.id} disabled={selected.includes(e.id)}>
                    {e.name} · {e.author} · {e.votes}표
                  </option>)}
                </select>}
              {published && !selected.length && <p className={note}>선정된 작품이 없습니다.</p>}
              {approved.filter(e => selected.includes(e.id)).map(entry =>
                <div key={entry.id} className="flex items-center gap-1 rounded-xl bg-secondary/40 px-2 py-1">
                  <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs font-bold" onClick={() => open(entry)}>
                    <span className="size-9 shrink-0"><StickerArt sticker={entry.stickers[0]} /></span>
                    <span className="break-all">{entry.name} · {entry.author}</span>
                  </button>
                  {!published && <button type="button" className={button} aria-label={award.name + '에서 ' + entry.name + ' 제외'}
                    onClick={() => setDraft(draft.filter(w => w.award_index !== i || w.entry_id !== entry.id))}><X size={16} /></button>}
                </div>,
              )}
            </div>
          </div>
        );
      })}
      {!published && <div className="flex justify-end">
        <button type="button" className={primary} disabled={!draft.length} onClick={publish}>수상작 공개</button>
      </div>}
      {published && !contest.closed_at && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
        <p className={note}>진행 중인 공모전을 모두 닫으면 사이드 메뉴에서 스티커 공모전이 사라집니다.</p>
        <button type="button" className={secondary} onClick={closeContest}><LockKeyhole size={14} />공모전 닫기</button>
      </div>}
    </section>
  );
}

function Overview({ detail, edit }: { detail: AdminContestDetail; edit: () => void }) {
  const { contest } = detail;
  return (
    <div className={card}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={heading + ' min-w-0 break-all'}>
          <span className="shrink-0 rounded-full bg-secondary px-3 py-1 text-xs text-primary">{contest.closed_at ? '종료' : phases[contest.phase]}</span>
          {contest.title}
        </h3>
        {(contest.phase === 'upcoming' || contest.phase === 'submission') &&
          <button className={secondary} type="button" onClick={edit}>설정 수정</button>}
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs leading-relaxed">
        <dt className="font-bold text-muted-foreground">접수 (KST)</dt>
        <dd>{dateText.format(contest.submit_start)} ~ {dateText.format(contest.submit_end)} · 팩당 최대 {contest.pack_limit}개</dd>
        {contest.vote_start && contest.vote_end ? <>
          <dt className="font-bold text-muted-foreground">투표 (KST)</dt>
          <dd>{dateText.format(contest.vote_start)} ~ {dateText.format(contest.vote_end)} · 1인당 {contest.vote_limit}표</dd>
        </> : null}
        {contest.published_at && <>
          <dt className="font-bold text-muted-foreground">발표 (KST)</dt>
          <dd>{dateText.format(contest.published_at)}</dd>
        </>}
        {contest.closed_at && <>
          <dt className="font-bold text-muted-foreground">종료 (KST)</dt>
          <dd>{dateText.format(contest.closed_at)}</dd>
        </>}
      </dl>
      <details className="space-y-2 text-xs">
        <summary className="cursor-pointer font-bold text-primary">참가 안내 및 시상 내역</summary>
        {contest.description && <p className="whitespace-pre-wrap break-words">{contest.description}</p>}
        {contest.awards.map((award, i) => <Prize key={i} award={award} />)}
      </details>
    </div>
  );
}

const base = '/admin/contests';

export function AdminContestsTab() {
  const { toast } = useApp();
  const [items, setItems] = useState<Contest[]>([]);
  const [detail, setDetail] = useState<AdminContestDetail | null>(null);
  const [mode, setMode] = useState<'new' | 'edit' | 'view'>('view');
  const [entryId, setEntryId] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [request, setRequest] = useState<{ id?: string }>({});
  const saving = useRef(false);

  const refresh = useCallback((id?: string) => {
    setBusy(true);
    setRequest({ id });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    contestRequest<Contest[]>(base, { signal }).then(async all => {
      const selected = request.id ?? all[0]?.id;
      const current = selected ? await contestRequest<AdminContestDetail>(base + '/' + selected, { signal }) : null;
      if (signal.aborted) return;
      setItems(all);
      setDetail(current);
      setMode(current ? 'view' : 'new');
      setError('');
      setEntryId('');
    }).catch(cause => {
      if (!signal.aborted) setError(message(cause));
    }).finally(() => {
      if (!signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [request]);

  // Follow the server clock even if this browser uses a different timezone.
  useEffect(() => {
    if (!detail || busy || mode !== 'view' || error) return;
    const c = detail.contest;
    const boundary = [c.submit_start, c.submit_end, c.vote_start, c.vote_end].find(t => t && t > detail.now);
    if (!boundary) return;
    const timer = setTimeout(() => refresh(c.id), Math.min(boundary - detail.now + 150, 2147483647));
    return () => clearTimeout(timer);
  }, [detail, busy, mode, error, refresh]);

  const save: Save = async (path, body, success, method = 'POST') => {
    if (busy || saving.current) return false;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await contestRequest<{ id?: string }>(base + path, { method, body: JSON.stringify(body) });
      if (!path || method === 'PUT' || path.endsWith('/close')) {
        window.dispatchEvent(new Event('chikapo:contests-updated'));
      }
      toast(success, 'success');
      setMode('view');
      setEntryId('');
      refresh(result.id ?? detail?.contest.id);
      return true;
    } catch (cause) {
      setError(message(cause));
      toast(message(cause), 'error');
      setBusy(false);
      return false;
    } finally {
      saving.current = false;
    }
  };
  const open = (entry: AdminEntry) => { setError(''); setEntryId(entry.id); };
  const selected = detail?.entries.find(entry => entry.id === entryId);
  const cancel = () => { setMode('view'); setError(''); };

  return (
    <fieldset className="min-w-0 space-y-4" disabled={busy} aria-busy={busy}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-base font-black">스티커 공모전</h2>
        {mode === 'view' && <>
          {items.length > 0 && <select aria-label="공모전 선택" className={field + ' order-last sm:order-none sm:max-w-64'}
            value={detail?.contest.id} onChange={e => refresh(e.target.value)}>
            {items.map(c => <option key={c.id} value={c.id}>[{c.closed_at ? '종료' : phases[c.phase]}] {c.title}</option>)}
          </select>}
          <button className={secondary} type="button" aria-label="공모전 새로고침" onClick={() => refresh(detail?.contest.id)}>
            <RefreshCw size={15} className={busy ? 'animate-spin' : ''} />
          </button>
          {detail && <button className={primary} type="button" onClick={() => { setMode('new'); setError(''); }}>
            <Plus size={16} />새 공모전
          </button>}
        </>}
      </div>
      {error && !selected && <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      {busy && !detail && <p role="status" className={note}>공모전 정보를 불러오고 있습니다.</p>}
      {mode !== 'view' ? <Settings detail={mode === 'edit' ? detail : null} save={save} cancel={detail ? cancel : undefined} />
        : detail && <div key={detail.contest.id} className="space-y-4">
          <Overview detail={detail} edit={() => { setError(''); setMode('edit'); }} />
          <Entries detail={detail} open={open} />
          {detail.contest.phase === 'review' && <Schedule detail={detail} save={save} />}
          {(detail.contest.phase === 'tally' || detail.contest.phase === 'published') &&
            <Winners detail={detail} save={save} open={open} />}
          {selected && <EntryDialog entry={selected} contest={detail.contest} save={save} error={error} close={() => setEntryId('')} />}
        </div>}
    </fieldset>
  );
}
