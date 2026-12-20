---
title: "Loki로 로그 모으고 Grafana 대시보드 만들기"
description: Loki가 로그를 저장하는 방식과 라벨 설계, 수집기(Promtail에서 Alloy로), LogQL 기본, 지표와 로그를 함께 보는 Grafana 대시보드 구성
series: centum-edu
part: 9
order: 36
date: 2026-12-20 12:36:00 +0900
tags: [Loki, LogQL, Grafana, Alloy, 대시보드, 로그]
---

지표(Prometheus)는 "무엇이 이상한지"를 알려 주고, 로그는 "왜 그런지"를 알려 준다. 10월 28일에 `로깅 설정 Loki 설정.txt`와 `value.json`(Loki Helm values로 보이는 파일)을 받았고, 10월 30일에는 `Edu07-EKS-Integrated-Logs.json`(Grafana 대시보드 JSON), `그라파나_모니터링_자동_생성하기.pdf`, `모니터링_데쉬보드_구축.pdf`를 다뤘다. 11월 20일 `모니터링_-_지표_및_로그_기록.pdf`는 지표와 로그를 어떻게 남길지 정리한 자료다. 이 글은 그 흐름을 개념 중심으로 정리한다.

## Loki의 설계: 라벨만 인덱싱한다

Loki는 Grafana Labs의 로그 저장소다. 공식 문서 기준으로 핵심 설계는 다음과 같다.

- **로그 본문은 인덱싱하지 않는다.** 인덱스에 들어가는 것은 **라벨**뿐이다.
- 같은 라벨 조합을 가진 로그 엔트리의 묶음을 **스트림(stream)**이라고 한다.
- 라벨은 **값의 종류가 적어야** 한다(낮은 카디널리티). 값 종류가 많은 라벨을 쓰면 인덱스가 커지고 성능이 나빠진다고 문서에 명시되어 있다.

그래서 Elasticsearch 같은 전문 검색 엔진보다 저장 비용이 낮고 운영이 단순하다. 대신 본문 검색은 라벨로 대상을 좁힌 뒤 해당 구간을 훑는 방식이다.

```mermaid
flowchart LR
  P1[파드 stdout/stderr<br/>노드의 컨테이너 로그 파일] --> C[수집기<br/>Alloy / Promtail]
  C -- "라벨 부착 후 push" --> L[Loki]
  L --> S[(오브젝트 스토리지 S3)]
  G[Grafana] -- LogQL --> L
```

### 라벨 설계

| 좋은 라벨 | 나쁜 라벨 |
|---|---|
| `namespace`, `app`, `container`, `cluster`, `env`, `level` | 사용자 ID, 요청 ID, IP, 세션 ID, 타임스탬프 |

- 쿠버네티스에서는 `namespace`, `pod`, `container`, `app` 정도가 기본이다. `pod`는 이름이 배포마다 바뀌어 스트림이 늘어나므로, 쓸 때는 개수를 의식한다.
- 요청 ID나 사용자 ID로 찾고 싶으면 라벨이 아니라 **쿼리 시점의 필터**(`|= "req-123"`)로 찾는다.
- 로그를 JSON으로 남기면 쿼리에서 `| json`으로 필드를 꺼낼 수 있어 라벨을 늘리지 않고도 구조적으로 검색할 수 있다.

## 수집기: Promtail은 끝났고 Alloy로 간다

쿠버네티스 노드의 컨테이너 로그를 읽어 Loki로 보내는 에이전트가 필요하다.

- **Promtail**: 오랫동안 Loki의 기본 에이전트였다. Grafana 공식 문서에 따르면 **2026년 3월 2일자로 EOL**이고, 이후 개발은 **Grafana Alloy**에서 이뤄진다. 마이그레이션 도구와 가이드가 Alloy 문서에 있다.
- **Grafana Alloy**: 로그, 지표, 트레이스를 모두 다루는 OpenTelemetry Collector 배포판이다. 수업 시점의 자료가 Promtail 기준이었다면, 새로 구성할 때는 Alloy를 기준으로 시작하는 것이 맞다.

수집기가 하는 일은 같다.

1. 노드의 컨테이너 로그 파일(`/var/log/pods/...`)을 읽는다(DaemonSet으로 노드마다 하나).
2. 쿠버네티스 메타데이터(namespace, pod, container)를 라벨로 붙인다.
3. 불필요한 로그를 거르거나 형식을 파싱한다.
4. Loki로 보낸다.

## Loki 설치와 저장소

Helm 차트로 설치한다. 운영에서 중요한 선택은 **저장소 백엔드**다. 로컬 디스크는 파드가 사라지면 날아가므로, AWS에서는 **S3**에 청크와 인덱스를 두는 구성이 일반적이다. 이때 Loki 파드가 S3에 접근하는 권한은 Pod Identity나 IRSA로 준다(Part 5). 키를 values에 넣지 않는다.

```yaml
# values 구조 예시 (항목 이름은 차트 버전의 문서를 확인할 것)
loki:
  storage:
    type: s3
    bucketNames:
      chunks: <로그 버킷 이름>
    s3:
      region: ap-northeast-2
  limits_config:
    retention_period: 744h        # 보관 기간 예: 31일
serviceAccount:
  name: loki                      # Pod Identity / IRSA가 연결되는 계정
```

차트 구조는 버전마다 크게 바뀌므로 위 예시는 개념 설명용이다. 설치 전에 사용하는 차트 버전의 values 문서를 확인한다.

보관 기간은 비용과 직결된다. 로그는 많을수록 좋은 것이 아니라 **필요한 기간만** 둔다. S3에 쓰는 경우 수명 주기 규칙으로 오래된 객체를 옮기거나 지우는 방법도 있다(다음 글, FinOps).

## LogQL 기본

쿼리 형식은 `{스트림 선택자} | 파이프라인`이다. 선택자는 필수이고 파이프라인은 선택이다.

```text
# 1) 스트림 선택: 라벨로 대상 좁히기
{namespace="board", app="board-api"}

# 2) 라인 필터: |= 포함, != 미포함, |~ 정규식, !~ 정규식 제외
{namespace="board", app="board-api"} |= "ERROR"
{namespace="board"} |~ "timeout|refused" != "healthz"

# 3) 파서: JSON 로그에서 필드 꺼내기
{app="board-api"} | json | status >= 500

# 4) 라벨 필터: 파싱된 필드로 조건 걸기 (and/or 조합 가능)
{app="board-api"} | json | status >= 500 and path="/posts"

# 5) 지표 쿼리: 로그에서 수치 만들기
sum by (app) (count_over_time({namespace="board"} |= "ERROR" [5m]))
sum(rate({namespace="board"} |= "ERROR" [1m]))
```

- 선택자 연산자는 `=`, `!=`, `=~`, `!~`다.
- 라벨 필터에는 `==`, `!=`, `>`, `>=`, `<`, `<=`를 쓴다.
- 파서는 `json`, `logfmt`, `pattern`, `regexp`, `unpack`이 있다.
- **지표 쿼리**는 로그에서 값을 계산한다(`count_over_time`, `rate` 등). Prometheus 지표가 없는 오류 수를 로그로 세어 그래프로 그리거나 알림 조건으로 쓸 수 있다.
- **선택자를 먼저 좁히는 것이 성능의 핵심**이다. `{namespace="board", app="board-api"}`처럼 스트림을 줄이고 시간 범위를 짧게 잡는다.

## Grafana: 지표와 로그를 한 화면에

Grafana는 **데이터 소스**를 여러 개 붙여 한 대시보드에서 보여 준다.

| 데이터 소스 | 보여 주는 것 |
|---|---|
| Prometheus | 파드 CPU/메모리, 요청률, 지연 시간, 노드 상태 |
| Loki | 로그 검색, 오류 로그 스트림, 로그 기반 지표 |
| CloudWatch | AWS 관리형 서비스(ALB, RDS 등) 지표 |

kube-prometheus-stack에는 Grafana가 포함되어 있고 Prometheus 데이터 소스가 미리 등록되어 있다. Loki는 데이터 소스를 추가하거나, 차트의 `additionalDataSources`처럼 values로 선언해 설치와 함께 등록한다. 설정을 코드로 남기면 환경을 다시 만들 때 수작업이 줄어든다.

### 대시보드를 만드는 세 가지 방법

1. **UI에서 직접 만든다.** 빠르지만 재현이 어렵다.
2. **JSON으로 가져온다.** 수업에서 받은 `Edu07-EKS-Integrated-Logs.json`처럼 대시보드 전체가 JSON이므로 Import로 불러오거나 파일로 관리한다. grafana.com에 공개 대시보드도 많다.
3. **코드로 자동 생성한다.** 수업의 `그라파나_모니터링_자동_생성하기.pdf` 주제다. 대시보드 JSON을 ConfigMap에 넣고 Grafana의 사이드카가 라벨(예: `grafana_dashboard: "1"`)로 찾아 자동 로드하게 하거나, Terraform의 Grafana provider로 만든다. 코드로 관리하면 Git에서 리뷰하고 환경마다 같은 대시보드를 올릴 수 있다.

### 좋은 대시보드의 구성

- 맨 위에 **서비스 수준 지표**(요청률, 오류율, 지연 시간)를 둔다. 이상 징후는 여기서 먼저 보인다.
- 그 아래에 **리소스 지표**(CPU, 메모리, 재시작 횟수, 노드 상태)를 둔다.
- 마지막에 **로그 패널**(오류 로그만 필터)을 둔다. 지표 그래프에서 이상한 시간대를 드래그하면 같은 시간대의 로그가 바로 보이게 한다.
- 변수(`namespace`, `app`)를 만들어 하나의 대시보드로 여러 서비스를 본다.
- 패널이 많다고 좋은 것이 아니다. 장애 때 **무엇을 먼저 볼지**가 보이게 구성한다.

### 지표와 로그를 연결하는 장치

- Grafana **Explore**에서 지표 쿼리와 로그 쿼리를 나란히 두고 같은 시간 범위로 비교한다.
- 로그에 요청 ID(trace ID)를 남기면 Loki에서 그 ID로 필터해 한 요청의 흐름을 따라갈 수 있다. 이 방식은 프로젝트의 로그 추적 설계와 같은 발상이다(Series 2에서 다룬다).
- 알림은 Prometheus 규칙이나 Grafana 알림으로 만들고 Slack으로 보낸다.

## 프로젝트에서는 무엇을 골랐나

수업에서 다룬 Loki가 프로젝트에 그대로 들어간 것은 아니다. 최종 발표 자료의 관측 기술 선정 표를 보면 역할을 이렇게 나눴다.

| 목적 | 선택 | 비교한 대안 |
|---|---|---|
| 서버·서비스·시청 품질 수치 | Prometheus + Grafana | CloudWatch 단독, Datadog |
| 로그 | **Fluent Bit → CloudWatch Logs** | Fluentd, Logstash |
| 요청 추적 | OpenTelemetry → X-Ray | X-Ray SDK 직접 계측 |

로그는 Fluent Bit가 쿠버네티스 정보를 자동으로 붙이고 필터로 선별해, AWS 안에서 보존되는 CloudWatch Logs에 저장하는 방식이었다. Loki와 같은 역할을 다른 도구로 채운 것이다. 도구가 달라도 **라벨(메타데이터)을 붙여 어느 서비스의 로그인지 구분하고, 보관 기간을 정한다**는 원칙은 같다. 어떤 기준으로 골랐는지는 Series 2에서 이어서 쓴다.

## 자주 하는 실수

- 요청 ID, IP 같은 값을 **라벨**로 붙여 스트림이 폭증한다. 필터로 처리한다.
- 선택자 없이 `{}`에 가까운 넓은 쿼리를 오래 돌려 느려진다.
- 로그를 로컬 디스크에만 저장해 파드 재시작 때 유실된다.
- 로그에 비밀번호, 토큰, 개인정보가 그대로 남는다. 앱에서 마스킹하고 수집기에서도 거른다.
- 수집기를 Promtail로 새로 구성한다. 지금은 Alloy가 기준이다.
- 보관 기간을 정하지 않아 저장 비용이 계속 늘어난다.

## 정리

- Loki는 로그 본문이 아니라 **라벨만** 인덱싱한다. 라벨은 값 종류가 적게 설계한다.
- 수집은 Alloy(Promtail은 2026-03-02 EOL)가 맡고, 저장은 S3, 권한은 Pod Identity 계열로 준다.
- LogQL은 `선택자 + 필터 + 파서`로 로그를 찾고, 지표 쿼리로 수치를 만든다.
- Grafana에서 Prometheus, Loki, CloudWatch를 한 대시보드에 묶고, 대시보드는 JSON과 코드로 관리한다.
- Part 9의 흐름은 CloudWatch(기본 지표), X-Ray(요청 추적), CloudTrail/Athena(감사), Prometheus와 Loki(쿠버네티스 지표와 로그)로 정리된다.

## 참고 자료

- [Grafana Loki - Labels](https://grafana.com/docs/loki/latest/get-started/labels/)
- [Grafana Loki - LogQL (Query)](https://grafana.com/docs/loki/latest/query/)
- [Promtail (EOL 안내)](https://grafana.com/docs/loki/latest/send-data/promtail/) / [Promtail에서 Alloy로 마이그레이션](https://grafana.com/docs/alloy/latest/set-up/migrate/from-promtail/)
- 수업 자료: `로깅 설정 Loki 설정.txt`, `value.json`, `Edu07-EKS-Integrated-Logs.json`, `그라파나_모니터링_자동_생성하기.pdf`, `모니터링_데쉬보드_구축.pdf`, `모니터링_-_지표_및_로그_기록.pdf`, `통합_메트릭_대시보드_구축_실습.pdf`
