/**
 * JSON-LD 구조화 데이터 컴포넌트
 * 구글 리치 결과(Rich Results)와 AI 검색 엔진 이해도를 높이기 위한 스키마 마크업
 * 서버 컴포넌트에서만 사용해야 합니다.
 */

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://chikapo.yuaru.com';

/** 사이트 전체 WebSite 스키마 (검색창 sitelinks 노출에 필요) */
export function WebsiteJsonLd() {
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: '치카포 Lite | 치지직 스트리머 카드 수집',
    alternateName: '치카포 Lite',
    url: SITE_URL,
    description: '좋아하는 치지직 스트리머 카드를 모으고 꾸며 보세요. 주간 미션과 미니게임으로 보상을 받을 수 있어요.',
    inLanguage: 'ko-KR',
    // 구글 사이트링크 검색창 활성화
    potentialAction: {
      '@type': 'SearchAction',
      target: {
        '@type': 'EntryPoint',
        urlTemplate: `${SITE_URL}/?q={search_term_string}`,
      },
      'query-input': 'required name=search_term_string',
    },
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
    />
  );
}

/** 웹 앱 스키마 */
export function WebAppJsonLd() {
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: '치카포 Lite | 치지직 스트리머 카드 수집',
    url: SITE_URL,
    description: '치지직 스트리머 카드 수집 서비스. 카드 뽑기, 코스메틱, 미니게임과 주간 미션을 제공합니다.',
    applicationCategory: 'GameApplication',
    operatingSystem: 'Web Browser',
    inLanguage: 'ko-KR',
    isAccessibleForFree: true,
    offers: {
      '@type': 'Offer',
      price: '0',
      priceCurrency: 'KRW',
      availability: 'https://schema.org/InStock',
    },
    image: `${SITE_URL}/og-image.png`,
    screenshot: `${SITE_URL}/og-image.png`,
    author: {
      '@type': 'Organization',
      name: '치카포 Lite',
      url: SITE_URL,
    },
  };

  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }}
    />
  );
}
