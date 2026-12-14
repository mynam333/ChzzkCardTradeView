import EmojiPicker, { type EmojiClickData } from 'emoji-picker-react';
import ko from 'emoji-picker-react/data/emojis-ko';
import { useApp } from './AppContext';

export default function ContestEmojiPicker({ choose }: { choose: (value: string) => void }) {
  const { theme } = useApp();
  const pick = (item: EmojiClickData) => choose(item.emoji);
  return <EmojiPicker
    theme={theme} emojiStyle="native" emojiData={ko}
    width="100%" height="min(52dvh, 350px)" reactionsDefaultOpen autoFocusSearch={false}
    reactions={['1f44d', '2764-fe0f', '1f606', '1f62e', '1f525']}
    onReactionClick={pick} onEmojiClick={pick} previewConfig={{ showPreview: false }}
    labels={{
      reactions: '빠른 반응', expandReactions: '전체 이모지', categoryNavigation: '분류',
      searchPlaceholder: '이모지 검색', searchLabel: '이모지 검색', searchClear: '검색어 지우기',
      searchResultsNone: '검색 결과가 없습니다.', searchResultsOne: '검색 결과 1개', searchResultsMany: '검색 결과 %n개'
    }}
  />;
}
