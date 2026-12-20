---
title: "보안을 4개 계층으로 나눈 이유와 Well-Architected 대응표"
description: Edge, Network, Identity, Data 4계층 설계와 AWS Well-Architected 보안 원칙 7개에 대한 대응 현황, 아직 적용하지 못한 항목
series: centum-project
part: 2
order: 3
date: 2026-12-21 00:03:00 +0900
tags: [보안설계, 4계층, WAF, IAM, Well-Architected]
---

보안 설계를 시작할 때 가장 먼저 정한 것은 **보안을 특정 서비스 하나에 맡기지 않는다**는 기준이었다. WAF만 두면 WAF가 뚫린 순간 끝이고, 권한 설계만 잘해도 외부 요청은 그대로 들어온다. 그래서 외부 진입점부터 데이터까지 계층으로 나눴다.

## 4개 계층

| 계층 | 구성 | 막으려는 위험 |
|---|---|---|
| **Edge** | CloudFront, WAF | 악성·과다 요청이 원본까지 그대로 도달 |
| **Network** | VPC Origin, Private Subnet, SG, NACL | 공개 진입점을 통한 내부 자원 직접 접근 |
| **Identity** | IAM, MFA, 권한 분리, Pod Identity | 과도한 권한과 장기 자격 증명의 유출 |
| **Data** | KMS, Secrets Manager, Signed Cookie | 저장 데이터, 비밀값, 영상의 무단 열람 |

```mermaid
flowchart TD
  R[외부 요청] --> E[Edge<br/>CloudFront · WAF]
  E --> N[Network<br/>VPC Origin · Private Subnet · SG · NACL]
  N --> I[Identity<br/>IAM · MFA · Pod Identity]
  I --> D[Data<br/>KMS · Secrets Manager · Signed Cookie]
```

각 계층은 앞 계층이 뚫렸을 때를 가정하고 만들었다. 예를 들어 DB에는 앱의 보안그룹에서 온 연결만 허용하는데, 이건 WAF가 완벽하다는 전제 없이도 성립하는 규칙이다.

### 설계의 두 가지 축

1. **단일 진입점 + 주체별 권한 분리.** HTTP 요청은 CloudFront와 WAF 한 곳으로 모으고(WAF 정책을 CloudFront 한 곳에만 둬서 중복 정책을 피했다), 권한은 쓰는 주체(사람, 파이프라인, 워크로드)별로 나눴다.
2. **정상 사용자 보호.** 발표 자료의 WAF 정책 첫 문장이 "정상 시청자를 막지 않으면서 외부 요청을 통제하는 것이 기준이었다"이다. 시청자가 한꺼번에 몰리면 정상 요청도 보안 규칙에 걸릴 수 있어서, 차단보다 관측을 먼저 하는 순서를 잡았다(WAF 글).

### 진입점이 두 곳이라는 점

HTTP 경로는 CloudFront+WAF 한 곳이지만, LIVE 송출(RTMPS)은 TCP라서 전용 Public NLB를 쓴다. NLB에는 WAF를 붙일 수 없다. 발표 부록은 이를 이렇게 처리했다고 적었다. 송출 키 해시를 검증하고, 같은 키로 중복 송출하면 409로 거부해서 위험을 줄인다. 즉 "모든 진입점에 WAF"가 아니라 **진입점 특성에 맞는 통제**를 따로 둔 구조다.

## Well-Architected 보안 원칙 대응표

AWS Well-Architected의 보안 원칙 7가지에 CENTUM의 대응을 맞춰 봤다. 발표 부록의 표를 정리한 것이다.

| 원칙 | CENTUM의 대응 | 상태(자료 기준) |
|---|---|---|
| 1. 강력한 자격 증명 기반 | 팀원 전원 MFA, 장기 Access Key 0개, 파이프라인 작업별 Role, 워크로드 서비스별 Pod Identity Role | 적용 |
| 2. 추적 가능성 확보 | 외부 요청은 WAF·CloudFront 로그, 앱 내부 권한 판단은 감사 로그 | 적용 |
| 3. 모든 계층의 보안 적용 | Edge의 WAF, 서로를 참조하는 보안그룹, 서브넷 경계의 NACL, Private Subnet | 적용 |
| 4. 보안 자동화 | 보안 정책을 Terraform 코드로 관리, CI에서 이미지 취약점 검사 후 통과분만 발행 | 적용 |
| 5. 전송·저장 데이터 보호 | 전송 구간 TLS, 저장 데이터 KMS, 비밀값 Secrets Manager, 영상 Signed Cookie | 적용 |
| 6. 사람의 직접 접근 최소화 | 운영자는 공인 IP 없이 SSM으로만 접근, DB는 앱 보안그룹에서 온 연결만 수신 | 적용 |
| 7. 이벤트 대응 준비 | AWS Health 이벤트와 DLQ 적재 메시지를 Slack으로 알림 | 적용 |

"적용"은 설계와 구성이 있다는 뜻이다. **운영 환경에서 검증이 끝났다는 뜻이 아니다.** 같은 부록에는 이 표 바로 아래에 채우지 못한 항목을 따로 적었다.

### 아직 채우지 못한 항목

| 항목 | 이유와 계획 |
|---|---|
| 운영 인력 권한 | 교육 환경이라 관리자 권한이 기본이다. 운영 단계에서 업무별 Role로 전환 |
| 계정 분리 | 제공된 환경이 단일 계정이라 OU나 SCP 대신 권한 정책으로 대신했다 |
| WAF Block 전환 | 운영 단계에서 오탐을 확인하면서 전환 |
| Permissions Boundary, PassRole 제한 | 미적용 |

이 목록을 숨기지 않고 대응표 옆에 같이 놓은 것이 이 보안 설계에서 가장 의식한 부분이다. 마지막 글(보안 격차 정리)에서 이 항목들을 다시 정리한다.

## Data 계층 한 줄씩

| 대상 | 방법 |
|---|---|
| 전송 구간 | TLS |
| 저장 데이터 | KMS 암호화 |
| 비밀값 | Secrets Manager. 앱은 External Secrets가 네임스페이스별로 지정된 항목만 읽는다 |
| 영상 접근 | Signed Cookie. 서명 쿠키 호스트가 맞지 않으면 403이 나는 것을 dev 시험에서 확인했다(www·stage 도메인에서 라이브 영상 등 403, 수정은 기록 시점에 배포 전) |

## 정리

- 보안을 Edge, Network, Identity, Data 4계층으로 나눠 한 곳이 뚫려도 다음 계층에서 막히도록 했다.
- 진입점이 둘(HTTP와 RTMPS)이라 진입점별로 통제를 다르게 뒀다.
- Well-Architected 7원칙 표에 "적용"만 쓰지 않고, 못 채운 항목을 같이 적었다.
- 다음 글에서 Identity 계층부터 자세히 본다.

## 참고 자료

- [AWS Well-Architected - Security pillar: Design principles](https://docs.aws.amazon.com/wellarchitected/latest/security-pillar/design-principles.html)
- [Amazon CloudFront - VPC origins](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-vpc-origins.html)
- 프로젝트 자료: 최종 발표 자료 v0.57(보안 아키텍처 및 접근 제어, 부록 Well-Architected 대응)
