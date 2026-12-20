---
title: "CloudTrail과 Athena: 누가 AWS에서 무엇을 했는지 기록하고 분석하기"
description: CloudTrail 이벤트 종류와 이벤트 기록, 트레일 생성(S3 버킷 정책, 로그 무결성), Athena 테이블 파티션 프로젝션과 감사 쿼리
series: centum-edu
part: 9
order: 34
date: 2026-12-20 12:34:00 +0900
tags: [CloudTrail, Athena, 감사, 보안, 로그분석]
---

10월 16일에 CloudTrail 자료가 한꺼번에 나왔다. 개요(`AWS_CloudTrail_(사용자_활동_및_API_감사).pdf`), 전용 S3 버킷 생성(`STEP_1`), 추적(Trail) 생성(`STEP_2`), API 활동 발생과 로그 확인(`STEP_3`), 그리고 Athena로 로그를 분석하는 `Amazon_Athena를_이용한_로그_분석.pdf`다. CloudWatch가 "시스템이 어떤 상태인가"를 본다면 CloudTrail은 "**누가, 언제, 어디서, 무엇을** 호출했는가"를 남긴다. 장애 원인 추적, 보안 사고 조사, 감사 대응에 쓴다.

## CloudTrail이 기록하는 것

AWS 서비스를 쓰는 모든 동작은 결국 API 호출이고, CloudTrail은 이를 이벤트로 기록한다. 콘솔, CLI, SDK, 다른 서비스의 호출이 모두 포함된다.

| 이벤트 종류 | 내용 | 예 |
|---|---|---|
| 관리 이벤트 (management) | 리소스를 만들고 바꾸는 **제어 평면** 작업 | `RunInstances`, `CreateSubnet`, `AttachRolePolicy`, `ConsoleLogin` |
| 데이터 이벤트 (data) | 리소스 안의 데이터를 다루는 **데이터 평면** 작업. 양이 많다 | S3 `GetObject`/`PutObject`, Lambda `Invoke` |
| Insights 이벤트 | 평소와 다른 API 호출량·오류율 이상 징후 | 갑자기 늘어난 `RunInstances` 호출 |
| 네트워크 활동 이벤트 | VPC 엔드포인트를 통한 API 활동 | |

공식 문서는 **트레일과 이벤트 데이터 저장소가 기본적으로 관리 이벤트만 기록하고, 데이터 이벤트와 Insights는 기록하지 않는다**고 설명한다. 데이터 이벤트는 비용과 양이 커서 필요한 버킷이나 함수에만 켠다.

### 이벤트 기록과 트레일

| 구분 | 이벤트 기록(Event history) | 트레일(Trail) |
|---|---|---|
| 설정 | 없이 자동 | 직접 생성 |
| 범위 | 관리 이벤트만, **최근 90일**, 리전별 조회 | 선택한 이벤트 종류, 기간 제한 없음 |
| 저장 | CloudTrail이 보관 | 내 S3 버킷(필요하면 CloudWatch Logs로도) |
| 분석 | 콘솔·CLI 조회 (조건 하나와 시간 범위) | Athena 등으로 자유롭게 |

공식 문서는 90일을 넘는 지속적 기록이 필요하면 트레일이나 이벤트 데이터 저장소를 만들라고 안내한다. 사고 조사는 대개 한참 뒤에 시작되므로 **트레일은 처음부터 만들어 둔다.**

## 트레일 만들기

수업의 STEP 1~3 순서와 같다.

### 1) 전용 S3 버킷

로그를 모을 버킷을 따로 만든다. 일반 데이터 버킷과 섞지 않는다.

- 퍼블릭 액세스를 모두 차단한다.
- 버전 관리를 켜고 서버 측 암호화를 켠다.
- 콘솔에서 트레일을 만들면 CloudTrail 서비스가 쓸 수 있도록 버킷 정책이 자동으로 붙는다. 직접 만들 때는 `cloudtrail.amazonaws.com`에 `s3:GetBucketAcl`, `s3:PutObject`를 허용하는 정책이 필요하다.
- 수명 주기 규칙으로 오래된 로그를 저렴한 스토리지로 옮기거나 일정 기간 뒤 삭제한다.
- 이 버킷의 삭제·수정 권한은 최소 인원에게만 준다. 공격자가 침입 후 가장 먼저 지우려는 게 감사 로그다.

### 2) 트레일 생성

```bash
aws cloudtrail create-trail \
  --name edu-trail \
  --s3-bucket-name <로그 버킷> \
  --is-multi-region-trail \
  --enable-log-file-validation
aws cloudtrail start-logging --name edu-trail
aws cloudtrail get-trail-status --name edu-trail
```

- `--is-multi-region-trail`: 모든 리전의 이벤트를 한 트레일에 모은다. 쓰지 않는 리전에서 몰래 리소스를 만드는 활동도 잡는다.
- `--enable-log-file-validation`: 로그 파일의 해시와 서명으로 **무결성 검증**을 켠다. 나중에 로그가 변조되거나 삭제됐는지 확인할 수 있다.
- 로그는 S3에 `AWSLogs/<계정 ID>/CloudTrail/<리전>/<연>/<월>/<일>/` 경로로 쌓이고, 몇 분 간격으로 전달된다. 즉시 보이지 않는다.

### 3) 활동 발생시키고 확인

```bash
aws ec2 create-key-pair --key-name trail-test --query KeyMaterial --output text > /dev/null   # 테스트용 API 호출
aws ec2 delete-key-pair --key-name trail-test                                                 # 테스트 후 정리
aws cloudtrail lookup-events \
  --lookup-attributes AttributeKey=EventName,AttributeValue=CreateKeyPair \
  --max-results 5
```

`lookup-events`는 이벤트 기록(최근 90일 관리 이벤트)을 조회한다. 이벤트 한 건은 대략 이런 구조의 JSON이다.

```json
{
  "eventTime": "2026-10-16T05:12:33Z",
  "eventSource": "ec2.amazonaws.com",
  "eventName": "CreateKeyPair",
  "awsRegion": "ap-northeast-2",
  "sourceIPAddress": "203.0.113.10",
  "userAgent": "aws-cli/2.x",
  "userIdentity": {
    "type": "IAMUser",
    "arn": "arn:aws:iam::<계정ID>:user/<사용자>",
    "sessionContext": { "attributes": { "mfaAuthenticated": "true" } }
  },
  "errorCode": null,
  "requestParameters": { "keyName": "trail-test" }
}
```

사고 조사에서 읽는 핵심 필드는 다섯 개다. 누가(`userIdentity`), 언제(`eventTime`), 어디서(`sourceIPAddress`, `userAgent`), 무엇을(`eventName`, `requestParameters`), 성공했는지(`errorCode`가 있으면 실패). `AccessDenied` 오류가 이 필드에 남기 때문에 "권한이 없어서 실패한 시도"를 찾는 데도 쓴다.

## Athena로 분석하기

S3에 쌓인 JSON 로그를 파일 하나씩 열어 볼 수는 없다. **Amazon Athena**는 S3의 데이터를 서버 없이 SQL로 조회하는 서비스다. 스캔한 데이터 양만큼 과금되므로 **파티션으로 범위를 줄이는 것**이 핵심이다.

### 파티션 프로젝션 테이블

CloudTrail 로그는 날짜별 경로로 쌓이는데, 일반 파티션은 날짜마다 파티션을 추가해야 한다. **파티션 프로젝션**은 경로 규칙을 테이블 속성에 적어 두면 Athena가 날짜 파티션을 계산해서 쓰는 방식이라 파티션 관리가 필요 없다. 공식 문서의 예시를 간추리면 다음과 같다(컬럼이 많아 일부 생략).

```sql
CREATE EXTERNAL TABLE cloudtrail_logs_pp(
    eventversion STRING,
    useridentity STRUCT<type:STRING, principalid:STRING, arn:STRING, accountid:STRING,
                        invokedby:STRING, accesskeyid:STRING, username:STRING,
                        sessioncontext:STRUCT<attributes:STRUCT<mfaauthenticated:STRING, creationdate:STRING>,
                                              sessionissuer:STRUCT<type:STRING, principalid:STRING, arn:STRING,
                                                                   accountid:STRING, username:STRING>>>,
    eventtime STRING,
    eventsource STRING,
    eventname STRING,
    awsregion STRING,
    sourceipaddress STRING,
    useragent STRING,
    errorcode STRING,
    errormessage STRING,
    requestparameters STRING,
    responseelements STRING,
    requestid STRING,
    eventid STRING,
    readonly STRING,
    eventtype STRING,
    recipientaccountid STRING
    -- 이하 컬럼은 공식 문서의 전체 DDL 참고
)
PARTITIONED BY (`timestamp` string)
ROW FORMAT SERDE 'org.apache.hive.hcatalog.data.JsonSerDe'
STORED AS INPUTFORMAT 'com.amazon.emr.cloudtrail.CloudTrailInputFormat'
OUTPUTFORMAT 'org.apache.hadoop.hive.ql.io.HiveIgnoreKeyTextOutputFormat'
LOCATION 's3://<로그 버킷>/AWSLogs/<계정ID>/CloudTrail/<리전>'
TBLPROPERTIES (
  'projection.enabled'='true',
  'projection.timestamp.type'='date',
  'projection.timestamp.format'='yyyy/MM/dd',
  'projection.timestamp.interval'='1',
  'projection.timestamp.interval.unit'='DAYS',
  'projection.timestamp.range'='2026/10/01,NOW',
  'storage.location.template'='s3://<로그 버킷>/AWSLogs/<계정ID>/CloudTrail/<리전>/${timestamp}'
);
```

- 이 DDL은 예시이고 **컬럼 전체는 공식 문서의 DDL을 복사해서** 쓴다. 컬럼이 빠지면 해당 필드는 조회되지 않는다.
- `LOCATION`과 `storage.location.template`의 버킷·계정·리전을 내 값으로 바꾼다. 리전이 여러 개면 리전마다 테이블을 만들거나 리전을 파티션 키로 추가한다.
- `projection.timestamp.range`의 시작일은 트레일을 만든 날짜로 한다. 시작일이 너무 이르면 존재하지 않는 경로를 쓸데없이 확인한다.
- 쿼리 결과를 저장할 S3 위치(작업 그룹의 결과 위치)를 먼저 지정해야 한다. 결과 버킷도 로그 버킷과 마찬가지로 보호한다.

### 감사 쿼리

**항상 `timestamp` 파티션 조건을 넣는다.** 넣지 않으면 전체 로그를 스캔한다.

```sql
-- 최근 하루 동안 실패한 API 호출 (권한 부족 시도 포함)
SELECT eventtime, useridentity.arn AS who, eventsource, eventname, errorcode, sourceipaddress
FROM cloudtrail_logs_pp
WHERE "timestamp" >= '2026/10/15' AND "timestamp" <= '2026/10/16'
  AND errorcode IS NOT NULL
ORDER BY eventtime DESC
LIMIT 100;

-- 콘솔 로그인: 누가 어디서 MFA 없이 로그인했나
SELECT eventtime, useridentity.arn, sourceipaddress,
       json_extract_scalar(additionaleventdata, '$.MFAUsed') AS mfa_used
FROM cloudtrail_logs_pp
WHERE "timestamp" >= '2026/10/01'
  AND eventname = 'ConsoleLogin';

-- 보안그룹이 바뀐 이력
SELECT eventtime, useridentity.arn AS who, eventname, requestparameters
FROM cloudtrail_logs_pp
WHERE "timestamp" >= '2026/10/01'
  AND eventname IN ('AuthorizeSecurityGroupIngress', 'RevokeSecurityGroupIngress',
                    'AuthorizeSecurityGroupEgress', 'ModifySecurityGroupRules')
ORDER BY eventtime;

-- 사용자별 호출 많은 API 상위
SELECT useridentity.arn AS who, eventname, count(*) AS calls
FROM cloudtrail_logs_pp
WHERE "timestamp" >= '2026/10/15'
GROUP BY 1, 2
ORDER BY calls DESC
LIMIT 20;
```

두 번째 쿼리의 `additionaleventdata` 컬럼은 위에서 간추린 DDL에는 없다. 공식 DDL에는 포함돼 있으니 전체 컬럼으로 만든 테이블에서 쓴다.

### 비용 관리

- `SELECT *`를 피하고 필요한 컬럼만 고른다(JSON 로그라 컬럼 단위 절감 효과는 제한적이지만 습관으로 둔다).
- 파티션 조건으로 날짜 범위를 줄인다.
- 자주 조회하는 결과는 작업 그룹의 스캔 한도(쿼리당 최대 스캔 데이터량)를 설정해 실수로 큰 쿼리가 나가지 않게 한다.
- 오래된 로그는 Parquet 같은 컬럼 형식으로 변환하면 스캔량이 크게 준다(규모가 커졌을 때의 선택지).

## 로그 무결성 검증

트레일에 로그 파일 무결성 검증을 켜 두면 CloudTrail이 로그 파일마다 해시를 만들고, 한 시간 단위로 해시를 모은 **다이제스트 파일**에 서명한다. 로그가 수정되거나 삭제되거나 위조됐는지 CLI로 검증한다.

```bash
aws cloudtrail validate-logs \
  --trail-arn <트레일 ARN> \
  --start-time 2026-10-15T00:00:00Z
```

감사 대응에서 "이 로그가 변조되지 않았다"를 증명하려면 필요한 기능이다.

## 알림으로 연결하기

CloudTrail 로그를 CloudWatch Logs로도 보내면 특정 이벤트에 **지표 필터와 알람**을 걸 수 있다. 예를 들어 `ConsoleLogin` 실패 반복, 루트 계정 사용, IAM 정책 변경, 보안그룹 변경, `CreateTrail`/`StopLogging`(트레일을 끄려는 시도)을 알림으로 받는다. 이런 이벤트 목록은 CIS 벤치마크 같은 보안 기준에서도 권장하는 항목이다.

## 자주 하는 실수

- 트레일을 만들지 않고 이벤트 기록(90일)에만 의존해서 오래된 사고를 조사 못 함.
- 단일 리전 트레일이라 다른 리전의 활동을 놓침.
- 로그 버킷을 일반 버킷과 섞고 권한을 넓게 줌.
- Athena 쿼리에 파티션 조건을 빼서 전체 스캔 비용 발생.
- 데이터 이벤트를 계정 전체에 켜서 비용 폭증.
- 로그 파일 무결성 검증을 켜지 않음.

## 정리

- CloudTrail은 API 호출 기록이다. 누가, 언제, 어디서, 무엇을, 성공 여부를 남긴다.
- 이벤트 기록은 최근 90일 관리 이벤트뿐이므로 **다중 리전 트레일 + 무결성 검증 + 보호된 S3 버킷**을 만든다.
- Athena는 파티션 프로젝션 테이블과 파티션 조건으로 싸게 분석한다.
- 로그인 실패, 권한 오류, 보안그룹·정책 변경 같은 이벤트는 알람으로 연결한다.
- 다음 글은 쿠버네티스 환경의 지표를 수집하는 Prometheus와 Grafana다.

## 참고 자료

- [CloudTrail concepts](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-concepts.html)
- [Working with CloudTrail event history](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/view-cloudtrail-events.html)
- [Validating CloudTrail log file integrity](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-log-file-validation-intro.html)
- [Querying AWS CloudTrail logs - Amazon Athena](https://docs.aws.amazon.com/athena/latest/ug/cloudtrail-logs.html)
- [Create a table for CloudTrail logs using partition projection](https://docs.aws.amazon.com/athena/latest/ug/create-cloudtrail-table-partition-projection.html)
- 수업 자료: `AWS_CloudTrail_(사용자_활동_및_API_감사).pdf`, `STEP_1_CloudTrail_전용_S3_버킷_생성.pdf`, `STEP_2_CloudTrail_추적(Trail)_생성.pdf`, `STEP_3_API_활동_발생_및_로그_확인.pdf`, `Amazon_Athena를_이용한_로그_분석.pdf`
