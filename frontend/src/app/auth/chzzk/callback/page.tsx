'use client';

import React, { useEffect, useState, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useApp } from '../../../AppContext';
import { apiFetch } from '@/lib/api';
import { createSessionRefresh, readSessionUser } from '@/lib/sessionRefresh';
import {
  buildCouponDeepLink,
  LEGACY_PENDING_COUPON_STORAGE_KEY,
  normalizeCouponDeepLinkCode,
  PENDING_COUPON_STORAGE_KEY
} from '@/lib/couponDeepLink';

import { Loader2 } from 'lucide-react';

const ChzzkCallbackContent: React.FC = () => {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { setUser, toast } = useApp();
  const [error, setError] = useState<string | null>(null);
  const [expectedUserId, setExpectedUserId] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const initialSearchParams = React.useRef(searchParams);

  useEffect(() => {
    const getCallbackParams = () => {
      const currentUrl = new URL(window.location.href);
      return {
        code: currentUrl.searchParams.get('code') || initialSearchParams.current.get('code'),
        state: currentUrl.searchParams.get('state') || initialSearchParams.current.get('state')
      };
    };

    let cancelled = false;
    let waitTimer: number | undefined;

    const waitForCallbackParams = async () => {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const params = getCallbackParams();
        if (params.code) return params;
        await new Promise<void>((resolve) => {
          waitTimer = window.setTimeout(resolve, 150);
        });
      }
      return getCallbackParams();
    };

    const exchangeCodeForToken = async () => {
      try {
        const { code, state } = await waitForCallbackParams();
        if (cancelled) return;
        if (!code) {
          throw new Error('치지직 인증 코드(Authorization Code)가 전달되지 않았습니다.');
        }

        window.history.replaceState(null, '', '/auth/chzzk/callback');

        const response = await apiFetch('/auth/chzzk/callback', {
          method: 'POST',
          body: JSON.stringify({ code, state }),
        });

        if (!response.ok) {
          const errData = await response.json();
          throw new Error(errData.message || '토큰 교환에 실패했습니다.');
        }

        const data = await response.json();
        if (!data.user?.id) throw new Error('로그인한 계정을 확인하지 못했습니다.');
        if (!cancelled) setExpectedUserId(data.user.id);
      } catch (err: any) {
        if (cancelled) return;
        console.error('[ChzzkCallback] 토큰 획득 에러:', err);
        setError(err.message || '서버와의 통신 도중 에러가 발생했습니다.');
      }
    };

    exchangeCodeForToken();
    return () => {
      cancelled = true;
      if (waitTimer) window.clearTimeout(waitTimer);
    };
  }, []);

  useEffect(() => {
    if (!expectedUserId) return;
    // Retry only cookie verification. OAuth authorization codes are single-use.
    const check = createSessionRefresh(async (signal) => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        signal.throwIfAborted();
        const user = await readSessionUser(signal);
        if (user?.id === expectedUserId) return user;
        if (attempt < 4) await new Promise((resolve) => window.setTimeout(resolve, 250 + attempt * 150));
      }
      return null;
    }, (user) => {
      if (!user) {
        setError('로그인 세션 쿠키를 확인하지 못했습니다. 브라우저의 쿠키 차단 설정을 확인해 주세요.');
        return;
      }
      setUser(user);
      toast(`${user.username}님, 치지직 인증 로그인이 완료되었습니다.`, 'success');
      const pendingCoupon = normalizeCouponDeepLinkCode(
        localStorage.getItem(PENDING_COUPON_STORAGE_KEY)
          || localStorage.getItem(LEGACY_PENDING_COUPON_STORAGE_KEY)
      );
      router.replace(pendingCoupon ? buildCouponDeepLink(pendingCoupon) : '/');
    }, () => setRetrying(true));
    const onBan = (event: Event) => {
      check.cancel();
      setError((event as CustomEvent).detail?.message || '이용 정지된 계정입니다.');
    };
    window.addEventListener('chikapo-user-banned', onBan);
    void check.refresh();
    return () => {
      window.removeEventListener('chikapo-user-banned', onBan);
      check.cancel();
    };
  }, [expectedUserId, router, setUser, toast]);

  if (!error) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-background text-foreground">
        <Loader2 className="h-10 w-10 animate-spin text-primary" />
        <p className="mt-4 text-sm font-semibold tracking-tight">
          {retrying ? '서버 연결이 지연되어 로그인 상태를 다시 확인하고 있습니다.' : '치지직 계정 연동 및 로그인 세션 수립 중...'}
        </p>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-background text-foreground px-4 text-center">
        <div className="rounded-xl border border-destructive/20 bg-destructive/10 p-6 max-w-md">
          <h2 className="text-lg font-bold text-destructive">로그인 실패</h2>
          <p className="mt-2 text-sm text-muted-foreground">{error}</p>
          <button
            onClick={() => router.push('/')}
            className="mt-6 w-full rounded-lg bg-primary py-2 text-sm font-semibold text-primary-foreground shadow-md transition hover:opacity-90"
          >
            메인 홈으로 돌아가기
          </button>
        </div>
      </div>
    );
  }

  return null;
};

export default function ChzzkCallbackPage() {
  return (
    <Suspense fallback={
      <div className="flex min-h-screen flex-col items-center justify-center bg-background text-foreground">
        <Loader2 className="h-10 w-10 animate-spin text-primary" />
        <p className="mt-4 text-sm font-semibold">로딩 중...</p>
      </div>
    }>
      <ChzzkCallbackContent />
    </Suspense>
  );
}
