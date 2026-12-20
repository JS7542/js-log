---
title: "분산 추적과 X-Ray: 요청이 어디서 느려지는지 보기"
description: 트레이스·세그먼트·서브세그먼트 개념, Dapper 논문, 샘플링, Lambda와 앱 계측 예시, X-Ray SDK 유지보수 전환과 OpenTelemetry
series: centum-edu
part: 9
order: 33
date: 2026-12-20 12:33:00 +0900
tags: [XRay, 분산추적, OpenTelemetry, 관측성, 모니터링]
---

10월 15일 수업 자료가 `모니터링_X-Ray_실습_가이드.pdf`였다. 지표와 로그만으로는 풀기 어려운 문제가 있다. "API 응답이 느리다"는 알림이 왔을 때 ALB, 앱, DB, 외부 API 중 어디가 느린지 알려면 요청 하나가 거친 경로를 따라가야 한다. 이게 **분산 추적(distributed tracing)**이다. 이 글은 개념과 AWS X-Ray의 구성, 그리고 지금 시점에서 알아야 할 변화를 정리한다.

## 배경: Dapper

분산 추적의 출발은 구글의 Dapper 논문(Sigelman 외, 2010)이다. 논문은 수천 대로 이루어진 서비스에서 요청 하나가 여러 서비스를 거칠 때 이를 추적하는 시스템을 설명한다. 설계 목표 세 가지가 지금도 추적 도구의 기준이다.

- **낮은 오버헤드**: 추적 때문에 서비스가 느려지면 안 된다. 그래서 **샘플링**(전체가 아닌 일부 요청만 기록)을 쓴다.
- **애플리케이션 투명성**: 앱 개발자가 추적 코드를 많이 쓰지 않아도 되게, 공통 라이브러리(RPC, HTTP 클라이언트)에 계측을 넣는다.
- **어디에나 배포**: 일부 서비스만 켜서는 경로가 끊기므로, 가능하면 모든 서비스에 적용한다.

## 핵심 개념

```mermaid
flowchart LR
  C[클라이언트] --> A[API Gateway/ALB]
  A --> B[앱 서비스]
  B --> D[(DB)]
  B --> E[외부 API]
  B --> F[다른 서비스]
```

요청 하나가 위 경로를 지나면, 각 구간이 기록되어 하나의 트레이스로 묶인다.

| 용어 | 설명 |
|---|---|
| 트레이스(trace) | 요청 하나의 전체 경로. **트레이스 ID**로 묶인다 |
| 세그먼트(segment) | 한 서비스(컴퓨팅 리소스)가 자기 처리를 기록한 단위 |
| 서브세그먼트(subsegment) | 세그먼트 안의 세부 구간 (DB 쿼리, 외부 호출, 특정 함수) |
| 주석(annotation) | 검색·필터용 키-값 (인덱싱됨). 예: `user_tier=vip` |
| 메타데이터(metadata) | 인덱싱되지 않는 추가 정보. 디버깅용 |
| 서비스 맵 | 트레이스를 모아 서비스 간 호출 관계와 지연·오류율을 그린 그림 |

서비스 사이에서 트레이스 ID를 이어 주려면 요청 헤더로 전달한다. X-Ray는 `X-Amzn-Trace-Id` 헤더를 쓴다. 이 헤더를 받은 서비스가 같은 트레이스 ID로 자기 세그먼트를 기록한다. 다른 시스템과 연동할 때는 W3C Trace Context 표준(`traceparent`)을 쓰는 방향으로 가고 있다.

## 샘플링

모든 요청을 기록하면 비용도 늘고 서비스 부담도 생긴다. X-Ray SDK의 기본 동작은 공식 문서 기준으로 **매초 첫 요청과 그 이후 요청의 5%**를 기록하는 것이다. 장애 분석에 꼭 필요한 요청(오류, 특정 경로)이 빠지지 않도록, 샘플링 규칙을 경로·메서드·서비스별로 따로 정할 수 있다. 예를 들어 결제 API는 비율을 높이고 헬스 체크는 제외한다.

샘플링은 "느린 요청을 하나도 못 잡을 수 있다"는 한계도 있다. 지표(p99 지연)로 감지하고, 추적으로 원인을 보는 식으로 역할을 나눈다.

## 구성 요소

```mermaid
flowchart LR
  APP[앱 + X-Ray SDK] -- UDP 2000 --> D[X-Ray 데몬]
  D -- 배치 전송 --> X[(AWS X-Ray 서비스)]
  X --> CON[콘솔: 서비스 맵 · 트레이스]
```

- **SDK**: 앱 코드에 계측을 넣는다. HTTP 서버 요청, AWS SDK 호출, DB 클라이언트를 자동으로 감싼다.
- **데몬**: SDK가 보낸 세그먼트를 모아서 X-Ray로 보내는 프로세스. EC2나 컨테이너 옆에서 실행한다. Lambda는 데몬이 환경에 내장돼 있다.
- **IAM 권한**: 데이터를 보내려면 `xray:PutTraceSegments`, `xray:PutTelemetryRecords` 권한이 필요하다(관리형 정책 `AWSXRayDaemonWriteAccess`).

## Lambda에서 켜기

Lambda는 설정 한 줄로 켠다. 함수의 **액티브 트레이싱(Active tracing)**을 활성화하면 실행 역할에 필요한 권한이 추가되고, Lambda가 호출 단위 세그먼트를 기록한다.

```bash
aws lambda update-function-configuration \
  --function-name my-func \
  --tracing-config Mode=Active
```

함수 안의 AWS SDK 호출(S3, DynamoDB 등)과 외부 HTTP 호출까지 서브세그먼트로 보고 싶으면 SDK로 계측한다.

```python
# requirements: aws-xray-sdk
from aws_xray_sdk.core import xray_recorder, patch_all

patch_all()        # boto3, requests, pymysql 등 지원 라이브러리를 자동 계측

def lambda_handler(event, context):
    with xray_recorder.in_subsegment("load-user") as sub:
        sub.put_annotation("user_tier", event.get("tier", "basic"))   # 검색용
        sub.put_metadata("raw_event_size", len(str(event)))            # 디버그용
        user = load_user(event["user_id"])
    return {"statusCode": 200}
```

Lambda에서는 세그먼트를 Lambda가 만들어 주므로 코드에서는 **서브세그먼트**만 만든다.

## 서버·컨테이너 앱에서

FastAPI 같은 서버 앱은 미들웨어로 요청마다 세그먼트를 열고, 데몬 주소를 지정한다.

```python
from aws_xray_sdk.core import xray_recorder, patch_all
from aws_xray_sdk.ext.fastapi.middleware import XRayMiddleware   # 버전에 따라 제공 여부 확인

xray_recorder.configure(service="board-api", daemon_address="xray-daemon:2000")
patch_all()
app.add_middleware(XRayMiddleware, recorder=xray_recorder)
```

위 코드는 개념 확인용이다. 사용하는 SDK 버전에서 제공하는 미들웨어와 설정 방법은 공식 문서를 확인한다. 쿠버네티스에서는 데몬을 DaemonSet이나 사이드카로 띄우거나 CloudWatch Agent 및 OpenTelemetry 수집기를 쓴다.

## 트레이스 읽기

콘솔에서 보는 순서는 이렇다.

1. **서비스 맵**에서 빨간색(오류)·노란색(지연) 노드를 찾는다.
2. 해당 노드의 트레이스 목록을 **응답 시간 순**이나 **오류만**으로 필터링한다. 주석(`user_tier = "vip"`)으로 조건을 줄 수 있다.
3. 트레이스 하나를 열어 타임라인에서 **가장 긴 막대**를 찾는다. DB 쿼리가 길면 인덱스, 외부 호출이 길면 타임아웃과 재시도, Lambda의 첫 구간이 길면 콜드 스타트(Init)를 의심한다.
4. 트레이스 ID로 CloudWatch Logs에서 같은 요청의 로그를 이어 본다. 앱이 로그에 트레이스 ID를 같이 남겨 두면 가능하다.

## 변화: X-Ray SDK·데몬은 유지보수 모드, OpenTelemetry로

수업 때는 X-Ray SDK와 데몬이 표준이었는데, AWS 공식 문서는 **2026년 2월 25일부터 X-Ray SDK와 데몬이 유지보수 모드**에 들어가 보안 문제 수정 외의 릴리스를 제한한다고 안내한다. 대신 관측성 계측에는 **OpenTelemetry**를 쓰도록 권장한다.

| 구분 | 이전 방식 | 권장 방향 |
|---|---|---|
| 계측 | X-Ray SDK | OpenTelemetry SDK 또는 AWS Distro for OpenTelemetry |
| 수집 | X-Ray 데몬 | OpenTelemetry Collector 또는 CloudWatch Agent |
| 저장·시각화 | X-Ray / CloudWatch | 그대로 (CloudWatch의 Traces, Trace Map에서 확인) |

문서에 따르면 전환 후에도 CloudWatch 콘솔의 트레이스 화면이나 X-Ray API로 트레이스를 보는 경험은 그대로다. 즉 **개념(트레이스, 스팬, 샘플링, 서비스 맵)은 그대로 쓰고 계측 라이브러리와 수집기만 바뀌는** 변화다. OpenTelemetry에서는 세그먼트·서브세그먼트 대신 스팬(span)이라는 용어를 쓴다. 새로 구성한다면 OpenTelemetry를 우선 검토한다.

## 자주 하는 실수

- 샘플링 때문에 문제 요청이 기록되지 않았는데 "추적이 안 된다"고 판단.
- 서비스 중 일부만 계측해 트레이스가 중간에서 끊김.
- 프록시(Nginx, ALB)가 트레이스 헤더를 전달하지 않아 경로가 끊김.
- 데몬 포트(UDP 2000)나 IAM 권한이 막혀 데이터가 안 올라옴.
- 주석에 개인정보나 비밀 값을 넣음. 주석과 메타데이터는 여러 사람이 본다.
- 오래된 블로그 예제를 따라 X-Ray SDK만 새로 도입하고 유지보수 전환을 몰랐음.

## 정리

- 지표는 감지, 로그는 원인, 추적은 **어느 구간이 느린지**를 알려 준다.
- 트레이스 ID로 이어진 세그먼트(서브세그먼트)를 서비스 맵과 타임라인으로 본다.
- 샘플링으로 비용을 제어하고, Lambda는 액티브 트레이싱으로 쉽게 시작한다.
- X-Ray SDK와 데몬은 유지보수 모드이므로 새 계측은 OpenTelemetry를 권장한다.
- 다음 글은 "누가 AWS에서 무엇을 했는가"를 남기는 CloudTrail과 Athena다.

## 참고 자료

- Sigelman et al., "Dapper, a Large-Scale Distributed Systems Tracing Infrastructure", Google Technical Report, 2010. [Google Research](https://research.google/pubs/dapper-a-large-scale-distributed-systems-tracing-infrastructure/)
- [AWS X-Ray concepts](https://docs.aws.amazon.com/xray/latest/devguide/xray-concepts.html)
- [Configuring sampling rules - AWS X-Ray](https://docs.aws.amazon.com/xray/latest/devguide/xray-console-sampling.html)
- [X-Ray SDK and Daemon support timeline](https://docs.aws.amazon.com/xray/latest/devguide/xray-sdk-daemon-timeline.html)
- [Migrating from X-Ray SDKs to OpenTelemetry](https://docs.aws.amazon.com/xray/latest/devguide/xray-sdk-migration.html)
- 수업 자료: `모니터링_X-Ray_실습_가이드.pdf`
