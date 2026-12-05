'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Award,
  CheckCircle2,
  Gamepad2,
  Home,
  Layers,
  MessageCircle,
  MessageCircleHeart,
  PauseCircle,
  PlayCircle,
  Sparkles,
  Store,
  TrendingUp,
  ChevronsUpDown,
  User,
  UserRound,
  X
} from 'lucide-react';
import { TabId, useApp } from './AppContext';
import { apiFetch } from '@/lib/api';

type TutorialSection =
  | 'welcome'
  | 'main'
  | 'shop'
  | 'inventory'
  | 'arcade'
  | 'achievements'
  | 'friends'
  | 'my-info'
  | 'wrap-up';

type TutorialStep = {
  id: string;
  section: TutorialSection;
  tab: TabId;
  title: string;
  lines: string[];
  tip?: string;
  actionLabel?: string;
  target?: string;
  waitForEvent?: string;
  grantGachaTicket?: boolean;
  shopSubTab?: 'gacha_shop';
  openFriendsPanel?: boolean;
  demo?: 'inventory-menu' | 'minigame-result';
};

type HighlightRect = {
  top: number;
  left: number;
  width: number;
  height: number;
};

const TUTORIAL_VERSION = '2026-06-24-v1';
const MANUAL_START_EVENT = 'chikapo-start-tutorial';
const UARU_CHANNEL_ID = '6d395c84c99777272f872171b4dfc122';

const sectionLabels: Record<TutorialSection, string> = {
  welcome: '시작',
  main: '메인',
  shop: '상점',
  inventory: '보관함',
  arcade: '미니게임',
  achievements: '업적&미션',
  friends: '친구',
  'my-info': '내 정보',
  'wrap-up': '마무리'
};

const sectionIcons: Record<TutorialSection, typeof Sparkles> = {
  welcome: Sparkles,
  main: Home,
  shop: Store,
  inventory: Layers,
  arcade: Gamepad2,
  achievements: Award,
  friends: MessageCircle,
  'my-info': User,
  'wrap-up': CheckCircle2
};

const tutorialSteps: TutorialStep[] = [
  {
    id: 'hello',
    section: 'welcome',
    tab: 'main',
    title: '치카포 Lite를 빠르게 둘러볼게요',
    lines: [
      '치카포 Lite는 좋아하는 치지직 스트리머를 카드로 모으는 수집형 카드 서비스예요.',
      '제가 화면을 옮겨 드릴 테니, "어디서 뭘 하면 되는지"만 편하게 감 잡으면 됩니다.'
    ],
    tip: '중간에 스킵해도 괜찮고, 내 정보에서 언제든 다시 열 수 있어요.'
  },
  {
    id: 'service-loop',
    section: 'welcome',
    tab: 'main',
    title: '큰 흐름은 이렇게 굴러가요',
    lines: [
      '뽑은 카드는 보관함에서 꾸미거나 대표 카드로 설정할 수 있어요.',
      '시스템에 카드를 팔면 한 장당 티켓 조각 1개를 받아요. 조각 3개가 모이면 무료 뽑기권 1장이 생겨요.'
    ],
    tip: '비공식 팬 서비스라서 치지직/네이버 공식 서비스는 아니에요.'
  },
  {
    id: 'main-overview',
    section: 'main',
    tab: 'main',
    title: '메인은 오늘의 현황판이에요',
    lines: [
      '공지와 서비스 통계를 먼저 보는 출발점입니다.',
      '뭔가 달라졌나 싶을 때는 메인에서 분위기부터 보고 움직이면 좋아요.'
    ],
    actionLabel: '메인 확인',
    target: 'main-landing'
  },
  {
    id: 'main-news',
    section: 'main',
    tab: 'main',
    title: '공지와 이벤트는 여기서 챙겨요',
    lines: [
      '플랫폼 새소식에는 운영 공지, 이벤트, 업데이트가 짧게 모여 있어요.',
      '제목을 누르면 자세한 내용을 볼 수 있고, 중요한 공지는 팝업으로도 뜰 수 있습니다.'
    ],
    tip: '처음 보는 기능이 생겼다면 공지부터 확인하면 헷갈릴 일이 줄어요.',
    target: 'main-news'
  },
  {
    id: 'shop-gacha',
    section: 'shop',
    tab: 'shop',
    title: '상점의 시작은 카드 소환이에요',
    lines: [
      '상점에는 카드 소환과 코스메틱 구매 메뉴가 있어요.',
      '처음이라면 무료 소환부터 눌러 보세요. 체험용 티켓을 받을 수 있으면 제가 한 장 준비해 둘게요.'
    ],
    tip: '소환은 포인트나 무료 소환권을 쓰고, 모든 스트리머 카드는 같은 확률로 나와요.',
    target: 'shop-gacha-button',
    grantGachaTicket: true,
    waitForEvent: 'chikapo:gacha-result',
    shopSubTab: 'gacha_shop',
    actionLabel: '소환 결과 기다리는 중'
  },
  {
    id: 'shop-gacha-result',
    section: 'shop',
    tab: 'shop',
    title: '소환 결과는 카드 정보까지 같이 봐요',
    lines: [
      '카드에는 스트리머 이름과 별 등급이 표시돼요.',
      '좋아하는 카드는 보관함에서 꾸미거나 대표 카드로 써도 좋아요.'
    ],
    target: 'shop-gacha-result-card',
    shopSubTab: 'gacha_shop',
    actionLabel: '결과 확인'
  },
  {
    id: 'shop-cosmetics',
    section: 'shop',
    tab: 'shop',
    title: '코스메틱으로 카드를 꾸밀 수 있어요',
    lines: [
      '테두리와 이름 효과 같은 코스메틱은 카드의 분위기를 바꿔 주는 장식이에요.',
      '구매한 코스메틱은 보관함에서 카드에 입혀서 내 컬렉션을 더 또렷하게 보여줄 수 있습니다.'
    ],
    tip: '한정 판매나 판매 기간이 있는 아이템은 수량과 남은 시간을 같이 확인해 주세요.',
    target: 'shop-cosmetics',
    shopSubTab: 'gacha_shop'
  },
  {
    id: 'inventory-core',
    section: 'inventory',
    tab: 'inventory',
    title: '보관함은 내 카드의 작업대예요',
    lines: [
      '카드를 정렬하고, 즐겨찾기하고, 코스메틱을 입힐 수 있어요.',
      '여러 장을 한꺼번에 팔 때는 다중 선택을 사용하세요.'
    ],
    target: 'inventory-list'
  },
  {
    id: 'inventory-filters',
    section: 'inventory',
    tab: 'inventory',
    title: '카드가 많아지면 먼저 걸러 보세요',
    lines: [
      '보관함에서는 스트리머 이름, 등급, 정렬, 보유 상태를 기준으로 카드를 찾을 수 있어요.',
      '방송 모드를 켜면 카드 이미지를 0성 이미지로 보여줘서 화면 공유할 때도 부담이 덜합니다.'
    ],
    target: 'inventory-filters'
  },
  {
    id: 'inventory-menu',
    section: 'inventory',
    tab: 'inventory',
    title: '카드 메뉴에서 대부분의 작업을 시작해요',
    lines: [
      '카드를 누르면 시스템 판매, 대표 카드 설정 같은 메뉴가 열립니다.',
      '커스텀 이미지에 문제가 있으면 이미지 신고를 눌러 주세요.'
    ],
    tip: '판매할 카드를 선택하면 받을 티켓 조각 수를 확인할 수 있어요.',
    target: 'inventory-list',
    demo: 'inventory-menu'
  },
  {
    id: 'inventory-bulk',
    section: 'inventory',
    tab: 'inventory',
    title: '중복 카드는 한 번에 정리할 수 있어요',
    lines: [
      '카드가 많이 쌓이면 일괄 선택과 일괄 판매로 중복 카드를 빠르게 정리할 수 있어요.',
      '단, 즐겨찾기나 잠금 카드까지 같이 정리하지 않도록 선택 범위를 꼭 확인해 주세요.'
    ],
    target: 'inventory-bulk-actions'
  },
  {
    id: 'achievements-overview',
    section: 'achievements',
    tab: 'achievements',
    title: '업적과 이번 주 미션을 확인해요',
    lines: [
      '업적&미션 탭에서 카드 수집과 미니게임으로 달성한 업적과 받을 보상을 확인해 보세요.',
      '매주 월요일 0시(한국 시간)에 나만의 주간 미션 다섯 개가 새로 열려요. 이번 주 보상은 그전에 받아 주세요.'
    ],
    target: 'achievements-overview'
  },
  {
    id: 'achievements-rewards',
    section: 'achievements',
    tab: 'achievements',
    title: '완료한 업적은 보상을 꼭 받아요',
    lines: [
      '완료 상태가 된 업적은 포인트, 카드, 코스메틱, 무료 소환권, 칭호 같은 보상을 줄 수 있어요.',
      '수령 버튼을 눌러야 내 자산에 들어오는 보상도 있으니, 보상 대기 숫자를 가끔 확인해 주세요.'
    ],
    target: 'achievements-list'
  },
  {
    id: 'friends-core',
    section: 'friends',
    tab: 'friends',
    title: '친구 탭에서는 사람을 찾고 이어져요',
    lines: [
      '닉네임으로 친구를 검색하고 신청하면, 수락된 친구끼리 1:1 톡을 열 수 있어요.',
      '함께 게임하는 사람을 친구로 묶어 두면 이동이 훨씬 편해집니다.'
    ],
    tip: '원하지 않는 유저는 내 정보의 차단에서 친구 신청도 함께 막을 수 있어요.',
    target: 'friends-search',
    openFriendsPanel: true
  },
  {
    id: 'friends-chat',
    section: 'friends',
    tab: 'friends',
    title: '친구가 되면 1:1 톡을 쓸 수 있어요',
    lines: [
      '친구 목록에서 대화를 열면 텍스트, 첨부, 링크 미리보기 같은 대화 기능을 사용할 수 있어요.',
      '톡방을 보고 있을 때 바로 읽힌 메시지는 알림을 줄이고, 보고 있지 않을 때만 사이트 알림이나 푸시로 알려줍니다.'
    ],
    target: 'friends-list',
    openFriendsPanel: true
  },
  {
    id: 'arcade-points',
    section: 'arcade',
    tab: 'arcade',
    title: '미니게임은 포인트를 보태는 길이에요',
    lines: [
      '하루에 도전할 수 있는 게임과 연습용 게임이 나뉘어 있어요.',
      '카드를 사고 싶거나 소환을 더 하고 싶을 때 포인트를 조금씩 모으는 보조 루트라고 생각하면 됩니다.'
    ],
    target: 'arcade-daily-game'
  },
  {
    id: 'arcade-tickets',
    section: 'arcade',
    tab: 'arcade',
    title: '티켓과 일일 도전 횟수를 확인해요',
    lines: [
      '미니게임은 무제한으로 보상을 주는 구조가 아니라, 티켓이나 일일 제한을 확인하면서 즐기는 쪽에 가까워요.',
      '연습 모드는 부담 없이 감을 익힐 때 좋고, 실제 보상은 안내된 조건을 보고 도전하면 됩니다.'
    ],
    target: 'arcade-tickets'
  },
  {
    id: 'my-info-settings',
    section: 'my-info',
    tab: 'my-info',
    title: '내 정보에서는 프로필을 정리해요',
    lines: [
      '대표 카드, 상태 메시지, 칭호를 정하면 다른 사람이 보는 내 프로필이 더 또렷해져요.',
      '구독이나 이벤트로 얻은 칭호가 있다면 여기서 장착하고 새로고침으로 상태를 다시 확인할 수 있습니다.'
    ],
    target: 'my-info-profile'
  },
  {
    id: 'my-info-images',
    section: 'my-info',
    tab: 'my-info',
    title: '스트리머라면 카드 이미지도 관리해요',
    lines: [
      '본인 채널로 확인되는 스트리머는 카드 배경 이미지를 직접 바꿀 수 있어요.',
      '이미지는 저장할 때 최적화되어 올라가고, 부적절한 이미지는 신고나 운영 조치 대상이 될 수 있습니다.'
    ],
    target: 'my-info-images'
  },
  {
    id: 'my-info-coupon-push',
    section: 'my-info',
    tab: 'my-info',
    title: '쿠폰과 푸시 알림도 여기서 챙겨요',
    lines: [
      '이벤트 쿠폰은 내 정보의 쿠폰 입력칸에 넣으면 보상을 받을 수 있어요.',
      '푸시 알림을 켜두면 친구 메시지와 운영 알림처럼 놓치기 쉬운 소식을 더 빨리 받을 수 있습니다.'
    ],
    target: 'my-info-coupon'
  },
  {
    id: 'my-info-safety',
    section: 'my-info',
    tab: 'my-info',
    title: '불편한 유저는 차단으로 정리해요',
    lines: [
      '차단한 유저는 친구 신청이나 대화 같은 커뮤니티 기능에서 더 멀리 둘 수 있어요.',
      '개인정보와 탈퇴 같은 민감한 설정도 같은 화면 아래쪽에 있으니, 필요한 때만 신중하게 만지면 됩니다.'
    ],
    target: 'my-info-blocks'
  },
  {
    id: 'wrap-up-done',
    section: 'wrap-up',
    tab: 'main',
    title: '이제 어디서 시작할지 보일 거예요',
    lines: [
      '메인에서 흐름을 보고, 상점에서 카드를 뽑고 보관함에서 컬렉션을 확인해 보세요.',
      '헷갈리면 내 정보의 "튜토리얼 다시 보기"로 언제든 돌아와도 좋아요.'
    ],
    actionLabel: '튜토리얼 완료'
  }
];
const completedStorageKey = (userId: string | number) => `chikapo_tutorial_completed:${TUTORIAL_VERSION}:${userId}`;
const sessionStorageKey = (userId: string | number) => `chikapo_tutorial_session_seen:${TUTORIAL_VERSION}:${userId}`;
const completedAnyVersionStorageKey = (userId: string | number) => `chikapo_tutorial_completed:any:${userId}`;
const hasAnyLocalTutorialCompletion = (userId: string | number) => {
  if (localStorage.getItem(completedAnyVersionStorageKey(userId)) === '1') return true;
  if (localStorage.getItem(completedStorageKey(userId)) === '1') return true;
  const suffix = `:${userId}`;
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key?.startsWith('chikapo_tutorial_completed:') && key.endsWith(suffix)) return true;
  }
  return false;
};

export const TutorialGuide: React.FC = () => {
  const { user, activeTab, setActiveTab, refreshUserData, toast, theme } = useApp();
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [stepIndex, setStepIndex] = useState(0);
  const [highlightRect, setHighlightRect] = useState<HighlightRect | null>(null);
  const [waitingSatisfied, setWaitingSatisfied] = useState(false);
  const [actionStatus, setActionStatus] = useState('');
  const [gachaRewardClaiming, setGachaRewardClaiming] = useState(false);
  const [mobilePanelPosition, setMobilePanelPosition] = useState<'bottom' | 'top'>('bottom');
  const [uaruImageUrl, setUaruImageUrl] = useState(`https://api.dicebear.com/10.x/fun-emoji/png?seed=${UARU_CHANNEL_ID}`);
  const [tutorialProgressCheckedFor, setTutorialProgressCheckedFor] = useState<string | null>(null);
  const [tutorialCompletedOnBackend, setTutorialCompletedOnBackend] = useState(false);
  // 티켓 지급을 스텝당 1회만 시도하기 위한 가드 (effect 재실행에 따른 중복 호출·로딩 고착 방지)
  const claimedTicketStepRef = useRef<string | null>(null);

  const step = tutorialSteps[stepIndex];
  const sectionStepNumbers = useMemo(() => {
    const counts = new Map<TutorialSection, number>();
    return tutorialSteps.map((item) => {
      const nextCount = (counts.get(item.section) ?? 0) + 1;
      counts.set(item.section, nextCount);
      return nextCount;
    });
  }, []);
  const sectionTotal = useMemo(() => {
    return tutorialSteps.filter((item) => item.section === step.section).length;
  }, [step.section]);
  const SectionIcon = sectionIcons[step.section];
  const progress = Math.round(((stepIndex + 1) / tutorialSteps.length) * 100);
  const canGoBack = stepIndex > 0;
  const isLastStep = stepIndex === tutorialSteps.length - 1;
  const isWaitingForAction = !!step.waitForEvent && !waitingSatisfied;
  const targetSelector = step.target ? `[data-tour="${step.target}"]` : '';

  const startTutorial = (initialStep = 0) => {
    setStepIndex(initialStep);
    setWaitingSatisfied(false);
    setActionStatus('');
    setCollapsed(false);
    claimedTicketStepRef.current = null; // 재시작 시 티켓 지급 가드 초기화
    setOpen(true);
  };

  const markCompleted = () => {
    if (!user?.id) return;
    localStorage.setItem(completedStorageKey(user.id), '1');
    localStorage.setItem(completedAnyVersionStorageKey(user.id), '1');
    sessionStorage.setItem(sessionStorageKey(user.id), '1');
    setTutorialCompletedOnBackend(true);
    void apiFetch('/tutorial/progress', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ version: TUTORIAL_VERSION })
    }).catch((err) => {
      console.warn('[TutorialGuide] 튜토리얼 완료 상태 저장 실패:', err);
    });
  };

  const finishTutorial = () => {
    markCompleted();
    setOpen(false);
    setCollapsed(false);
    setHighlightRect(null);
  };

  const skipTutorial = () => {
    markCompleted();
    setOpen(false);
    setCollapsed(false);
    setHighlightRect(null);
  };

  const goToStep = (nextIndex: number) => {
    setWaitingSatisfied(false);
    setActionStatus('');
    setStepIndex(Math.max(0, Math.min(tutorialSteps.length - 1, nextIndex)));
  };

  useEffect(() => {
    if (!user?.id) return;

    const handleManualStart = () => startTutorial(0);
    window.addEventListener(MANUAL_START_EVENT, handleManualStart);
    return () => window.removeEventListener(MANUAL_START_EVENT, handleManualStart);
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id) {
      setTutorialProgressCheckedFor(null);
      setTutorialCompletedOnBackend(false);
      return;
    }

    const userId = String(user.id);
    let cancelled = false;
    setTutorialProgressCheckedFor(null);
    setTutorialCompletedOnBackend(false);

    const localCompleted = localStorage.getItem(completedStorageKey(user.id)) === '1';
    const localCompletedAnyVersion = hasAnyLocalTutorialCompletion(user.id);
    apiFetch(`/tutorial/progress?version=${encodeURIComponent(TUTORIAL_VERSION)}`)
      .then(async (res) => {
        if (!res.ok) return { completed: localCompleted, completed_any_version: localCompletedAnyVersion };
        return res.json();
      })
      .then((data) => {
        if (cancelled) return;
        const completedAnyVersion = !!data?.completed_any_version || !!data?.completed || localCompletedAnyVersion;
        const completed = !!data?.completed || localCompleted || completedAnyVersion;
        setTutorialCompletedOnBackend(completed);
        if (completed) {
          localStorage.setItem(completedStorageKey(user.id), '1');
          sessionStorage.setItem(sessionStorageKey(user.id), '1');
        }
        if (completedAnyVersion) {
          localStorage.setItem(completedAnyVersionStorageKey(user.id), '1');
        }
        if (!data?.completed && localCompleted) {
          void apiFetch('/tutorial/progress', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ version: TUTORIAL_VERSION })
          }).catch((err) => {
            console.warn('[TutorialGuide] 로컬 튜토리얼 완료 상태 백엔드 동기화 실패:', err);
          });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('[TutorialGuide] 튜토리얼 진행 상태 조회 실패:', err);
        setTutorialCompletedOnBackend(localCompleted || localCompletedAnyVersion);
      })
      .finally(() => {
        if (!cancelled) setTutorialProgressCheckedFor(userId);
      });

    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  useEffect(() => {
    if (!user?.id || open) return;
    if (tutorialProgressCheckedFor !== String(user.id)) return;
    if (tutorialCompletedOnBackend) return;
    if (hasAnyLocalTutorialCompletion(user.id)) return;
    if (localStorage.getItem(completedStorageKey(user.id)) === '1') return;
    if (sessionStorage.getItem(sessionStorageKey(user.id)) === '1') return;

    sessionStorage.setItem(sessionStorageKey(user.id), '1');
    const timer = window.setTimeout(() => startTutorial(0), 900);
    return () => window.clearTimeout(timer);
  }, [open, tutorialCompletedOnBackend, tutorialProgressCheckedFor, user?.id]);

  useEffect(() => {
    if (!open || collapsed) return;
    if (activeTab !== step.tab) {
      setActiveTab(step.tab);
    }
  }, [activeTab, collapsed, open, setActiveTab, step.tab]);

  useEffect(() => {
    if (!open || collapsed || !step.shopSubTab) return;
    window.dispatchEvent(new CustomEvent('chikapo:tutorial-shop-subtab', {
      detail: { subTab: step.shopSubTab }
    }));
  }, [collapsed, open, step.id, step.shopSubTab]);


  useEffect(() => {
    if (!open || collapsed || !step.openFriendsPanel) return;
    const dispatchOpenPanel = () => {
      window.dispatchEvent(new CustomEvent('chikapo:tutorial-friends-panel', {
        detail: { open: true }
      }));
    };
    dispatchOpenPanel();
    const firstTimer = window.setTimeout(dispatchOpenPanel, 120);
    const secondTimer = window.setTimeout(dispatchOpenPanel, 360);
    return () => {
      window.clearTimeout(firstTimer);
      window.clearTimeout(secondTimer);
    };
  }, [collapsed, open, step.id, step.openFriendsPanel]);

  useEffect(() => {
    setWaitingSatisfied(false);
    setActionStatus('');
  }, [step.id]);

  useEffect(() => {
    if (!open || collapsed || !step.waitForEvent) return;

    const handleStepEvent = (event: Event) => {
      const customEvent = event as CustomEvent<{ card?: { name?: string } }>;
      const cardName = customEvent.detail?.card?.name;
      setWaitingSatisfied(true);
      setActionStatus(cardName ? `${cardName} 카드가 나왔어요. 결과 카드를 확인해 주세요.` : '체험이 완료됐어요. 이어서 진행할 수 있습니다.');
    };

    window.addEventListener(step.waitForEvent, handleStepEvent);
    return () => window.removeEventListener(step.waitForEvent!, handleStepEvent);
  }, [collapsed, open, step.waitForEvent]);

  useEffect(() => {
    if (!open || collapsed || !user?.id || !step.grantGachaTicket) return;
    // 이 스텝에서는 한 번만 지급을 시도합니다. refreshUserData가 매 렌더마다 새 함수라
    // effect가 재실행되어도 중복 호출/로딩 문구 고착이 발생하지 않도록 막습니다.
    if (claimedTicketStepRef.current === step.id) return;
    claimedTicketStepRef.current = step.id;

    let cancelled = false;
    const claimTicket = async () => {
      setGachaRewardClaiming(true);
      try {
        const res = await apiFetch('/tutorial/rewards/gacha-ticket', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setActionStatus(data.message || '튜토리얼 티켓 지급에 실패했습니다. 보유 티켓이나 포인트로 체험할 수 있어요.');
          return;
        }
        if (cancelled) return;
        setActionStatus(data.message || '소환 버튼을 직접 눌러주세요.');
        await refreshUserData(false);
        if (data.granted) toast('튜토리얼 체험용 추가 무료 소환 티켓 1장을 지급했습니다.', 'success');
      } catch {
        if (!cancelled) setActionStatus('티켓 지급 요청 중 오류가 발생했습니다. 체험을 건너뛰고 계속 진행할 수 있어요.');
      } finally {
        // 로딩 문구는 effect 재실행/취소 여부와 무관하게 항상 해제합니다.
        setGachaRewardClaiming(false);
      }
    };

    claimTicket();
    return () => {
      cancelled = true;
    };
  }, [collapsed, open, refreshUserData, step.grantGachaTicket, step.id, toast, user?.id]);

  useEffect(() => {
    if (!open || collapsed || !targetSelector) {
      setHighlightRect(null);
      return;
    }

    let frame = 0;
    const measure = (shouldScroll = false) => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const target = document.querySelector<HTMLElement>(targetSelector);
        if (!target) {
          setHighlightRect(null);
          return;
        }
        if (shouldScroll) {
          target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
          window.setTimeout(() => {
            const nextRect = target.getBoundingClientRect();
            const panel = document.querySelector<HTMLElement>('[data-tour-panel="dialog"]');
            const panelHeight = panel?.getBoundingClientRect().height ?? 0;
            const isMobile = window.innerWidth < 768;
            if (!isMobile || panelHeight <= 0) return;

            const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
            const topSafe = mobilePanelPosition === 'top' ? panelHeight + 20 : 20;
            const bottomSafe = mobilePanelPosition === 'bottom' ? panelHeight + 20 : 20;
            if (nextRect.top < topSafe) {
              window.scrollBy({ top: nextRect.top - topSafe, behavior: 'smooth' });
            } else if (nextRect.bottom > viewportHeight - bottomSafe) {
              window.scrollBy({ top: nextRect.bottom - (viewportHeight - bottomSafe), behavior: 'smooth' });
            }
          }, 260);
        }
        const rect = target.getBoundingClientRect();
        const padding = 10;
        setHighlightRect({
          top: Math.max(8, rect.top - padding),
          left: Math.max(8, rect.left - padding),
          width: Math.min(window.innerWidth - 16, rect.width + padding * 2),
          height: Math.min(window.innerHeight - 16, rect.height + padding * 2)
        });
      });
    };

    const initialTimer = window.setTimeout(() => measure(true), activeTab === step.tab ? 120 : 420);
    const refreshTimer = window.setTimeout(() => measure(false), 850);
    const handleViewportChange = () => measure(false);
    window.addEventListener('resize', handleViewportChange);
    window.addEventListener('scroll', handleViewportChange, true);

    return () => {
      window.clearTimeout(initialTimer);
      window.clearTimeout(refreshTimer);
      window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', handleViewportChange);
      window.removeEventListener('scroll', handleViewportChange, true);
    };
  }, [activeTab, collapsed, mobilePanelPosition, open, step.id, step.tab, targetSelector]);

  useEffect(() => {
    if (!open || step.demo !== 'minigame-result') return;

    let cancelled = false;
    apiFetch(`/streamers/${UARU_CHANNEL_ID}`)
      .then((res) => res.ok ? res.json() : null)
      .then((data) => {
        if (cancelled || !data) return;
        const streamer = data.streamer || data;
        const imageUrl = streamer.custom_image_url || streamer.logo_url;
        if (imageUrl) setUaruImageUrl(imageUrl);
      })
      .catch(() => { /* 예시 이미지는 기본 이미지로 대체 */ });

    return () => {
      cancelled = true;
    };
  }, [open, step.demo]);

  if (!user || !open) return null;

  if (collapsed) {
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        className={`fixed right-4 z-[80] flex items-center gap-2 rounded-full border border-primary/25 bg-card/95 px-4 py-3 text-xs font-black text-foreground shadow-[0_18px_50px_rgba(24,112,210,0.24)] backdrop-blur-xl transition hover:-translate-y-0.5 md:bottom-8 md:right-8 dark:bg-card/90 ${mobilePanelPosition === 'top' ? 'top-20' : 'bottom-24'
          }`}
      >
        <MessageCircleHeart className="h-4 w-4 text-primary" />
        튜토리얼 계속 보기
      </button>
    );
  }

  return (
    <>
      {highlightRect && (
        <div className="pointer-events-none fixed inset-0 z-[70] overflow-hidden" aria-hidden="true">
          {/* 둥근 모서리를 유지한 채 바깥 영역만 어둡게 처리.
              box-shadow 스프레드를 사용해 구멍(밝은 부분)이 둥근 모서리 밖으로 새지 않음. */}
          <div
            className="absolute rounded-[1.65rem]"
            style={{
              top: highlightRect.top,
              left: highlightRect.left,
              width: highlightRect.width,
              height: highlightRect.height,
              boxShadow: `0 0 0 9999px ${theme === 'dark' ? 'rgba(2, 6, 23, 0.62)' : 'rgba(15, 23, 42, 0.5)'}`
            }}
          />
          <div
            className="absolute rounded-[1.65rem] border-2 border-sky-300 shadow-[0_0_0_6px_rgba(14,165,233,0.22),0_0_36px_rgba(14,165,233,0.58)] ring-2 ring-white/80 dark:border-cyan-200 dark:ring-white/35"
            style={{
              top: highlightRect.top,
              left: highlightRect.left,
              width: highlightRect.width,
              height: highlightRect.height
            }}
          />
        </div>
      )}

      {step.demo === 'inventory-menu' && (
        <div className="pointer-events-none fixed right-4 top-24 z-[75] w-56 rounded-2xl border border-border bg-card/96 p-2 text-xs font-bold text-foreground shadow-[0_18px_60px_rgba(15,23,42,0.24)] backdrop-blur-xl md:right-10">
          <p className="px-3 py-2 text-[10px] font-black text-primary">카드 메뉴 예시</p>
          {['⭐ 즐겨찾기 고정', '🙈 외부 공개 숨기기', '🎨 코스메틱 장착', '🎟️ 시스템 판매', '🚩 커스텀 이미지 신고'].map((label) => (
            <div key={label} className="rounded-xl px-3 py-2 text-muted-foreground">
              {label}
            </div>
          ))}
        </div>
      )}

      {step.demo === 'minigame-result' && (
        <div className="pointer-events-none fixed left-1/2 top-16 z-[75] hidden w-[min(42rem,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-[1.75rem] border border-border bg-card/96 shadow-[0_24px_80px_rgba(15,23,42,0.28)] backdrop-blur-xl md:block">
          <div className="border-b border-border bg-gradient-to-br from-emerald-50 via-card to-sky-50 px-5 py-4 dark:from-emerald-500/15 dark:via-card dark:to-sky-500/10">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                <CheckCircle2 className="h-5 w-5" />
              </span>
              <div>
                <p className="text-[10px] font-black uppercase tracking-[0.18em] text-emerald-700 dark:text-emerald-300">Example Result</p>
                <h3 className="text-base font-black text-foreground">미니게임 결과 예시</h3>
              </div>
            </div>
          </div>
          <div className="grid md:grid-cols-[0.95fr_1.05fr]">
            <div className="border-r border-border bg-secondary/20 p-5">
              <div className="mx-auto max-w-[14rem]">
                <div className="relative aspect-[3/4] overflow-hidden rounded-2xl border border-border bg-zinc-950">
                  <img src={uaruImageUrl} alt="스트리머 원본 이미지 예시" className="h-full w-full object-contain" />
                </div>
                <div className="-mt-4 mx-3 relative flex items-center gap-3 rounded-2xl border border-border bg-card/95 px-4 py-3 shadow-xl">
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                    <UserRound className="h-4.5 w-4.5" />
                  </span>
                  <div>
                    <p className="text-[9px] font-black uppercase tracking-[0.16em] text-muted-foreground">Streamer</p>
                    <p className="text-sm font-black text-foreground">유아루</p>
                  </div>
                </div>
              </div>
            </div>
            <div className="flex flex-col justify-center p-5">
              <div className="rounded-2xl border border-emerald-200 bg-emerald-50/80 px-4 py-3 text-xs font-bold leading-relaxed text-foreground/85 dark:border-emerald-500/20 dark:bg-emerald-500/10">
                게임이 끝나면 이런 식으로 원본 이미지와 정답 닉네임이 함께 공개됩니다.
              </div>
              <p className="mt-3 text-[11px] font-bold text-muted-foreground">
                예시 스트리머: 유아루 · channel id {UARU_CHANNEL_ID}
              </p>
            </div>
          </div>
        </div>
      )}

      <div
        className={`pointer-events-none fixed inset-x-0 z-[80] flex justify-center px-3 md:bottom-6 md:px-6 md:pb-0 ${mobilePanelPosition === 'top'
            ? 'top-3 items-start pt-[env(safe-area-inset-top)] md:top-auto'
            : 'bottom-0 items-end pb-[calc(6rem+env(safe-area-inset-bottom))] md:top-auto'
          }`}
      >
        <section
          data-tour-panel="dialog"
          role="dialog"
          aria-modal="false"
          aria-labelledby="tutorial-guide-title"
          className="pointer-events-auto max-h-[min(72vh,34rem)] w-full max-w-2xl overflow-y-auto overscroll-contain rounded-[2rem] border border-primary/20 bg-card/95 text-foreground shadow-[0_24px_80px_rgba(24,112,210,0.22)] backdrop-blur-2xl dark:border-white/10 dark:bg-card/90 dark:shadow-[0_24px_80px_rgba(0,0,0,0.42)] md:max-h-[calc(100vh-3rem)]"
        >
          <div className="h-1.5 bg-secondary">
            <div
              className="h-full rounded-r-full bg-gradient-to-r from-primary via-sky-400 to-accent transition-all duration-300"
              style={{ width: `${progress}%` }}
            />
          </div>

          <div className="relative overflow-hidden p-4 sm:p-5">
            <div className="pointer-events-none absolute -right-10 -top-16 h-36 w-36 rounded-full bg-primary/12 blur-2xl dark:bg-primary/18" />
            <div className="pointer-events-none absolute -bottom-20 left-8 h-32 w-32 rounded-full bg-accent/20 blur-2xl dark:bg-accent/10" />

            <div className="relative flex items-start gap-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border border-primary/20 bg-gradient-to-br from-white via-secondary/80 to-primary/15 text-primary shadow-inner dark:from-white/15 dark:via-secondary/60 dark:to-primary/20">
                <SectionIcon className="h-6 w-6" />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="cute-pill rounded-full px-2.5 py-1 text-[10px] font-black">
                    {sectionLabels[step.section]} {sectionStepNumbers[stepIndex]}/{sectionTotal}
                  </span>
                  <span className="text-[10px] font-black text-primary">
                    전체 {stepIndex + 1}/{tutorialSteps.length}
                  </span>
                </div>
                <h2 id="tutorial-guide-title" className="mt-2 text-lg font-black leading-tight text-foreground sm:text-xl">
                  {step.title}
                </h2>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => setMobilePanelPosition((position) => position === 'bottom' ? 'top' : 'bottom')}
                  className="rounded-full border border-border bg-secondary/70 p-2 text-muted-foreground transition hover:-translate-y-0.5 hover:text-foreground md:hidden"
                  aria-label={mobilePanelPosition === 'bottom' ? '튜토리얼 창을 위로 이동' : '튜토리얼 창을 아래로 이동'}
                  title={mobilePanelPosition === 'bottom' ? '창을 위로 이동' : '창을 아래로 이동'}
                >
                  <ChevronsUpDown className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setCollapsed(true)}
                  className="rounded-full border border-border bg-secondary/70 p-2 text-muted-foreground transition hover:-translate-y-0.5 hover:text-foreground"
                  aria-label="튜토리얼 잠시 접기"
                  title="잠시 접기"
                >
                  <PauseCircle className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={skipTutorial}
                  className="rounded-full border border-border bg-secondary/70 p-2 text-muted-foreground transition hover:-translate-y-0.5 hover:text-foreground"
                  aria-label="튜토리얼 스킵"
                  title="스킵"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="relative mt-4 rounded-[1.5rem] border border-border/70 bg-secondary/55 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.65)] dark:bg-white/[0.04]">
              <div className="mb-3 flex items-center gap-2 text-xs font-black text-primary">
                <MessageCircleHeart className="h-4 w-4" />
                치카포 Lite 가이드
              </div>
              <div className="space-y-2 text-sm font-bold leading-relaxed text-foreground/90">
                {step.lines.map((line) => (
                  <p key={line}>{line}</p>
                ))}
              </div>
              {step.tip && (
                <p className="mt-3 rounded-2xl border border-primary/15 bg-primary/10 px-3 py-2 text-xs font-bold leading-relaxed text-primary dark:bg-primary/10">
                  {step.tip}
                </p>
              )}
              {(actionStatus || gachaRewardClaiming || isWaitingForAction) && (
                <p className="mt-3 rounded-2xl border border-sky-300/40 bg-sky-100/80 px-3 py-2 text-xs font-black leading-relaxed text-sky-700 dark:border-sky-300/20 dark:bg-sky-400/10 dark:text-sky-200">
                  {gachaRewardClaiming ? '튜토리얼 체험용 무료 소환 티켓을 준비하는 중입니다...' : actionStatus || '강조된 위치에서 직접 조작하면 다음 단계가 열립니다.'}
                </p>
              )}
            </div>

            <div className="relative mt-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <button
                type="button"
                onClick={skipTutorial}
                className="order-2 text-xs font-black text-muted-foreground underline-offset-4 transition hover:text-foreground hover:underline sm:order-1"
              >
                이번엔 건너뛰기
              </button>

              <div className="order-1 flex items-center gap-2 sm:order-2">
                <button
                  type="button"
                  onClick={() => goToStep(stepIndex - 1)}
                  disabled={!canGoBack}
                  className="cute-wiggle-hover inline-flex items-center justify-center gap-1.5 rounded-2xl border border-border bg-secondary/80 px-4 py-2.5 text-xs font-black text-foreground transition disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ArrowLeft className="h-4 w-4" />
                  이전
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (isWaitingForAction) return;
                    if (isLastStep) {
                      finishTutorial();
                      return;
                    }
                    goToStep(stepIndex + 1);
                  }}
                  disabled={isWaitingForAction}
                  className="cute-wiggle-hover inline-flex flex-1 items-center justify-center gap-1.5 rounded-2xl bg-primary px-5 py-2.5 text-xs font-black text-primary-foreground shadow-lg shadow-primary/20 transition hover:-translate-y-0.5 hover:bg-primary/95 disabled:cursor-not-allowed disabled:opacity-55 sm:flex-none"
                >
                  {isLastStep ? (
                    <>
                      <CheckCircle2 className="h-4 w-4" />
                      {step.actionLabel ?? '완료'}
                    </>
                  ) : (
                    <>
                      <PlayCircle className="h-4 w-4" />
                      {step.actionLabel ?? '다음'}
                      <ArrowRight className="h-4 w-4" />
                    </>
                  )}
                </button>
                {isWaitingForAction && (
                  <button
                    type="button"
                    onClick={() => goToStep(stepIndex + 1)}
                    className="rounded-2xl border border-border bg-secondary/80 px-3 py-2.5 text-[11px] font-black text-muted-foreground transition hover:text-foreground"
                  >
                    체험 건너뛰기
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>
    </>
  );
};

export const startChikapoTutorial = () => {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(MANUAL_START_EVENT));
};

