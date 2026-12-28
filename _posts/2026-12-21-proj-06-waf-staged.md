---
title: "WAF를 Count부터 켠 이유: 단계적 Block 전환 설계"
description: 관리형 규칙 전체를 Count로 배포하고 로그로 오탐을 본 뒤 하나씩 Block으로 옮기는 4단계, 규칙 12개의 분류, 요청 수 제한 시험 결과와 한계
series: centum-project
part: 3
order: 16
date: 2026-12-21 00:06:00 +0900
tags: [WAF, Count, Block, 오탐, 관리형규칙]
---

WAF는 보안 설계에서 가장 눈에 띄는 부분이지만 정상 사용자를 가장 쉽게 막는 부분이기도 하다. 라이브 방송이 시작되면 시청자가 한꺼번에 몰리고, 그 트래픽이 규칙에 걸려 막히면 그대로 서비스 장애다. 그래서 WAF 정책의 기준을 "공격을 막는 것"과 "정상 시청자를 막지 않는 것" 두 가지로 잡고, 순서는 관측 먼저, 차단은 나중으로 정했다.

## Count는 무엇을 하나

AWS WAF의 규칙 동작(action)에는 Allow, Block, Count 등이 있다. 공식 문서 기준으로 Count는 요청을 허용하거나 차단하지 않고 평가를 계속 이어 간다. 해당 규칙에 걸린 요청이 몇 건인지는 지표와 로그에 남는다. 차단했다면 걸렸을 요청을 실제 영향 없이 볼 수 있다는 뜻이다.

## 4단계 적용 전략

1단계는 관리형 규칙을 전부 Count로 배포하는 것이다. 차단 없이 기록만 남고, 기록이 제대로 남는지 확인한다. 2단계에서는 WAF 로그로 규칙별로 걸린 요청과 오탐을 확인해 정상 요청에 미치는 영향을 잰다. 3단계는 오탐이 없는 규칙부터 하나씩 Block으로 전환하는 것으로, 전환 전에 규칙별 영향을 분석한다. 4단계는 공유 IP나 대용량 요청에 영향을 줄 수 있는 규칙을 계속 Count로 관찰하는 것이다.

```mermaid
flowchart LR
  A[1. 전부 Count로 배포] --> B[2. 로그로 규칙별 걸린 요청 확인]
  B --> C{오탐이 있는가}
  C -- 없음 --> D[3. 해당 규칙만 Block]
  C -- 있음 --> E[4. Count 유지, 계속 관찰]
  D --> B
```

이 프로젝트에서는 이 절차를 정의하고 1단계(관리형 규칙을 Count로 배포)까지 구성했다. 실제 Block 전환 시점은 운영 환경의 로그를 보고 결정한다.

## 규칙 12개를 세 갈래로

Block 전환 대상은 6개다. IP 평판, 공통 규칙(Common), 알려진 악성 입력(KnownBadInputs), SQL Injection, Linux, POSIX가 해당하고 오탐 영향이 적은 것부터 옮긴다. 계속 Count로 두는 건 3개로 Anti-DDoS(LOW), 익명 IP, 공통 규칙의 본문 크기 검사다. 공유 IP와 정상 대용량 요청에 영향을 줄 수 있어서다. 나머지 3개(Bot Control, API Security, ATP)는 기본 비활성이고, 필요하면 켜되 켤 때도 Count부터 시작한다. ATP는 코드만 지원한다.

계속 Count로 두는 쪽의 이유가 이 설계의 핵심이다. 익명 IP나 Anti-DDoS는 학교, 회사, 공용망처럼 한 IP 뒤에 여러 시청자가 있으면 정상 사용자가 걸린다. 공통 규칙의 본문 크기 검사는 정상적인 큰 요청(업로드 등)이 걸릴 수 있다. Bot Control, API Security, ATP는 비용과 오탐 영향이 커서 코드 지원만 해 두고 기본은 끈다. 특히 시청 품질(QoE) 요청은 사람이 아니라 플레이어가 15초마다 자동으로 보내서 봇처럼 보인다. 이 문제는 다음 글에서 따로 다룬다.

## Count 상태를 코드로 관리하기

개념을 보여 주는 단순화한 예시다(실제 프로젝트 코드가 아니다). Terraform에서 관리형 규칙 그룹은 `override_action`으로 Count를 걸 수 있다.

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

프로젝트의 규칙 코드(QoE 전용 규칙 기준)에서 Block 여부를 정하는 스위치는 세 겹이다. 규칙 종류별 Block 플래그, 기능 전체 `enabled`, 그리고 Web ACL 전체를 Count로 강제하는 `waf_count_only`다. 규칙의 동작은 `!waf_count_only && block`일 때만 Block이고 나머지는 Count다. `waf_count_only`는 12월 2일 커밋에서 도입했다. 실수로 Block 플래그가 켜져도 이 스위치 하나로 Web ACL 전체를 Count로 되돌릴 수 있다.

## 요청 수 제한 시험

플레이어 확인 경로에 IP당 60초 120건 제한 규칙을 두고 Count 모드에서 시험했다. 초당 8건을 100초 동안 전송했으니 약 800건이고, 약 680건이 Count로 집계됐다. 120건을 넘은 분량이 집계된 것이다. 응답은 전부 200이었고 실제 차단은 없었다. 확인한 건 Count 모드에서 규칙의 집계 동작이다.

발표 자료는 이 숫자를 이렇게 해석한다. "공격 차단 건수가 아니다." Count 지표(CountedRequests)는 차단량이 아니라 차단했다면 걸렸을 요청 수일 뿐이다. 800 − 120 = 680이 맞게 나왔다는 건 규칙이 의도한 대로 세고 있다는 증거이지, 방어에 성공했다는 증거가 아니다.

참고로 공식 문서 기준 rate-based 규칙은 IP 같은 키로 요청을 집계하고 범위 제한(scope-down)으로 대상을 좁힐 수 있으며, 기본 WCU가 2에 범위 제한 비용을 더한 값이다. 세부 동작은 다음 글에서 코드와 함께 본다.

## 사용자가 한정된 경로

관리자 화면처럼 쓰는 사람이 정해진 경로는 허용 IP를 별도 규칙으로 제한하는 방식을 쓴다. 어떤 경로를 어떤 규칙으로 묶었는지는 공개 글이라 적지 않는다.

## 이 설계에서 의식한 것

차단은 되돌리기 어렵다. 정상 시청자가 방송 시작 시점에 막히면 그 순간은 되돌릴 수 없지만, Count는 언제든 되돌릴 수 있다. 측정 없이 임계값을 정하지 않는 것도 같은 이유다. 정상 트래픽의 기준선이 없는 상태에서 Block 임계값을 정하면 오탐이 나고, 그래서 먼저 세어 본다.

마지막은 상태를 정직하게 적는 것이다. "WAF 적용"이라고만 쓰면 방어하고 있는 것처럼 읽힌다. 발표 자료에는 "Count로 배포, Block 전환은 운영 단계"처럼 상태를 구분해 적었다.

## 예외가 필요한 트래픽

관리형 규칙을 전부 Count로 배포하고, 로그로 오탐을 본 뒤, 영향이 적은 규칙부터 Block으로 옮기는 4단계로 설계했다. 규칙 12개 중 6개는 전환 대상, 3개는 계속 관찰, 3개는 기본 비활성이다. 요청 수 제한 시험은 Count 모드의 집계 동작을 확인한 것이고 방어 성과를 뜻하지 않는다. 코드에는 Web ACL 전체를 Count로 강제하는 스위치를 두어 실수로 인한 차단을 막았다. QoE 요청처럼 봇으로 보이는 정상 트래픽을 위한 규칙은 이어서 본다.

## 참고 자료

- [AWS WAF - Rule action (Count)](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-action.html)
- [AWS WAF - Rate-based rule statement](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-rate-based.html)
- 프로젝트 자료: 최종 발표 자료 v0.57(WAF 및 보안 운영 정책, 부록 운영 시험), WAF 설계 문서와 Terraform 코드(WAF v1.6~v1.7, `waf_count_only`)
