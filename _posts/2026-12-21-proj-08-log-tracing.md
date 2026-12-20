---
title: "허용된 요청까지 기록하는 보안 로그와 요청 ID 추적 설계"
description: WAF가 허용한 요청도 남기는 이유, WAF 로그·CloudFront 로그·앱 감사 로그 3종을 요청 ID로 잇는 방법, 민감 헤더 마스킹과 보관 기준
series: centum-project
part: 2
order: 8
date: 2026-12-21 00:08:00 +0900
tags: [로그, 요청추적, WAF, CloudFront, 감사로그]
---

WAF를 Count로 켜고 나면 곧 "로그를 어떻게 볼 것인가"가 문제가 된다. 차단한 요청만 기록해서는 **탐지되지 않은 요청**을 알 수 없고, Count 상태에서는 아무것도 차단하지 않으니 로그가 곧 전부다. 그래서 보안 로그를 별도로 설계했다. 발표 자료의 한 문장이 설계 의도다. "WAF가 허용한 요청까지 기록하고 요청 ID로 3가지 로그를 연결해, 탐지되지 않은 요청도 사후에 추적할 수 있도록 설계했다."

## 3가지 로그와 각각의 질문

| 로그 | 답하는 질문 | 보관과 보호 |
|---|---|---|
| WAF 로그 | 어떤 규칙이 이 요청을 어떻게 판단했는가 | Authorization, Cookie, QoE 토큰 헤더 마스킹, 샘플 요청 비활성화, 30일 보관 |
| CloudFront 접근 로그 | 외부 요청이 최종적으로 어떻게 처리됐는가 | 요청 ID(`x-edge-request-id`) 보관, 민감 헤더 미기록 |
| 애플리케이션 감사 로그 | 앱 내부에서 권한 판단이 어떻게 이뤄졌는가 | 서비스 담당자가 구현, 민감 정보 제외 |

한 로그만으로는 답이 안 나온다. WAF는 "규칙에 안 걸렸다"까지만 안다. CloudFront 로그는 "403으로 응답했다"까지 안다. 그 403이 왜 났는지는 앱 안에서 일어난 권한 판단을 봐야 한다.

## 요청 ID로 잇기

```mermaid
flowchart LR
  A[1. WAF 통과<br/>허용된 요청도 기록] --> B[2. CloudFront 처리<br/>최종 결과 기록]
  B --> C[3. 요청 ID로 연결<br/>requestId ↔ x-edge-request-id]
  C --> D[4. 앱 감사 로그 확인<br/>권한이 왜 거부됐는가]
```

- WAF 로그의 요청 ID(`requestId`)와 CloudFront 로그의 `x-edge-request-id`를 키로 두 로그를 이어 붙인다.
- 공식 문서 기준으로 WAF 로그의 `requestId`는 "기반 호스트 서비스가 생성한 요청 ID"다. CloudFront 쪽 필드와의 대응은 발표 자료의 설계이고, 실제로 값이 일치하는지는 로그 샘플로 확인해야 한다.
- 이어서 앱 감사 로그에서 같은 요청을 찾는다.

### 예시: 이 연결이 하는 일

발표 자료의 예시는 이렇다. **WAF는 허용했는데 CloudFront에서 403이 났다면**, 요청 ID로 두 로그를 연결한 뒤 앱 감사 로그에서 일반 사용자가 관리자 API에 접근하려다 거부된 것인지 확인할 수 있다. 연결이 없으면 세 로그를 각각 보면서 시간대와 IP로 짐작해야 한다.

아래는 이 연결을 쓰는 조회의 **개념 예시**다(로그 저장소와 필드 이름은 실제 구성에 맞게 바꿔야 한다).

```sql
-- WAF 로그와 CloudFront 로그를 요청 ID로 조인 (예시)
SELECT w.requestid, w.action AS waf_action, w.terminatingruleid,
       c.sc_status AS cf_status, c.cs_uri_stem
FROM waf_logs w
JOIN cloudfront_logs c ON w.requestid = c.x_edge_request_id
WHERE c.sc_status = 403
  AND w.action = 'ALLOW'
  AND w.timestamp BETWEEN <시작> AND <끝>;
```

공식 문서의 WAF 로그 필드 중 분석에 쓰기 좋은 것은 다음과 같다.

| 필드 | 의미 |
|---|---|
| `action` | 최종 동작(허용, 차단 등) |
| `terminatingRuleId` | 요청을 끝낸 규칙. 끝낸 규칙이 없으면 `Default_Action` |
| `ruleGroupList` | 요청에 작용한 규칙 그룹과 매치 정보 |
| `nonTerminatingMatchingRules` | 요청을 끝내지 않고 매치한 규칙(Count 등). **Count 단계의 오탐 분석에 쓰는 핵심 필드** |
| `labels` | 규칙이 붙인 라벨(처음 100개까지 기록) |

Count 모드에서 어떤 요청이 어떤 규칙에 걸렸는지는 `nonTerminatingMatchingRules`로 볼 수 있다. 이 로그를 규칙별로 집계해 오탐 여부를 판단하는 것이 앞 글의 2단계다.

## 로그가 새로운 위험이 되지 않게: 마스킹

로그에 요청 헤더를 그대로 남기면 로그 자체가 가장 큰 유출 경로가 된다. 로그를 읽을 권한이 있는 누구나 세션 쿠키나 토큰을 볼 수 있기 때문이다.

- WAF 로그에서 **Authorization, Cookie, QoE 토큰 헤더를 마스킹**한다. QoE 쪽 코드에서는 `authorization`, `x-qoe-token` 헤더와 쿼리, 본문을 마스킹 처리하는 설정을 확인했다.
- **Sampled Requests(샘플 요청)를 끈다.** 공식 문서에 따르면 로그 가림 설정은 샘플링에 영향을 주지 않아서, 샘플에서 필드를 빼려면 데이터 보호 설정을 쓰거나 샘플링을 꺼야 한다.
- 공식 문서 기준으로 WAF 로그 설정에서 가릴 수 있는 필드는 URI 경로, 쿼리 문자열, 단일 헤더, HTTP 메서드이고 가려진 값은 `REDACTED`로 남는다. 가림은 지정한 구성 요소에만 적용된다. 헤더를 가려도 "헤더 전체"를 매치하는 규칙의 로그는 영향이 없을 수 있으므로 설정 후 실제 로그로 확인한다.
- CloudFront 로그는 민감 헤더를 기록하지 않는다. 앱 감사 로그는 민감 정보를 제외한다.

보안 로그는 "많이 남기는 것"과 "민감 값을 안 남기는 것"을 동시에 만족해야 한다. 요청 ID로 이을 수 있으면 헤더 값을 남기지 않아도 추적에는 문제가 없다.

## 보관 기간과 비용

- WAF 로그는 **30일** 보관한다. 길수록 사후 조사 범위는 넓어지지만 비용이 계속 쌓인다(Series 1, FinOps 글).
- 비용 산정서에는 관제 릴레이, CloudWatch, WAF 로그를 합친 항목이 있고(약 100GB, 30GB 가정), WAF ACL·규칙·요청 검사는 월 약 1,490만 요청 기준 추정치로 들어 있다. 모두 가정값이다.
- 공식 문서는 WAF 로그 전달이 **최선 노력(best effort)** 이어서 항상 100%가 아닐 수 있다고 안내한다. 법적 증거 수준의 완전성이 필요한 용도에는 맞지 않는다는 뜻이고, 이 프로젝트의 용도(오탐 분석과 사후 추적)에서는 그 한계를 알고 쓰는 것이다.

## 이 설계에서 의식한 것

1. **차단 로그만으로는 부족하다.** Count 단계에서 가장 필요한 정보가 "차단하지 않은 요청이 어떤 규칙에 걸렸는가"다.
2. **로그끼리 이어져야 쓸모가 있다.** 공통 키(요청 ID)를 먼저 정하고 각 로그가 그 키를 남기게 했다.
3. **로그의 책임을 나눴다.** 외부 요청은 WAF와 CloudFront 로그가, 앱 내부 권한 판단은 서비스 담당자가 구현하는 감사 로그가 맡는다. 앱 감사 로그는 보안 설계자가 직접 만들 수 없는 영역이어서, 남겨야 할 내용(권한 판단 결과, 민감 정보 제외)을 합의하는 일이 필요했다.
4. **로그 자체를 보호한다.** 마스킹과 보관 기간, 접근 권한도 설계의 일부다.

## 정리

- WAF, CloudFront, 앱 감사 로그 3종이 각각 다른 질문에 답한다. 허용된 요청도 기록해서 탐지되지 않은 요청을 추적한다.
- 요청 ID(`requestId` ↔ `x-edge-request-id`)로 로그를 잇고, 앱 감사 로그에서 권한 거부의 이유를 확인한다.
- 민감 헤더는 마스킹하고 샘플 요청을 끄며 30일 보관한다.
- 요청 ID 대응은 설계 기준이고, 실제 필드 일치 여부와 앱 감사 로그의 구현 범위는 운영 단계에서 확인할 항목이다.

## 참고 자료

- [AWS WAF - Log fields](https://docs.aws.amazon.com/waf/latest/developerguide/logging-fields.html)
- [AWS WAF - Managing logging (redaction, filtering)](https://docs.aws.amazon.com/waf/latest/developerguide/logging-management.html)
- 프로젝트 자료: 최종 발표 자료 v0.57(부록 보안 로그 수집과 요청 추적), WAF 설계 문서의 로그 마스킹 설정
