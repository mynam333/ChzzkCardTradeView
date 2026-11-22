export const SVG_DATA_URI_CSS = /(url\(\s*)(['"])(data:image\/svg\+xml,)([\s\S]*?)\2(\s*\))/gi;

/**
 * CSS 안의 인라인 SVG 데이터 URI를 브라우저가 처리할 수 있도록 정규화합니다.
 * - url("data:image/svg+xml,...") / url('...') 의 SVG 페이로드만 대상으로,
 *   CSS·URL 파서를 깨뜨리는 문자( `<` `>` `#` , 줄바꿈/탭 )를 퍼센트 인코딩/공백 치환합니다.
 * - 이미 인코딩된 SVG(`%3C` 등)는 변화가 없습니다(멱등). base64 데이터 URI는 건드리지 않습니다.
 * 이렇게 하면 관리자가 인코딩을 일부 빠뜨린 SVG를 붙여넣어도 브라우저처럼 정상 렌더됩니다.
 */
export const normalizeSvgInCss = (css: string): string => {
  if (!css || css.indexOf('data:image/svg+xml,') === -1) return css;
  // url( <quote> data:image/svg+xml, <payload> <same quote> )  — base64(;base64,)는 매칭되지 않음
  return css.replace(
    SVG_DATA_URI_CSS,
    (_m, pre: string, quote: string, prefix: string, payload: string, post: string) => {
      const fixed = payload
        .replace(/[\r\n\t]+/g, ' ') // 줄바꿈/탭 → 공백 (CSS 문자열 파싱 보호)
        .replace(/</g, '%3C')
        .replace(/>/g, '%3E')
        .replace(/#/g, '%23');      // 색상 #fff, 참조 url(#id) 등 — 이미 %23이면 변화 없음
      return `${pre}${quote}${prefix}${fixed}${quote}${post}`;
    }
  );
};

const SVG_SMIL_TAG = 'animate(?:Color|Motion|Transform)?|set';
const SVG_ENCODED_OR_LITERAL_SLASH = '(?:%2F|\\/)';
const SVG_SMIL_START = new RegExp(`%3C(?:${SVG_SMIL_TAG})\\b`, 'i');
export const SVG_SMIL_RAW_OR_ENCODED_START = new RegExp(`(?:<|%3C)(?:${SVG_SMIL_TAG})\\b`, 'i');
const SVG_ENCODED_TAG_CONTENT = '(?:(?!%3E)[\\s\\S])*?';
const SVG_SMIL_PAIRED = new RegExp(
  `%3C(${SVG_SMIL_TAG})\\b${SVG_ENCODED_TAG_CONTENT}%3E[\\s\\S]*?%3C${SVG_ENCODED_OR_LITERAL_SLASH}\\1(?:\\s|%20)*%3E`,
  'gi'
);
const SVG_SMIL_SELF_CLOSING = new RegExp(
  `%3C(?:${SVG_SMIL_TAG})\\b${SVG_ENCODED_TAG_CONTENT}${SVG_ENCODED_OR_LITERAL_SLASH}%3E`,
  'gi'
);

/**
 * 감소 모션 환경에서는 CSS data SVG 안의 SMIL 타임라인만 제거합니다.
 * 정적 SVG 도형과 CSS 애니메이션 규칙은 유지되며, 후자는 각 테마의
 * prefers-reduced-motion 규칙에서 별도로 중지됩니다.
 */
export const stripSvgSmilAnimationsInCss = (css: string): string => {
  const normalized = normalizeSvgInCss(css);
  if (!normalized || !SVG_SMIL_START.test(normalized)) return normalized;

  return normalized.replace(
    SVG_DATA_URI_CSS,
    (_match, pre: string, quote: string, prefix: string, payload: string, post: string) => {
      const staticPayload = payload
        // 같은 태그의 <animate/>와 <animate>...</animate>가 섞여 있을 때
        // paired 정규식이 앞의 self-closing 태그부터 닫는 태그까지 삼키지 않도록 먼저 제거합니다.
        .replace(SVG_SMIL_SELF_CLOSING, '')
        .replace(SVG_SMIL_PAIRED, '');
      return `${pre}${quote}${prefix}${staticPayload}${quote}${post}`;
    }
  );
};

/**
 * 대형 카드에서는 세 SVG 가운데 테마를 가장 선명하게 설명하는 한 레이어만
 * 동적으로 유지합니다. 선택되지 않은 data SVG는 도형을 그대로 둔 채 SMIL만
 * 제거하므로 확대 품질과 정적 세공은 손실되지 않습니다.
 */
export const stripSvgSmilAnimationsExceptDataSvgIndexInCss = (
  css: string,
  dynamicSvgIndex: number
): string => {
  const normalized = normalizeSvgInCss(css);
  if (!normalized || !SVG_SMIL_START.test(normalized)) return normalized;

  let svgIndex = 0;
  return normalized.replace(
    SVG_DATA_URI_CSS,
    (_match, pre: string, quote: string, prefix: string, payload: string, post: string) => {
      const currentIndex = svgIndex;
      svgIndex += 1;
      if (currentIndex === dynamicSvgIndex) {
        return `${pre}${quote}${prefix}${payload}${quote}${post}`;
      }
      const staticPayload = payload
        .replace(SVG_SMIL_SELF_CLOSING, '')
        .replace(SVG_SMIL_PAIRED, '');
      return `${pre}${quote}${prefix}${staticPayload}${quote}${post}`;
    }
  );
};

export const inventoryImageSlots = (staticCss: string) => {
  const imageSlots = new Map<string, number[]>();
  let index = 0;
  for (const match of staticCss.matchAll(SVG_DATA_URI_CSS)) {
    // CSS animations inside an SVG run independently of its host element.
    const payload = /animation|keyframes/i.test(match[4]) ? match[4].replace(/%3C(?:%2F|\/)svg\s*%3E/i,
      '%3Cstyle%3E*%7Banimation%3Anone%21important%3Btransition%3Anone%21important%7D%3C%2Fstyle%3E$&') : match[4];
    const url = match[3] + payload;
    const slots = imageSlots.get(url) ?? [];
    slots.push(index++);
    imageSlots.set(url, slots);
  }
  return imageSlots;
};
