# ☕ 커피사피엔스 가산 한라원앤원 관리수첩 (cafe-ops)

커피사피엔스 가산 한라원앤원점 운영 관리 웹사이트. 브랜드 컬러는 공식 로고에서 뽑은 딥 네이비 `#1A287B` + SAPI 시안 `#1B98D1`을 쓰고, 아이콘·헤더에 공식 SAPI 캐릭터와 로고를 넣었다.
배포 주소: https://asdf5a-oss.github.io/fit-log/cafe-ops/

## 구성 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 앱 화면 + 스타일 (5개 탭, 대표자 잠금 화면, 계약서 A4 1장 인쇄 CSS) |
| `app.js` | 앱 로직 + Supabase REST/Realtime 동기화 |
| `config.js` | 공용 Supabase URL·anon key를 넣어 두는 곳 (비어 있으면 ⚙️ 설정에서 입력) |
| `supabase-setup.sql` | Supabase SQL Editor에 한 번 붙여 넣는 테이블·정책·Realtime SQL |
| `manifest.json`, `sw.js`, 아이콘 | PWA(홈 화면 추가)·Web Push 수신(push/notificationclick)용 |
| `supabase/functions/cafe-ops-push/index.ts` | Supabase Edge Function — 새 항목 INSERT 웹훅을 받아 구독 기기에 Web Push 발송(Deno, `npm:web-push`) |
| `favicon.svg`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` | 파비콘·PWA 아이콘 (네이비 배경 + SAPI 캐릭터) |
| `sapi-mark.png`, `brand-logo.png` | 헤더 SAPI 마크·화이트 로고(이미지 소스) |

홈 화면 아이콘·매니페스트·로고는 `?v=20261221` 쿼리스트링으로 불러와 iOS Safari·브라우저가 이전 아이콘·파일을 캐시하지 않게 한다. 스크립트(`config.js`, `app.js`)도 `?v=` 버전을 붙이므로 앱 코드를 바꾸면 `index.html`의 `?v=` 값도 함께 올린다.

## 사용법

1. 링크를 열면 1차 PIN 없이 **바로 메인 화면**이 열립니다. (원희·도진·직원 모두 공통)
2. 탭 5개: 🛒 사야 할 물품 · 📋 매장 업무 · 🏪 매장 정보 · 🔑 아이디·비번 · 📄 계약서
   - 🛒 사야 할 물품의 각 품목에는 **링크(선택)**를 넣을 수 있고, 링크를 넣으면 품목 아래에 누를 수 있는 링크가 붙어 새 탭으로 열립니다(`cafe_ops_shopping.url` 컬럼).
3. **대표자 2차 잠금**(원희·도진 전용 숫자 4자리 비밀번호 · 해시만 앱 소스에 저장):
   - 📋 매장 업무 탭은 **👥 직원 업무**(기본 · 링크를 여는 모든 직원이 보고 체크·추가)와 **🔐 대표자 업무**(대표자만)로 나뉩니다. 개업 후속 할 일 6개(확정일자·포스 비용·보건증·통장/홈택스 등)는 `scope: 'owner'`인 대표자 업무이고, 일상 매장 업무(오픈·마감·주간)는 `scope: 'staff'`인 직원 업무입니다.
   - 🔑 아이디·비번 탭은 대표자 비밀번호를 입력해야 계정 목록·추가/수정/삭제가 열립니다. 각 계정에 **사이트 주소(링크)**를 넣어 두면 카드에 링크 버튼이 생겨 탭에서 바로 사이트를 열 수 있습니다(주소는 `cafe_ops_creds.url` 컬럼).
   - 📄 계약서 탭도 대표자 비밀번호를 입력해야 열립니다(잠금 상태에서는 비밀번호 입력 화면만 보임).
   - 한 번 풀면 탭 상단의 **🔒 대표자 잠금** 버튼을 누르거나 앱을 새로고침하기 전까지 같은 세션에서 유지됩니다. 해제 상태는 저장소(localStorage/sessionStorage)에 저장하지 않고 메모리에만 둡니다.
4. 📄 **계약서 탭** (대표자 전용):
   - 계약서 유형 3종: **단기 근로계약서(시급제)** / **근로계약서(월급제)** / **프리랜서(3.3%) 업무위탁 계약서**.
   - 사용자(갑) 정보는 최종 업장 정보로 자동 입력되고, 을 정보·근무 조건·급여를 넣으면 실 근무일수(평일/매일/직접입력·공휴일 휴무)·법정 휴게시간(4시간↑ 30분, 8시간↑ 1시간)·세전 임금·주휴수당 분해·3.3% 원천징수·실지급액이 실시간으로 계산됩니다.
   - 화면 아래 미리보기가 바로 갱신되고, **🖨️ PDF 저장 / 인쇄**를 누르면 앱 화면을 모두 숨기고 **A4 1장** 계약서만 출력/PDF 저장됩니다(인쇄 시 파일명 `커피사피엔스_가산점_…_성명_YYYY-MM`).
   - 초안은 공용 DB `cafe_ops_meta`의 `contract_draft_<id>` key(JSON)에 저장되어 기기 간에 공유됩니다. 별도 SQL 없이 바로 동작하고, 저장·불러오기·삭제가 됩니다. 기본 예시는 최예진 님 조건(2026-12-21~12-31, 07:00~16:00, 시급 13,000원)입니다.
5. 아이폰 Safari 공유 → **홈 화면에 추가**를 누르면 앱처럼 열립니다.
6. **🔔 폰 알림(앱 자체 Web Push)**: 헤더의 🔔 버튼(또는 ⚙️ 설정 → 폰 알림)으로 켜고 끕니다.
   - 켜면 이 기기의 푸시 구독(`endpoint`·`p256dh`·`auth`)이 Supabase `cafe_ops_push_subs`에 저장되고, 사야 할 물품·매장 업무·매장 정보·아이디·비번 표에 **새 행이 INSERT되면** Database Webhook → Edge Function `cafe-ops-push` → Web Push가 이 폰으로 옵니다(`sw.js`의 `push` 이벤트가 알림 표시, 누르면 해당 탭을 열어요).
   - 아이폰(iOS 16.4+)은 **홈 화면에 추가한 앱(standalone)**에서만 켤 수 있어요. 일반 Safari 탭에서 누르면 '홈 화면에 추가' 안내가 뜹니다.
   - 푸시 문구에 아이디·비밀번호 값은 절대 넣지 않습니다(`cafe_ops_creds`는 사이트 이름만, `cafe_ops_info`는 라벨만). 만료된 구독(404/410)은 Edge Function이 자동 삭제합니다.
7. Supabase를 연결하지 않는 로컬 모드에서도 이 기기에 바로 저장됩니다.

## 실시간 공용 DB (Supabase) 연결

현재 공용 DB: Supabase 프로젝트 `cafe-ops` (organization `coffee-sapience-gasan`, region Northeast Asia (Seoul), Free plan). `config.js`에 URL과 anon(public) key가 들어 있어 링크를 여는 모든 기기가 별도 설정 없이 자동으로 이 DB에 실시간 연결됩니다.

새로 연결할 때:
1. Supabase에서 새 프로젝트를 만들고 **SQL Editor**를 엽니다.
2. `supabase-setup.sql` 전체를 붙여 넣고 **RUN** (한 번만 · 다시 실행해도 안전).
3. **Project Settings → API Keys → View legacy API keys**에서 `anon public` key(또는 Data API의 Project URL)를 복사합니다.
4. 두 방법 중 하나:
   - 폰에서 앱 ⚙️ 설정 → `Supabase URL`·`anon key` 입력 → **연결** (그 기기에 저장)
   - 또는 `config.js`의 `supabaseUrl`·`supabaseAnonKey`에 적어 커밋 → 링크를 여는 모든 기기가 입력 없이 자동 연결

연결되면 한 사람이 고치면 Realtime 구독(또는 5초 자동 새로고침)으로 다른 폰에도 바로 반영됩니다.
오프라인 변경은 보류 큐에 쌓아 두었다가 다시 연결되면 올립니다.

## 폰 푸시 알림 (Web Push) 구성

푸시는 앱 자체(서비스 워커)에서 울립니다. 서버 구성은 이미 이 프로젝트(`dcueibsilkkotqfkdepc`)에 되어 있고, 다시 만들 때는 아래 순서입니다.

1. `supabase-setup.sql`의 `cafe_ops_push_subs` 표·정책·`service_role` 권한을 SQL Editor에서 실행합니다.
2. VAPID 키 한 쌍(P-256)을 만들고 **공개 키만** `config.js`의 `vapidPublicKey`에 둡니다. 사설 키는 저장소에 절대 커밋하지 않습니다.
3. Edge Function `cafe-ops-push`를 배포하고(Verify JWT 끔 — 아래 시크릿 헤더로 보호), Secrets에 `VAPID_PUBLIC_KEY`·`VAPID_PRIVATE_KEY`·`VAPID_SUBJECT`(mailto:)·`CAFE_OPS_WEBHOOK_SECRET`을 넣습니다.
4. Database Webhook 4개(`cafe_ops_shopping_push`·`cafe_ops_tasks_push`·`cafe_ops_info_push`·`cafe_ops_creds_push`)를 각 표의 **INSERT** 이벤트 → `POST https://dcueibsilkkotqfkdepc.supabase.co/functions/v1/cafe-ops-push`, 헤더 `x-webhook-secret: <CAFE_OPS_WEBHOOK_SECRET>`로 만듭니다.
5. Edge Function은 `cafe_ops_push_subs`의 모든 구독에 발송하고, 404/410 만료 구독은 자동 삭제합니다.

## 보안 메모

- 1차 PIN은 없습니다. 링크를 아는 사람은 직원 업무·매장 정보·사야 할 물품을 바로 볼 수 있어요.
- `anon key`는 배포 페이지 소스에 보이는 공개 키입니다. SQL의 RLS 정책은 이 키로 다섯 테이블을 읽고 쓰게 열어 둡니다(화면 잠금은 화면용). 실제 비밀번호는 절대 소스에 하드코딩하지 않았고, 민감한 계정은 꼭 필요한 것만 입력하세요.
- 대표자 2차 비밀번호는 해시(SHA-256)만 앱 소스에 두고 원문은 두지 않습니다. 다만 anon key로 DB를 직접 읽으면 데이터가 보이므로, 화면 잠금 이상의 강한 보안이 필요하면 Supabase Auth/RLS 재설계가 필요합니다.
