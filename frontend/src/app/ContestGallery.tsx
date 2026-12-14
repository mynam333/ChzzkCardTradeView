import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import dynamic from 'next/dynamic';
import { Award, Bookmark, Check, ChevronLeft, ChevronRight, Clock3, Search, SmilePlus, Trophy, Vote, X } from 'lucide-react';
import type { ContestDetail, ContestPhase, ContestRank, PublicEntry } from '@/lib/contests';
import { STICKER_EFFECTS } from '@/lib/stickers';
import { StickerArt } from './StickerArt';
import { contestRequest } from './contestRequest';
import styles from './ContestTab.module.css';

const EmojiPicker = dynamic(() => import('./ContestEmojiPicker'), {
  ssr: false, loading: () => <p className={styles.description}>이모지를 불러오고 있습니다.</p>
});

export type Participation = (entry: PublicEntry, ...args:
  [kind: 'vote', active: true] | [kind: 'bookmark', active: boolean] | [kind: 'reaction', emoji: string | null]
) => Promise<void>;

type ActionProps = {
  entry: PublicEntry;
  pending: boolean;
  remaining: number;
  participate: Participation;
};

type GalleryProps = Pick<ActionProps, 'pending' | 'participate'> & {
  detail: ContestDetail;
  phase: ContestPhase;
  showRanking: boolean;
  reload: () => void;
};

const filters = { all: '전체', bookmarks: '관심', votes: '내 투표' };

export function ContestGallery({ detail, phase, showRanking, pending, participate, reload }: GalleryProps) {
  const { entries, contest, mine, ranking, winners } = detail;
  const [selected, setSelected] = useState('');
  const [order, setOrder] = useState<'gallery' | 'ranking'>('gallery');
  const [filter, setFilter] = useState<keyof typeof filters>('all');
  const [search, setSearch] = useState('');
  const byId = useMemo(() => new Map(entries.map(entry => [entry.id, entry])), [entries]);
  const current = byId.get(selected);
  const remaining = Math.max(0, (contest.vote_limit ?? 0) - entries.filter(entry => entry.voted).length);
  const query = search.trim().toLowerCase();
  const visible = entries.filter(e => (filter === 'all' || (filter === 'votes' ? e.voted : e.bookmarked))
    && (!query || e.name.toLowerCase().includes(query) || e.author.toLowerCase().includes(query)));
  const voting = phase === 'voting';
  const published = phase === 'published';

  const open = (entry: PublicEntry) => {
    setSelected(entry.id);
    if (voting && !entry.mine) {
      void contestRequest('/contests/' + contest.id + '/entries/' + entry.id + '/view', {
        method: 'POST', body: '{}'
      }).catch(() => undefined);
    }
  };
  const card = (entry: PublicEntry) => (
    <article key={entry.id} className={styles.pack} data-voted={entry.voted}>
      <button type="button" aria-label={entry.name + ' 자세히 보기'} className={styles.cover} onClick={() => open(entry)}>
        <Artwork entry={entry} />
        <span className={styles.identity}>
          <b>{entry.name}</b>
          <span>{entry.author}{entry.author && ' · '}{entry.stickers.length}종</span>
        </span>
      </button>
      {voting && <Controls entry={entry} pending={pending} remaining={remaining} participate={participate} />}
    </article>
  );

  return (
    <>
      {published ? (
        <div className="space-y-7">
          <h3 className="text-lg font-black">수상작</h3>
          {contest.awards.map((award, index) => {
            const works = winners.filter(w => w.award_index === index).flatMap(w => byId.get(w.entry_id) ?? []);
            return (
              <section key={index} className="space-y-3">
                <div className={styles.prize}>
                  {award.special ? <Award /> : <Trophy />}
                  <div><h4>{award.name} · {works.length}명</h4><p>{award.prize}</p></div>
                </div>
                {works.length ? <div className={styles.gallery}>{works.map(card)}</div> :
                  <p className={styles.description}>선정된 작품이 없습니다.</p>}
              </section>
            );
          })}
        </div>
      ) : (
        <>
          {voting ? (
            <div className={styles.poll}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className={styles.tabs}>
                  <button aria-pressed={order === 'gallery'} onClick={() => setOrder('gallery')}>투표</button>
                  <button aria-pressed={order === 'ranking'} onClick={() => { setOrder('ranking'); if (showRanking) reload(); }}>순위</button>
                </div>
                <strong><Vote size={18} /> 남은 투표권 <b>{remaining} / {contest.vote_limit}</b></strong>
              </div>
              {order === 'gallery' && <div className={styles.description}>
                <p>본인 작품을 제외하고 한 팩에 한 표씩 투표할 수 있습니다. 투표 후에는 취소하거나 다른 작품으로 옮길 수 없습니다.</p>
                <p>열람과 참여 내역은 심사에 활용됩니다.</p>
              </div>}
            </div>
          ) : <div className={styles.saved}><Clock3 size={18} />투표가 종료되어 집계 중입니다. 심사 후 수상작이 공개됩니다.</div>}
          {mine?.status === 'rejected' && <p className={styles.description}>내 출품작이 반려되었습니다. {mine.reason}</p>}
          {order === 'ranking' ? (
            showRanking && ranking ? <Rankings ranking={ranking} entries={byId} open={open} /> :
              <p className={styles.notice}><Clock3 size={26} className="mx-auto text-primary" />투표 마감 24시간 전부터 순위와 득표 수가 공개되지 않습니다.</p>
          ) : (
            <div className="space-y-3">
              <div className={styles.tools}>
                <div className={styles.filters}>
                  {Object.entries(filters).map(([key, label]) => (
                    <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key as keyof typeof filters)}>
                      {label}{key === 'all' && ' ' + entries.length}
                    </button>
                  ))}
                </div>
                <label className={styles.search}>
                  <Search size={16} />
                  <input type="search" aria-label="작품 검색" value={search} onChange={e => setSearch(e.target.value)} placeholder="팩 이름 또는 닉네임" />
                </label>
              </div>
              {visible.length ? <div className={styles.gallery}>{visible.map(card)}</div> :
                <p className={styles.notice}>{query ? '검색 결과가 없습니다.' : filter === 'bookmarks' ? '관심 등록한 팩이 없습니다.' :
                  filter === 'votes' ? '투표한 팩이 없습니다.' : '공개된 작품이 없습니다.'}</p>}
            </div>
          )}
        </>
      )}
      {current && <PackDetail key={current.id} entry={current} onClose={() => setSelected('')}>
        {voting && <Controls full entry={current} pending={pending} remaining={remaining} participate={participate} />}
      </PackDetail>}
    </>
  );
}

function Artwork({ entry }: { entry: PublicEntry }) {
  const count = entry.stickers.length;
  return (
    <span className={styles.art} data-layout={count === 1 ? 'single' : count === 2 ? 'pair' : count <= 4 ? 'square' : 'sheet'}>
      {entry.stickers.slice(0, 6).map(sticker => <span key={sticker.id}><StickerArt sticker={sticker} /></span>)}
      {count > 6 && <small>+{count - 6}</small>}
    </span>
  );
}

function Rankings({ ranking, entries, open }: {
  ranking: ContestRank[];
  entries: Map<string, PublicEntry>;
  open: (entry: PublicEntry) => void;
}) {
  return (
    <section className="space-y-3">
      <p className={styles.description}>
        상위 3개 작품의 득표 수만 공개됩니다. 동점일 경우 현재 득표 수에 먼저 도달한 작품이 앞섭니다.
        투표 마감 24시간 전부터 순위가 비공개로 전환됩니다.
      </p>
      <ol className={styles.ranking}>
        {ranking.map(row => {
          const entry = entries.get(row.entry_id);
          if (!entry) return null;
          return (
            <li key={entry.id} data-rank={row.rank}>
              <button type="button" onClick={() => open(entry)}>
                <span className={styles.place}>{row.rank}위</span>
                <Artwork entry={entry} />
                <span className={styles.identity}><b>{entry.name}</b><span>{entry.author}</span></span>
                {row.rank <= 3 && row.votes != null && <strong>{row.votes.toLocaleString('ko-KR')}표</strong>}
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Controls({ entry, remaining, participate, pending, full }: ActionProps & { full?: boolean }) {
  const [picker, setPicker] = useState(false);
  const canVote = !pending && !entry.voted && remaining > 0;
  const [confirmVote, setConfirmVote] = useState(false);
  const choose = (emoji: string) => {
    setPicker(false);
    void participate(entry, 'reaction', entry.reaction === emoji ? null : emoji);
  };
  const reactions = entry.reactions;
  return (
    <div className={styles.controls}>
      {entry.mine ? <span className={styles.owner}>내 출품작</span> :
        <div className={styles.actions}>
          <button type="button" aria-label={entry.name + (entry.voted ? ' 투표 완료' : ' 투표하기')}
            disabled={!canVote} data-voted={entry.voted} onClick={() => setConfirmVote(true)}>
            {entry.voted ? <><Check /> 투표 완료</> : <><Vote /> 투표하기</>}
          </button>
          <button type="button" aria-label={entry.name + (entry.bookmarked ? ' 관심 취소' : ' 관심 등록')} title={entry.bookmarked ? '관심 취소' : '관심 등록'}
            disabled={pending} aria-pressed={entry.bookmarked} onClick={() => participate(entry, 'bookmark', !entry.bookmarked)}>
            <Bookmark fill={entry.bookmarked ? 'currentColor' : 'none'} />
          </button>
        </div>}
      <div className={styles.emojis} data-full={!!full}>
        {!entry.mine && <button type="button" aria-label={entry.name + ' 반응 추가'} title="반응 추가" disabled={pending} onClick={() => setPicker(true)}>
          <SmilePlus size={16} />
        </button>}
        {reactions.map(({ emoji, count }) => (
          <button key={emoji} type="button" disabled={pending || entry.mine} aria-pressed={emoji === entry.reaction}
            aria-label={`${emoji} ${count}개`} onClick={() => choose(emoji)}><span>{emoji}</span>{count.toLocaleString('ko-KR')}</button>
        ))}
      </div>
      {confirmVote && <Modal close={() => setConfirmVote(false)} label="투표 확인" small>
        <p className="wrap-anywhere text-sm"><b>「{entry.name}」</b>에 한 표를 사용합니다.</p>
        <p className={styles.description}>투표 후에는 취소하거나 다른 작품으로 옮길 수 없습니다.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className={styles.secondary} onClick={() => setConfirmVote(false)}>돌아가기</button>
          <button type="button" className={styles.primary} disabled={!canVote}
            onClick={() => { setConfirmVote(false); void participate(entry, 'vote', true); }}>투표 확정</button>
        </div>
      </Modal>}
      {picker && <Modal close={() => setPicker(false)} label="이모지 반응" small>
        <p className={styles.description}>한 팩에 한 가지 반응을 남길 수 있습니다. 같은 반응을 누르면 취소됩니다.</p>
        <EmojiPicker choose={choose} />
      </Modal>}
    </div>
  );
}

function Modal({ close, label, small, children }: { close: () => void; label: string; small?: boolean; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);
  return (
    <dialog ref={dialog} aria-label={label} className={styles.dialog} data-small={!!small} onCancel={close}
      onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <div>
        <header>
          <h3>{label}</h3>
          <button type="button" aria-label={label + ' 닫기'} onClick={close} className={styles.iconButton}><X size={18} /></button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

function PackDetail({ entry, onClose, children }: { entry: PublicEntry; onClose: () => void; children: ReactNode }) {
  const [index, setIndex] = useState(0);
  const stickers = entry.stickers;
  const sticker = stickers[index];
  const change = (delta: number) => setIndex(i => (i + delta + stickers.length) % stickers.length);
  return (
    <Modal label={entry.name} close={onClose}>
      <div className={styles.detail}>
        <p className={styles.description}>{entry.author}{entry.author && ' · '}{stickers.length}종</p>
        {entry.description && <p className={styles.description}>{entry.description}</p>}
        <div className={styles.stage}>
          {stickers.length > 1 && <button aria-label="이전 스티커" className={styles.iconButton} onClick={() => change(-1)}><ChevronLeft /></button>}
          <span><StickerArt sticker={sticker} animated /></span>
          {stickers.length > 1 && <button aria-label="다음 스티커" className={styles.iconButton} onClick={() => change(1)}><ChevronRight /></button>}
        </div>
        <div className="text-center text-sm font-black wrap-anywhere">{sticker.name}
          <span className="ml-2 text-xs text-muted-foreground">{STICKER_EFFECTS[sticker.effect]} · {index + 1} / {stickers.length}</span>
        </div>
        {stickers.length > 1 && <div className={styles.strip}>
          {stickers.map((s, i) => (
            <button type="button" key={s.id} aria-label={s.name + ' 확대'} aria-pressed={index === i} onClick={() => setIndex(i)}>
              <StickerArt sticker={s} />
            </button>
          ))}
        </div>}
      </div>
      {children}
    </Modal>
  );
}
