# 치카포 Lite

좋아하는 치지직 스트리머를 카드로 모으고 꾸미는 웹 서비스입니다.

## 📌 목차
1. [프로젝트 소개](#-프로젝트-소개)
2. [핵심 기능 명세](#-핵심-기능-명세)
3. [기술 스택 (Tech Stack)](#-기술-스택-tech-stack)
4. [시스템 아키텍처 및 폴더 구조](#-시스템-아키텍처-및-폴더-구조)
5. [데이터베이스 스키마 설계 (Database Schema)](#-데이터베이스-스키마-설계-database-schema)
6. [API 명세서 (API Specification)](#-api-명세서-api-specification)
7. [로컬 개발 환경 구축 가이드](#-로컬-개발-환경-구축-가이드)
8. [배포 가이드 (Deployment Guide)](#-배포-가이드-deployment-guide)

---

## 1. 📝 프로젝트 소개
치지직 계정으로 로그인해 스트리머 카드를 뽑고 강화할 수 있습니다. 각 스트리머의 뽑기 확률은 같으며, 실시간 방송 상태는 카드에서 확인할 수 있습니다.

## 2. ⚡ 핵심 기능 명세

### 2.1 스트리머 카드화 및 포토카드 시스템
* **대상 기준:** 치지직 API 기준 팔로워 **150명 이상**의 활성화된 스트리머.
* 카드에 스트리머 이름과 방송 상태, 별 등급을 표시합니다.
* **스트리머 전용 커스텀 이미지 관리 (지연 업로드 및 리사이즈 최적화):**
  * 치지직 인증을 통해 연동된 스트리머 본인은 자신의 카드 배경 이미지를 직접 변경하여 개성을 부여할 수 있습니다.
  * **지연 업로드 방식(Lazy Preview):** 파일을 올렸을 때 즉시 서버에 업로드하지 않고 브라우저 로컬 단에서 `blob` 미리보기 주소(Object URL)를 생성해 임시 렌더링하고, 사용자가 화면의 **'저장' 버튼을 최종 클릭해야만 실제 스토리지 업로드가 수행**됩니다.
  * **1280px 리사이즈 및 WebP 파일 최적화:** 서버 스토리지 및 네트워크 대역폭 리소스를 절약하기 위해, 업로드 과정에서 이미지의 **가로/세로 길이를 최대 1280px 비율에 맞게 리사이즈**하고 압축 효율이 극대화된 **WebP 포맷**으로 일괄 변환하여 저장합니다.
* **관리자 규제 및 초기화 제어 (Admin Policy):**
  * 관리자는 부적절한 이미지를 사용하는 스트리머의 카드 이미지를 즉시 치지직 **기본 프로필 사진으로 강제 초기화(Reset)**할 수 있습니다.
  * 관리자는 악의적이거나 비정상적인 이미지 업로드를 차단하기 위해 특정 스트리머의 **커스텀 이미지 수정 권한을 차단(Ban)**할 수 있습니다. 권한이 차단된 스트리머는 더 이상 커스텀 업로드가 불가능하며 기본 프로필만 사용 가능합니다.

### 2.2 카드 뽑기 (Gacha) 및 재화 시스템
* **기본 뽑기:** 하루 1회 무료 뽑기(Daily Free Pull) 제공.
* **추가 뽑기:** 인게임 재화(포인트)를 소모하여 뽑기 진행.
* 무료권과 포인트 뽑기 모두 등록된 스트리머마다 같은 확률을 적용합니다.

### 2.3 시스템 판매와 티켓 조각

보관함에서 카드를 선택해 시스템에 판매하면 장당 티켓 조각 1개를 받습니다. 조각 3개가 모일 때마다 무료 뽑기권 1장이 자동으로 지급됩니다. 판매 전에는 받을 조각과 무료권, 남을 조각을 확인할 수 있습니다.

### 2.4 보관함과 내 정보

카드를 이름이나 보유 수량으로 정렬하고 대표 카드, 즐겨찾기, 잠금, 코스메틱을 설정할 수 있습니다. 스트리머가 본인 카드를 삭제하면 보유자는 카드 한 장마다 별 개수에 1을 더한 만큼 조각을 받습니다. 해당 채널은 본인만 다시 등록할 수 있습니다.

#### 스티커로 카드 꾸미기

상점에서 스티커 팩을 사면 팩에 담긴 스티커가 종류별로 한 장씩 생깁니다. 같은 팩을 두 번 사면 같은 모양의 스티커를 두 장 쓸 수 있습니다.

1. 보관함에서 카드를 확대하고 스티커 서랍에서 팩을 엽니다. 휴대폰에서는 카드 아래의 **스티커** 버튼을 누릅니다.
2. 씰에서 스티커를 누르거나 카드로 끌어옵니다. 스티커를 선택해 위치, 크기, 회전 각도와 겹치는 순서를 조절합니다. 서랍을 접으면 완성된 모습을 미리 볼 수 있습니다.
3. **저장**을 누르면 배치가 확정됩니다. 다른 카드에 옮길 때는 원래 카드에서 스티커를 선택하고 **회수**한 뒤 저장합니다. 팩 아래 **다른 카드에 붙인 스티커**에서 해당 카드로 이동할 수 있습니다.

카드 한 장에 최대 24장까지 붙일 수 있습니다. 꾸민 카드는 보관함에서 따로 표시되며 스티커를 모두 회수하기 전까지 판매·강화 대상과 강화 재료에서 제외됩니다. 스트리머 요청으로 카드가 삭제되면 붙어 있던 스티커는 자동으로 돌아옵니다.

### 2.5 업적과 주간 미션

KST 월요일 0시마다 개인별로 쉬움 2개, 보통 2개, 어려움 1개를 배정합니다. 수집·강화·미니게임 등의 활동을 달성하면 업적&미션 탭에서 보상을 받을 수 있습니다.

### 2.6 관리자 제어 센터 (Admin Panel)
* **스티커 팩**은 상점 관리에서 종류를 **스티커 팩**으로 선택하고 이미지 1~24개와 각각의 이름·효과를 지정해 등록합니다. 등록 후 이름·이미지·효과를 바꾸면 기존 구매자에게도 반영됩니다. 기존 팩의 종류 수는 유지되며 판매를 중단해도 구매자는 계속 사용할 수 있습니다.
* **스티커 이미지**는 파일당 5MB 이하의 PNG, JPEG, GIF, WebP를 지원합니다. 움직이는 GIF·WebP는 최대 180프레임, 전체 프레임 합계 5천만 픽셀까지 받습니다. 보관함과 동작 줄이기 설정에서는 정지 미리보기를 사용합니다.
* **대시보드:** 유저 현황, 카드 배포 현황 및 시스템 트래픽 요약 지표 제공.
* **신고 모니터링 & 유저 밴 관리:** 유저로부터 유입된 실시간 카드 신고 내역을 확인하고, 문제 유저를 기간별로 제재할 수 있는 UI 제공.

### 2.7 일회성/다회성 쿠폰 시스템 (Coupon System)
* **쿠폰 발급:** 관리자는 지정된 포인트 혜택을 주는 쿠폰을 신규 발급할 수 있습니다.
* **유연한 설정 옵션:**
  * **속성:** 일회성(1인 1회 제한 및 선착순 사용 완료 시 소멸) 및 다회성(여러 유저가 정해진 유효기간 내 1회씩 반복 사용 가능) 구분.
  * **유효기간:** 만료 일시(Expiry Date) 지정 가능.
  * **쿠폰 키:** UUID 기반 자동 랜덤 생성 혹은 이벤트성 특정 텍스트(예: `WELCOME2026`) 직접 수동 입력 지원.
* **사용 이력 추적:** 동일 쿠폰 중복 수령 방지를 위해 쿠폰 사용 로그를 기록합니다.

### 2.8 팝업 공지 및 게시판 (Announcement & Popups)
* **홈페이지 팝업:** 긴급 또는 주요 공지사항은 접속 시 홈페이지 전면에 오버레이 팝업으로 우선 노출(유효기간 적용 및 '오늘 하루 보지 않기' 로컬 캐싱 기능 지원).
* **공지사항 게시판:** 전체 공지글을 시간순으로 열람할 수 있는 독립 게시판 공간을 제공합니다.

### 2.9 PWA 및 예약형 푸시 알림 (PWA & Web Push Notification)
* **PWA 지원:** 모바일/PC 브라우저에서 '홈 화면에 추가(설치)' 및 독립된 앱 구동 환경(Service Worker 캐싱)을 지원합니다.
* **웹 푸시 알림:** 사용자의 Web Push 알림 수신 동의를 받아 백그라운드 푸시 알림 수신 토큰을 수집합니다.
* **수동/예약 푸시 발송:**
  * 관리자는 즉시 전체 알림을 전송할 수 있습니다.
  * 특정 날짜 및 시각을 타겟하여 알림을 보낼 수 있는 **예약 발송(cron 스케줄러)** 기능을 지원합니다.

### 2.10 카드 신고 및 악성 유저 제재 (Report & User Ban System)
* **카드 신고 기능:**
  * 유저는 스트리머의 커스텀 카드 이미지가 부적절한 경우(선정성, 혐오 등) 신고할 수 있습니다.
  * **신고 당시의 이미지 스냅샷 보존:** 스트리머가 사후에 이미지를 변경해 증거를 인멸하는 것을 방지하기 위해, **신고 버튼을 누른 바로 그 시점의 커스텀 이미지 URL**을 신고 데이터와 함께 DB에 영구 기록하여 보존합니다.
* **유저 밴 시스템:**
  * 고의적으로 타인을 음해하기 위해 허위 신고를 남발하거나, 시스템 규정을 반복적으로 어기는 악성 유저에 대한 차단 조치를 제공합니다.
  * 관리자는 대상 유저에 대해 **1일 차단, 7일 차단, 30일 차단, 영구 차단(Permanent Ban)** 옵션을 선택해 제재할 수 있습니다.
  * 차단된 유저는 차단 만료 시점까지 서비스 로그인 및 활동(뽑기, 강화, 신고 등)이 제한됩니다.

### 2.11 반응형 UI & 디자인 시스템 표준 (Adaptive & Responsive UI)
* **모바일 및 PC 적응형 대응 (Hybrid Layout):**
  * Tailwind CSS Breakpoints(`sm`, `md`, `lg`, `xl`, `2xl`)를 적극적으로 사용하여 모바일 세로 뷰부터 초광대역 PC 뷰까지 자연스럽게 변경되는 Fluid 그리드 및 네비게이션 적용.
  * **모바일 하단 내비게이션 바(Bottom Navigation Bar):** 화면 하단에 상시 노출되는 4대 핵심 탭 기반으로 사용자 동선을 구성하고 스와이프 제스처를 매칭합니다.
  * **PC 사이드바 내비게이션:** 대화면 PC 환경에서는 하단 바 대신 좌측 고정 사이드바(Sidebar) 형태로 탭을 확장 노출하고, 와이드 화면비에 맞추어 카드 격자 그리드를 4K 해상도까지 유동적 비율로 스케일링합니다.
* **4대 핵심 탭 구조 명세:**
  1. **메인 탭 (Main):**
     * 등록 스트리머와 서비스 이용 현황.
     * 진행 중인 팝업 공지 및 최신 공지사항 헤드라인 링크 노출.
     * 플랫폼 소개 및 로그인한 유저의 보유 자산(포인트 등) 요약 카드 배치.
  2. **뽑기 및 인벤토리 탭 (Draw & Inventory):**
     * **카드 뽑기(Gacha):** 무료/포인트 추가 뽑기 인터페이스.
     * **인벤토리:** 수집한 카드를 격자형(Grid) 포토카드 뷰로 관리.
     * 시스템 판매 전에 획득할 티켓 조각과 무료 뽑기권을 확인합니다.
  3. **업적&미션 탭**
     * 업적과 개인별 주간 미션 진행 상황을 확인하고 보상을 수령합니다.
  4. **내 정보 탭 (My Info):**
     * 내 상세 정보 열람 및 치지직 계정 연동 해제.
     * 유저가 사용할 발급된 쿠폰 입력란.
     * **스트리머 전용 제어기:** 스트리머 본인 확인 시 활성화되는 커스텀 포토카드 이미지 업로드 및 관리 콘솔.
     * **관리자 전용 제어기 (Admin Panel):** 'ADMIN' 권한을 지닌 사용자만 진입 가능한 쿠폰 발급, 긴급 팝업 등록, 푸시 알림 예약, 악성 유저 차단(Ban) 등의 어드민 전용 링크 배치.
* **화면 해상도 독립적 크기 조정 (HD to 4K Scalability):**
  * 고정 픽셀(`px`) 레이아웃을 지양하고, 루트 폰트 크기(`rem`) 기반의 상대적인 크기 지정 방식과 Tailwind의 Container Queries를 적용하여 HD(1080p), QHD, 4K(2160p) 대화면에서도 레이아웃이 뭉개지거나 작아지지 않는 유동적인 비율 스케일링 제공.
  * 이미지 및 카드 컴포넌트의 화면 비율(`aspect-ratio`)을 엄격히 지정하여 초고해상도 디스플레이에서도 일관된 사용자 경험(UX) 보장.
* **엄격한 다크 모드 및 라이트 모드 (Strict Mode Theming):**
  * shadcn/ui의 CSS Variables 테마 엔진을 내장하여 라이트 및 다크 테마의 색상을 1:1로 엄격하게 대칭 정의.
  * **라이트 모드:** 눈의 피로를 최소화하기 위해 순수 백색이 아닌 부드러운 오프화이트(Off-white, HSL 0 0% 98%)와 Slate 톤의 고대비 텍스트 매칭.
  * **다크 모드:** 진한 회색이나 제트 블랙 계열(HSL 240 10% 3.9%)을 바탕으로, 카드 가치 표시 및 브랜드 포인트 컬러의 명도를 조정하여 시독성 보장. (강제 색 반전이 아닌 디자인 의도에 맞춘 완벽 분리 테마)

---

## 3. 🛠 기술 스택 (Tech Stack)

| 구분 | 기술 기술 | 역할 및 상세 사양 |
| :--- | :--- | :--- |
| **Frontend** | `Next.js 16 (App Router)` | SSR/ISR 기반 최적화 렌더링, SEO 친화적 라우팅 |
| | `TypeScript` | 타입 안정성 확보 및 컴파일 타임 에러 방지 |
| | `Tailwind CSS` & `shadcn/ui` | 유틸리티 퍼스트 디자인 기반 및 Radix UI 기반의 컴포넌트 설계 |
| | `React Context` / `apiFetch` | 전역 클라이언트 상태 및 백엔드 API 호출 관리 |
| | `PWA (custom service worker)` | 서비스 워커, 앱 설치 매니페스트 및 백그라운드 푸시 알림 수신 지원 |
| **Backend** | `Node.js` & `Express` | RESTful API 서버, 비즈니스 로직 처리 (TypeScript 적용) |
| | `Node-cron` | 스트리머 정보 갱신 배치 및 푸시 알림 예약 스케줄 처리 |
| | `Web-push` | VAPID 암호화 프로토콜을 활용한 모바일/PC 브라우저 푸시 알림 발송 라이브러리 |
| **Database** | `SQLite` persistent disk 또는 `Supabase` (PostgreSQL) | 소규모/저비용 운영은 persistent disk 기반 SQLite, 관리형 Postgres가 필요하면 Supabase 사용 |
| **OpenAPI** | `Chzzk API` | 치지직 스트리머 채널 정보 추출 및 로그인 연동 |
| **Deployment** | `Vercel` (Frontend) | 프론트엔드 호스팅 및 자동 CI/CD 파이프라인 구축 |
| | `Render` / `Docker` (Backend) | 백엔드 애플리케이션 및 스케줄러 호스팅 |
| **Package** | `npm` | 패키지 의존성 관리 |

---

### 3.1 데이터베이스 운영 모드
* **Persistent SQLite 운영:** `SQLITE_DB_PATH`를 배포 플랫폼의 persistent volume 경로로 지정하면 백엔드는 해당 SQLite 파일을 주 DB로 사용합니다.
  * SQLite의 `-wal`, `-shm` 파일도 같은 디렉터리에 생성되므로 DB 파일이 위치한 디렉터리 전체가 persistent disk여야 합니다.
  * 운영에서는 `SQLITE_REQUIRE_PERSISTENT_PATH=true`를 설정해 경로 누락 시 서버가 기동되지 않게 하는 것을 권장합니다.
  * 커스텀 카드 이미지도 보존하려면 `UPLOADS_DIR` 역시 같은 persistent volume 내부 경로로 지정합니다.
* **DB 모드 지정:** `.env`의 `DB_MODE`로 `sqlite`, `mysql`, `postgres`, `supabase` 중 하나를 명시합니다.
  * `DB_MODE=sqlite`: Supabase URL/Key가 남아 있어도 연결 검사를 건너뛰고 SQLite 모드로 바로 동작합니다.
  * `DB_MODE=mysql`: MySQL 리포지토리로 동작하며, `MYSQL_URL` 또는 개별 MySQL 접속 환경 변수가 필요합니다.
  * `DB_MODE=postgres`: PostgreSQL 직접 연결로 동작하며, `POSTGRES_URL` 또는 `DATABASE_URL`이 필요합니다.
  * `DB_MODE=supabase`: 백엔드 구동 시 Supabase DB에 대한 PING 및 인증 연결 상태를 검사하고 실패 시 기동을 중단합니다.
* **Legacy 호환:** `DB_MODE`가 없을 때만 기존 `DB_CLIENT`, `DATABASE_CLIENT`, `MYSQL_REQUIRED`, `SUPABASE_REQUIRED` 값을 보조적으로 인식합니다.
* **SQLite 폴백:** 
  * `DB_MODE`가 지정되지 않은 경우에는 기존 개발 편의를 위해 SQLite 모드로 바로 동작합니다.
  * 레포지토리 패턴(Repository Pattern)을 기반으로 데이터 액세스 레이어를 추상화하여, 상위 비즈니스 로직(Service 레이어)의 코드 수정 없이 투명한 데이터 읽기/쓰기 분기를 보장합니다.

---

## 4. 🗂 시스템 아키텍처 및 폴더 구조

### 4.1 시스템 아키텍처
```
[Client (Next.js PWA)] ◄─── (REST API / Web Push) ───► [Backend (Node.js)]
        │                                                     │
        ├─ (Realtime / Auth Direct) ─► [Supabase BaaS]        ├─ (Local DB Fallback)
        │                                                     ▼
        ▼ (OpenAPI Requests)                          [Local SQL (SQLite)]
[Chzzk OpenAPI (치지직)]
```

### 4.2 프로젝트 디렉토리 구조
프로젝트는 관심사의 분리(Separation of Concerns)를 극대화하기 위해 프론트엔드와 백엔드가 분리된 모노레포 또는 멀티레포 구조로 설계됩니다.

```
chikapo/
├── frontend/               # Next.js 프론트엔드 애플리케이션
│   ├── public/             # PWA 매니페스트(manifest.json), 아이콘, 서비스 워커
│   ├── src/
│   │   ├── app/            # App Router 페이지 컴포넌트 (admin 전용 라우트 포함)
│   │   ├── components/     # 공통 UI 및 기능 컴포넌트 (Popup, Card 등)
│   │   ├── hooks/          # 커스텀 훅 (PWA 설치 등록, 알림 권한 획득 등)
│   │   ├── services/       # API 호출 서비스 레이어
│   │   ├── types/          # TypeScript 타입 정의 파일
│   │   └── utils/          # 헬퍼 함수 공통 모듈
│   ├── tailwind.config.js
│   └── package.json
│
├── backend/                # Node.js 백엔드 서버 애플리케이션
│   ├── src/
│   │   ├── controllers/    # 요청 처리 및 응답 핸들러 (Admin 전용 포함)
│   │   ├── services/       # 핵심 비즈니스 로직 (Web Push, Coupon 검증 등)
│   │   ├── repositories/   # DB 쿼리 및 Supabase 데이터 엑세스
│   │   ├── cron/           # 스케줄러 (방송 상태 갱신 및 예약 푸시 전송)
│   │   ├── middlewares/    # 인증 및 어드민 전역 에러 핸들러
│   │   └── app.ts          # 서버 엔트리 포인트
│   ├── tsconfig.json
│   └── package.json
│
└── README.md
```

---

## 5. 🗄 데이터베이스 스키마 설계 (Database Schema)

Supabase(PostgreSQL) 기반으로 설계된 핵심 테이블 구조입니다.

```mermaid
erDiagram
    USERS ||--o{ USER_CARDS : owns
    STREAMERS ||--o{ USER_CARDS : instances
    USERS ||--o{ COUPON_LOGS : redeems
    COUPONS ||--o{ COUPON_LOGS : records
    USERS ||--o{ PUSH_SUBSCRIPTIONS : registers

    USERS {
        uuid id PK "치지직 로그인 UID / Supabase Auth ID"
        string username "치지직 닉네임"
        string avatar_url "프로필 이미지 URL"
        string role "권한 구분 ('USER' or 'ADMIN')"
        bigint point "보유 재화 (기본: 0)"
        timestamp last_free_draw "마지막 무료 뽑기 일시"
        timestamp banned_until "유저 차단 만료 일시 (기본: null)"
        timestamp created_at
    }

    STREAMERS {
        string channel_id PK "치지직 채널 고유 ID"
        string name "스트리머 활동명"
        string logo_url "치지직 기본 프로필 로고 URL"
        string custom_image_url "스트리머 업로드 커스텀 이미지 URL (nullable)"
        boolean is_image_banned "커스텀 이미지 업로드 권한 차단 여부 (기본: false)"
        integer follower_count "실시간 팔로워 수"
        integer activity_score "활동 지표 환산 점수"
        boolean is_active "현재 방송 중 여부"
        timestamp updated_at
    }

    USER_CARDS {
        bigint id PK "자동 증가 고유 ID"
        uuid user_id FK "보유자 고유 ID (USERS)"
        string channel_id FK "스트리머 카드 ID (STREAMERS)"
        integer serial_number "발행 일련번호"
        timestamp acquired_at "획득 일시"
    }



    COUPONS {
        bigint id PK
        string code "쿠폰 코드 (수동 입력 또는 랜덤 생성)"
        string coupon_type "쿠폰 유형 ('single' or 'multi')"
        integer points "지급 재화 크기"
        integer max_uses "최대 사용 가능 횟수 (multi인 경우)"
        integer used_count "현재 사용 횟수"
        timestamp expires_at "유효 만료 기한"
        timestamp created_at
    }

    COUPON_LOGS {
        bigint id PK
        bigint coupon_id FK "쿠폰 ID"
        uuid user_id FK "사용한 유저 ID"
        timestamp redeemed_at "사용한 시점"
    }

    ANNOUNCEMENTS {
        bigint id PK
        string title "공지 사항 제목"
        text content "공지 내용"
        boolean is_popup "메인 팝업 여부"
        timestamp popup_expires_at "팝업 노출 기한"
        timestamp created_at
    }

    PUSH_SUBSCRIPTIONS {
        bigint id PK
        uuid user_id FK "유저 ID"
        string endpoint "브라우저 푸시 수신 엔드포인트 URL"
        string auth_key "암호화 인증 키(auth)"
        string p256dh_key "암호화 공개 키(p256dh)"
        timestamp created_at
    }

    PUSH_NOTIFICATIONS {
        bigint id PK
        string title "알림 제목"
        string body "알림 본문"
        string status "전송 상태 ('pending', 'sent')"
        timestamp scheduled_at "예약 발송 시각 (즉시 발송 시 null)"
        timestamp created_at
    }

    CARD_REPORTS {
        bigint id PK
        uuid reporter_id FK "신고 유저 ID"
        string channel_id FK "신고 대상 카드 ID"
        string reported_image_url "신고 시점의 카드 이미지 스냅샷 URL"
        text reason "신고 사유"
        string status "처리 상태 ('pending', 'resolved', 'rejected')"
        timestamp created_at
    }
```

---

## 6. 🌐 API 명세서 (API Specification)

### 6.1 사용자 및 인증 (Auth)
* `POST /api/auth/login` : 치지직 로그인 Callback 및 세션 등록
* `GET /api/users/me` : 내 상세 프로필, 보유 재화, 마지막 뽑기 시간 조회

### 6.2 스트리머 및 카드 관련
* `GET /api/streamers` 등록된 스트리머 목록 조회
* `GET /api/streamers/:channel_id` 스트리머 카드 프로필 조회
* `POST /api/cards/draw` : 카드 뽑기 실행 (재화 또는 무료 기회 차감 및 결과 반환)
* `GET /api/cards/my` : 로그인한 사용자의 보유 카드 목록(인벤토리) 조회
* `POST /api/streamers/me/image` : 스트리머 본인의 커스텀 포토카드 이미지 업로드 및 수정 (치지직 인증 정보 검증 필요, 차단 여부 검사)

### 6.3 카드 판매와 본인 카드 삭제

* `POST /api/cards/sell`은 선택한 카드의 수량을 확인하고 티켓 조각을 정산합니다. 같은 요청 ID로 재시도하면 최초 결과를 반환합니다.
* `DELETE /api/streamers/me/card`는 로그인한 스트리머의 현재 카드 등록을 삭제하고 보유자에게 조각을 지급합니다.

### 6.4 공지사항 및 쿠폰 등록 (유저 공용)
* `GET /api/announcements` : 전체 공지사항 게시글 목록 조회
* `GET /api/announcements/popups` : 현재 유효한 팝업 공지 리스트 조회
* `POST /api/coupons/claim` : 쿠폰 코드를 입력하여 포인트 지급 요청
* `POST /api/cards/:channel_id/report` : 특정 카드 신고 등록 (신고 시점의 커스텀 카드 이미지 URL 스냅샷 생성 및 기록)

### 6.5 관리자 전역 통제 (Admin 전용 - Admin Middleware 검증)
* `POST /api/admin/coupons` : 일회성/다회성 쿠폰 발급 (유효기간, 코드 형식 지정 가능)
* `GET /api/admin/coupons` : 생성된 쿠폰 목록 및 사용 현황 열람
* `POST /api/admin/announcements` : 공지글 게시 및 팝업 설정 추가
* `DELETE /api/admin/announcements/:id` : 공지글 삭제
* `POST /api/admin/push/send` : 실시간 푸시 알림 즉시 발송
* `POST /api/admin/push/schedule` : 푸시 알림 예약 등록 (스케줄 기반)
* `POST /api/push/subscribe` : (유저 공용) PWA 푸시 알림 토큰 수신 등록
* `POST /api/admin/streamers/:channel_id/image/reset` : 특정 스트리머의 커스텀 카드를 기본 프로필 이미지로 강제 초기화
* `POST /api/admin/streamers/:channel_id/image/ban` : 특정 스트리머의 커스텀 이미지 수정 권한을 영구/일시 차단
* `POST /api/admin/streamers/:channel_id/image/unban` : 특정 스트리머의 이미지 수정 차단 조치 해제
* `GET /api/admin/reports` : 유저들의 카드 신고 목록 조회 (신고 당시 이미지 스냅샷 및 신고 사유 포함)
* `POST /api/admin/reports/:report_id/resolve` : 신고 처리 완료 상태 변경
* `POST /api/admin/users/:user_id/ban` : 특정 유저에 대한 활동 제재 실행 (기간 선택: 1일, 7일, 30일, 영구 차단)
* `POST /api/admin/users/:user_id/unban` : 특정 유저의 활동 제재 해제

---

## 7. 🚀 로컬 개발 환경 구축 가이드

### 7.1 요구사항 (Prerequisites)
* Node.js v18.0.0 이상
* Supabase 계정 및 프로젝트 생성
* 치지직 API 접근용 Developer Token (치지직 연동 필수)

### 7.2 리포지토리 클론 및 설치
```bash
git clone https://github.com/your-username/chikapo.git
cd chikapo
```

### 7.3 환경 변수 설정
`frontend/` 및 `backend/` 폴더 내에 각각 `.env` 파일을 생성하고 설정을 진행합니다.

#### Frontend Environment (`frontend/.env.local`)
```env
NEXT_PUBLIC_API_URL=http://localhost:5000/api
NEXT_PUBLIC_SITE_URL=http://localhost:3000
```

#### Backend Environment (`backend/.env`)
```env
PORT=5000
SQLITE_DB_PATH=./local.sqlite
SQLITE_REQUIRE_PERSISTENT_PATH=false
UPLOADS_DIR=./public/uploads
DB_MODE=sqlite
# SQLite 파일을 MySQL로 이전할 때만 설정
# MYSQL_URL=mysql://user:password@127.0.0.1:3306/chzzk_card_trade_view
# 백엔드를 MySQL 런타임으로 실행할 때 설정
# DB_MODE=mysql
# MySQL을 원격 PostgreSQL로 이전할 때 설정
# POSTGRES_URL=postgres://user:password@postgres-host:5432/chzzk_card_trade_view
# DB_MODE=postgres
# MySQL 런타임에서 하루 1회 SQLite 백업을 만들 때 설정
# MYSQL_SQLITE_BACKUP_DIR=./backups/mysql-sqlite
# MYSQL_SQLITE_BACKUP_RETENTION_DAYS=7
JWT_SECRET=your_session_jwt_secret
CHZZK_CLIENT_ID=your_chzzk_client_id
CHZZK_CLIENT_SECRET=your_chzzk_client_secret
CHZZK_API_URL=https://api.chzzk.naver.com
```

### 7.4 백엔드 실행
```bash
cd backend
npm install
npm run dev
```

### 7.5 프론트엔드 실행
```bash
cd ../frontend
npm install
npm run dev
```
이후 브라우저에서 `http://localhost:3000`으로 접속할 수 있습니다.

---

## 8. 🌐 배포 가이드 (Deployment Guide)

### 8.1 Frontend (Vercel 배포)
프론트엔드 Next.js 애플리케이션은 **Vercel**을 통해 배포 및 지속적 통합(CI/CD)을 관리합니다.

1. **Vercel 프로젝트 생성:**
   * Vercel Dashboard에 접속하여 GitHub 저장소를 연동합니다.
   * Root Directory를 `frontend`로 설정합니다.
2. **빌드 설정:**
   * Framework Preset: `Next.js`
   * Build Command: `npm run build`
   * Output Directory: `.next`
3. **환경 변수 구성:**
   * Vercel Project Settings -> Environment Variables 메뉴에서 다음 변수들을 등록합니다.
   * `NEXT_PUBLIC_API_URL` (예: `https://your-backend.example.com/api`)
   * `NEXT_PUBLIC_SITE_URL` (예: `https://your-frontend.example.com`)
4. **배포 실행:**
   * `main` 브랜치에 코드가 push될 때마다 자동으로 배포가 이루어집니다.

### 8.2 Backend 배포
백엔드 Node.js/Express 서버 및 스케줄러는 Render, Fly.io, 혹은 Docker 컨테이너 기반 클라우드 서비스를 통해 배포합니다.
* SQLite 운영 시 persistent disk/volume을 만들고, `SQLITE_DB_PATH`와 `UPLOADS_DIR`를 해당 volume 내부로 지정합니다.
  * Render 예시: disk mount path `/var/data`, `SQLITE_DB_PATH=/var/data/chikapo.sqlite`, `UPLOADS_DIR=/var/data/uploads`, `SQLITE_REQUIRE_PERSISTENT_PATH=true`
  * Fly.io 예시: volume mount path `/data`, `SQLITE_DB_PATH=/data/chikapo.sqlite`, `UPLOADS_DIR=/data/uploads`, `SQLITE_REQUIRE_PERSISTENT_PATH=true`
* SQLite 파일을 MySQL 8로 이전하려면 [docs/mysql-migration.md](docs/mysql-migration.md)를 참고합니다.
* MySQL을 원격 PostgreSQL로 이전하려면 [docs/postgres-migration.md](docs/postgres-migration.md)를 참고합니다.
* DB 모드는 `DB_MODE=sqlite`, `DB_MODE=mysql`, `DB_MODE=postgres`, `DB_MODE=supabase` 중 하나로 명시합니다.
* 한 대의 Ubuntu 서버에서 API/라이브·채팅/백업/이미지 프록시를 프로세스별로 분리하려면 [docs/process-workers.md](docs/process-workers.md)를 참고합니다.
* Supabase를 쓰지 않을 때는 `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`을 설정하지 않고 `DB_MODE=sqlite` 또는 `DB_MODE=mysql`로 둡니다.
* Supabase 운영 시에는 데이터베이스 환경 변수(`DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`) 및 치지직 OpenAPI 키를 백엔드 환경 변수에 추가해야 합니다.
* `SUPABASE_SERVICE_ROLE_KEY`에는 브라우저용 publishable/anon key가 아니라 서버 전용 `sb_secret_*` 또는 legacy `service_role` key만 설정합니다.
* Supabase 직접 접근 차단은 [docs/supabase-hardening.md](docs/supabase-hardening.md)와 [supabase-hardening.sql](supabase-hardening.sql)을 적용합니다.
* Cloudflare Origin Certificate로 HTTPS를 직접 띄우려면 [docs/cloudflare-origin-certificate.md](docs/cloudflare-origin-certificate.md)를 참고합니다.
