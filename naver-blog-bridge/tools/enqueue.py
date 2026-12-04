#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""asdf5a-oss/fit-log 저장소의 naver-blog-bridge/queue/pending.json 에 발행 글을 넣거나 확인하는 도우미.

GitHub CLI(`gh`)에 로그인되어 있어야 합니다.

사용 예
  python3 tools/enqueue.py my-post.json      # 글 1건 추가 (같은 id는 교체)
  python3 tools/enqueue.py --list            # 현재 대기열 보기
  python3 tools/enqueue.py --remove <id>     # 대기열에서 1건 빼기
  python3 tools/enqueue.py --clear           # 대기열 비우기

my-post.json 은 아래처럼 생겼습니다.
{
  "id": "2026-12-05-ep08",
  "mode": "publish",
  "title": "제목",
  "html": "<p>본문</p>",
  "text": "본문",
  "images": ["https://raw.githubusercontent.com/asdf5a-oss/fit-log/main/naver-blog-bridge/images/a.jpg"],
  "visibility": "public",
  "category": "대입 정보",
  "tags": ["태그1", "태그2"],
  "publishAt": "2026-12-05T07:30:00+09:00"
}
"""

import argparse
import base64
import json
import subprocess
import sys

REPO = "asdf5a-oss/fit-log"
PATH = "naver-blog-bridge/queue/pending.json"


def gh(*args, **kwargs):
    return subprocess.run(
        ["gh"] + list(args),
        check=True,
        capture_output=True,
        text=True,
        **kwargs,
    ).stdout


def load_queue():
    """현재 대기열과 파일 sha 를 가져온다."""
    try:
        raw = gh("api", f"repos/{REPO}/contents/{PATH}", "--jq", ".content")
    except subprocess.CalledProcessError as e:
        sys.exit(f"대기열을 읽지 못했습니다: {e.stderr.strip()}")
    content = base64.b64decode("".join(raw.split())).decode("utf-8")
    sha = gh("api", f"repos/{REPO}/contents/{PATH}", "--jq", ".sha").strip()
    try:
        data = json.loads(content)
    except json.JSONDecodeError:
        data = {"posts": []}
    if isinstance(data, list):
        data = {"posts": data}
    data.setdefault("posts", [])
    return data, sha


def save_queue(data, sha, message):
    body = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    encoded = base64.b64encode(body.encode("utf-8")).decode("ascii")
    gh(
        "api", "-X", "PUT", f"repos/{REPO}/contents/{PATH}",
        "-f", f"message={message}",
        "-f", f"content={encoded}",
        "-f", f"sha={sha}",
    )


def cmd_add(post_path):
    with open(post_path, encoding="utf-8") as f:
        post = json.load(f)
    if not post.get("id"):
        sys.exit("글에 id 가 없습니다. id 는 글마다 다른 이름이어야 합니다.")
    if not post.get("title"):
        sys.exit("글에 title 이 없습니다.")
    if post.get("mode") not in ("publish", "draft"):
        post["mode"] = "publish"
    post.setdefault("visibility", "public")

    data, sha = load_queue()
    posts = [p for p in data["posts"] if p.get("id") != post["id"]]
    posts.append(post)
    data["posts"] = posts
    save_queue(data, sha, f"queue: add post {post['id']}")
    print(f"추가했습니다: {post['id']} (대기열 {len(posts)}건)")


def cmd_list():
    data, _ = load_queue()
    posts = data["posts"]
    if not posts:
        print("대기열이 비어 있습니다.")
        return
    for i, p in enumerate(posts, 1):
        when = p.get("publishAt", "즉시")
        print(f"{i}. [{p.get('mode', 'publish')}] {p.get('id')} — {p.get('title', '')} ({when})")


def cmd_remove(post_id):
    data, sha = load_queue()
    before = len(data["posts"])
    data["posts"] = [p for p in data["posts"] if p.get("id") != post_id]
    if len(data["posts"]) == before:
        sys.exit(f"대기열에 '{post_id}' 가 없습니다.")
    save_queue(data, sha, f"queue: remove post {post_id}")
    print(f"뺐습니다: {post_id} (대기열 {len(data['posts'])}건)")


def cmd_clear():
    data, sha = load_queue()
    data["posts"] = []
    save_queue(data, sha, "queue: clear")
    print("대기열을 비웠습니다.")


def main():
    ap = argparse.ArgumentParser(description="naver-blog-bridge 대기열 도우미")
    ap.add_argument("post", nargs="?", help="추가할 글 JSON 파일")
    ap.add_argument("--list", action="store_true", help="대기열 보기")
    ap.add_argument("--remove", metavar="ID", help="대기열에서 빼기")
    ap.add_argument("--clear", action="store_true", help="대기열 비우기")
    args = ap.parse_args()

    if args.list:
        cmd_list()
    elif args.remove:
        cmd_remove(args.remove)
    elif args.clear:
        cmd_clear()
    elif args.post:
        cmd_add(args.post)
    else:
        ap.print_help()


if __name__ == "__main__":
    main()
