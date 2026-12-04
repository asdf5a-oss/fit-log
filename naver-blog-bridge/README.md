# 네이버 블로그 자동 발행 브리지 (naver-blog-bridge)

GitHub에 글을 올려 두면, **내 PC의 크롬이 1분 안에 네이버 블로그에 자동으로 올려 주는** 크롬 확장 프로그램입니다.
서버도, 유료 구독도, API 키도 필요 없습니다. GitHub 공개 저장소와 크롬만 있으면 **평생 무료**로 씁니다.

```
[GitHub] naver-blog-bridge/queue/pending.json  ──1분마다 확인──▶  [내 크롬 확장]  ──▶  [네이버 블로그 발행]
```

- 이 폴더는 **`asdf5a-oss/fit-log` 저장소 안의 `naver-blog-bridge/`** 에 있습니다.
  저장소 맨 위의 My Fit Log 웹앱 파일(`index.html`, `sw.js`, 아이콘 등)은 건드리지 않고, 이 폴더만 따로 씁니다.
- 네이버 로그인은 **내 크롬에 이미 로그인된 상태**를 그대로 씁니다. 비밀번호를 어디에도 보내지 않습니다.
- 글이 올라가면 알림이 뜨고, 같은 글은 두 번 올라가지 않습니다(처리 기록 저장).

---

## 1. 설치 (최초 1회, 5분)

1. 채팅으로 받은 **`naver-blog-bridge-extension.zip`** 을 받습니다.
   (GitHub에서 직접 받으려면 `naver-blog-bridge/extension` 폴더를 내려받아도 됩니다.)
2. 받은 ZIP 파일의 **압축을 풉니다.** (`naver-blog-bridge-extension` 폴더가 생깁니다)
3. 크롬 주소창에 `chrome://extensions` 를 입력해 들어갑니다.
4. 오른쪽 위 **`개발자 모드`** 스위치를 켭니다.
5. 왼쪽 위 **`압축해제된 확장 프로그램을 로드합니다`** 를 누르고, 2번에서 푼 **폴더**(`manifest.json` 이 들어 있는 폴더)를 선택합니다.
6. 크롬 오른쪽 위 퍼즐 조각(🧩) 아이콘 → **`네이버 블로그 자동 발행 브리지`** 를 고정(핀)해 둡니다.
7. 브라우저에서 **네이버에 로그인**해 둡니다. (blog.naver.com 에 들어가 로그인되어 있으면 됩니다)

> 폴더를 지우거나 옮기면 확장이 사라집니다. 압축 푼 폴더는 **문서 폴더 안**처럼 잘 안 지우는 곳에 두세요.
> 이미 예전 버전을 설치해 두었다면, `chrome://extensions` 에서 기존 항목을 지우고 이 폴더로 다시 불러오면 됩니다.

## 2. 잘 되는지 확인하기

1. 확장 아이콘을 눌러 팝업을 엽니다.
2. **`임시저장 테스트`** 버튼을 누릅니다.
3. 네이버 글쓰기 화면이 열리고, 제목·본문이 자동으로 입력된 뒤 **임시저장**됩니다.
4. 네이버 블로그의 `임시저장` 목록에서 테스트 글을 확인하고 지웁니다.

테스트가 통과하면 실제 발행도 같은 방식으로 동작합니다.

## 3. 글 넣는 방법

발행할 글은 이 폴더의 **[`queue/pending.json`](queue/pending.json)** 파일에 넣습니다.
GitHub 웹에서 파일을 열고 ✏️(연필) 버튼으로 바로 고쳐도 됩니다.

```json
{
  "posts": [
    {
      "id": "2026-12-05-admission-ep08",
      "mode": "publish",
      "title": "2027 수시 최저학력기준, 이것만 보면 됩니다",
      "html": "<p>첫 문단입니다.</p><p><span style=\"color:#00a84b;font-weight:bold\">중요한 문장</span>은 초록색으로.</p>",
      "text": "첫 문단입니다. 중요한 문장은 초록색으로.",
      "images": ["https://raw.githubusercontent.com/asdf5a-oss/fit-log/main/naver-blog-bridge/images/ep08-1.jpg"],
      "visibility": "public",
      "category": "대입 정보",
      "tags": ["수시", "최저학력기준", "2027대입"],
      "publishAt": "2026-12-05T07:30:00+09:00"
    }
  ]
}
```

| 항목 | 필수 | 설명 |
|---|---|---|
| `id` | ✅ | 글마다 다른 이름. 같은 id는 한 번만 발행됩니다. |
| `mode` | | `publish`(발행, 기본) / `draft`(임시저장만) |
| `title` | ✅ | 글 제목 |
| `html` | ✅ | 본문 HTML. `<b>`, `<span style=\"color:#00a84b\">`, `<a href>`, `<p>` 사용 가능 |
| `text` | | 붙여넣기용 평문(서식이 안 먹을 때 대체용). 없으면 html을 씁니다. |
| `images` | | 이미지 주소 목록. **본문 맨 끝에 순서대로** 들어갑니다. 최대 12장 |
| `visibility` | | `public`(전체공개, 기본) / `neighbor`(이웃공개) / `private`(비공개) |
| `category` | | 블로그 카테고리 이름 (없으면 기본 카테고리) |
| `tags` | | 태그 목록 (최대 30개) |
| `publishAt` | | 이 시각 이후에만 발행 (예: `2026-12-05T07:30:00+09:00`). 없으면 바로 |

- 글을 넣은 뒤 1분쯤 지나면 자동으로 시작됩니다. GitHub 반영이 늦으면 몇 분 걸릴 수 있습니다.
- `publishAt` 을 쓰면 **정해진 시각이 지난 뒤** 크롬이 켜져 있을 때 올라갑니다. (예약 발행과 비슷)
- 한 번에 여러 글을 넣어도 **한 건씩 순서대로** 처리합니다.
- 이미지는 `naver-blog-bridge/images/` 에 올려 두고 그 raw 주소를 쓰면 됩니다.

### 명령줄로 넣기 (선택)

```bash
python3 tools/enqueue.py my-post.json     # 글 1건 추가
python3 tools/enqueue.py --list           # 현재 대기열 보기
python3 tools/enqueue.py --remove <id>    # 대기열에서 1건 빼기
```

## 4. 팝업 사용법

| 버튼 | 하는 일 |
|---|---|
| **지금 바로 확인 및 실행** | 1분을 기다리지 않고 즉시 GitHub를 확인합니다. |
| **임시저장 테스트** | 제목·본문 자동 입력이 되는지 임시저장으로 확인합니다. |
| **처리 기록 초기화** | "이미 처리한 글" 기록을 지웁니다. 대기열에 남은 글은 다시 발행될 수 있습니다. |

맨 아래 설정 칸에서 **블로그 아이디**와 **글을 받아오는 GitHub 저장소**(`아이디/저장소`)를 바꿀 수 있습니다.
기본값은 `asdf5a` · `asdf5a-oss/fit-log` 이고, 대기열은 그 저장소의 `naver-blog-bridge/queue/pending.json` 에서 읽습니다.
다른 저장소로 옮겨도 ZIP을 다시 받을 필요 없이 여기서 바꾸면 됩니다(그 저장소에도 같은 `naver-blog-bridge/queue/pending.json` 구조가 있어야 합니다).

## 5. 작동 방식 (자세히)

1. `background.js` 가 `chrome.alarms` 로 **1분마다**
   `https://raw.githubusercontent.com/asdf5a-oss/fit-log/main/naver-blog-bridge/queue/pending.json` 을 내려받습니다. (공개 저장소라 토큰 불필요)
2. 처리 기록(`processedIds`)에 없는 글이 있으면 **중복 실행 방지 표시(`inProgressId`)** 를 먼저 걸고,
   `https://blog.naver.com/{블로그ID}?Redirect=Write` 탭을 엽니다.
3. `content.js` 가 네이버 스마트에디터 ONE(`iframe#mainFrame` 안쪽 포함)을 찾아
   - "작성 중인 글이 있습니다" 팝업을 닫고
   - 제목을 입력하고
   - 본문 HTML을 `paste` 이벤트로 붙여넣고 (굵게·색·링크·줄바꿈 유지)
   - 이미지를 파일 붙여넣기로 넣고
   - `draft` 면 임시저장, `publish` 면 발행 → 공개설정·카테고리·태그 → 최종 발행
4. 결과를 저장하고 알림을 띄웁니다. 실패하면 이유를 팝업에 남기고, 탭은 그대로 두어 직접 확인할 수 있게 합니다.
5. `nid.naver.com` 로그인 화면이 뜨면 탭을 앞으로 띄우고 `네이버 로그인 필요` 로 표시합니다. **로그인만 하면 다시 이어서** 발행합니다.

## 6. 주의사항

- **PC가 켜져 있고 크롬이 실행 중이어야** 발행됩니다. (크롬을 닫으면 멈춤)
- 하루 발행량은 블로그에 무리가 가지 않게 **1~3건**을 권합니다. (네이버 저품질·스팸 필터)
- 자동화는 화면을 조작하는 방식이라, 네이버가 글쓰기 화면을 크게 바꾸면 버튼을 못 찾을 수 있습니다.
  그때는 팝업의 최근 기록에 어디서 멈췄는지 남습니다.
- 이미지 순서는 `images` 배열 순서대로 **본문 끝**에 들어갑니다. 글 중간에 넣으려면 `html` 안에 넣지 말고,
  발행 후 네이버에서 위치를 옮겨 주세요.
- `html` 에 외부 이미지 주소를 넣으면 깨질 수 있습니다. 이미지는 `images` 항목으로 넣으세요.
- 이 확장은 **본인 PC의 본인 계정** 발행만을 위한 것입니다. 비밀번호·쿠키를 외부로 보내지 않습니다.

## 7. 파일 구성

```
naver-blog-bridge/
  extension/            크롬 확장 프로그램 (이 폴더를 크롬에 로드)
    manifest.json
    background.js       1분마다 대기열 확인 · 탭 열기 · 상태/알림
    content.js          네이버 글쓰기 화면 자동 입력
    popup.html/css/js   상태 확인 · 즉시 실행 · 설정
    icons/
  queue/pending.json    발행 대기열
  images/               (선택) 글에 넣을 이미지
  tools/enqueue.py      대기열에 글 추가하는 도우미
  README.md
```
