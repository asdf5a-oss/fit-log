/*
 * 커피사피엔스 가산 한라원앤원점 — 회의실 배달 주문 (cafe-order) 공용 Supabase 설정
 *
 * Supabase 프로젝트: cafe-ops (organization: coffee-sapience-gasan, region: Northeast Asia (Seoul))
 * cafe-ops(관리수첩)와 같은 프로젝트를 쓰며, 테이블은 cafe_orders · cafe_order_menu 로 분리되어 있습니다.
 * 여기 URL과 anon key가 들어 있어서, 이 링크를 여는 모든 기기(손님·매장)가
 * 별도 입력 없이 같은 주문 DB에 바로 실시간 연결됩니다.
 * ※ anon key는 배포된 페이지 소스에 그대로 보이는 공개용 키입니다(RLS 정책으로 테이블 접근).
 *    service_role(secret) key는 절대 여기에 넣지 마세요.
 * ※ Supabase SQL Editor에서 cafe-order/supabase-setup.sql을 한 번 실행해 두어야 합니다.
 */
window.CAFE_ORDER_CONFIG = {
  supabaseUrl: "https://dcueibsilkkotqfkdepc.supabase.co",
  supabaseAnonKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRjdWVpYnNpbGtrb3RxZmtkZXBjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc3OTAzNzksImV4cCI6MjExMzM2NjM3OX0.M66_UUzcWmQAenbg8Qjg6MnlV2gjnzPwgg9eYmZ4oyU"
};
