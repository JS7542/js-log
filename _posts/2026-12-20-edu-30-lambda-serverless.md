---
title: "AWS Lambda: 서버 없이 함수 실행하기"
description: 서버리스 개념, 핸들러와 이벤트, 실행 환경 재사용과 콜드 스타트, 권한·환경 변수·VPC 설정, 배포 패키지와 한도
series: centum-edu
part: 8
order: 31
date: 2026-12-20 12:31:00 +0900
tags: [Lambda, 서버리스, Python, 이벤트, 자동화]
---

Lambda는 수업에서 가장 오래, 여러 번 나온 서비스 중 하나다. 7월 15일 첫 실습 압축 파일(`std20-pj1-ex-lambda-...zip`)과 7월 23일 `lambda_function.py`가 처음이고, 중간 평가(9월 2일)의 `std20-test-Lambda.txt`, 10월 2일 `lambda_function.zip`과 `aws_lambda_user_form.html`, 12월의 `trainer-orders-api.zip`, 그리고 `alarms.py`, `common.py`, `metrics.py`, `report.py`로 나뉜 코드까지 이어졌다. 앞 글의 Python 코드가 서버 없이 실행되는 곳이 Lambda다.

## 서버리스란

서버가 없다는 뜻이 아니라 **서버를 직접 관리하지 않는다**는 뜻이다. 코드를 올리면 AWS가 실행 환경을 만들고, 요청이 오면 실행하고, 요청이 늘면 알아서 늘린다. 요금은 실행한 만큼(호출 수와 실행 시간×메모리)만 낸다. 요청이 없으면 비용이 거의 없다.

| 항목 | EC2 / 컨테이너 | Lambda |
|---|---|---|
| 서버 관리 | OS 패치, 확장 설정 직접 | AWS 관리 |
| 확장 | ASG, HPA 설정 필요 | 요청에 따라 자동 |
| 요금 | 켜 둔 시간 | 실행 시간 |
| 적합한 일 | 상시 실행 서비스, 긴 작업 | 이벤트에 반응하는 짧은 작업 |
| 제약 | 거의 없음 | 실행 시간, 패키지 크기 등의 한도 |

## 이벤트 기반 구조

Lambda는 **이벤트**가 있어야 실행된다. 이벤트 소스에 따라 호출 방식이 다르다.

```mermaid
flowchart LR
  S3[S3 업로드] --> L[Lambda 함수]
  API[API Gateway<br/>HTTP 요청] --> L
  EB[EventBridge<br/>스케줄·규칙] --> L
  SQS[SQS 메시지] --> L
  CW[CloudWatch 알람<br/>SNS] --> L
  L --> DB[(DB, S3, 다른 서비스)]
```

| 소스 | 사용 예 |
|---|---|
| S3 | 이미지 업로드 시 썸네일 생성 |
| API Gateway | HTTP API의 백엔드 (수업의 사용자 입력 폼 `aws_lambda_user_form.html` 같은 구조) |
| EventBridge 스케줄 | 매일 새벽 리소스 점검, 비용 리포트 |
| SQS | 큐의 작업을 병렬로 처리 |
| CloudWatch 알람/SNS | 알람이 울리면 자동 조치나 알림 가공 |

## 핸들러

```python
# lambda_function.py
import json
import logging
import os

logger = logging.getLogger()
logger.setLevel(logging.INFO)

TABLE = os.environ["TABLE_NAME"]          # 환경 변수로 설정

def lambda_handler(event, context):
    logger.info("event=%s", json.dumps(event)[:500])      # 전체 이벤트는 길 수 있으니 자른다

    name = (event.get("queryStringParameters") or {}).get("name", "world")

    return {
        "statusCode": 200,
        "headers": {"Content-Type": "application/json"},
        "body": json.dumps({"message": f"hello {name}"}, ensure_ascii=False),
    }
```

- Lambda 설정의 **핸들러** 항목이 `lambda_function.lambda_handler`라면 "`lambda_function.py` 파일의 `lambda_handler` 함수"를 호출하라는 뜻이다. 파일명과 함수명이 이 값과 다르면 `Handler not found` 오류가 난다.
- `event`는 호출 소스가 넘기는 JSON(dict), `context`는 요청 ID와 남은 실행 시간 같은 실행 정보다.
- API Gateway에서 호출하면 위처럼 `statusCode`, `body` 형태로 응답해야 한다. 다른 소스에서 호출한 경우는 반환값 형식이 자유롭다.
- `print`와 `logging` 출력은 CloudWatch Logs의 `/aws/lambda/<함수명>` 로그 그룹에 쌓인다.

## 실행 환경과 콜드 스타트

공식 문서가 설명하는 실행 환경 수명 주기는 세 단계다.

1. **Init**: 환경을 만들고 코드를 내려받고 **핸들러 밖의 코드**(import, 전역 변수, DB 연결 생성)를 실행한다.
2. **Invoke**: 핸들러를 실행한다. 함수 제한 시간은 이 단계에 적용된다.
3. **Shutdown**: 환경을 종료한다.

처음 호출이나 동시 호출이 늘 때 새 환경을 만드는 것이 **콜드 스타트**이고 지연이 추가된다. 문서에 따르면 콜드 스타트는 전체 호출의 1% 미만에서 발생한다. 한 번 만든 환경은 호출이 끝나면 동결됐다가 **재사용(웜 스타트)**될 수 있다.

여기서 나오는 실무 규칙이 있다.

```python
import boto3

s3 = boto3.client("s3")            # 핸들러 밖: Init에서 한 번 만들고 재사용

def lambda_handler(event, context):
    s3.put_object(...)             # 핸들러 안: 호출마다 실행
```

- **무거운 초기화(SDK 클라이언트, DB 연결, 설정 로드)는 핸들러 밖에** 두면 웜 스타트에서 재사용된다.
- 재사용된 환경에서는 `/tmp` 파일과 전역 변수가 남아 있을 수 있지만, 공식 문서는 **환경이 계속 유지된다고 가정하지 말라**고 한다. 몇 시간마다 환경이 종료되기도 한다. 상태는 DB, S3, DynamoDB 같은 외부 저장소에 둔다.
- Init 단계에는 시간 제한이 있다(문서 기준 10초, 일부 기능은 예외). 의존성이 큰 함수는 시작이 느려진다. 필요한 라이브러리만 넣고, 큰 import는 필요할 때 한다.
- 콜드 스타트가 문제가 되면 프로비저닝된 동시성(미리 환경을 만들어 둠), SnapStart 같은 기능을 검토한다.

## 권한: 실행 역할

Lambda가 다른 AWS 서비스를 호출하려면 **실행 역할(execution role)**이 필요하다. 코드에 액세스 키를 쓰지 않는다. boto3가 실행 역할의 임시 자격 증명을 자동으로 쓴다.

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject"],
      "Resource": "arn:aws:s3:::my-bucket/reports/*"
    },
    {
      "Effect": "Allow",
      "Action": ["logs:CreateLogStream", "logs:PutLogEvents"],
      "Resource": "arn:aws:logs:*:*:log-group:/aws/lambda/my-func:*"
    }
  ]
}
```

필요한 동작과 리소스만 허용한다. `Resource: "*"`와 `s3:*`는 편하지만 이 함수가 뚫렸을 때 피해가 커진다(Part 10의 IAM 정책 글).

## 설정 요소

| 설정 | 설명 |
|---|---|
| 메모리 | 128MB~10,240MB. 메모리에 비례해 CPU도 늘어난다. 느리면 메모리를 올려 시간을 줄이는 쪽이 요금이 비슷하거나 더 쌀 수 있다 |
| 제한 시간(timeout) | 최대 30분(공식 문서 기준). 기본값은 짧으니 작업에 맞게 올리고, API 뒤에서는 연결하는 쪽의 제한도 같이 본다 |
| 환경 변수 | 설정 값 전달. 비밀은 평문 환경 변수보다 Secrets Manager나 Parameter Store에서 읽는 편이 낫다 |
| 동시성 | 리전 기본 한도는 동시 실행 1,000(공식 문서 기준). 함수별 예약 동시성으로 상한을 걸어 DB 연결 폭증을 막는다 |
| VPC 연결 | VPC 안의 DB나 내부 서비스에 접근해야 할 때만 설정한다. 인터넷에 나가려면 NAT가 필요하다(Part 1) |
| 레이어 | 공통 라이브러리를 분리해 여러 함수가 공유 |

**VPC에 연결한 Lambda는 기본적으로 인터넷에 접근하지 못한다.** 프라이빗 서브넷에서 S3나 외부 API를 호출하려면 NAT 게이트웨이나 VPC 엔드포인트가 필요하다. "Lambda가 갑자기 타임아웃 난다"의 단골 원인이다.

## 배포 패키지와 한도

공식 문서의 한도 중 자주 부딪히는 값이다(값은 바뀔 수 있으니 문서에서 다시 확인한다).

| 항목 | 값 |
|---|---|
| .zip 업로드 | 직접 업로드 50MB, 압축 해제 후 250MB(레이어 포함) |
| 컨테이너 이미지 | 최대 10GB |
| `/tmp` | 512MB~10,240MB |
| 동기 호출 페이로드 | 요청·응답 각 6MB |
| 메모리 | 128MB~10,240MB |

수업에서는 `lambda_function.zip`처럼 코드를 zip으로 묶어 올렸다. 외부 라이브러리(PyMySQL 등)를 쓰면 그 라이브러리도 같이 패키징해야 한다.

```bash
mkdir package && pip install -r requirements.txt -t package/
cp lambda_function.py package/
cd package && zip -r ../lambda_function.zip . && cd ..
aws lambda update-function-code --function-name my-func --zip-file fileb://lambda_function.zip
```

- 라이브러리는 Lambda 실행 환경(Amazon Linux)과 맞는 플랫폼으로 설치한다. 윈도우나 맥에서 설치한 네이티브 확장 패키지가 Lambda에서 안 돌 수 있다.
- 한도를 넘는 큰 의존성은 레이어, 컨테이너 이미지, 또는 불필요한 패키지 제거로 해결한다.
- 12월 자료처럼 코드를 `common.py`, `metrics.py`, `alarms.py`, `report.py`로 나누면 같은 zip에 같이 넣고 핸들러 파일에서 import한다.

## 자주 하는 구조 예: 스케줄 점검

EventBridge 스케줄이 매일 아침 Lambda를 깨우고, Lambda가 boto3로 리소스를 점검해 결과를 Slack이나 S3에 남긴다. 앞 글의 "태그 없는 인스턴스 찾기"를 스케줄에 붙이면 바로 이 구조가 된다. 서버를 켜 둘 필요가 없어서 비용이 거의 들지 않는다.

## 디버깅

- CloudWatch Logs의 `START`, `END`, `REPORT` 줄에서 실행 시간, 사용한 메모리, 콜드 스타트 시 Init 시간을 본다.
- 테스트 이벤트를 콘솔에 저장해 같은 입력으로 반복 실행한다.
- `Task timed out after N seconds` → 제한 시간, 또는 VPC에서 외부로 못 나가는 문제.
- `Runtime.ImportModuleError` → 패키지에 라이브러리가 빠졌거나 핸들러 경로가 틀림.
- `AccessDeniedException` → 실행 역할 정책.
- X-Ray 활성화로 구간별 시간을 본다(Part 9).

## 자주 하는 실수

- 핸들러 안에서 매번 SDK 클라이언트나 DB 연결을 새로 만듦.
- 전역 변수에 상태를 저장하고 영속적이라고 가정.
- 실행 역할에 `*` 권한 부여.
- VPC에 붙이고 NAT나 엔드포인트 없이 외부 호출.
- 동시 실행이 늘어 DB 연결 한도를 초과.
- 파일명·함수명과 핸들러 설정 불일치.

## 정리

- Lambda는 이벤트가 오면 코드를 실행하고 실행한 만큼 과금하는 서버리스 컴퓨팅이다.
- 초기화는 핸들러 밖에서, 상태는 외부 저장소에 둔다.
- 권한은 실행 역할로, 필요한 동작과 리소스만 허용한다.
- VPC 연결 시 네트워크 경로(NAT, 엔드포인트)를 챙기고, 한도와 패키지 크기를 확인한다.
- 다음 Part는 만든 시스템을 관찰하는 모니터링이다.

## 참고 자료

- [Understanding the Lambda execution environment lifecycle](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtime-environment.html)
- [Lambda quotas](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html)
- [Define Lambda function handler in Python](https://docs.aws.amazon.com/lambda/latest/dg/python-handler.html)
- [Lambda programming model](https://docs.aws.amazon.com/lambda/latest/dg/foundation-progmodel.html)
- 수업 자료: `std20-pj1-ex-lambda-*.zip`, `lambda_function.py`, `std20-test-Lambda.txt`, `lambda_function.zip`, `aws_lambda_user_form.html`, `trainer-orders-api.zip`, `alarms.py.zip`, `common.py.zip`, `metrics.py.zip`, `report.py.zip`
