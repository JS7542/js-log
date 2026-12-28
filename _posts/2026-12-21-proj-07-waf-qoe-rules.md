---
title: "QoE 수집 경로를 위한 WAF 전용 규칙 8개 설계 (WAF v1.7)"
description: 정상 시청자가 보내는 품질 데이터가 일반 규칙에 걸리는 문제, 토큰과 이벤트를 나눈 전용 규칙 8개, Terraform 구현 구조, 3겹 스위치와 plan 검증, 켜기 전에 맞춰야 할 것
series: centum-project
part: 3
order: 17
date: 2026-12-21 00:07:00 +0900
tags: [WAF, QoE, Terraform, rate-based, 보안설계]
---

이 프로젝트의 WAF 설계에서 가장 오래 따져 본 부분이 시청 품질(QoE) 수집 경로였다. QoE는 플레이어가 버퍼링과 지연 데이터를 주기적으로 서버에 보내는 구조라서, 공격이 아닌 정상 이용만으로도 요청량이 크게 늘어난다. 일반 API와 같은 기준으로 요청 수를 제한하면 시청자가 몰리는 시간대에 정상 데이터 수집까지 막힌다. 반대로 이 경로를 검사에서 통째로 빼면 외부 요청이 무검사로 들어온다. 둘 사이의 답이 WAF v1.7이다.

미리 밝혀 둘 게 있다. 아래 숫자는 확정값이 아니라 후보값이다. 이 규칙은 Count부터 켜도록 만들어져 있고, 이 글은 설계와 코드가 이렇게 되어 있다는 설명이지 운영에서 검증됐다는 얘기가 아니다.

## 문제: 정상 트래픽이 봇처럼 보인다

피크 5,000명이 15초마다 전송하면 평균 약 333 RPS다. 한 IP를 1,000명이 공유하는 학교나 회사 환경에서는 단일 IP에서 분당 약 4,000회가 나간다. 설계 문서의 2만 명 기준으로는 2만 × 2시간 ÷ 15초 = 정기 전송 960만 건이고 평균 약 1,333 RPS다.

사람이 클릭해서 생기는 요청이 아니라 플레이어가 자동으로 15초마다 보낸다. 일반 API 한도나 Bot Control 같은 규칙은 이 패턴을 공격으로 볼 수 있다. 수집이 끊기면 버퍼링과 지연을 감지하지 못해서 장애 판단의 근거 자체가 사라진다.

## 접근: 통째로 허용하지 않고 전용 규칙을 더한다

기존 관리형 검사와 서버의 자체 검증은 그대로 둔다. QoE의 정확한 경로만 일반 요청 수 제한 같은 몇 가지 규칙에서 제외하고, 대신 QoE 요청의 특성(양, 크기, 형식)에 맞춘 전용 규칙을 더한다. 활성화는 Count부터 시작한다.

## 규칙 8개: 엔드포인트 2종 × 검사 4종

엔드포인트는 토큰 발급·갱신과 이벤트 수집이다. 토큰은 재생을 시작하거나 갱신할 때만 호출되고 이벤트는 15초마다 호출되니 한도가 다르다.

| 규칙 이름 | 우선순위 | 걸리는 조건 |
|---|---|---|
| `rate-qoe-token` | 7600 | 토큰 발급+갱신 합산, IP당 60초에 300회 초과 |
| `contract-method-qoe-token` | 7601 | POST·OPTIONS 외 메서드 |
| `contract-body-qoe-token` | 7602 | 본문 4,096 bytes 초과 |
| `contract-content-qoe-token` | 7603 | POST인데 `application/json`이 아님 |
| `rate-qoe-events` | 7610 | IP당 60초에 6,000회 초과 |
| `contract-method-qoe-events` | 7611 | POST·OPTIONS 외 메서드 |
| `contract-body-qoe-events` | 7612 | 본문 8,192 bytes 초과 |
| `contract-content-qoe-events` | 7613 | POST인데 `application/json`이 아님 |

숫자는 모두 설계 문서상 후보값이다. OPTIONS는 CORS 사전 요청을 위해 `allow_options`일 때만 허용한다. 이벤트 수집은 배치로 보내기 때문에 본문 한도가 토큰보다 크다(8KB와 4KB).

## 구현: 새 Web ACL이 아니라 기존 것에 더한다

새 Web ACL은 만들지 않았다. 기존 CloudFront용 Web ACL에 변수 `waf_v17_qoe` 하나로 규칙 8개를 덧붙인다. 같은 폴더의 기존 `dynamic "rule"` 블록을 그대로 재사용하고, 규칙을 새로 짜는 대신 `locals`의 맵에 QoE 항목만 합쳐 넣는 방식이다. 이 틀 덕분에 12월 8일에 추가된 플레이어 확인 API 규칙(IP당 120회/분)도 같은 구조로 만들어졌다.

아래는 구조를 보여 주는 단순화한 예시다. 실제 프로젝트 코드가 아니며 경로는 예시값이다.

```hcl
locals {
  qoe_classes = {
    "qoe-token" = {
      path_regex = "^(/api/v1/qoe/token|/api/v1/qoe/token/refresh)/?$"
      limit      = 300
      priority   = 7600
      max_body   = 4096
    }
    "qoe-events" = {
      path_regex = "^/api/v1/qoe/events/?$"
      limit      = 6000
      priority   = 7610
      max_body   = 8192
    }
  }
  # 기존 규칙 맵에 합친다. 규칙 생성 코드(dynamic "rule")는 그대로 재사용한다.
  waf_rate_rules = merge(var.waf_v14.rate_rules, local.qoe_rates)
}

# 요청 수 제한: IP 기준 60초 창, 정확한 경로에만 적용
rate_based_statement {
  aggregate_key_type    = "IP"
  evaluation_window_sec = 60
  limit                 = each.value.limit
  scope_down_statement {
    regex_match_statement {
      regex_string = each.value.path_regex
      field_to_match { uri_path {} }
      text_transformation { priority = 0 type = "URL_DECODE" }
      text_transformation { priority = 1 type = "NORMALIZE_PATH" }
      text_transformation { priority = 2 type = "LOWERCASE" }
    }
  }
}
```

### 경로를 정확히 맞추는 이유

경로는 접두사가 아니라 정확한 경로와 끝 슬래시 하나만 허용한다. 경로 뒤에 글자를 더 붙인 변형(`...-extra`)이나 하위 경로는 걸리지 않는다. 비교하기 전에 `URL_DECODE → NORMALIZE_PATH → LOWERCASE` 변환을 거치는데, `%2F`, `//`, 대문자로 규칙을 우회하려는 시도를 줄이기 위해서다.

변수 검증식은 소문자로 고정된 경로 형식(48자 이하)만 받고, 토큰 경로는 1~3개까지, 토큰과 이벤트 경로의 중복은 금지한다. 공식 문서 기준으로 rate-based 규칙은 IP 같은 키로 요청을 집계하고 `scope-down`으로 대상을 좁히며, 기본 WCU가 2이고 범위 제한식의 비용이 더해진다. 토큰 발급과 갱신은 정규식 하나로 묶었기 때문에 카운터를 공유한다(합산 300).

## 안전장치: 스위치 3겹과 plan 단계 검증

규칙이 실제로 Block하려면 세 조건이 모두 맞아야 하고, 하나라도 어긋나면 Count다. `waf_v17_qoe.enabled`(기본 false)가 false면 QoE 규칙과 예외가 하나도 생성되지 않는다. `block_token_rate`, `block_events_rate`, `block_methods`, `block_bodies`, `block_content_type`은 모두 기본 false이고 규칙 종류별로 Block 전환을 정한다. `waf_count_only`(기본 false, Count로 고정하려면 true)는 Web ACL 전체의 차단을 Count로 강제한다. 규칙의 동작은 `!waf_count_only && block`일 때만 Block이다.

`terraform plan` 단계에서는 Web ACL의 `lifecycle.precondition`이 아래를 검사하고, 어기면 적용 자체가 실패한다.

1. `enabled = true`이면 `reviewed_contract = true`여야 한다(경로와 클라이언트 계약을 사람이 검토했다는 표시).
2. Block 플래그가 하나라도 true이면 `reviewed_block_tests = true`여야 한다.
3. 기존 일반 rate 규칙 중 QoE 경로와 겹치는 것을 코드가 자동으로 계산하고, 제외 목록(`exclude_rate_keys`)과 정확히 같아야 한다. 빠뜨려도, 더 넣어도 실패한다.
4. 규칙 이름이 기존 키와 겹치면 안 된다. ATP 로그인 경로와 같은 경로를 QoE로 지정할 수 없다.
5. 우선순위는 중복 금지, 직접 rate 규칙은 10개 이하(AWS 한도)다.

사람의 확인(검토 완료 표시)을 코드의 필수 조건으로 만든 것이 이 설계의 특징이다. "켜기 전에 확인했겠지"를 믿지 않고, 확인했다고 적지 않으면 적용이 안 되게 했다. 롤백은 두 단계로 정리했다. 오탐이 나면 그 규칙의 Block 플래그만 false로 돌리고, 전체를 되돌리려면 `enabled = false`로 이전 버전(v1.6) 범위로 돌아간다.

## 무엇을 제외하고 무엇을 유지하는가

제외하는 건 세 가지다. 겹치는 기존 일반 rate 규칙(`exclude_rate_keys`로 지정)은 범위 제한을 "원래 경로이면서 QoE 경로가 아닌 것"으로 바꿔서 QoE만 뺀다. Bot Control과 API Security도 범위 제한에 "QoE 경로가 아님"을 더하는 식으로 뺀다.

나머지는 QoE 경로에서도 그대로 적용된다. 관리형 기본 6종(IP 평판, Common, KnownBadInputs, SQLi, Linux, POSIX. 코드 이름은 Unix), Anti-DDoS와 익명 IP(Count), host/admin/label 등 v1.6 계약 규칙, ATP 로그인 경로가 그렇다. QoE 경로를 `Allow`로 통째로 열지는 않는다. 테스트가 `edge.tf` 안에 기본 동작 말고 `allow {}`가 없는지 확인한다. 제외 처리는 건당 약 33 WCU를 더 쓰는 것으로 추정해서 전체 용량 계산(상한 2,500)에 넣었다.

## WAF가 하는 일과 서버가 하는 일

발표 슬라이드에는 "POST와 JSON 형식 검사, Origin 검사"라고 적혀 있는데, 코드를 읽어 보면 역할이 나뉘어 있다.

| 검사 | 하는 곳 | 실제 구현 |
|---|---|---|
| 메서드 | WAF | `^(OPTIONS\|POST)$`에 안 맞으면 매치 |
| 본문 크기 | WAF | `size_constraint_statement` GT 4,096/8,192, 검사 한도를 넘는 본문도 위반 처리 |
| JSON 형식 | WAF (헤더만) | POST의 `content-type` 헤더가 `application/json`인지만 본다. 본문 JSON을 파싱하지 않는다 |
| JSON 구조·필드 | 수집 서버 | 이벤트 1~100건 봉투, 이벤트별 개별 검증, 틀리면 422 |
| Origin(브라우저 출처) | 수집 서버 | WAF 규칙이 아니라 서버의 CORS 허용 목록으로 처리 |
| 토큰 서명·만료 | 수집 서버 | 서명과 만료, 세션 정보를 서버에서 검증. WAF는 토큰 서명을 검증하지 않는다 |
| 토큰 로그 노출 | WAF 로그 설정 | 인증·토큰 헤더와 쿼리·본문을 로그에서 마스킹, 샘플 요청 끔 |

WAF는 요청량과 겉모양(메서드, 크기, 헤더)만 본다. 가짜 토큰을 막는 건 서버의 일이다. 발표 슬라이드의 "Origin 검사"와 "JSON 형식 검사"가 WAF 규칙처럼 읽힐 수 있어서 책임이 어디 있는지를 여기에 따로 적었다. 원본 서버 직접 접근을 막으려고 CloudFront가 붙이는 비밀 헤더 검증은 또 다른 이야기다.

## 임계값의 근거와 한계

이벤트의 분당 6,000회는 공유 IP 1,000명 환경의 분당 약 4,000회에 여유를 둔 값이다. 설계 문서의 2만 명 기준(1,333 RPS)보다 보수적이라고 발표 부록에 적혀 있다. 토큰의 분당 300회는 설계 문서에 별도 산출식이 없다. "후보값"이라고만 되어 있고, 공유 IP에 토큰 발급이 몰렸을 때 정상 시청자를 막지 않는지 확인이 필요하다.

IP 기준 제한은 근사치다. NAT 공유 IP에서는 오탐이 나고 IP를 분산한 공격에는 약하다. 이를 보완하려고 앱 쪽에도 세션 단위 제한을 두는 방안을 함께 설계했다. WAF 요청 기본 요금은 범위 제한으로 줄지 않으므로 규칙, WCU, 로그 비용은 계정 계약 기준으로 산정하기로 했다.

## 켜기 전에 맞춰야 할 것

가장 큰 건 경로 계약이다. 규칙에 들어간 경로는 설계 시점의 예시값이라서, 실제로 구현된 API의 경로와 맞춘 뒤에 켜야 한다. 실제 경로는 공개 글이라 적지 않는다. 변수 검증식이 정해진 형식의 고정 경로만 받도록 되어 있어서, 실제 경로 형식이 다르면 경로 계약과 검증식을 함께 고쳐야 한다.

규칙 설계와 CloudFront 쪽 수집 경로 추가는 서로 다른 담당의 작업으로 따로 들어갔다. 경로, 헤더, 한도 같은 영역 사이 계약을 문서로 먼저 맞추지 않으면 이런 어긋남이 생긴다. 저장소의 테스트는 Terraform을 실행하는 게 아니라 소스 문자열을 확인하는 회귀 테스트다. 그래서 "테스트 통과"를 설계 검증이라고 말하지 않았다.

정책 코드는 준비해 두고, 실제 수집 경로가 확정되면 Count부터 켠다는 순서로 설명하는 게 정확하다.

## 차단하지 못한 것을 찾으려면

QoE 요청은 정상인데 봇처럼 보이니 일반 규칙과 분리했다. 통째로 허용하지 않고 전용 규칙 8개(2종 × 4종)를 더했고, 겹치는 일반 규칙만 정확한 경로에서 제외했다. 스위치 3겹과 plan 단계의 `precondition`으로 확인 없이 켜지는 일을 막았다. WAF는 양과 겉모양만 보고 토큰 서명, Origin, JSON 구조는 서버가 본다. 임계값은 후보값이니 켜기 전에 실제 경로와 계약을 맞춰야 한다. 요청 하나를 따라가는 로그 추적 설계가 이어진다.

## 참고 자료

- [AWS WAF - Rate-based rule statement](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-rate-based.html)
- [AWS WAF - Rule action (Count)](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-action.html)
- 프로젝트 자료: WAF v1.7 Terraform 코드와 설계 문서(2026-11-30 커밋), `waf_count_only` 도입 커밋(2026-12-02), 최종 발표 자료 v0.57(QoE 수집을 고려한 WAF 보안 정책, 부록 QoE 전용 보안 규칙)
