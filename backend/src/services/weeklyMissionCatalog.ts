import crypto from 'crypto';

export type WeeklyMissionDifficulty = 'easy' | 'normal' | 'hard';

export type WeeklyMissionCondition =
  | { kind: 'event_value'; event_type: string; target: number; label: string }
  | { kind: 'event_count'; event_type: string; target: number; label: string }
  | { kind: 'distinct_source'; event_type: string; target: number; label: string }
  | { kind: 'distinct_metadata'; event_type: string; metadata_key: string; target: number; label: string }
  | { kind: 'active_days'; event_type: string; target: number; label: string };

export type WeeklyMissionTemplate = {
  code: string;
  difficulty: WeeklyMissionDifficulty;
  families: string[];
  title: string;
  description: string;
  conditions: WeeklyMissionCondition[];
};

export const WEEKLY_MISSION_CATALOG_VERSION = 2;

const condition = {
  attendance: (target: number): WeeklyMissionCondition => ({ kind: 'distinct_source', event_type: 'login.daily', target, label: `${target}일 출석` }),
  minigame: (target: number): WeeklyMissionCondition => ({ kind: 'event_count', event_type: 'minigame.success', target, label: `미니게임 ${target}회 성공` }),
  minigameVariety: (target: number): WeeklyMissionCondition => ({ kind: 'distinct_metadata', event_type: 'minigame.success', metadata_key: 'game_type', target, label: `서로 다른 미니게임 ${target}종 성공` }),
  minigameDays: (target: number): WeeklyMissionCondition => ({ kind: 'active_days', event_type: 'minigame.success', target, label: `${target}일 동안 미니게임 성공` }),
  draw: (target: number): WeeklyMissionCondition => ({ kind: 'event_value', event_type: 'card.acquired', target, label: `카드 ${target}장 소환` }),
  drawDays: (target: number): WeeklyMissionCondition => ({ kind: 'active_days', event_type: 'card.acquired', target, label: `서로 다른 ${target}일에 카드 소환` }),
  fuse: (target: number): WeeklyMissionCondition => ({ kind: 'event_count', event_type: 'card.fused', target, label: `한계돌파 ${target}회 성공` }),
  fuseVariety: (target: number): WeeklyMissionCondition => ({ kind: 'distinct_metadata', event_type: 'card.fused', metadata_key: 'channel_id', target, label: `서로 다른 스트리머 ${target}명의 카드 한계돌파` }),
  sell: (target: number): WeeklyMissionCondition => ({ kind: 'event_value', event_type: 'card.sold', target, label: `보관함 카드 ${target}장 판매` })
};

const singleFamilyDefinitions: Array<{
  family: string;
  label: string;
  variants: Record<WeeklyMissionDifficulty, Array<{ title: string; description: string; conditions: WeeklyMissionCondition[] }>>;
}> = [
  { family: 'attendance', label: '출석', variants: {
    easy: [
      { title: '이번 주 첫걸음', description: '이번 주에 1일 출석하세요.', conditions: [condition.attendance(1)] },
      { title: '반가운 얼굴', description: '서로 다른 날에 2일 출석하세요.', conditions: [condition.attendance(2)] }
    ],
    normal: [
      { title: '꾸준한 방문', description: '서로 다른 날에 3일 출석하세요.', conditions: [condition.attendance(3)] },
      { title: '주간 단골', description: '서로 다른 날에 4일 출석하세요.', conditions: [condition.attendance(4)] }
    ],
    hard: [
      { title: '성실한 한 주', description: '서로 다른 날에 5일 출석하세요.', conditions: [condition.attendance(5)] },
      { title: '개근에 도전', description: '서로 다른 날에 6일 출석하세요.', conditions: [condition.attendance(6)] }
    ]
  }},
  { family: 'minigame', label: '미니게임', variants: {
    easy: [
      { title: '가볍게 몸풀기', description: '오늘의 미니게임을 2회 성공하세요.', conditions: [condition.minigame(2)] },
      { title: '세 번의 정답', description: '오늘의 미니게임을 3회 성공하세요.', conditions: [condition.minigame(3)] }
    ],
    normal: [
      { title: '미니게임 주자', description: '오늘의 미니게임을 8회 성공하세요.', conditions: [condition.minigame(8)] },
      { title: '종목 순회', description: '이번 주에 등장하는 서로 다른 미니게임 3종을 성공하세요.', conditions: [condition.minigameVariety(3)] }
    ],
    hard: [
      { title: '미니게임 마스터', description: '오늘의 미니게임을 18회 성공하세요.', conditions: [condition.minigame(18)] },
      { title: '다재다능', description: '이번 주에 등장하는 서로 다른 미니게임 4종을 성공하세요.', conditions: [condition.minigameVariety(4)] }
    ]
  }},
  { family: 'cosmetic', label: '카드 꾸미기', variants: {
    easy: [{ title: '카드 단장', description: '보유 카드에 코스메틱을 한 번 장착하세요.',
      conditions: [{ kind: 'event_count', event_type: 'cosmetic.equip', target: 1, label: '코스메틱 1회 장착' }] }],
    normal: [{ title: '카드 스타일링', description: '보유 카드에 코스메틱을 두 번 장착하세요.',
      conditions: [{ kind: 'event_count', event_type: 'cosmetic.equip', target: 2, label: '코스메틱 2회 장착' }] }],
    hard: [{ title: '컬렉션 꾸미기', description: '보유 카드에 코스메틱을 세 번 장착하세요.',
      conditions: [{ kind: 'event_count', event_type: 'cosmetic.equip', target: 3, label: '코스메틱 3회 장착' }] }]
  }},
  { family: 'draw', label: '소환', variants: {
    easy: [
      { title: '새 카드 두 장', description: '카드를 2장 소환하세요.', conditions: [condition.draw(2)] },
      { title: '작은 카드팩', description: '카드를 3장 소환하세요.', conditions: [condition.draw(3)] }
    ],
    normal: [
      { title: '카드 수집 주간', description: '카드를 8장 소환하세요.', conditions: [condition.draw(8)] },
      { title: '열 장의 만남', description: '카드를 10장 소환하세요.', conditions: [condition.draw(10)] }
    ],
    hard: [
      { title: '대규모 소환', description: '카드를 20장 소환하세요.', conditions: [condition.draw(20)] },
      { title: '수집가의 집념', description: '카드를 30장 소환하세요.', conditions: [condition.draw(30)] }
    ]
  }},
  { family: 'fusion', label: '한계돌파', variants: {
    easy: [
      { title: '첫 한계돌파', description: '한계돌파를 1회 성공하세요.', conditions: [condition.fuse(1)] },
      { title: '두 번 더 강하게', description: '한계돌파를 2회 성공하세요.', conditions: [condition.fuse(2)] }
    ],
    normal: [
      { title: '성장 가속', description: '한계돌파를 3회 성공하세요.', conditions: [condition.fuse(3)] },
      { title: '고른 성장', description: '서로 다른 스트리머 3명의 카드를 한계돌파하세요.', conditions: [condition.fuseVariety(3)] }
    ],
    hard: [
      { title: '한계를 넘어서', description: '한계돌파를 8회 성공하세요.', conditions: [condition.fuse(8)] },
      { title: '컬렉션 강화', description: '서로 다른 스트리머 6명의 카드를 한계돌파하세요.', conditions: [condition.fuseVariety(6)] }
    ]
  }},
  { family: 'inventory_sale', label: '보관함 판매', variants: {
    easy: [
      { title: '보관함 정리', description: '보관함에서 카드 3장을 판매하세요.', conditions: [condition.sell(3)] },
      { title: '가벼운 정돈', description: '보관함에서 카드 5장을 판매하세요.', conditions: [condition.sell(5)] }
    ],
    normal: [
      { title: '본격 정리', description: '보관함에서 카드 12장을 판매하세요.', conditions: [condition.sell(12)] },
      { title: '깔끔한 보관함', description: '보관함에서 카드 15장을 판매하세요.', conditions: [condition.sell(15)] }
    ],
    hard: [
      { title: '대청소', description: '보관함에서 카드 30장을 판매하세요.', conditions: [condition.sell(30)] },
      { title: '정리의 달인', description: '보관함에서 카드 40장을 판매하세요.', conditions: [condition.sell(40)] }
    ]
  }}
];

const singles: WeeklyMissionTemplate[] = singleFamilyDefinitions.flatMap(({ family, variants }) =>
  (Object.keys(variants) as WeeklyMissionDifficulty[]).flatMap((difficulty) =>
    variants[difficulty].map((variant, index) => ({
      code: `${family}_${difficulty}_${index + 1}`,
      difficulty,
      families: [family],
      ...variant
    }))
  )
);

const compound: WeeklyMissionTemplate[] = [
  { code: 'compound_easy_1', difficulty: 'easy', families: ['attendance', 'minigame'], title: '출석하고 한 판', description: '이번 주에 방문하고 미니게임도 즐겨 보세요.', conditions: [condition.attendance(1), condition.minigame(2)] },
  { code: 'compound_easy_2', difficulty: 'easy', families: ['draw', 'inventory_sale'], title: '뽑고 정리하기', description: '카드를 소환하고 보관함도 정리하세요.', conditions: [condition.draw(3), condition.sell(3)] },
  { code: 'compound_easy_3', difficulty: 'easy', families: ['draw', 'fusion'], title: '소환과 성장', description: '새 카드를 만나고 한계돌파도 성공하세요.', conditions: [condition.draw(3), condition.fuse(1)] },
  { code: 'compound_normal_1', difficulty: 'normal', families: ['attendance', 'minigame'], title: '꾸준한 도전자', description: '여러 날 방문하며 미니게임에 도전하세요.', conditions: [condition.attendance(3), condition.minigame(6)] },
  { code: 'compound_normal_2', difficulty: 'normal', families: ['draw', 'fusion'], title: '수집과 강화', description: '카드를 모으고 한계돌파로 성장시키세요.', conditions: [condition.draw(8), condition.fuse(3)] },
  { code: 'compound_hard_1', difficulty: 'hard', families: ['attendance', 'minigame'], title: '한 주의 도전자', description: '꾸준히 방문하며 미니게임 실력을 증명하세요.', conditions: [condition.attendance(4), condition.minigame(15)] },
  { code: 'compound_hard_2', difficulty: 'hard', families: ['draw', 'fusion'], title: '수집가의 성장 주간', description: '대량 소환과 한계돌파를 모두 달성하세요.', conditions: [condition.draw(20), condition.fuse(8)] },
];

const weeklyRoutines: WeeklyMissionTemplate[] = [
  { code: 'routine_easy_1', difficulty: 'easy', families: ['minigame'], title: '다시 찾은 게임방', description: '서로 다른 2일에 미니게임을 성공하세요.', conditions: [condition.minigameDays(2)] },
  { code: 'routine_easy_2', difficulty: 'easy', families: ['draw'], title: '매일 새로운 만남', description: '서로 다른 2일에 카드를 소환하세요.', conditions: [condition.drawDays(2)] },
  { code: 'routine_easy_3', difficulty: 'easy', families: ['minigame', 'inventory_sale'], title: '게임 뒤 가벼운 정리', description: '미니게임도 성공하고 보관함도 정리하세요.', conditions: [condition.minigame(2), condition.sell(2)] },
  { code: 'routine_normal_1', difficulty: 'normal', families: ['minigame'], title: '게임방 단골', description: '서로 다른 3일에 미니게임을 성공하고, 총 6회 성공하세요.', conditions: [condition.minigameDays(3), condition.minigame(6)] },
  { code: 'routine_normal_2', difficulty: 'normal', families: ['draw'], title: '차곡차곡 수집', description: '서로 다른 3일에 소환하며 카드 6장을 모으세요.', conditions: [condition.drawDays(3), condition.draw(6)] },
  { code: 'routine_normal_3', difficulty: 'normal', families: ['fusion', 'minigame'], title: '실력과 카드의 성장', description: '미니게임과 한계돌파를 모두 성공하세요.', conditions: [condition.minigame(5), condition.fuse(2)] },
  { code: 'routine_hard_1', difficulty: 'hard', families: ['minigame'], title: '꾸준한 게임 실력', description: '서로 다른 4일에 미니게임을 성공하고, 총 12회 성공하세요.', conditions: [condition.minigameDays(4), condition.minigame(12)] },
  { code: 'routine_hard_2', difficulty: 'hard', families: ['draw', 'fusion'], title: '폭넓은 컬렉션 성장', description: '카드 15장을 소환하고 서로 다른 스트리머 4명의 카드를 한계돌파하세요.', conditions: [condition.draw(15), condition.fuseVariety(4)] },
  { code: 'routine_hard_4', difficulty: 'hard', families: ['attendance', 'minigame', 'draw'], title: '치카포 Lite를 즐기는 한 주', description: '출석·미니게임·소환을 모두 즐겨 보세요.', conditions: [condition.attendance(3), condition.minigame(10), condition.draw(10)] }
];

// Keep replacements possible even on Sunday evening for collectors joining late.
export const transitionCollectionMission = (
  difficulty: WeeklyMissionDifficulty, slot: number, family: string, daysLeft: number
): WeeklyMissionTemplate => {
  const target = Math.min(daysLeft, difficulty === 'easy' ? 1 : difficulty === 'normal' ? 2 : 3);
  const goal = family === 'fusion' ? condition.fuse(target) : family === 'inventory_sale' ? condition.sell(target) : condition.draw(target);
  return {
    code: `lite_transition_${family}_${difficulty}_${slot}`, difficulty, families: [family],
    title: goal.label, description: `이번 주 목표는 ${goal.label}입니다.`, conditions: [goal]
  };
};

export const WEEKLY_MISSION_CATALOG: WeeklyMissionTemplate[] = [...singles, ...compound, ...weeklyRoutines];

const DAILY_MINIGAMES = ['quiz', 'match', 'fan_meeting', 'streamer_catch', 'sequence_relay'] as const;

export const scheduledMinigameForKstDate = (kstDate: string): string => {
  const digest = crypto.createHash('sha256').update(`chikapo-daily-minigame:${kstDate}`).digest();
  return DAILY_MINIGAMES[digest.readUInt32BE(0) % DAILY_MINIGAMES.length];
};

export const weeklyMissionReward = (difficulty: WeeklyMissionDifficulty) => ({
  points: difficulty === 'easy' ? 900 : difficulty === 'normal' ? 1500 : 3200,
  minigame_tickets: difficulty === 'normal' ? 1 : 0,
  free_draw_tickets: difficulty === 'hard' ? 1 : 0
});
