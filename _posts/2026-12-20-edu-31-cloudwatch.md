---
title: "CloudWatch: 지표, 알람, 로그, Logs Insights 쿼리"
description: 지표와 네임스페이스·차원, 기본 모니터링과 에이전트, 알람 설계, 로그 그룹 수집과 Logs Insights 표준 쿼리
series: centum-edu
part: 9
order: 32
date: 2026-12-20 12:32:00 +0900
tags: [CloudWatch, 모니터링, 알람, LogsInsights, 로그]
---

10월 14일 하루에 CloudWatch 자료가 세 가지 나왔다. 오전의 `CloudWatch_기본_지표.pdf`, 오후의 `CloudWatch_Logs_Insights_표준_쿼리.pdf`, 저녁의 `Docker 및 CloudWatchAgent 설치user-data.txt`다. 11월 20일에는 `모니터링_-_지표_및_로그_기록.pdf`로 지표와 로그를 함께 정리했다. 서비스를 만든 뒤에는 "지금 정상인지, 이상이 생기면 누가 먼저 아는지"를 답할 수 있어야 한다. 이 글은 그 기본 도구인 CloudWatch를 다룬다.

## 관측의 세 가지 신호

| 신호 | 질문 | CloudWatch 기능 |
|---|---|---|
| 지표(metric) | 얼마나? (CPU 70%, 요청 수 1,200/분) | Metrics, Alarms, Dashboards |
| 로그(log) | 무슨 일이? (오류 메시지, 요청 기록) | Logs, Logs Insights |
| 추적(trace) | 어디서 느린가? (요청이 거친 구간) | X-Ray (다음 글) |

지표는 숫자라서 싸고 빠르게 알람을 걸 수 있다. 로그는 원인을 찾는 데 쓴다. 보통 지표 알람으로 문제를 감지하고, 로그로 원인을 찾고, 추적으로 병목 구간을 확인한다.

## 지표의 구조

- **네임스페이스**: 지표 묶음의 이름. `AWS/EC2`, `AWS/ApplicationELB`, `AWS/RDS`처럼 서비스별로 있고, 직접 만든 지표는 `MyApp/Orders` 같은 이름을 쓴다.
- **지표 이름**: `CPUUtilization`, `RequestCount` 등.
- **차원(dimension)**: 지표를 구분하는 키-값. `InstanceId=i-0abc...`, `LoadBalancer=app/my-alb/...`.
- **통계와 기간(period)**: 평균, 합계, 최대, 백분위(p95, p99)를 몇 초 단위로 볼지.

같은 지표 이름이라도 차원이 다르면 별개의 지표다. 알람과 대시보드를 만들 때 차원을 맞추지 않으면 "데이터 없음"이 뜬다.

```bash
aws cloudwatch get-metric-statistics \
  --namespace AWS/EC2 --metric-name CPUUtilization \
  --dimensions Name=InstanceId,Value=<인스턴스 ID> \
  --start-time 2026-12-20T00:00:00Z --end-time 2026-12-20T06:00:00Z \
  --period 300 --statistics Average Maximum
```

## 기본 지표와 한계

EC2는 별도 설정 없이 지표를 CloudWatch에 보낸다. 공식 문서 기준으로 기본(basic) 모니터링은 **5분 간격**이고, 상세(detailed) 모니터링을 켜면 **1분 간격**이다(상세는 추가 요금이 있다).

| 서비스 | 자주 보는 지표 |
|---|---|
| EC2 | `CPUUtilization`, `NetworkIn/Out`, `StatusCheckFailed`, `DiskReadOps` |
| ALB | `RequestCount`, `TargetResponseTime`, `HTTPCode_Target_5XX_Count`, `HealthyHostCount`, `UnHealthyHostCount` |
| RDS | `CPUUtilization`, `DatabaseConnections`, `FreeStorageSpace`, `ReadLatency`, `WriteLatency` |
| Lambda | `Invocations`, `Errors`, `Duration`, `Throttles`, `ConcurrentExecutions` |
| EBS | `VolumeReadOps`, `VolumeQueueLength`, `BurstBalance`(gp2) |

**EC2가 기본으로 보내는 지표에는 OS 안쪽 정보인 메모리 사용률과 디스크 사용률이 없다.** 하이퍼바이저 밖에서 보이는 값만 있기 때문이다. 이 값이 필요하면 인스턴스에 **CloudWatch Agent**를 설치한다.

## CloudWatch Agent

에이전트는 메모리·디스크 같은 OS 지표와 파일 로그를 CloudWatch로 보낸다. 수업의 `Docker 및 CloudWatchAgent 설치user-data.txt`가 이 설치를 user-data로 자동화한 것이다.

```bash
sudo dnf install -y amazon-cloudwatch-agent
```

```json
{
  "agent": { "metrics_collection_interval": 60 },
  "metrics": {
    "append_dimensions": { "InstanceId": "${aws:InstanceId}" },
    "metrics_collected": {
      "mem":  { "measurement": ["mem_used_percent"] },
      "disk": { "measurement": ["used_percent"], "resources": ["/", "/data"] }
    }
  },
  "logs": {
    "logs_collected": {
      "files": {
        "collect_list": [
          {
            "file_path": "/var/log/nginx/access.log",
            "log_group_name": "/edu/nginx/access",
            "log_stream_name": "{instance_id}",
            "retention_in_days": 14
          }
        ]
      }
    }
  }
}
```

```bash
sudo /opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl \
  -a fetch-config -m ec2 \
  -c file:/opt/aws/amazon-cloudwatch-agent/etc/amazon-cloudwatch-agent.json -s
```

- 인스턴스 역할에 에이전트용 관리형 정책(`CloudWatchAgentServerPolicy`)이 필요하다. 없으면 에이전트는 떠 있는데 데이터가 안 올라온다.
- 에이전트가 만든 지표는 기본적으로 `CWAgent` 네임스페이스에 들어간다.
- **로그 보관 기간(`retention_in_days`)을 꼭 지정한다.** 기본값은 무기한이라 로그 비용이 계속 쌓인다.

## 알람

알람은 지표가 조건을 넘었을 때 상태를 바꾸고 동작(SNS 알림, Auto Scaling, EC2 조치)을 실행한다.

| 상태 | 뜻 |
|---|---|
| `OK` | 임계값 안 |
| `ALARM` | 임계값 초과 |
| `INSUFFICIENT_DATA` | 데이터가 부족해 판단 불가 |

```bash
aws cloudwatch put-metric-alarm \
  --alarm-name edu-web-cpu-high \
  --namespace AWS/EC2 --metric-name CPUUtilization \
  --dimensions Name=InstanceId,Value=<인스턴스 ID> \
  --statistic Average --period 300 \
  --evaluation-periods 3 --datapoints-to-alarm 2 \
  --threshold 80 --comparison-operator GreaterThanOrEqualToThreshold \
  --treat-missing-data notBreaching \
  --alarm-actions <SNS 토픽 ARN>
```

알람 설계에서 놓치기 쉬운 점은 다음과 같다.

- **`evaluation-periods`와 `datapoints-to-alarm`**: 3번 중 2번 초과처럼 쓰면 순간적인 튐으로 울리는 것을 줄인다.
- **`treat-missing-data`**: 데이터가 없을 때를 정상으로 볼지, 위반으로 볼지 정한다. 인스턴스가 죽어서 데이터가 끊기는 상황을 감지하려면 `breaching`이나 별도 상태 검사 알람이 필요하다.
- **알람 피로를 줄인다.** 사람이 조치할 수 없는 알람은 만들지 않는다. 알람이 울리면 해야 할 일이 정해져 있어야 한다.
- 사용자에게 가까운 지표(5xx 비율, 응답 시간, 정상 대상 수)를 우선하고, CPU 같은 원인 지표는 보조로 둔다.

## 로그 그룹과 수집

CloudWatch Logs의 구조는 `로그 그룹 → 로그 스트림 → 로그 이벤트`다.

- **로그 그룹**: 같은 종류의 로그 모음. 보관 기간, 암호화, 접근 권한을 그룹 단위로 정한다.
- **로그 스트림**: 한 소스(인스턴스, 컨테이너, Lambda 실행 환경)의 로그 흐름.

Lambda는 자동으로 `/aws/lambda/<함수명>`에 로그를 보내고, EC2는 에이전트로, EKS는 Fluent Bit 같은 수집기로 보낸다. 앱이 **JSON 형식으로 로그를 남기면** 필드로 바로 검색할 수 있어서 분석이 훨씬 쉽다.

```json
{"ts":"2026-12-20T10:00:00+09:00","level":"ERROR","request_id":"abc123","path":"/posts","status":500,"msg":"db timeout"}
```

비밀번호, 토큰, 개인정보는 로그에 남기지 않는다. 로그는 여러 사람이 읽고 오래 보관된다.

## Logs Insights 쿼리

Logs Insights는 로그 그룹에 SQL 비슷한 쿼리를 날려 분석한다. 시간 범위를 좁게 잡는 것이 비용(스캔한 데이터 양 과금)과 속도에 가장 중요하다. 쿼리 명령은 파이프(`|`)로 연결한다.

| 명령 | 역할 |
|---|---|
| `fields` | 표시할 필드 선택 |
| `filter` | 조건에 맞는 이벤트만 |
| `parse` | 텍스트에서 필드 추출 (glob 또는 정규식) |
| `stats` | 집계 (count, avg, max, pct 등) |
| `sort` | 정렬 |
| `limit` | 결과 수 제한 |
| `dedup` | 중복 제거 |
| `pattern` | 반복되는 로그 패턴으로 묶기 |

**최근 오류 로그**

```text
fields @timestamp, @message
| filter @message like /ERROR|Exception/
| sort @timestamp desc
| limit 50
```

**JSON 로그: 오류 수를 1분 단위로**

```text
filter level = "ERROR"
| stats count(*) as errors by bin(1m)
| sort bin(1m) desc
```

**Nginx 접근 로그: 상태 코드별 요청 수**

```text
parse @message '* - - [*] "* * *" * *' as ip, ts, method, uri, proto, status, bytes
| stats count(*) as cnt by status
| sort cnt desc
```

**느린 요청 상위 10개** (앱이 `duration_ms`를 JSON으로 남기는 경우)

```text
fields @timestamp, path, duration_ms
| filter duration_ms > 1000
| sort duration_ms desc
| limit 10
```

**Lambda: 실행 시간과 메모리 사용량 추이** (`REPORT` 줄 이용)

```text
filter @type = "REPORT"
| stats avg(@duration) as avg_ms, max(@duration) as max_ms,
        max(@maxMemoryUsed / 1000 / 1000) as max_mem_mb by bin(5m)
```

**요청 ID로 한 요청 추적하기**

```text
fields @timestamp, @log, @message
| filter request_id = "abc123"
| sort @timestamp asc
```

마지막 쿼리가 중요하다. 로그 그룹을 여러 개 선택해 같은 요청 ID로 조회하면 서비스를 가로지르는 한 요청의 흐름을 볼 수 있다. 프로젝트의 로그 추적 설계가 이 방식이었다(프로젝트 시리즈).

자주 쓰는 쿼리는 저장해 두고, 알람으로 만들고 싶으면 쿼리 결과를 지표로 바꾸는 **지표 필터(metric filter)**를 쓴다. 지표 필터는 로그 패턴이 나타날 때마다 지표 값을 올려서, 로그 오류 수에 알람을 걸 수 있게 한다.

## 자주 하는 실수

- 에이전트 없이 메모리·디스크 지표가 있을 거라고 기대.
- 인스턴스 역할에 에이전트 정책이 없어 데이터가 안 올라옴.
- 로그 그룹 보관 기간을 설정하지 않아 비용 누적.
- 쿼리 시간 범위를 넓게 잡아 느리고 비싼 쿼리.
- 알람에 `treat-missing-data`를 신경 쓰지 않아 장애가 `INSUFFICIENT_DATA`로 조용히 넘어감.
- 로그에 토큰이나 개인정보를 그대로 기록.

## 정리

- 지표는 감지, 로그는 원인 확인, 추적은 병목 확인이다.
- EC2 기본 지표에는 메모리·디스크가 없으니 CloudWatch Agent를 쓰고, 로그 그룹 보관 기간을 정한다.
- 알람은 사람이 조치할 수 있는 것만, 사용자에 가까운 지표 중심으로, 누락 데이터 처리까지 정한다.
- 로그는 JSON으로 남기고 Logs Insights로 필터·집계한다. 요청 ID를 넣어 두면 추적에 쓸 수 있다.
- 다음 글은 서비스 사이의 요청 흐름을 보는 X-Ray다.

## 참고 자료

- [Basic monitoring and detailed monitoring in CloudWatch](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch-metrics-basic-detailed.html)
- [CloudWatch metrics that are available for your instances (EC2)](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/viewing_metrics_with_cloudwatch.html)
- [CloudWatch Logs Insights query syntax](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CWL_QuerySyntax.html) / [Sample queries](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CWL_QuerySyntax-examples.html)
- [Create the CloudWatch agent configuration file with the wizard](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/create-cloudwatch-agent-configuration-file-wizard.html)
- 수업 자료: `CloudWatch_기본_지표.pdf`, `CloudWatch_Logs_Insights_표준_쿼리.pdf`, `Docker 및 CloudWatchAgent 설치user-data.txt`, `모니터링_-_지표_및_로그_기록.pdf`
