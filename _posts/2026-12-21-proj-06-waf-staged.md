---
title: "WAF를 Count부터 켠 이유: 단계적 Block 전환 설계"
description: 관리형 규칙 전체를 Count로 배포하고 로그로 오탐을 본 뒤 하나씩 Block으로 옮기는 4단계, 규칙 12개의 분류, 요청 수 제한 시험 결과와 한계
series: centum-project
part: 2
order: 6
date: 2026-12-21 00:06:00 +0900
tags: [WAF, Count, Block, 오탐, 관리형규칙]
---

WAF는 보안 설계에서 가장 눈에 띄는 부분이지만, 동시에 **정상 사용자를 가장 쉽게 막는** 부분이기도 하다. 라이브 방송이 시작되면 시청자가 한꺼번에 몰린다. 그 트래픽이 규칙에 걸려 막히면 서비스 장애가 된다. 그래서 WAF 정책의 기준을 "공격을 막는 것"과 "정상 시청자를 막지 않는 것" 두 개로 잡고, 순서를 **관측 먼저, 차단은 나중에**로 정했다.

## Count가 뭘 하는가

AWS WAF의 규칙 동작(action)에는 Allow, Block, Count 등이 있다. 공식 문서 기준으로 Count는 요청을 허용하거나 차단하지 않고 **평가를 계속 이어 간다**. 해당 규칙에 걸린 요청이 몇 건인지는 지표와 로그에 남는다. 즉 "차단했다면 걸렸을 요청"을 실제 영향 없이 볼 수 있다.

## 4단계 적용 전략

| 단계 | 내용 | 상태(발표 자료 기준) |
|---|---|---|
| STEP 1 | 관리형 규칙을 **전부 Count**로 배포. 차단 없이 기록만 | 배포 완료 |
| STEP 2 | WAF 로그로 규칙별로 걸린 요청과 오탐을 확인 | 정상 요청에 미치는 영향 측정 |
| STEP 3 | 오탐이 없는 규칙부터 하나씩 Block으로 전환 | 규칙별 영향 분석 후 전환 |
| STEP 4 | 공유 IP, 대용량 요청에 영향을 줄 수 있는 규칙은 계속 Count로 관찰 | 관찰 대상 |

```mermaid
flowchart LR
  A[1. 전부 Count로 배포] --> B[2. 로그로 규칙별 걸린 요청 확인]
  B --> C{오탐이 있는가}
  C -- 없음 --> D[3. 해당 규칙만 Block]
  C -- 있음 --> E[4. Count 유지, 계속 관찰]
  D --> B
```

현재 상태는 1단계(전부 Count)까지 배포됐다. 2단계 이후는 운영 단계 과제로 남겼다. 발표 Q&A 메모에도 "지금은 오탐을 보려고 기록(Count) 모드라 차단은 하지 않고, 차단 전환이 남은 과제"라고 적혀 있다.

## 규칙 12개를 세 갈래로 분류

| 분류 | 규칙 | 판단 기준 |
|---|---|---|
| **Block 전환 대상 6개** | IP 평판, 공통 규칙(Common), 알려진 악성 입력(KnownBadInputs), SQL Injection, Linux, POSIX | 오탐 영향이 적은 것부터 |
| **계속 Count 3개** | Anti-DDoS(LOW), 익명 IP, 공통 규칙의 본문 크기 검사 | 공유 IP와 정상 대용량 요청에 영향을 줄 수 있음 |
| **기본 비활성 3개** | Bot Control, API Security, ATP(코드만 지원) | 필요하면 켜고, 켤 때도 Count부터 |

계속 Count로 두는 쪽의 이유가 이 설계의 핵심이다.

- **익명 IP, Anti-DDoS**: 학교, 회사, 공용망처럼 한 IP 뒤에 여러 시청자가 있으면 정상 사용자가 걸린다.
- **공통 규칙의 본문 크기 검사**: 정상적인 큰 요청(업로드 등)이 걸릴 수 있다.
- **Bot Control, API Security, ATP**: 비용과 오탐 영향이 커서 코드 지원만 해 두고 기본은 끈다. 특히 시청 품질(QoE) 요청은 사람이 아니라 플레이어가 15초마다 자동으로 보내서 봇처럼 보인다. 이 문제는 다음 글에서 따로 다룬다.

## Count 상태를 코드로 관리하기

개념을 보여 주는 **단순화한 예시**다(실제 프로젝트 코드가 아니다). Terraform에서 관리형 규칙 그룹은 `override_action`으로 Count를 걸 수 있다.

```hcl
rule {
  name     = "AWSManagedRulesSQLiRuleSet"
  priority = 40

  override_action {
    count {}          # 이 그룹 안의 규칙이 Block이어도 Count로 동작
    # none {}         # Block 전환: 그룹 원래 동작을 그대로 적용
  }

  statement {
    managed_rule_group_statement {
      name        = "AWSManagedRulesSQLiRuleSet"
      vendor_name = "AWS"
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "sqli"
    sampled_requests_enabled   = false
  }
}
```

프로젝트의 규칙 코드에서 확인되는 방식은 다음과 같다(QoE 전용 규칙 기준).

- Block 여부를 결정하는 스위치가 **세 겹**이다. 규칙 종류별 Block 플래그, 기능 전체 `enabled`, 그리고 Web ACL 전체를 Count로 강제하는 `waf_count_only`. 규칙의 동작은 `!waf_count_only && block`일 때만 Block이고 나머지는 Count다.
- `waf_count_only`는 12월 2일 커밋에서 도입됐고(내가 작성한 커밋), 현재 설정은 `true`다. 실수로 Block 플래그가 켜져도 이 스위치 하나로 Web ACL 전체를 Count로 되돌릴 수 있다.
- 코드 이력을 보면 11월 26일에 다른 팀원이 관리형 규칙을 Block으로 전환한 커밋이 있고, 12월 2일에 위의 전체 Count 스위치가 들어갔다. 커밋 메시지에는 이유가 적혀 있지 않아서 여기서는 순서만 적는다.

한 가지 알아 둘 점이 있다. 현재 설정이 `waf_count_only = true`라서 기존 관리형 6종도 Count 상태다(설정 파일 기준이고 AWS 콘솔에서 직접 확인한 값은 아니다). 발표 자료의 "전부 Count"와 일치한다.

## 요청 수 제한 시험 (D-11)

플레이어 확인 경로에 **IP당 60초 120건** 제한 규칙을 두고 Count 모드에서 시험했다.

| 항목 | 내용 |
|---|---|
| 시험 | 초당 8건을 100초 동안 전송 (약 800건) |
| 결과 | 약 680건이 Count로 집계 (120건 초과분이 집계된 것) |
| 응답 | 전부 200. 실제 차단 없음 |
| 확인한 것 | Count 모드에서 규칙의 집계 동작 |
| **확인하지 못한 것** | Block 전환 시 실제 차단 동작과 안내 화면 |

자료가 이 숫자를 어떻게 해석하라고 적었는지가 중요하다. "공격 차단 건수가 아니다." Count 지표(CountedRequests)는 차단량이 아니라 **차단했다면 걸렸을 요청 수**일 뿐이다. 800 − 120 = 680이라는 계산이 맞게 나왔다는 점에서 규칙이 의도한 대로 세고 있다는 증거이지, 방어 성공의 증거가 아니다.

참고로 공식 문서 기준 rate-based 규칙은 IP 같은 키로 요청을 집계하고 범위 제한(scope-down)으로 대상을 좁힐 수 있으며, 기본 WCU가 2에 범위 제한 비용을 더한 값이다. 세부 동작은 아래 QoE 규칙 글에서 코드와 함께 본다.

## 관리자 경로

관리자 경로는 허용 IP를 별도 규칙으로 제한한다. 다만 발표 Q&A 메모에는 이 IP 규칙에 관리자 API 경로(`/api/v1/admin/*`)는 아직 넣지 않았다고 적혀 있다. 관리자 화면은 보호되고 관리자 API는 앱 권한 판단에만 의존하는 상태라는 뜻이다. 남은 과제로 기억해 둘 항목이다.

## 이 설계에서 의식한 것

1. **차단은 되돌리기 어렵다.** 정상 시청자가 방송 시작 시점에 막히면 그 순간은 되돌릴 수 없다. Count는 언제든 되돌릴 수 있다.
2. **측정 없이 임계값을 정하지 않는다.** 정상 트래픽의 기준선이 없는 상태에서 Block 임계값을 정하면 오탐이 난다. 그래서 먼저 세어 보는 것이다.
3. **상태를 정직하게 적는다.** "WAF 적용"이라고만 쓰면 방어하고 있는 것처럼 읽힌다. 발표와 이 글에서는 "Count로 배포 완료, Block 전환은 남음"이라고 적었다.

## 정리

- 관리형 규칙을 전부 Count로 배포하고, 로그로 오탐을 본 뒤, 영향이 적은 규칙부터 Block으로 옮기는 4단계로 설계했다.
- 규칙 12개 중 6개는 전환 대상, 3개는 계속 관찰, 3개는 기본 비활성이다.
- 요청 수 제한 시험은 Count 모드의 집계 동작만 확인했고 실제 차단은 확인하지 못했다.
- 코드에는 Web ACL 전체를 Count로 강제하는 스위치를 두어 실수로 인한 차단을 막았다.

## 참고 자료

- [AWS WAF - Rule action (Count)](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-action.html)
- [AWS WAF - Rate-based rule statement](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-rate-based.html)
- 프로젝트 자료: 최종 발표 자료 v0.57(WAF 및 보안 운영 정책, 부록 운영 시험 D-11), WAF 설계 문서와 Terraform 코드(WAF v1.6~v1.7, `waf_count_only`)
