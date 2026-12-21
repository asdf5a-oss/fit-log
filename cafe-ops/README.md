# ☕ 커피사피엔스 가산 한라원앤원 관리수첩 (cafe-ops)

커피사피엔스 가산 한라원앤원점 운영 관리 웹사이트. 브랜드 컬러는 공식 로고에서 뽑은 딥 네이비 `#1A287B` + SAPI 시안 `#1B98D1`을 쓰고, 아이콘·헤더·잠금 화면에 공식 SAPI 캐릭터와 로고를 넣었다.
배포 주소: https://asdf5a-oss.github.io/fit-log/cafe-ops/

## 구성 파일

| 파일 | 역할 |
| --- | --- |
| `index.html` | 앱 화면 + 스타일 (PIN 잠금, 4개 탭) |
| `app.js` | 앱 로직 + Supabase REST/Realtime 동기화 |
| `config.js` | 공용 Supabase URL·anon key를 넣어 두는 곳 (비어 있으면 ⚙️ 설정에서 입력) |
| `supabase-setup.sql` | Supabase SQL Editor에 한 번 붙여 넣는 테이블·정책·Realtime SQL |
| `manifest.json`, `sw.js`, 아이콘 | PWA(홈 화면 추가)용 |
| `favicon.svg`, `icon-192.png`, `icon-512.png`, `apple-touch-icon.png` | 파비콘·PWA 아이콘 (네이비 배경 + SAPI 캐릭터) |
| `sapi-mark.png`, `brand-logo.png` | 헤더 SAPI 마크·잠금 화면 화이트 로고 |

## 사용법

1. 링크를 열면 **PIN 4자리** 잠금 화면이 나옵니다. 초기 PIN은 `0328`, ⚙️ 설정에서 바꿉니다.
2. 탭 4개: 🛒 사야 할 물품 · 📋 매장 업무 · 🏪 매장 정보 · 🔑 아이디·비번
3. 아이폰 Safari 공유 → **홈 화면에 추가**를 누르면 앱처럼 열립니다.
4. PIN 없이 쓰는 로컬 모드에서도 이 기기에 바로 저장됩니다.

## 실시간 공용 DB (Supabase) 연결

1. Supabase에서 새 프로젝트를 만들고 **SQL Editor**를 엽니다.
2. `supabase-setup.sql` 전체를 붙여 넣고 **RUN** (한 번만).
3. **Project Settings → API**에서 `Project URL`과 `anon public key`를 복사합니다.
4. 두 방법 중 하나:
   - 폰에서 앱 ⚙️ 설정 → `Supabase URL`·`anon key` 입력 → **연결** (그 기기에 저장)
   - 또는 `config.js`의 `supabaseUrl`·`supabaseAnonKey`에 적어 커밋 → 링크를 여는 모든 기기가 입력 없이 자동 연결

연결되면 한 사람이 고치면 Realtime 구독(또는 5초 자동 새로고침)으로 다른 폰에도 바로 반영됩니다.
오프라인 변경은 보류 큐에 쌓아 두었다가 다시 연결되면 올립니다.

## 보안 메모

- 기본 PIN `0328`은 최초 설정값일 뿐입니다. 설정에서 바꾸고 공유는 링크로만 하세요.
- PIN 해시는 `cafe_ops_meta`에 저장되어 모든 기기에 같은 PIN이 적용됩니다.
- `anon key`는 배포 페이지 소스에 보이는 공개 키입니다. SQL의 RLS 정책은 이 키로 다섯 테이블을 읽고 쓰게 열어 둡니다(PIN은 화면 잠금용). 실제 비밀번호는 절대 소스에 하드코딩하지 않았고, 민감한 계정은 꼭 필요한 것만 입력하세요.
