'use client';

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { Award, CalendarDays, CircleCheck, LoaderCircle, RefreshCw, ShieldCheck, Sticker, Trophy } from 'lucide-react';
import { contestNotificationEvent, selectContest, type Contest, type ContestDetail, type ContestPhase, type MyEntry } from '@/lib/contests';
import { useApp } from './AppContext';
import { StickerPackEditor, stickerPackError } from './StickerPackEditor';
import { ContestGallery, type Participation } from './ContestGallery';
import { contestRequest } from './contestRequest';
import styles from './ContestTab.module.css';

const phases: Record<ContestPhase, string> = {
  upcoming: '접수 예정', submission: '접수 중', review: '검수 중', scheduled: '투표 예정',
  voting: '투표 중', tally: '집계 중', published: '수상작 발표'
};
const date = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const schedule = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
function period(start: number, end: number) {
  const format = (ms: number) => schedule.format(ms).replace(/\. /g, '.').replace(/\.(\d\d:\d\d)$/, ' $1');
  const first = format(start), last = format(end);
  return first + ' ~ ' + (first.slice(0, 5) === last.slice(0, 5) ? last.slice(5) : last);
}
const day = 86_400_000;
const reviewNotice = '부적절한 이미지가 포함된 출품작은 심사 과정에서 관리자의 판단에 따라 반려될 수 있습니다.';
type Submission = Pick<MyEntry, 'name' | 'description' | 'stickers'> & { owns_rights: true; agrees_to_use: true };

export function ContestTab() {
  const { user, authLoading } = useApp();
  if (authLoading) return <Loading />;
  if (!user) return <Notice message="공모전에 참여하려면 로그인이 필요합니다." />;
  return <Suspense fallback={<Loading />}><ContestList key={user.id} /></Suspense>;
}

function Loading() {
  return <p role="status" className={styles.notice}><LoaderCircle className="mx-auto size-6 animate-spin text-primary" />공모전을 불러오고 있습니다.</p>;
}

function Notice({ message, retry, label = '다시 시도' }: { message: string; retry?: () => void; label?: string }) {
  return (
    <div className={styles.notice}>
      <Sticker className="mx-auto size-7 text-primary" />
      <h2 className="text-lg font-black">스티커 공모전</h2>
      <p>{message}</p>
      {retry && <button onClick={retry} className={styles.secondary}>{label}</button>}
    </div>
  );
}

function ContestList() {
  const requested = useSearchParams().get('id');
  const [result, setResult] = useState<{ requested: string | null; items: Contest[]; error?: string }>();
  const selected = result && selectContest(result.items, requested);
  // A notification can refer to a contest created since this page loaded.
  const needsList = !result || (!selected && result.requested !== requested);
  useEffect(() => {
    if (!needsList) return;
    const controller = new AbortController();
    contestRequest<Contest[]>('/contests', { signal: controller.signal }).then(items => {
      if (!controller.signal.aborted) setResult({ requested, items });
    }).catch(e => {
      if (!controller.signal.aborted) setResult({ requested, items: [], error: e.message });
    });
    return () => controller.abort();
  }, [needsList, requested]);

  if (!result || needsList) return <Loading />;
  if (result.error) return <Notice message={result.error} retry={() => setResult(undefined)} />;
  if (!result.items.length) return <Notice message="현재 등록된 공모전이 없습니다." />;
  if (!selected) return <Notice message="해당 공모전을 찾을 수 없습니다." label="다른 공모전 보기"
    retry={() => window.history.replaceState(null, '', '/contests')} />;
  return <ContestRound key={selected} id={selected} items={result.items}
    onSelect={to => window.history.pushState(null, '', '/contests?id=' + encodeURIComponent(to))} />;
}

function ContestRound({ id, items, onSelect }: { id: string; items: Contest[]; onSelect: (id: string) => void }) {
  const { toast } = useApp();
  const path = '/contests/' + id;
  const [detail, setDetail] = useState<ContestDetail>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [revision, setRevision] = useState(0);
  const read = useRef<AbortController | null>(null);
  const active = useRef(false);
  const baseline = useRef(0);
  const [now, setNow] = useState(0);
  const reload = useCallback(async () => {
    if (active.current) return;
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    return contestRequest<ContestDetail>(path, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      baseline.current = data.now - Date.now();
      setDetail(data);
      setNow(data.now);
      setError('');
    }).catch(e => {
      if (!controller.signal.aborted) setError((e as Error).message);
    });
  }, [path]);

  useEffect(() => {
    void reload();
    const visible = () => {
      if (document.visibilityState === 'visible') {
        setNow(Date.now() + baseline.current);
        void reload();
      }
    };
    document.addEventListener('visibilitychange', visible);
    return () => {
      read.current?.abort();
      document.removeEventListener('visibilitychange', visible);
    };
  }, [reload]);

  const canLeave = useCallback(() =>
    !dirty || window.confirm('저장하지 않은 내용이 사라집니다. 다른 공모전을 여시겠습니까?'), [dirty]);

  useEffect(() => {
    const opening = (event: Event) => {
      if ((event as CustomEvent<string>).detail === id) {
        void reload();
      } else if (pending || uploading) {
        event.preventDefault();
        toast('현재 작업이 끝나면 다른 공모전을 열 수 있습니다.', 'info');
      } else if (!canLeave()) {
        event.preventDefault();
      }
    };
    window.addEventListener(contestNotificationEvent, opening);
    return () => window.removeEventListener(contestNotificationEvent, opening);
  }, [id, reload, pending, uploading, toast, canLeave]);

  // Hide expired results even when the next request fails or the device clock is in a different zone.
  const contest = detail?.contest;
  useEffect(() => {
    if (!contest || contest.phase === 'published') return;
    const boundaries = [contest.submit_start, contest.submit_end, contest.vote_start,
      contest.vote_end && contest.vote_end - day, contest.vote_end];
    const next = Math.min(...boundaries.filter((t): t is number => !!t && t > now));
    const delay = Math.min(contest.phase === 'voting' ? 60_000 : 120_000, next - now);
    const timer = window.setTimeout(() => {
      setNow(Date.now() + baseline.current);
      if (document.visibilityState === 'visible') void reload();
    }, Math.max(50, delay));
    return () => window.clearTimeout(timer);
  }, [contest, now, reload]);

  if (!detail || !contest) return error ? <Notice message={error} retry={reload} /> : <Loading />;

  const save = async (entry: Submission | null) => {
    if (active.current || uploading) return;
    active.current = true;
    read.current?.abort();
    setPending(true);
    try {
      await contestRequest(path + '/entry', entry ? { method: 'PUT', body: JSON.stringify(entry) } : { method: 'DELETE' });
      setDirty(false);
      active.current = false;
      await reload();
      setRevision(i => i + 1);
      toast(entry ? '출품작이 저장되었습니다.' : '출품이 취소되었습니다.', 'success');
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      active.current = false;
      setPending(false);
    }
  };

  const participate: Participation = async (entry, kind, value) => {
    if (active.current) return;
    active.current = true;
    read.current?.abort();
    setPending(true);
    try {
      const body = kind === 'reaction' ? { emoji: value } : { active: value };
      const result = await contestRequest<{ reactions?: typeof entry.reactions }>(
        path + '/entries/' + entry.id + '/' + kind, { method: 'POST', body: JSON.stringify(body) }
      );
      setDetail(prev => prev && ({ ...prev, entries: prev.entries.map(item => {
        if (item.id !== entry.id) return item;
        if (kind === 'reaction') return { ...item, reaction: typeof value === 'string' ? value : null, reactions: result.reactions ?? item.reactions };
        return { ...item, [kind === 'vote' ? 'voted' : 'bookmarked']: value };
      }) }));
      if (kind === 'vote') {
        active.current = false;
        await reload();
      }
    } catch (e) {
      toast((e as Error).message, 'error');
      active.current = false;
      await reload();
    } finally {
      active.current = false;
      setPending(false);
    }
  };

  const { phase, vote_start, vote_end, submit_start, submit_end } = contest;
  const ended = phase === 'voting' && vote_end && now >= vote_end;
  const accepting = phase === 'submission' && now < submit_end;
  const visiblePhase = ended ? 'tally' : phase === 'submission' && !accepting ? 'review' : phase;
  const canRank = phase === 'voting' && vote_end && now < vote_end - day && !!detail.ranking;
  const gallery = ['voting', 'tally', 'published'].includes(phase);
  const changeContest = (to: string) => {
    if (canLeave()) onSelect(to);
  };

  return (
    <section className={styles.contest}>
      <header className={styles.heading}>
        <div className="flex min-w-0 items-center gap-3">
          <span className={styles.icon}><Sticker size={23} /></span>
          <div className="min-w-0">
            <p className="text-xs font-bold text-muted-foreground">스티커 공모전</p>
            <h2 className="break-words text-xl font-black tracking-tight">{contest.title}</h2>
          </div>
        </div>
        <div className="flex max-w-full items-center gap-2">
          <span className={styles.status}>{phases[visiblePhase]}</span>
          {items.length > 1 && <select aria-label="공모전 선택" className={styles.select} value={id} disabled={uploading || pending}
            onChange={e => changeContest(e.target.value)}>
            {items.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select>}
          <button type="button" className={styles.iconButton} aria-label="공모전 새로고침" title="새로고침" disabled={pending} onClick={reload}>
            <RefreshCw size={16} />
          </button>
        </div>
      </header>
      {error && <p className="text-sm text-rose-500" role="alert">{error}</p>}
      <div className={styles.overview}>
        {contest.description && <p className={styles.description}>{contest.description}</p>}
        <div className={styles.schedule}>
          <span><CalendarDays size={16} />한국 시간</span>
          <div>
            <p><b>접수</b> {period(submit_start, submit_end)}</p>
            <p><b>투표</b> {vote_start && vote_end ? period(vote_start, vote_end) : '검수 후 일정이 공개됩니다.'}</p>
          </div>
        </div>
        {phase !== 'published' && <ul className={styles.awards} aria-label="시상 안내">
          {contest.awards.map((a, index) => (
            <li key={index}>
              {a.special ? <Award size={20} /> : <Trophy size={18} />}
              <div>
                <b>{a.name} <span>{a.seats}명</span></b>
                <p>{a.prize}</p>
              </div>
            </li>
          ))}
        </ul>}
      </div>
      {!gallery && (
        <div className={styles.submission}>
          {accepting ? <EntryForm key={revision} contest={contest} mine={detail.mine} onSave={save} pending={pending}
            setDirty={setDirty} uploading={uploading} setUploading={setUploading} />
          : <div className={styles.notice}>
              <ShieldCheck size={28} className="mx-auto text-primary" />
              <p>{visiblePhase === 'upcoming' ? `${date.format(submit_start)}부터 한 사람당 한 팩을 제출할 수 있습니다. 한 팩에 최대 ${contest.pack_limit}종까지 등록할 수 있습니다.`
                : visiblePhase === 'scheduled' && vote_start ? `${date.format(vote_start)}부터 1인당 최대 ${contest.vote_limit}개 작품에 투표할 수 있습니다.`
                : '접수가 종료되었습니다. 검수가 끝나면 투표 일정이 공개됩니다.'}</p>
              {visiblePhase === 'upcoming' && <p>{reviewNotice}</p>}
            </div>}
          {detail.mine && !accepting && <div className={styles.overview}>
            <h3 className="text-sm font-black">내 출품작 · {detail.mine.name}</h3>
            <p className={styles.description}>{submissionStatus(detail.mine)}</p>
          </div>}
        </div>
      )}
      {gallery && <ContestGallery key={visiblePhase} detail={detail} phase={visiblePhase} showRanking={!!canRank}
        pending={pending} participate={participate} reload={reload} />}
    </section>
  );
}

function submissionStatus(entry: MyEntry) {
  if (entry.status === 'approved') return '검수가 완료되어 투표 대상으로 선정되었습니다.';
  if (entry.status === 'rejected') return `반려되었습니다. ${entry.reason}`;
  return '제출이 완료되어 검수를 기다리고 있습니다.';
}

function EntryForm({ contest, mine, pending, uploading, setUploading, setDirty, onSave }: {
  contest: Contest;
  mine: MyEntry | null;
  pending: boolean;
  uploading: boolean;
  setUploading: (uploading: boolean) => void;
  setDirty: (dirty: boolean) => void;
  onSave: (entry: Submission | null) => void;
}) {
  const [name, setName] = useState(mine?.name ?? '');
  const [description, setDescription] = useState(mine?.description ?? '');
  const [stickers, setStickers] = useState<MyEntry['stickers']>(mine?.stickers ?? []);
  const [message, setMessage] = useState('');
  const [rights, setRights] = useState(false);
  const [usage, setUsage] = useState(false);
  const changed = () => {
    setDirty(true);
    setMessage('');
    setRights(false);
    setUsage(false);
  };
  const submit = () => {
    if (!rights || !usage || uploading || pending) return;
    const failure = !name.trim() ? '스티커 팩 이름이 필요합니다.' : stickerPackError(stickers, contest.pack_limit);
    setMessage(failure ?? '');
    if (!failure) onSave({
      name: name.trim(), description: description.trim(),
      stickers: stickers.map(({ id, name, image_url }) => ({ id, name, image_url })),
      owns_rights: true, agrees_to_use: true
    });
  };

  return (
    <fieldset className={styles.editor} disabled={pending}>
      <h3 className="text-base font-black">{mine ? '내 출품작' : '스티커 팩 제출'}</h3>
      <p className="text-xs leading-relaxed text-muted-foreground">
        한 사람당 한 팩을 제출할 수 있습니다. 접수 마감 전까지 수정하거나 취소할 수 있습니다.<br />
        {reviewNotice}
      </p>
      {mine && <p className={styles.saved}><CircleCheck size={16} />{submissionStatus(mine)}</p>}
      <label className={styles.field}>스티커 팩 이름
        <input value={name} maxLength={40} placeholder="스티커 팩 이름" onChange={e => { changed(); setName(e.target.value); }} />
      </label>
      <label className={styles.field}>작품 설명
        <textarea rows={3} value={description} maxLength={500} placeholder="작품 설명 (선택)" onChange={e => { changed(); setDescription(e.target.value); }} />
      </label>
      <StickerPackEditor stickers={stickers} editing={false} contest={{ limit: contest.pack_limit, uploadPath: '/contests/' + contest.id + '/images' }}
        onChange={(next: MyEntry['stickers']) => { changed(); setStickers(next); }} setUploading={setUploading} />
      <fieldset className={styles.agreements} disabled={uploading}>
        <legend>권리 확인 및 이용 동의 (필수)</legend>
        <label><input type="checkbox" required checked={rights} onChange={e => setRights(e.target.checked)} />
          제출하는 이미지의 저작권을 비롯한 모든 권리를 온전히 보유하고 있습니다.</label>
        <label><input type="checkbox" required checked={usage} onChange={e => setUsage(e.target.checked)} />
          수상 시 제출한 이미지가 치카포의 스티커로 이용되는 것에 동의합니다.</label>
      </fieldset>
      {message && <p role="alert" className="text-xs text-rose-500">{message}</p>}
      <div className="flex justify-end gap-2">
        {mine && <button type="button" className={styles.secondary} disabled={uploading}
          onClick={() => { if (window.confirm('제출한 스티커 팩을 취소하시겠습니까?')) onSave(null); }}>출품 취소</button>}
        <button className={styles.primary} disabled={uploading || !rights || !usage} type="button" onClick={submit}>{mine ? '수정 저장' : '출품하기'}</button>
      </div>
    </fieldset>
  );
}
