import { useState } from 'react';
import { ImagePlus, LoaderCircle, Trash2, Upload } from 'lucide-react';
import { apiFetch } from '@/lib/api';
import { STICKER_EFFECTS, type StickerDefinition, type StickerEffect, type StickerImage } from '@/lib/stickers';
import { StickerArt } from './StickerArt';

const PACK_LIMIT = 24;
const imageTypes = ['image/png', 'image/webp', 'image/jpeg', 'image/gif'];

export function stickerPackError(stickers: StickerImage[], limit = PACK_LIMIT) {
  if (!stickers.length) return '스티커가 한 종류 이상 필요합니다.';
  if (stickers.length > limit) return `한 팩에는 ${limit}종까지 담을 수 있습니다.`;
  for (const [index, sticker] of stickers.entries()) {
    if (!sticker.name.trim()) return `${index + 1}번째 스티커 이름이 필요합니다.`;
    if (!sticker.image_url) return `${index + 1}번째 스티커 이미지가 필요합니다.`;
  }
}

async function uploadSticker(file: File, path = '/admin/shop/sticker-image') {
  if (!imageTypes.includes(file.type) || file.size > 5 * 1024 * 1024) {
    throw new Error('5MB 이하의 PNG, WebP, JPEG, GIF 이미지만 등록할 수 있습니다.');
  }
  const body = new FormData();
  body.append('image', file);
  const response = await apiFetch(path, { method: 'POST', body });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.image_url) throw new Error(data?.message || '스티커 이미지를 업로드하지 못했습니다.');
  return { image_url: String(data.image_url), animated: data.animated === true ? true : undefined };
}

type EditorProps = {
  editing: boolean;
  setUploading: (uploading: boolean) => void;
} & (
  | { contest: { limit: number; uploadPath: string }; stickers: StickerImage[]; onChange: (stickers: StickerImage[]) => void }
  | { contest?: undefined; stickers: StickerDefinition[]; onChange: (stickers: StickerDefinition[]) => void }
);

export function StickerPackEditor(props: EditorProps) {
  const { stickers, editing, contest, setUploading } = props;
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const limit = contest?.limit ?? PACK_LIMIT;
  const onChange = (next: (StickerImage & { effect?: StickerEffect })[]) => {
    if (props.contest) props.onChange(next);
    else props.onChange(next.map(s => ({ ...s, effect: s.effect ?? 'plain' })));
  };
  const update = (id: string, patch: Partial<StickerDefinition>) => {
    onChange(stickers.map(sticker => sticker.id === id ? { ...sticker, ...patch } : sticker));
  };

  const upload = async (input: HTMLInputElement, replace?: string) => {
    const files = Array.from(input.files || []);
    input.value = '';
    if (!files.length || progress) return;
    if (!replace && stickers.length + files.length > limit) {
      setError(`한 팩에 최대 ${limit}종까지 담을 수 있습니다. 현재 ${limit - stickers.length}종을 더 추가할 수 있습니다.`);
      return;
    }
    setError('');
    setUploading(true);
    const additions: StickerImage[] = [];
    const failures: string[] = [];
    try {
      for (const [index, file] of files.entries()) {
        setProgress(`이미지 업로드 중 ${index + 1} / ${files.length}`);
        try {
          const image = await uploadSticker(file, contest?.uploadPath);
          if (replace) update(replace, image);
          else additions.push({
            ...image, id: crypto.randomUUID(),
            name: file.name.replace(/\.[^.]*$/, '').slice(0, 40),
          });
        } catch (cause) {
          failures.push(file.name + ' · ' + (cause instanceof Error ? cause.message : '업로드 실패'));
        }
      }
      if (additions.length) onChange([...stickers, ...additions]);
      if (failures.length) setError(failures.join('\n'));
    } finally {
      setProgress('');
      setUploading(false);
    }
  };

  const replaceImage = (id: string, index: number) => (
    <label className={`relative flex ${contest ? 'shrink-0' : 'w-full'} cursor-pointer items-center justify-center gap-1 overflow-hidden rounded-lg border border-border p-1.5 text-[10px] font-bold hover:bg-secondary focus-within:ring-2 focus-within:ring-primary`}>
      <Upload className="size-3" /> 교체
      <input className="absolute inset-0 w-full cursor-pointer opacity-0" type="file" accept={imageTypes.join(',')}
        aria-label={`${index + 1}번째 스티커 이미지 교체`} onChange={event => void upload(event.currentTarget, id)} />
    </label>
  );

  return (
    <fieldset className="min-w-0 space-y-3 rounded-2xl border border-border bg-secondary/20 p-3" disabled={!!progress}>
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-black">스티커 구성</h4>
        <span className="text-xs font-bold text-muted-foreground">{stickers.length} / {limit}종</span>
      </div>
      {!contest && <p className="text-[11px] leading-relaxed text-muted-foreground">
        {editing ? '이미지, 이름, 효과를 바꾸면 기존 구매자의 스티커에도 반영됩니다.'
          : '종류별로 한 장씩 들어갑니다. 등록 후에는 스티커를 추가하거나 삭제할 수 없어요.'}
      </p>}
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        PNG · JPEG · GIF · WebP · 파일당 5MB 이하<br />
        움직이는 GIF와 WebP는 최대 180프레임, 원본 전체 5천만 픽셀까지 등록할 수 있습니다.
      </p>
      {stickers.map((sticker, index) => (
        <div key={sticker.id} className={`flex ${contest ? 'items-center' : 'items-start'} gap-2 rounded-xl border border-border bg-card p-2 sm:gap-3 sm:p-3`}>
          <div className={contest ? 'w-12 shrink-0 sm:w-16' : 'flex w-14 shrink-0 flex-col items-center gap-1.5 sm:w-20'}>
            <div className="aspect-square w-full rounded-xl bg-secondary/65 p-1.5">
              <StickerArt sticker={sticker} animated />
            </div>
            {!contest && replaceImage(sticker.id, index)}
          </div>
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-center gap-1">
              <input value={sticker.name} onChange={event => update(sticker.id, { name: event.target.value })}
                maxLength={40} aria-label={`${index + 1}번째 스티커 이름`} placeholder="스티커 이름"
                className="min-w-0 flex-1 rounded-lg border border-border bg-secondary/30 px-2 py-2 text-xs font-bold" />
              {contest && replaceImage(sticker.id, index)}
              {!editing && (
                <button type="button" aria-label={`${index + 1}번째 스티커 삭제`}
                  onClick={() => onChange(stickers.filter(entry => entry.id !== sticker.id))}
                  className="rounded-lg p-2 text-muted-foreground hover:bg-rose-500/10 hover:text-rose-500">
                  <Trash2 className="size-4" />
                </button>
              )}
            </div>
            {!contest && <label className="flex items-center gap-2 text-[11px] font-bold">
              효과
              <select value={props.stickers[index].effect} onChange={event => update(sticker.id, { effect: event.target.value as StickerEffect })}
                aria-label={`${index + 1}번째 스티커 효과`} className="min-w-0 flex-1 rounded-lg border border-border bg-secondary/30 px-2 py-2 text-xs">
                {Object.entries(STICKER_EFFECTS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>}
          </div>
        </div>
      ))}
      {!editing && stickers.length < limit && (
        <label className="relative flex cursor-pointer items-center justify-center gap-1.5 overflow-hidden rounded-lg bg-primary/10 px-3 py-2.5 text-xs font-bold text-primary hover:bg-primary/15 focus-within:ring-2 focus-within:ring-primary">
          <ImagePlus className="size-4" /> 이미지 추가 <span className="text-[10px] font-medium">(여러 장 선택 가능)</span>
          <input type="file" multiple accept={imageTypes.join(',')} aria-label="스티커 이미지 추가"
            className="absolute inset-0 w-full cursor-pointer opacity-0" onChange={event => void upload(event.currentTarget)} />
        </label>
      )}
      {progress && <p role="status" className="flex items-center gap-1.5 text-xs font-bold text-primary"><LoaderCircle className="size-3 animate-spin" /> {progress}</p>}
      {error && <p role="alert" className="whitespace-pre-wrap break-all text-xs text-rose-500">{error}</p>}
    </fieldset>
  );
}
