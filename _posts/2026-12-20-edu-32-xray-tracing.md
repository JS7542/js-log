---
title: "분산 추적과 X-Ray: 요청이 어디서 느려지는지 보기"
description: 트레이스·세그먼트·서브세그먼트 개념, Dapper 논문, 샘플링, Lambda와 앱 계측 예시, X-Ray SDK 유지보수 전환과 OpenTelemetry
series: centum-edu
part: 9
order: 33
date: 2026-12-20 12:33:00 +0900
tags: [XRay, 분산추적, OpenTelemetry, 관측성, 모니터링]
---

10월 15일 수업 자료가 `모니터링_X-Ray_실습_가이드.pdf`였다. 지표와 로그만으로는 풀기 어려운 문제가 있다. "API 응답이 느리다"는 알림이 왔을 때 ALB, 앱, DB, 외부 API 중 어디가 느린지 알려면 요청 하나가 거친 경로를 따라가 봐야 하고, 이게 분산 추적(distributed tracing)이다. 개념과 AWS X-Ray의 구성, 그리고 지금 시점에 알아 둘 변화를 같이 정리한다.

## 배경: Dapper

분산 추적의 출발은 구글의 Dapper 논문(Sigelman 외, 2010)이다. 수천 대로 이루어진 서비스에서 요청 하나가 여러 서비스를 거칠 때 이를 추적하는 시스템을 설명한 논문이고, 설계 목표 세 가지가 지금도 추적 도구의 기준이다.

하나는 낮은 오버헤드다. 추적 때문에 서비스가 느려지면 안 되니 전체가 아닌 일부 요청만 기록하는 샘플링을 쓴다. 두 번째는 애플리케이션 투명성이다. 앱 개발자가 추적 코드를 많이 쓰지 않아도 되게 공통 라이브러리(RPC, HTTP 클라이언트)에 계측을 넣는다. 세 번째는 어디에나 배포할 수 있어야 한다는 것이다. 일부 서비스만 켜면 경로가 끊기므로 가능하면 모든 서비스에 적용한다.

## 핵심 개념

```mermaid
flowchart LR
  C[클라이언트] --> A[API Gateway/ALB]
  A --> B[앱 서비스]
  B --> D[(DB)]
  B --> E[외부 API]
  B --> F[다른 서비스]
```

요청 하나가 이 경로를 지나면 각 구간이 기록되어 하나의 트레이스로 묶인다.

- 트레이스(trace)는 요청 하나의 전체 경로이고 트레이스 ID로 묶인다.
- 세그먼트(segment)는 한 서비스(컴퓨팅 리소스)가 자기 처리를 기록한 단위다.
- 서브세그먼트(subsegment)는 세그먼트 안의 세부 구간으로, DB 쿼리, 외부 호출, 특정 함수 같은 것이다.
- 주석(annotation)은 검색과 필터용 키-값이고 인덱싱된다. 예를 들면 `user_tier=vip`.
- 메타데이터(metadata)는 인덱싱되지 않는 추가 정보로 디버깅용이다.
- 서비스 맵은 트레이스를 모아 서비스 간 호출 관계와 지연, 오류율을 그린 그림이다.

서비스 사이에서 트레이스 ID를 이으려면 요청 헤더로 전달한다. X-Ray는 `X-Amzn-Trace-Id` 헤더를 쓰고, 이 헤더를 받은 서비스가 같은 트레이스 ID로 자기 세그먼트를 기록한다. 다른 시스템과 연동할 때는 W3C Trace Context 표준(`traceparent`)을 쓰는 방향으로 가고 있다.

## 샘플링

모든 요청을 기록하면 비용도 늘고 서비스 부담도 생긴다. 공식 문서 기준으로 X-Ray SDK의 기본 동작은 매초 첫 요청과 그 이후 요청의 5%를 기록하는 것이다. 장애 분석에 꼭 필요한 요청(오류, 특정 경로)이 빠지지 않도록 샘플링 규칙을 경로, 메서드, 서비스별로 따로 정할 수 있다. 결제 API는 비율을 높이고 헬스 체크는 제외하는 식이다.

샘플링에는 "느린 요청을 하나도 못 잡을 수 있다"는 한계도 있다. 그래서 지표(p99 지연)로 감지하고 추적으로 원인을 보는 식으로 역할을 나눈다.

## 구성 요소

```mermaid
flowchart LR
  APP[앱 + X-Ray SDK] -- UDP 2000 --> D[X-Ray 데몬]
  D -- 배치 전송 --> X[(AWS X-Ray 서비스)]
  X --> CON[콘솔: 서비스 맵 · 트레이스]
```

SDK는 앱 코드에 계측을 넣는 부분으로 HTTP 서버 요청, AWS SDK 호출, DB 클라이언트를 자동으로 감싼다. 데몬은 SDK가 보낸 세그먼트를 모아서 X-Ray로 보내는 프로세스고, EC2나 컨테이너 옆에서 실행한다(Lambda는 데몬이 환경에 내장돼 있다). 데이터를 보내려면 `xray:PutTraceSegments`, `xray:PutTelemetryRecords` 권한이 필요하며 관리형 정책 `AWSXRayDaemonWriteAccess`가 이를 포함한다.

## Lambda에서 켜기

Lambda는 설정 한 줄로 켠다. 함수의 액티브 트레이싱(Active tracing)을 활성화하면 실행 역할에 필요한 권한이 추가되고, Lambda가 호출 단위 세그먼트를 기록한다.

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

Lambda에서는 세그먼트를 Lambda가 만들어 주니까 코드에서는 서브세그먼트만 만든다.

## 서버·컨테이너 앱에서

FastAPI 같은 서버 앱은 미들웨어로 요청마다 세그먼트를 열고 데몬 주소를 지정한다.

```python
from aws_xray_sdk.core import xray_recorder, patch_all
from aws_xray_sdk.ext.fastapi.middleware import XRayMiddleware   # 버전에 따라 제공 여부 확인

xray_recorder.configure(service="board-api", daemon_address="xray-daemon:2000")
patch_all()
app.add_middleware(XRayMiddleware, recorder=xray_recorder)
```

위 코드는 개념을 보여 주는 용도다. 쓰는 SDK 버전에서 제공하는 미들웨어와 설정 방법은 공식 문서를 확인한다. 쿠버네티스에서는 데몬을 DaemonSet이나 사이드카로 띄우거나 CloudWatch Agent, OpenTelemetry 수집기를 쓴다.

## 트레이스 읽는 순서

콘솔에서는 서비스 맵에서 빨간색(오류)이나 노란색(지연) 노드를 먼저 찾는다. 그 노드의 트레이스 목록을 응답 시간 순이나 오류만으로 필터링하고, 주석(`user_tier = "vip"`)으로 조건을 더 줄일 수도 있다. 트레이스 하나를 열면 타임라인에서 가장 긴 막대를 찾는다. DB 쿼리가 길면 인덱스를, 외부 호출이 길면 타임아웃과 재시도를, Lambda의 첫 구간이 길면 콜드 스타트(Init)를 의심한다. 마지막으로 트레이스 ID로 CloudWatch Logs에서 같은 요청의 로그를 이어 본다. 앱이 로그에 트레이스 ID를 같이 남겨 두어야 가능한 단계다.

## 변화: X-Ray SDK·데몬은 유지보수 모드로

X-Ray의 전통적인 계측은 SDK와 데몬인데, AWS 공식 문서는 2026년 2월 25일부터 X-Ray SDK와 데몬이 유지보수 모드에 들어가 보안 문제 수정 외의 릴리스를 제한한다고 안내한다. 대신 관측성 계측에는 OpenTelemetry를 쓰도록 권장한다.

바뀌는 건 계측과 수집이다. 계측은 X-Ray SDK에서 OpenTelemetry SDK 또는 AWS Distro for OpenTelemetry로, 수집은 X-Ray 데몬에서 OpenTelemetry Collector나 CloudWatch Agent로 넘어간다. 저장과 시각화는 그대로여서 CloudWatch의 Traces와 Trace Map에서 확인한다.

문서에 따르면 전환한 뒤에도 CloudWatch 콘솔의 트레이스 화면이나 X-Ray API로 트레이스를 보는 방식은 그대로다. 개념(트레이스, 스팬, 샘플링, 서비스 맵)은 그대로 쓰고 계측 라이브러리와 수집기만 바뀌는 변화인 셈이다. OpenTelemetry에서는 세그먼트와 서브세그먼트 대신 스팬(span)이라는 용어를 쓴다. 새로 구성한다면 OpenTelemetry를 먼저 검토하는 게 맞다.

## 걸리기 쉬운 곳

샘플링 때문에 문제 요청이 기록되지 않았을 뿐인데 "추적이 안 된다"고 판단하는 경우가 있다. 서비스 중 일부만 계측하거나, 프록시(Nginx, ALB)가 트레이스 헤더를 전달하지 않으면 트레이스가 중간에서 끊긴다. 데몬 포트(UDP 2000)나 IAM 권한이 막혀서 데이터가 안 올라오는 일도 흔하다. 주석과 메타데이터는 여러 사람이 보니 개인정보나 비밀 값을 넣지 않는다. 오래된 블로그 예제를 따라 X-Ray SDK를 새로 도입하면 유지보수 전환을 놓칠 수 있다.

## 다음은 CloudTrail

지표는 감지, 로그는 원인, 추적은 어느 구간이 느린지를 알려 준다. 트레이스 ID로 이어진 세그먼트를 서비스 맵과 타임라인으로 보고, 샘플링으로 비용을 제어한다. Lambda는 액티브 트레이싱으로 쉽게 시작할 수 있다. 새 계측은 OpenTelemetry가 권장 방향이다. 다음 글은 "누가 AWS에서 무엇을 했는가"를 남기는 CloudTrail과 Athena다.

## 참고 자료

- Sigelman et al., "Dapper, a Large-Scale Distributed Systems Tracing Infrastructure", Google Technical Report, 2010. [Google Research](https://research.google/pubs/dapper-a-large-scale-distributed-systems-tracing-infrastructure/)
- [AWS X-Ray concepts](https://docs.aws.amazon.com/xray/latest/devguide/xray-concepts.html)
- [Configuring sampling rules - AWS X-Ray](https://docs.aws.amazon.com/xray/latest/devguide/xray-console-sampling.html)
- [X-Ray SDK and Daemon support timeline](https://docs.aws.amazon.com/xray/latest/devguide/xray-sdk-daemon-timeline.html)
- [Migrating from X-Ray SDKs to OpenTelemetry](https://docs.aws.amazon.com/xray/latest/devguide/xray-sdk-migration.html)
- 수업 자료: `모니터링_X-Ray_실습_가이드.pdf`
