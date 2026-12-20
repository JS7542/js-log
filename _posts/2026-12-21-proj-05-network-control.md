---
title: "네트워크 접근 제어: 라우팅, 보안그룹, NACL의 역할 나누기"
description: Public/App/DB 서브넷별 라우팅, VPC Origin으로 공개 ALB 없애기, 보안그룹 참조 방식, NACL을 서브넷 경계로만 쓴 이유, Flow Logs로 차단 확인하기
series: centum-project
part: 2
order: 5
date: 2026-12-21 00:05:00 +0900
tags: [네트워크보안, VPC, 보안그룹, NACL, VPCOrigin, FlowLogs]
---

Network 계층의 목표는 단순했다. **내부 자원이 인터넷에서 직접 닿지 않게 하고, 필요한 통신만 열어 둔다.** 이를 위해 라우팅 테이블, 보안그룹, NACL이 각각 다른 일을 하도록 역할을 나눴다. 교육과정 Part 1에서 배운 도구들을 실제 설계에 어떻게 쓰는지의 사례이기도 하다.

## 역할 분담

발표 자료의 표를 정리하면 다음과 같다.

| 계층 | 대상 | 제어 기준 | 설계 의도 |
|---|---|---|---|
| Route Table | Public 서브넷 | IGW로 나가는 기본 경로 | 인터넷 구간을 분리 |
| Route Table | Private App 서브넷 | NAT Gateway 경유 아웃바운드 | 외부에 직접 노출하지 않고 통신 |
| Route Table | Private DB 서브넷 | 인터넷·NAT 기본 경로 없음 | 외부로 나가는 길 자체를 만들지 않음 |
| VPC Origin | 내부 ALB | CloudFront에서만 비공개 원본으로 연결 | 공개 ALB를 두지 않음 |
| Security Group | 내부 ALB, EKS | 앞 단계 보안그룹을 참조해 허용(상태 기반) | IP 대역이 아니라 주체 기준 |
| Security Group | Aurora 5432, Valkey 6379 | 앱 보안그룹에서 온 연결만 허용 | 데이터 계층 직접 접근 차단 |
| Security Group | GitLab | SSM 세션을 거친 내부 ALB 8443만 허용 | 공인 IP 없이 운영자 접근 |
| NACL | Private App·DB 서브넷 | 서브넷 단위 비상태 기반 허용·거부 | 보안그룹과 이중 통제 |

한 문장으로 줄이면 **라우팅은 경로, 보안그룹은 리소스, NACL은 서브넷 단위의 통신**을 제어한다.

## 1. 라우팅: 길이 없으면 갈 수 없다

가장 강한 통제는 규칙이 아니라 **길을 없애는 것**이다. DB 서브넷에는 인터넷이나 NAT로 향하는 기본 경로(`0.0.0.0/0`)를 두지 않았다. 설령 DB가 침해돼도 바깥으로 데이터를 보내는 경로가 라우팅 수준에서 없다. 앱에서 DB로 가는 경로는 VPC 내부의 `local` 경로로 충분하다(Series 1, Part 1 라우팅 글).

앱 서브넷의 외부 호출(결제, 소셜 로그인, 사업자번호 조회 같은 외부 API)은 NAT Gateway를 거친다. NAT는 AZ-a, AZ-b에 하나씩 두고 각각 EIP를 붙여서, **출발지 주소가 두 개로 고정**된다. 외부 서비스에 이 두 주소를 등록할 수 있고, 밖에서 이 주소로 들어올 수는 없다. 발표 Q&A 메모는 한 AZ가 멈춰도 나가는 길이 남도록 두 개를 뒀다고 적었다.

> 비용 산정서에는 확인된 설계 변경으로 "서브넷 9 → 11개, NAT 3 → 2개"가 적혀 있다. 3AZ 중 NAT는 2곳이라는 뜻이다. 구성도의 NAT 경로 표기를 운영 단계에서 갱신해야 한다는 항목도 남은 과제 표에 있다.

## 2. VPC Origin: 공개 ALB를 없앤다

API는 CloudFront → VPC Origin → 내부 ALB로 들어온다. 공식 문서 기준으로 VPC Origin은 CloudFront가 **프라이빗 서브넷의 ALB, NLB, EC2**에 비공개 연결로 전달하게 해 주는 기능이다. ALB에 공인 주소를 줄 필요가 없고 CloudFront가 유일한 진입점이 된다.

- ALB의 보안그룹에서 CloudFront만 받도록 제한하는 방법이 두 가지 있다. CloudFront의 origin-facing 관리형 프리픽스 리스트를 허용하는 방법, 그리고 VPC Origin 생성 뒤에 서비스가 관리하는 보안그룹을 허용하는 더 엄격한 방법이다.
- 공식 문서에는 눈여겨볼 항목이 하나 더 있다. **VPC Origin으로 오는 CloudFront 트래픽에는 인바운드 NACL 규칙이 평가되지 않고**, 아웃바운드 NACL은 임시 포트(1024~65535)를 허용해야 한다고 한다. 이 경로의 접근 제어는 보안그룹이 맡는다는 뜻이다. NACL로 "CloudFront만 허용"을 만들려고 하면 의도대로 동작하지 않으니 설계할 때 알고 있어야 한다.
- 또 하나. 원본 서버 직접 접근 차단용으로 CloudFront가 ALB에 보내는 요청에 비밀 헤더(`X-Origin-Verify`)를 붙이는 구성도 있다. 브라우저의 Origin 검사와는 다른 이야기다(WAF·QoE 글에서 구분한다).

## 3. 보안그룹: IP가 아니라 "누구에게서 온 연결인가"

보안그룹은 상태 기반이고, 다른 보안그룹을 **소스로 참조**할 수 있다.

```text
인터넷 → CloudFront → (VPC Origin) → [내부 ALB SG]
                                      ↓ 허용: ALB SG에서 온 연결
                                    [EKS 노드/앱 SG]
                                      ↓ 허용: 앱 SG에서 온 5432, 6379
                                    [Aurora SG], [Valkey SG]
```

- IP 대역으로 허용하면 파드와 노드가 늘고 줄 때마다 규칙을 고쳐야 한다. 보안그룹 참조는 **앞 단계에 속한 주체가 누구인가**로 허용해서 확장과 함께 유지된다.
- DB와 캐시는 "앱 보안그룹에서 온 연결만" 받는다. 운영자가 DB에 직접 붙으려면 SSM 포트 포워딩으로 지정된 호스트를 거쳐야 한다(Series 1, Part 10).
- GitLab은 공인 IP 없이 **SSM 세션을 거친 내부 ALB 8443만** 허용한다.

## 4. NACL: 서브넷 경계로만 쓴다

NACL은 상태를 기억하지 않는다. 요청이 나가고 응답이 돌아오는 임시 포트(ephemeral port)까지 규칙에 직접 열어야 한다. 발표 자료도 이 점을 운영상 유의점으로 적었다.

> NACL은 상태를 기억하지 않아 응답이 돌아오는 임시 포트를 따로 열어야 한다. 이 때문에 보안그룹만큼 촘촘하게 쓰지 않고 **서브넷 경계용**으로 둔다.

즉 정밀한 통제는 보안그룹이 하고, NACL은 App과 DB 서브넷에 넓은 범위의 허용과 거부를 걸어 이중 안전장치로 쓴다. 촘촘한 NACL은 응답 포트 하나를 빼먹어서 장애를 만들기 쉽다. 세부 허용을 보안그룹에 모으면 규칙이 어디 있는지 찾기도 쉽다.

## 5. 막혀야 할 것이 정말 막히는가: Flow Logs

규칙을 만들고 끝내면 "막혔다고 믿는 상태"다. 발표 자료는 확인 방법을 이렇게 적었다.

> 막혀야 할 트래픽이 실제로 막히는지는 VPC Flow Logs의 **REJECT** 기록으로 확인한다.

Flow Logs는 허용(ACCEPT)과 거부(REJECT)된 트래픽 기록을 남긴다. 아래는 CloudWatch Logs로 보내는 경우의 조회 **예시**다.

```text
fields @timestamp, srcAddr, dstAddr, dstPort, action
| filter action = "REJECT"
| stats count(*) as cnt by dstAddr, dstPort
| sort cnt desc
| limit 20
```

활용 순서는 이렇다.

1. 막아야 할 경로(예: 인터넷에서 DB 포트)를 정한다.
2. 그 경로로 시도했을 때 REJECT 기록이 남는지 본다.
3. 반대로 정상 경로가 REJECT에 찍히면 규칙이 너무 좁은 것이다. 특히 NACL의 임시 포트 누락이 자주 이 방식으로 드러난다.

## 정리

- 라우팅(길 없애기), 보안그룹(리소스 단위, 참조 방식), NACL(서브넷 경계)의 역할을 나눴다.
- 공개 ALB 없이 VPC Origin으로 CloudFront만 진입점으로 두고, DB 서브넷에는 나가는 경로 자체를 만들지 않았다.
- NACL은 상태를 기억하지 않아 촘촘하게 쓰지 않았고, 차단 확인은 Flow Logs의 REJECT로 한다.
- 다음 글부터 Edge 계층인 WAF를 본다.

## 참고 자료

- [Amazon CloudFront - VPC origins](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-vpc-origins.html)
- [Amazon VPC - VPC Flow Logs](https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs.html)
- Series 1: VPC와 라우팅 / NAT, 보안그룹, NACL 글
- 프로젝트 자료: 최종 발표 자료 v0.57(네트워크 경로 및 접근 제어, 비용 산정서의 설계 변경 메모)
