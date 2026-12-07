# KNU Room AI v0.6

원하는 지역과 예산을 문장으로 입력하고 지도, 매물 비교, 생활비 계산기로 자취방을 살펴보는 서비스입니다. 화면 우측 상단에서 라이트·다크 테마를 바꿀 수 있습니다.

## 실행

Node.js **20.19 이상**. 외부 npm 런타임 의존성이 없습니다. 프로젝트 루트는 이 파일과 `package.json`이 있는 `knu-room-ai/`입니다.

```powershell
Copy-Item .env.example .env
npm.cmd test
npm.cmd run dev
```

http://localhost:3000 에서 환경변수 없이 검색 조건을 입력하고 수정할 수 있습니다. 예를 들어 ‘원주시 무실동, 관리비 포함 월 50만 원 이하’ 뒤에 ‘중앙동으로 바꿔줘’라고 하면 같은 이름의 동을 조회해 시·군·구를 묻습니다. ‘원주시요’라고 답하거나 주소를 선택하면 예산을 유지합니다. 운영 사이트에서는 로그인 전에도 지역과 예산을 입력하고 이미 저장된 매물을 검색할 수 있습니다.

로컬 개발 서버와 Vercel Preview·Development에서 웹 API는 공급자 키가 설정되어 있어도 로컬 파서와 파일 저장 자료를 사용합니다. Vercel Production에서만 실제 연동을 사용합니다. Redis 점검·백업·복원 CLI는 실행자가 지정한 연결을 사용합니다.

운영 홈 검색은 Redis와 기존 Apify Dataset을 먼저 확인합니다. **공개 저장 매물과 실시간 수집이 모두 켜진 환경**에서, 선택한 시·군·구 또는 읍·면·동에 저장 매물이 확실히 0건일 때만 PIN 없이 지역 수집을 한 번 요청합니다. 시·도 전체, 위치를 판정할 수 없는 자료, 불완전한 조회는 자동 수집 대상에서 제외합니다. 지역에 매물이 한 건이라도 있으면 월세·옵션·이동시간을 적용한 결과가 0건이어도 추가 수집하지 않습니다.

원주시 지도에서는 읍·면·동을 선택한 뒤 **이 동네로 검색**을 누릅니다. 검색 조건 칩을 눌러 해당 조건을 해제하고 실행을 취소할 수 있습니다. 결과에서는 추천순, 월 총비용이 낮은 순, 보증금이 낮은 순, 확인된 도보 시간이 짧은 순을 선택하거나 필요한 옵션을 걸러볼 수 있습니다. 지도는 [SGIS 기반 행정구역 경계](https://github.com/vuski/admdongkor/tree/master/ver20260401)를 로컬에 담아 사용합니다.

공개 운영의 홈에서는 로그인 없이 검색·지도·관심 매물·비교·생활비 계산과 통학 경로를 이용할 수 있습니다. 검색용 쿠키(`HttpOnly`, `SameSite=Strict`)는 새로고침 후에도 유지되며, 홈 상단 **로그아웃** 또는 발급 후 최대 1시간에 만료됩니다. 발표 PIN으로 발급된 세션은 해당 PIN의 만료 시각이 더 이르면 그때 종료됩니다.

홈에서 요청한 신규 수집에는 운영 콘솔과 같은 예산 검사와 동시 실행 잠금이 적용됩니다. 외부 서비스 연결 검사와 운영 진단은 운영 콘솔 `/admin`에서 관리합니다. 운영 콘솔은 키를 페이지 메모리에서만 사용하며 별도의 Bearer 인증을 요구합니다. 같은 키로 운영 기능에도 접근할 수 있으므로 운영 권한이 있는 사람만 보관하세요.

`data/listings.json`은 단계동·무실동 스냅샷이며 흥업면/캠퍼스 주변으로 치환하지 않습니다. 기본 지역 검색에서는 필수 지역을 확인할 수 없는 후보로 분리되거나 제외됩니다. `강원 원주시`를 명시하면 원주 스냅샷을 검색할 수 있습니다. 관리비는 만원, Apify 원본 `maintenance_cost`만 원→만원 변환합니다. 옵션 빈 배열·미확인 시간은 충족으로 간주하지 않습니다. 원본 사진을 재게시하지 않습니다.

## 기능과 API

- 전국 지역: 17개 시도, 시군구·읍면동 명칭 검색과 중복 지명 선택. `data/regions.json`은 SGIS / vuski/admdongkor 행정구역 인덱스의 **2026-04-01** 명칭을 추출한 3,830개 항목입니다. 요청 명세의 광주·전남 별도 구성을 지원하기 위해 이 시점을 고정했습니다. 최신 행정개편 및 법정동과 행정동의 차이는 별도 검증 대상입니다. 미등록 명칭을 실존 지역으로 추정하지 않습니다. 출처·라이선스는 `docs/LICENSE-regions.txt` 참조.
- 자연어 검색은 지역 명칭과 이전 조건을 서버에서 확인합니다. 로그인 후 새 검색을 시작하면 설정된 AI가 추가 조건을 해석할 수 있습니다. 비로그인 검색은 기본 파서를 쓰며, Gemini API 프로젝트의 무료 등급을 확인해 `GEMINI_PUBLIC_FREE_TIER_VERIFIED=true`로 승인하면 Gemini 분석을 함께 사용할 수 있습니다. 확정한 지역의 자료를 조회하고, 공개 자동 수집이 허용된 빈 지역만 보충합니다. 무료 모델의 단가 제한과 Redis 일일 예산을 적용합니다.
- Apify: 고정 Dataset 조회·수동 import 유지. 지역별 신규 Actor는 비동기 시작→상태 조회→Dataset 조회. Actor와 빌드 `1.0.12`는 서버 고정이며 임의 Actor/URL/건수/비용을 받지 않습니다. 공개 스키마는 `docs/apify-input-schema.json`에 저장했습니다.
- 추천: 필수 지역·예산·방 유형·필수 옵션·이동시간을 먼저 검증. 정보 부족 후보를 `unverified`로 분리. 비용 50%, 이동시간 35%, 옵션 15% 기본값과 자연어 우선순위 변경(예: ‘비용 우선’)을 지원합니다. 누락된 항목의 점수를 다른 항목으로 재분배하지 않으며 점수 근거 비율과 수집일을 표시합니다.
- 검색 결과의 **지도 보기**는 공개된 좌표와 정적 행정구역 경계를 사용합니다. 등록 위치가 없는 매물도 목록에서 볼 수 있습니다. 개별 카드의 **위치 지도 보기**를 열면 별도의 OpenStreetMap 상세 지도가 로드됩니다.
- **관심 매물**과 **매물 비교**는 선택한 공개 매물의 요약을 현재 브라우저에 보관합니다. 비교는 2~4개까지 가능하며, 생활비 계산 입력을 반영한 매물별 월·연 예상 지출을 표시합니다. 같은 목적지까지 확인된 도보시간으로 두 매물의 편도 및 연간 왕복 통학시간 차이도 비교합니다. 연간 등교일 기본값은 180일입니다. 계산된 경로 시간·거리는 페이지 메모리에서만 쓰입니다.
- **생활비 계산기**는 월세·관리비와 공과금, 개인 지출로 월·연 지출을 합산하고, 보증금과 첫 달 월세를 포함한 입주 현금을 별도로 계산합니다. 모든 금액 입력과 계산은 브라우저에서 이루어집니다.
- 공개 운영에서 이용자는 로그인 없이 원주역·관악산역 등 등록된 역과 인근 캠퍼스 사이의 TMAP 도보 경로를 계산할 수 있습니다. 선택한 지점은 대표 좌표입니다.
- 공개 운영의 매물 카드와 비교 화면에서 목적지를 선택해 도보 시간과 거리를 조회할 수 있습니다. 로그인 없는 검색은 도보 목적지와 시간 상한을 입력했을 때 지역·가격 조건에 맞는 후보 중 최대 5건의 TMAP 경로를 조회합니다. 자가용 예상 시간은 카드에서 조회하며, 버스 경로와 예상 시간은 카드의 대중교통 링크를 열어 카카오맵에서 확인합니다. [TMAP 운영 기준](docs/TMAP.md)

| Endpoint | 동작 |
| --- | --- |
| PUT `/api/session` | 운영자 키로 발표용 임시 비밀번호 한 개를 발급하거나 교체 |
| POST `/api/session` | 운영자 키 또는 임시 비밀번호를 검증하고 해당 권한의 홈 로그인 쿠키 발급 |
| GET / DELETE `/api/session` | 검색 로그인 상태 확인 / 현재 브라우저에서 로그아웃 |
| POST `/api/conditions` | `{query,previous?,pending?}` → 확정 조건 또는 구분이 필요한 지역 질문·선택지 |
| POST `/api/destinations` | `{query}` → 학교·직장 목적지 ID, 주소, 좌표 출처 |
| GET `/api/routes/walking?places=public` | 공개 출발역과 인근 캠퍼스 목록 |
| POST `/api/routes/walking` | `{publicOriginId,destinationId}` → 등록된 공개 장소 간 보행 경로 |
| POST `/api/routes/walking` | `{listingId,destinationId,diagnostic?,confirmFreePlan?}` → 검증된 시간·거리 또는 미확인 사유 |
| POST `/api/search` | `{query,confirmedConditions?,edits?,jobId?,destinationId?}` → 지역·조건·추천·미확인 후보 |
| POST `/api/collect` | `{action:"ensure-region",location}` → 공식 지역에 저장 매물이 없는지 재검사해 조건부 자동 수집. 공개 운영·실시간 수집이 모두 활성일 때 PIN 없이 사용 |
| GET `/api/collect-status?region=...` | 같은 정규 지역 주소로 공개 수집 상태와 건수 조회 |
| POST `/api/collect` | `{query,confirmedConditions?,edits?}` → 운영자 권한의 수동 수집 요청, 202 및 jobId/runId/state |
| GET `/api/collect-status?jobId=...` | READY/RUNNING/SUCCEEDED/FAILED/ABORTED/TIMED-OUT 등 |
| GET `/api/collect-status?active=1` | 로그인한 사용자의 미정산 수집을 찾아 상태 확인. 성공한 수집은 매물을 저장하고 확인된 비용을 정산 |
| GET `/api/listings?jobId=...` | 성공 Dataset 정규화·중복 제거·원래 조건 추천 |
| GET `/api/status?scope=coverage` | 제공 지역·건수·출처·갱신일 집계. 비공개 운영 중 로그인 전에는 공개 상태만 반환 |
| GET `/api/status` | 설정 여부만; 실호출 성공 증명이 아님 |

`edits`는 location, destination, maxDeposit, maxRent, maxMonthlyTotal, maxCommuteMinutes, transportMode, weights를 지원합니다. 금액 단위는 만원입니다. 운영은 `PUBLIC_SAVED_LISTINGS=true`로 기존 저장 매물 열람을 허용합니다. 별도 설치에서는 기본값이 `false`입니다. 저장 매물 공개 스위치는 `DATA_RIGHTS_REVIEWED`의 값을 바꾸지 않습니다. 데이터 재게시 권리 검토와 관리자 진단 권한은 별개입니다.

## 신규 유료 수집 보호

기본 `ENABLE_LIVE_COLLECTION=false`. 공개 지역 자동 수집에는 해당 배포에서 유효한 `PUBLIC_SAVED_LISTINGS=true`와 `ENABLE_LIVE_COLLECTION=true`가 모두 필요합니다. 서버는 클라이언트가 표시한 결과 개수를 신뢰하지 않고 가격·옵션 필터를 적용하기 전의 지역 재고를 다시 확인합니다. 자동 요청이 전달하는 이용자 입력은 확정한 지역명뿐입니다. Actor의 거래 유형·방 유형·실행 한도는 서버 설정으로 고정하며, 검색 원문과 개인 예산을 Apify에 보내지 않습니다. 검색자 로그인과 관계없이 비용은 기존 앱의 월간 예산에서 예약합니다. 수동 수집·기존 Dataset 재반영과 운영 콘솔은 별도 운영자 권한을 검사합니다.

공개 수집 API는 같은 출처의 요청과 공식 행정구역 전체 이름을 검사합니다. 같은 지역의 고정 Actor 입력은 동일한 Redis 작업을 공유합니다. 공개 상태 조회는 진행 여부와 저장 건수만 표시하며, Apify 실행 ID·정산 내역은 운영 권한으로 확인합니다. 검색 도중 다른 지역으로 이동하면 화면의 대기만 끝나며 이미 접수한 수집은 계속될 수 있습니다. 완료된 수집 결과는 매물 ID로 Redis에 반영한 뒤 해당 지역을 다시 검색합니다.

운영에는 아래 서버 설정과 Redis가 필요합니다.

- `ADMIN_API_KEY`: 24자 이상 난수 비밀키. 계정별 인증 대신 단일 관리자 권한을 제공합니다.
- `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`: HTTPS Redis REST. EVAL 가능 권한 필요.
- `APIFY_TOKEN`, `ENABLE_LIVE_COLLECTION=true`.
- `APIFY_MAX_COST_USD=0.51`은 Actor 1회의 기본 예약액이자 설정 가능한 상한입니다. 이 값을 Apify의 `maxTotalChargeUsd`로 전달합니다.
- `CACHE_TTL_SECONDS=3600`: 동일 수집 조건 캐시/잠금. 600~86400초.

Redis Lua 한 번으로 중복 잠금·전역 실행 잠금·월간 예산 예약을 처리합니다. Vercel 여러 인스턴스에서도 같은 저장소를 사용해야 합니다. 실패 또는 비용 미확인 시 예약은 유지하고, 종료 Run의 비용이 확인되면 월간 예약에서 미사용 차액을 해제합니다. timeout으로 Actor 시작 여부가 불명확하면 `START_UNCONFIRMED`로 잠그며 자동 재실행하지 않습니다. Redis 저장 실패나 시작 여부·비용 미확인 상태에서는 Apify Console을 확인해야 합니다. 예약 이후 POST를 재시도하면 이중 과금될 수 있으므로 운영자가 이력을 검토해야 합니다.

신규 수집은 상세 매물 최대 20건, 1페이지, 실행 시간 최대 180초로 제한됩니다. 실제 건수는 해당 지역·조건과 비용 상한에 따라 달라집니다. 브라우저 취소는 조회만 중단하며 Actor는 계속 실행될 수 있습니다. Apify Console에서 중단하세요. 캐시를 무시하는 요청 옵션은 없습니다. 런타임 메모리 캐시는 기존 Dataset 읽기 최적화에만 사용합니다. 신규 수집 상태·예산·중복 잠금은 Redis와 Apify에 저장합니다. Redis 장애 시 수집을 거부합니다.

## GitHub main → Vercel

배포 대상은 https://github.com/wsbang0002/KR-Room-AI 입니다. **이 폴더 안의 내용**이 저장소 루트가 됩니다. Vercel에서 이 저장소를 Import하면 이후 main push를 자동 배포할 수 있습니다.

```powershell
# 기존 저장소에서 변경 파일을 검토한 뒤
npm.cmd test
git add .
git commit -m "Implement KNU Room AI v0.5 nationwide search"
git push origin main
```

Vercel에서 기존 GitHub 저장소 연결을 유지하고 Framework `Other`, Root Directory `package.json` 위치, Output Directory `public`, 별도 Build Command 없음, Node.js 22.x 또는 지원되는 20.19+를 사용하세요. `api/*.js`는 Node Functions이며 `vercel.json`은 각 함수 최대 60초와 데이터 파일 포함을 선언합니다. Actor 완료까지 기다리지 않습니다. 플랜별 함수 제한과 실제 빌드 동작은 Vercel 배포 후 확인해야 합니다.

`.env.example`의 서버 환경변수를 Vercel 프로젝트 Settings에 입력하고 다시 배포하세요. **실제 키를 Git에 넣지 마세요.** `.github/workflows/test.yml`에 Linux/Windows × Node 20/22 CI를 추가했습니다. GitHub branch protection 및 Vercel의 검사 결과 대기 설정을 적용해야 실패한 CI가 자동 배포를 막습니다. 워크플로가 추가된 것만으로 배포 차단을 보장하지 않습니다.

배포 후 `/`에서 지역 확인과 조건 유지, `/admin`의 인증, `/api/status`의 공개 여부와 비용 잠금 상태를 확인하세요.

## 수동 자료 갱신

```powershell
npm.cmd run import -- "C:\경로\dataset.json"
```

원본 ID로 중복 제거하고 기존 데이터 파일을 갱신합니다. 원본을 별도 보관한 뒤 실행하세요. Vercel 함수는 로컬 JSON을 영속 DB로 수정하지 않습니다. 원본 제공 자료 10건은 이번 개발에서 변경하지 않았습니다. 공개 GitHub에는 재게시 권리가 검증되지 않은 `data/listings.json`을 올리지 않습니다(`.gitignore`). 원본 10건은 사용자 첨부 ZIP과 개발 작업본에 그대로 보존합니다. GitHub 기반 배포에서는 서버의 `APIFY_DATASET_ID`로 원본 Dataset을 조회하세요. 로컬 import 결과도 기본적으로 Git에서 제외되므로 재게시 권리 검토 없이 강제 추가하지 마세요.

## 검증과 남은 과제

`npm test`는 외부 서비스를 호출하지 않는 자동 테스트입니다. 테스트 통과는 Gemini/Apify/Redis/TMAP 실계정 검증과 구분합니다. 상세 결과와 변경 파일은 `docs/IMPLEMENTATION_REPORT.md`를 확인하세요.

실제 Gemini+Apify 성공 응답, 공개 API 과제 인정 여부, 경로 공급사 요금/권한, 스크래핑·재게시 권리, GitHub/Vercel 연동 및 외부 사용자 시험이 남아 있습니다. Apify가 과제의 공개 API로 인정되지 않으면 공공데이터포털 주택 관련 API 또는 GAS를 별도 키·쿼터와 함께 추가하는 것이 다음 대안이며 아직 구현하지 않았습니다.

## Upstash Redis 운영 정책 (사용자 변경 요청 반영)

기존 **KNU_Room_AI / Upstash / GCP ASIA-NORTHEAST1 / Free Tier** 데이터베이스만 사용합니다. 새 DB 생성·LabFix 분석·이전·삭제는 구현하지 않습니다. 대시보드의 0 commands / 0 B 표시는 사용자가 제공한 정보이며 연결 검증 결과로 간주하지 않습니다.

Vercel Settings → Environment Variables에 기존 DB의 `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`을 등록하세요. 채팅이나 GitHub에 토큰을 붙여 넣지 마세요. 로컬은 `.env`에서 같은 이름을 사용합니다.

```powershell
npm.cmd run redis:inspect
# PING + 페이지 SCAN만 실행. 기존 키는 보고하며 값 읽기/삭제 안 함.
# 서버에서는 관리자 Bearer 인증으로 GET /api/redis-inspect 사용 가능.

New-Item -ItemType Directory -Force backups
npm.cmd run redis:backup -- backups/knuroom-backup.json
npm.cmd run redis:restore -- backups/knuroom-backup.json
```

백업은 KNU Room AI **매물만** JSON으로 저장합니다. 임의 Redis 키를 복원하지 않으며 TTL 없는 매물·지역 인덱스를 재구성합니다. 기존 매물 ID는 갱신하고 기존 최초 수집일은 유지합니다. 전체 삭제 명령이나 정리 스크립트는 없습니다. 백업 파일은 `.gitignore`로 제외합니다.

| 키 | 보관 정책 |
| --- | --- |
| `knuroom:listing:{encodedId}` | JSON 매물. TTL 없음, ID별 upsert, firstCollectedAt/lastSeenAt/monthlyTotal/availability |
| `knuroom:region:{encodedName}:listings` | 매물 키 Set. TTL 없음, 미발견 매물도 유지 |
| `knuroom:cache:region:{encodedName}` | 최신 수집 ID·갱신일. 기본 24시간, SEARCH_CACHE_TTL_SECONDS로 설정 |
| `knuroom:metadata:last-sync` | 최근 저장 시각. TTL 없음 |
| `knuroom:collect:{queryHash}` | 작업 상태. 진행·시작 미확인은 과금 주기 종료+7일까지; 정산 후 1시간 캐시 |
| `knuroom:apify:run:{runId}` | Run 상태·requestId·jobId, 24시간 |
| `knuroom:apify:active` | 전체 수집 단일 실행 잠금. 확인된 종료·정산 시 본인 잠금만 해제 |
| `knuroom:budget:{billingCycle}:reserved/observed` | 월간 예약·관측 상한, 과금 주기 종료+7일까지 |
| `knuroom:budget:reservation:{requestId}` | 실행별 예약/정산. Run ID는 작업·실행 인덱스에서 연결 |
| `knuroom:gemini:*` | 검증된 분석 캐시, 10분. Gemini 카운터도 모두 knuroom 접두사 |

저장 데이터는 7일 초과 시 조회 응답에서 `stale`로 표시하고 자동 삭제하지 않습니다. 저장 매물 검색은 수집 비용 한도 도달·신규 수집 비활성 상태에서도 유지합니다. Redis 장애 시 신규 유료 Actor는 거절하고 검색은 기존 Dataset/스냅샷 경로로 대체합니다.

### Apify 월간 예산과 신규 수집 중단 기준

운영 콘솔의 **매물 수집 → 수집 한도 확인**에서 다음 1회 예약이 가능한지 조회할 수 있습니다. 이 조회는 Actor를 시작하거나 비용을 예약하지 않습니다.

다른 수집이 진행 중이라는 안내가 보이면 **매물 수집 → 이전 수집 확인**을 누르세요. 새로고침 후에도 같은 키로 로그인하면 이전 지역이나 접수번호를 입력할 필요 없이 이어서 확인할 수 있습니다. 조회할 때는 새 Actor를 시작하지 않습니다. 성공하면 저장한 건수가 표시되고, 종료된 실행의 비용이 확인되면 다음 지역 수집이 가능합니다. 시작 결과나 실행 기록을 식별할 수 없는 경우 화면의 안내에 따라 Apify 실행 이력을 확인하세요.

운영 콘솔의 **기존 API 매물 DB 반영**은 이전 수집 상태를 확인하고, 설정된 Apify Dataset의 월세 매물을 Redis에 반영합니다. 더 최근에 확인한 매물 정보는 보존합니다. 결과에는 원본에서 읽은 건수, DB에서 매물 ID로 재확인한 건수, 선택 지역의 저장 건수가 각각 표시됩니다. 이 작업은 새 Actor를 실행하지 않습니다.

운영 배포는 월 예산 `APIFY_MONTHLY_BUDGET_USD=10.00`과 신규 수집 중단 기준 `APIFY_SOFT_STOP_USD=9.00`을 사용합니다. 신규 수집은 기본적으로 꺼져 있습니다. Apify 신규 수집의 일일 비용·횟수 제한은 폐지했습니다. 기존 `APIFY_DAILY_BUDGET_USD`와 `COLLECTION_DAILY_LIMIT` 값은 무시합니다. AI 및 경로 제공자의 호출 제한은 기능별 정책에 따릅니다.

실제 중단 기준은 **앱의 월 예산, 앱의 수집 중단 설정값, Apify 계정 월 한도의 90% 중 가장 작은 값**입니다. 계정 한도가 $10이면 최대 $9.00, $5이면 최대 $4.50입니다. 계정 사용량이 이 기준에 도달하거나, Redis에 기록한 과금 주기의 최대 관측 사용량에 기존 예약과 이번 실행 예약액을 더해 기준을 넘으면 신규 수집을 거절합니다. 저장된 매물 검색은 계속할 수 있습니다.

서버는 매 신규 수집 직전 `GET /v2/users/me/limits`로 실제 계정 한도와 사용량·과금 주기를 확인합니다. 계정 한도가 0 이하이거나 $10을 초과하는 경우, 값을 확인할 수 없는 경우에는 실행을 차단합니다. 계정의 프로모션 크레딧 잔액과 만료일은 Apify Console에서 별도로 확인하세요. 배포 설정으로 Apify 계정 한도나 크레딧을 변경하지 않습니다. [Apify 계정 한도 API](https://docs.apify.com/api/v2/users-me-limits-get)

종료 Run의 공식 `usageTotalUsd`가 유효하면 월간 예약에서 미사용 차액을 해제합니다. 실제 비용 부분은 이번 과금 주기에 보수적으로 계속 적립하므로 Apify 사용량에도 반영되면 이중 계산되어 **더 일찍 차단될 수 있습니다**. 집계 지연으로 예산을 낮게 계산하는 것을 피하기 위한 선택입니다. 확인되지 않은 최종 비용·응답 유실·실제 비용의 예약액 초과는 잠금을 유지합니다. 운영자가 Run/계정 이력을 확인한 뒤 조치해야 합니다. 앱 검사만으로 외부 프로젝트의 사용이나 실제 청구액을 보장하지 않습니다.

상태 조회와 완료 결과 조회 시 Dataset을 저장합니다. 사용자가 모든 조회를 중단한 실행은 다음 상태 조회 전까지 영속 매물 반영이 지연될 수 있습니다. 무인 동기화용 webhook/스케줄러는 추후 운영 기능입니다.

## API 일괄 연결

키를 확인하는 공식 링크, Vercel 일괄 등록 변수와 운영 콘솔의 **연결 검사** 사용법은 [docs/API_SETUP.md](docs/API_SETUP.md)를 확인하세요. 통합 검사는 신규 유료 Actor를 실행하지 않으며 Redis·Apify 읽기와 명시적인 AI 테스트를 수행합니다.
