# 매물 이동 경로 운영 기준

## 매물별 자가용 조회와 대중교통 링크

공개 운영에서는 원주 매물 검색을 제출하면 강원대학교 원주캠퍼스까지의 경로를 자동으로 조회한다. 목적지가 명시된 경우 그 목적지를 사용한다. 도보 10분 미만은 도보시간과 거리를, 10분 이상은 자동차 예상 시간·거리와 카카오맵 버스 길찾기 링크를 표시한다. 자동 도보·자동차 요청은 검색당 최대 5회이며 상위 매물을 우선한다. 비교 화면은 검색에서 받은 경로로 연간 왕복 통학시간 차이를 계산한다. 비교 화면 진입, 정렬, 자동 목록 갱신에서는 새 경로를 조회하지 않는다. [카카오맵 길찾기 URL](https://apis.map.kakao.com/web/guide/#routeurl)

이동수단과 시간 상한을 지정하면 도보·자동차 경로시간을 해당 조건에 적용한다. 대중교통 통학시간은 같은 목적지까지의 자동차 경로시간에 1.5를 곱한 뒤 분 단위로 반올림한다. 검색 필터와 연간 통학시간 비교에 표시된 분 단위 값을 사용한다. 여러 이동시간 조건을 함께 입력하면 모두 충족한 매물을 검색 결과에 표시한다. 한도나 좌표 누락으로 경로를 확인할 수 없는 매물은 확인이 필요한 결과로 표시한다.

- **자가용**은 기존 `TMAP_APP_KEY`로 자동차 경로안내를 조회한다. 앱의 `TMAP_DAILY_APP_LIMIT`(최대 200회)은 도보·자동차의 합산 한도다. TMAP Free 상품의 경로안내 한도는 하루 1,000건이며 초과 시 차단된다. [SK 요금표](https://openapi.sk.com/products/calc?menuSeq=5&svcSeq=4)

### 서버 API에서 버스를 직접 조회하는 경우

매물 카드의 링크와 별도로 서버 API는 인증된 버스 조회를 지원한다. 서버에서 반환한 자동차·버스 경로 요약은 Redis에 저장하지 않으며 검색 순위에도 반영하지 않는다.

- **카카오맵 버스**를 사용하려면 [카카오디벨로퍼스 앱](https://developers.kakao.com/console/app)에서 카카오맵 → 사용 설정 → 상태를 ON으로 설정한다. 앱 정보에서 **카카오맵 무료 쿼터** 배지를 확인하고 카카오맵 유료 API 사용을 끈 상태로 둔다. 앱의 **REST API 키**를 Vercel Production 환경변수 `KAKAO_REST_API_KEY`에 Sensitive로 저장하고 재배포한다. 무료 쿼터 배지는 개발자 계정에서 카카오맵을 최초로 활성화한 앱에 제공한다. [카카오맵 설정 및 무료 정책](https://developers.kakao.com/docs/ko/kakaomap/common)
- 서버 API로 버스를 요청하면 카카오맵에서 출발지와 도착지 사이의 대중교통 경로를 조회한다. 버스 경로 중 총 소요 시간이 가장 짧은 경로의 시간과 거리를 반환한다. 앱 자체 한도는 한국시간 기준 하루 100회이며 `KAKAO_TRANSIT_DAILY_APP_LIMIT`로 0~100회 범위에서 조정할 수 있다. [경로 API](https://developers.kakao.com/docs/ko/kakaomap/rest-api) · [결과 표시·보관 기준](https://devtalk.kakao.com/t/api/152264/2)
- **TMAP 버스**는 카카오 키를 설정하지 않았을 때 선택할 수 있다. TMAP 대중교통 **Free** 상품의 요약정보를 사용한다. SK Open API에서 해당 상품을 이용할 앱을 확인하고 그 앱 키를 Vercel 프로젝트의 Production 환경변수 `TMAP_TRANSIT_APP_KEY`에 Sensitive로 등록한 뒤 재배포한다. 요약정보 Free 한도는 하루 10회이며 초과 시 차단된다. 앱은 Redis에서 호출마다 1회를 예약하며 `TMAP_TRANSIT_DAILY_APP_LIMIT`으로 한도를 0~10회로 낮출 수 있다. 반환된 버스 경로(`pathType=2`) 중 총 소요 시간이 가장 짧은 값을 사용한다. [상품 등록](https://openapi.sk.com/products/detail?svcSeq=59) · [요금과 한도](https://transit.tmapmobility.com/) · [요약 API](https://transit.tmapmobility.com/docs/routes/sub)
- 공개 `GET /api/status`의 `listingRoutes.car`, `listingRoutes.bus`에서 제공자, 활성화 여부, 키 등록 여부와 앱 한도를 확인할 수 있다.

2026년 11월 19일(KST) 공개 상품 설명과 약관 확인 기준. 계정 소유자는 `KNU-Room-AI` 앱에 `TMAP(Free)`를 등록했다고 보고했다. 계정별 계약·잔여량과 운영 경로 응답은 별도 검증 항목이다.

## 요청과 결과

Vercel 서버가 `POST https://apis.openapi.sk.com/tmap/routes/pedestrian?version=1`에 JSON을 보낸다. 헤더에 `appKey`, `Accept: application/json`, `Content-Type: application/json`을 넣는다. 인증 값은 Vercel의 `TMAP_APP_KEY`에서 읽는다. 숫자형 `startX/endX`는 경도, `startY/endY`는 위도다. 요청·응답 좌표계를 `WGS84GEO`로 지정하고, `startName/endName`에는 UTF-8 URL 인코딩을 적용한다. 고정 ASCII 이름도 사용할 수 있다. `searchOption`의 문자열 `"0"`은 추천 경로다. [SK 보행자 경로 명세 및 예제](https://openapi.sk.com/products/detail?menuSeq=45&svcSeq=4)

출발점(`pointType=SP`)의 경로 요약에 있는 `totalDistance`(m)와 `totalTime`(초)을 사용한다. 원주시는 공식 서비스 지역에 포함된다. 전국 검색 중에는 보행 경로 지원 범위 밖의 매물도 생긴다. 지원하지 않는 구간의 오류 코드는 `3002`다. 대략적 매물 좌표에서 출발한 값에는 해당 정확도를 표시한다. [응답 예제](https://openapi.sk.com/products/detail?menuSeq=45&svcSeq=4) · [SK 오류 코드](https://openapi.sk.com/products/detail?menuSeq=58&svcSeq=4)

## 무료 한도

공개 표에서 보행자는 자동차·타임머신 등과 같은 ‘경로안내’ 그룹에 속하며 Free의 표기 한도는 하루 1,000건이다. 요금 정책에는 Free 한도 초과 시 자동 차단, 한도 확대 시 별도 상품 변경 구매라고 명시되어 있다. 계정에 등록된 상품 및 앱의 남은 경로 그룹 사용량을 SK 대시보드에서 확인한다. 앱 내부 Redis 카운터는 이 서비스가 예약한 시도 횟수이며, 동일 앱 키의 다른 사용처까지 집계한 공급자 잔여량은 계정에서 확인해야 한다. [상품별 요금표와 초과 정책](https://openapi.sk.com/products/calc?menuSeq=5&svcSeq=4) · [SK 대시보드](https://openapi.sk.com/mypage/dashboard)

## 저장과 화면 표시

TMAP Open API 약관은 저장 후 24시간이 지난 데이터의 사용을 금지한다. 승인된 `kr-room-ai.vercel.app` 운영 설정은 매물별 도보시간(분)과 검증용 식별값·계산 시각만 Redis에 최대 23시간 저장한다. 일반 검색에는 저장된 도보시간을 먼저 쓰고, 경로 거리가 없는 경우 매물과 목적지 좌표 사이의 직선거리를 별도로 표시한다. 자동차 시간과 경로 거리는 현재 화면의 메모리에서 사용한다. 읽을 때 만료 시각은 연장하지 않으며 영구 매물 레코드·브라우저 저장소에는 경로를 넣지 않는다. 명시적인 `TMAP_ROUTE_CACHE_ALLOWED=false`가 운영 캐시를 끈다. [TMAP API 약관의 준수사항](https://tmapapi.tmapmobility.com/terms.html)

공식 보행자 API는 거리와 소요 시간을 출력 항목으로 제공한다. 결과 카드에는 이를 ‘TMAP 경로 기준’으로 표시한다. 확인한 공개 자료에는 타사 지도 위에 경로선이나 TMAP 유래 좌표를 겹치거나 요약을 지도 위 라벨로 올리는 이용 허락이 명시되어 있지 않다. v0.6은 OSM 지도와 별도인 카드에서만 경로 요약을 제공하며, 지도에는 독립 출처의 출발·목적지 좌표를 사용한다. 경로 형상 원문은 캐시에 저장하지 않는다. 지도 위 중첩이 필요해지면 해당 사용 방식을 SK에 확인한다. [보행자 API 상품 안내](https://openapi.sk.com/products/detail?menuSeq=45&svcSeq=4) · [TMAP API 약관](https://tmapapi.tmapmobility.com/terms.html)

## 운영 활성화 순서

1. **무료 상품 확인.** SK 대시보드의 앱과 적용 상품에서 `KNU-Room-AI`, 활성 `TMAP(Free)`, 보행자 경로 사용 권한, 당일 경로안내 사용량과 차단 조건을 확인한다. 확인 내용을 기록할 때 앱 키는 제외한다. 공개 문서에서 계정별 잔여량 조회용 공개 API는 확인되지 않았다. [SK 대시보드](https://openapi.sk.com/mypage/dashboard) · [무료 정책](https://openapi.sk.com/products/calc?menuSeq=5&svcSeq=4)
2. **일반 검색을 끈 상태에서 준비.** Vercel Production에서 기존 `TMAP_APP_KEY`를 유지하고 `ENABLE_WALKING_ROUTES=false`, `TMAP_DAILY_APP_LIMIT=200`, `TMAP_MAX_ROUTES_PER_SEARCH=5`를 사용한다. 관리자 상태 화면에서 설정 여부, Redis 연결 및 앱 사용량을 확인한다. 지정한 운영 도메인의 `TMAP_ROUTE_CACHE_PRODUCTION=true`는 매물 도보시간에만 적용한다. 해당 상품의 별도 조건상 보관이 불가능하면 `TMAP_ROUTE_CACHE_ALLOWED=false`로 끈다.
3. **관리자 경로 1건 확인.** 일반 검색용 `ENABLE_WALKING_ROUTES=false`를 유지한다. `ENABLE_TMAP_DIAGNOSTICS`가 미설정이면 환경변수 변경이나 재배포 없이 검사할 수 있다. 인증된 관리자가 매물과 목적지를 선택하고 무료 상품·잔여량·차단 조건을 확인한 뒤 화면에서 1건 검사를 승인한다. 이때 `POST /api/routes/walking`은 `listingId`, `destinationId`, `diagnostic: true`, `confirmFreePlan: true`를 받는다. 승인은 해당 요청에만 적용되며 일반 검색을 활성화하지 않는다. 진단 플래그를 명시적으로 `false`로 설정하면 이 일회성 승인도 차단한다. 성공 응답의 거리·시간·조회 시각을 확인하고, `cacheHit: false`와 당일 사용량 변화로 실제 신규 조회를 판별한다.
4. **승인된 운영 배포.** `vercel.json`의 `WALKING_ROUTES_PRODUCTION_HOST`는 `kr-room-ai.vercel.app`으로 지정한다. Vercel이 주입한 프로젝트 운영 도메인과 일치하는 Production 배포에만 이 설정을 적용한다. 환경변수 `ENABLE_WALKING_ROUTES`를 직접 설정하면 이 값이 우선한다. 로컬 웹 서버와 Vercel Preview·Development에서는 값을 켜도 외부 키를 사용할 수 없어 일반 경로와 일회성 진단이 모두 차단된다.
5. **서비스 종료 또는 일시 중지.** 해당 프로젝트의 Production에서 `ENABLE_WALKING_ROUTES=false`, `ENABLE_TMAP_DIAGNOSTICS=false`를 설정하고 재배포한 뒤 `/api/status`의 `walking.enabled`를 확인한다. 매물 공개 및 Apify 유료 수집은 도보 설정과 독립적으로 관리한다.

## 등록된 장소 사이의 도보 경로

`GET /api/routes/walking?places=public`은 원주역 · 남춘천역 · 관악산역 · 신촌역(2호선) · 부산대역과 인근 대학을 반환한다. 역 좌표는 해당 지점의 한국어 위키백과 문서에서 확인한 대표 좌표며 각 항목에 출처 URL이 포함된다. 이용자가 출발역과 캠퍼스를 선택하고 조회하면 서버는 두 ID를 검증한 뒤 TMAP에 좌표를 보낸다. 매물 ID·임의 좌표·다른 도시 조합은 이 경로에서 사용할 수 없다. 매물 추천과 같은 Redis 일일 카운터, 사용자별 제한, 동시 실행 제한을 적용한다.
