# 소도몰 충주호암점 · 주문 웹앱

충주 호암동 **소도몰 충주호암점**의 손님 주문 화면과 사장님 관리 화면을 한 프로젝트에 담았습니다.
손님은 앱을 켜서 오늘 공구·바로 픽업 상품을 담고, **성함 + 연락처 뒤 4자리 + 픽업 시간**만 적으면 주문이 끝납니다. 사장님은 `/admin`에서 주문 상태를 접수 → 준비완료 → 픽업완료로 넘기고, 품절·새 공구를 바로 올릴 수 있습니다.

- 손님 화면: `/`
- 사장님 화면: `/admin` (기본 PIN `1234`, 환경변수 `ADMIN_PIN`으로 변경)
- 모바일 우선, 홈 화면에 추가하면 앱처럼 열립니다(PWA 매니페스트 포함).

## 1. Vercel에 올리기 (1-click)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/rlawjdgus89-spec/sodomall-hoam-order)

위 버튼(또는 아래 주소)을 열고 GitHub 계정으로 로그인한 뒤 **Import → Deploy**만 누르면 `https://<프로젝트이름>.vercel.app` 주소가 바로 생깁니다. Next.js App Router라서 별도 빌드 설정이 필요 없습니다.

```
https://vercel.com/new/clone?repository-url=https://github.com/rlawjdgus89-spec/sodomall-hoam-order
```

배포 후 Vercel 프로젝트 → **Settings → Environment Variables**에서:

| 이름 | 값 | 설명 |
| --- | --- | --- |
| `ADMIN_PIN` | 원하는 숫자 4~8자리 | 사장님 화면 PIN. 안 넣으면 `1234` |
| `UPSTASH_REDIS_REST_URL` | (선택) Upstash 주소 | 아래 3번 참고 |
| `UPSTASH_REDIS_REST_TOKEN` | (선택) Upstash 토큰 | 아래 3번 참고 |

## 2. 화면 설명

### 손님 `/`
- 상단: 매장 이름 · 오늘의 공구 & 바로 픽업, 영업 중 표시, 영업시간
- 탭: **전체 / 오늘 바로 픽업 / 예약 공구**, 분류 칩: 먹거리 · 생활·뷰티 · 선물·주류
- 상품 카드: 이모지 썸네일, `바로 픽업` · `한정수량` · `품절` 배지, 가격, `+` 담기
- 하단 고정 장바구니 바 → 장바구니 시트 → 주문서(성함·연락처 뒤 4자리·픽업 시간·요청사항)
- 주문하면 주문번호(`H261205-001` 형식)가 찍힌 영수증이 뜨고, 성함/뒤 4자리는 다음 주문을 위해 브라우저에만 저장됩니다.

### 사장님 `/admin`
- PIN 로그인(세션 동안 유지)
- **주문 현황**: 새 주문/준비완료/픽업완료 카운트, 상태 필터, `준비완료로` · `픽업완료로` · `취소` 버튼, 20초마다 자동 새로고침
- **상품 관리**: 새 상품·공구 올리기(이름·가격·분류·바로 픽업/예약), 판매중↔품절 토글, 바로 픽업↔예약 전환, 목록에서 빼기
- **매출 요약**: 오늘 주문 수·금액·평균, 오늘 많이 담긴 상품 TOP 5, 상태별 주문
  (이 금액은 **이 앱으로 들어온 주문만** 계산합니다. 매장 포스 매출과는 별개입니다.)

## 3. 주문이 사라지지 않게 하기 (중요)

Vercel의 서버는 파일을 오래 보관하지 않습니다. 그래서 이 앱은 두 가지 모드로 동작합니다.

| 모드 | 언제 | 특징 |
| --- | --- | --- |
| 체험 모드 | Upstash 환경변수가 없을 때 | 메모리 + `/tmp`에 저장. **서버가 새로 뜨면 주문이 사라질 수 있음.** 사장님 화면 위쪽에 노란 안내가 뜹니다. |
| 실시간 저장 | Upstash 환경변수가 있을 때 | 주문·상품이 Redis에 저장돼 여러 기기에서 똑같이 보입니다. |

**Upstash 연결(3분)**
1. Vercel 프로젝트 → **Storage** 탭 → **Create Database** → **Upstash Redis** 선택 (무료 플랜으로 충분)
2. 리전은 `ap-northeast-1`(도쿄) 정도면 한국에서 빠릅니다
3. 프로젝트에 **Connect**하면 `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`이 자동으로 들어갑니다
4. **Redeploy** 한 번 → 사장님 화면 안내가 초록색 "실시간 저장 중"으로 바뀝니다

Supabase 같은 다른 DB로 바꾸고 싶으면 `lib/store.ts`의 `getState` / `saveState` 두 함수만 갈아 끼우면 됩니다.

## 4. 상품 목록 고치기

- 가장 쉬운 방법: `/admin` → **상품 관리**에서 품절·가격·분류를 바꾸고 새 상품을 올립니다.
- 처음 목록은 `lib/seed-products.ts`에 있습니다. 2026-12-05 매장 재고표에서 **이름·판매가·분류만** 뽑았고, **원가·마진·재고 수량은 넣지 않았습니다**(공개 저장소에 올라가도 되는 정보만).
- 상품을 DB에서 완전히 지우고 처음 목록으로 되돌리려면 Upstash에서 키 `sodomall-hoam:state:v1`을 지우면 됩니다.

## 5. 로컬에서 돌려 보기

```bash
npm install
npm run dev     # http://localhost:3000 , 사장님은 /admin
npm run build   # 배포 전 빌드 확인
```

`ADMIN_PIN=5678 npm run dev` 처럼 PIN을 바꿔서 띄울 수 있습니다.

## 6. 개인정보

- 손님에게 받는 정보: **성함, 연락처 뒤 4자리, 픽업 시간, 요청사항(선택)** 뿐입니다. 전체 전화번호·주소·카드 정보는 받지 않습니다.
- 결제는 매장에서 합니다. 앱은 주문을 받아 두는 역할만 합니다.
- 저장 위치: 손님 브라우저(localStorage, 최근 주문 편의용) + 서버 저장소(Upstash 또는 임시). 픽업이 끝난 주문은 사장님 화면에서 `픽업완료`로 두고, 필요하면 주기적으로 정리해 주세요.
- 공개 저장소이므로 **비밀번호·PIN·전화번호·원가/마진 같은 값은 코드에 넣지 마세요.** PIN은 Vercel 환경변수로만 넣습니다.

## 7. 폴더 구조

```
app/
  layout.tsx            공통 레이아웃·폰트(Pretendard)·메타정보
  page.tsx              손님 주문 화면(서버에서 상품 목록 전달)
  admin/page.tsx        사장님 화면
  globals.css           전체 디자인
  manifest.ts, icon.svg 홈 화면 추가용
  api/
    products/route.ts   상품 목록 GET, 등록 POST, 수정 PATCH, 삭제 DELETE
    orders/route.ts     주문 접수 POST, 주문 목록 GET(사장님), 상태 변경 PATCH(사장님)
    admin/login/route.ts PIN 확인
components/
  OrderApp.tsx          손님 화면(장바구니·주문서·영수증)
  AdminApp.tsx          사장님 화면(주문·상품·매출)
lib/
  types.ts              상품·주문 타입
  store.ts              저장소(Upstash / 임시)
  seed-products.ts      처음 상품 목록
  catalog.ts            가격 표기·이모지·픽업 시간 계산
  auth.ts               사장님 PIN 확인
```

## 8. 다음에 붙이면 좋은 것

- 카카오톡 채널/오픈채팅 공지에 이 주소를 걸어 두고, 공구 마감 때마다 링크 공유
- 주문 알림(사장님께 카톡·문자) — Vercel Cron + 알림톡/SMS 연동
- 픽업 완료 후 손님 후기 이벤트 링크 연결
- 재고표(`work/owner-dashboard`)와 상품 목록 자동 동기화
