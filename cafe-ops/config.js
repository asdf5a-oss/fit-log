/*
 * 커피사피엔스 가산 한라원앤원 관리수첩 — 공용 Supabase 설정
 *
 * Supabase 프로젝트: cafe-ops (organization: coffee-sapience-gasan, region: Northeast Asia (Seoul))
 * 여기 URL과 anon key가 들어 있어서, 이 링크를 여는 모든 기기(원희·도진·직원)가
 * 별도 입력 없이 같은 DB에 바로 실시간 연결됩니다.
 * ※ anon key는 배포된 페이지 소스에 그대로 보이는 공개용 키입니다(RLS 정책으로 테이블 접근).
 *    service_role(secret) key는 절대 여기에 넣지 마세요.
 */
window.CAFE_OPS_CONFIG = {
  supabaseUrl: "https://dcueibsilkkotqfkdepc.supabase.co",
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRjdWVpYnNpbGtrb3RxZmtkZXBjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc3OTAzNzksImV4cCI6MjExMzM2NjM3OX0.M66_UUzcWmQAenbg8Qjg6MnlV2gjnzPwgg9eYmZ4oyU",
  /* Web Push(VAPID) 공개 키 — 사설 키는 Supabase Edge Function secret(VAPID_PRIVATE_KEY)에만 있다. */
  vapidPublicKey: "BC-syW4pmv0g9CyzWzMKpdnV4gcZgrxEfYBKBKWGl-hPFNZTXZGmGFqe3rmOTQW0LqtOKIxOAFjJ5oZ18YhVPoA"
};
