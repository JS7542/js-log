---
title: "IAM을 사람·파이프라인·워크로드 세 주체로 나눠 설계하기"
description: 팀원 MFA와 SSM 접근, GitLab OIDC 임시 자격 증명과 목적별 Role, Pod Identity 서비스별 Role, 공유 자원의 주체 분리 원칙
series: centum-project
part: 3
order: 14
date: 2026-12-21 00:04:00 +0900
tags: [IAM, OIDC, PodIdentity, MFA, 최소권한]
---

Identity 계층은 AWS 자원에 접근하는 주체가 누구인지부터 나누는 데서 출발했다. 같은 IAM이라도 사람, 파이프라인, 실행 중인 서비스는 위험이 다르고 필요한 권한도 다르다. 그래서 세 주체로 나눠서 각각 다른 방식으로 자격 증명을 줬다.

| 주체 | 자격 증명 방식 | 핵심 |
|---|---|---|
| 운영 인력 | 개인별 IAM 사용자 + MFA | 장기 Access Key를 쓰지 않음, 접근 경로는 SSM 터널 |
| 파이프라인 | GitLab CI Job별 OIDC 임시 자격 | 저장된 키 없음, 목적별 Role 6개 |
| 워크로드 | EKS Pod Identity | 앱 13개와 컨트롤러 3개에 각각 Role |

## 운영 인력

팀원마다 개인 IAM 사용자를 만들어서 누가 접근했는지 식별할 수 있게 했다. 계정에는 MFA를 붙이고 장기 Access Key는 만들지 않는 것을 기준으로 잡았다. IAM 현황은 스크립트로 모아서 점검했는데, 수집한 원본(자격 증명 리포트 등)은 민감 정보라 이 글에는 싣지 않는다.

GitLab 접근 그룹은 SSM 터널과 자기 세션 관리만 허용한다. 사설 GitLab에는 공인 IP가 없으니 SSM 포트 포워딩이 유일한 경로이고(Part 10 SSM 글 참고), 접근은 IAM과 CloudTrail에 남는다. Well-Architected의 "사람의 직접 접근 최소화" 원칙에 해당하는 부분으로, 운영자는 공인 IP 없이 SSM으로만 서버에 접근한다.

다만 MFA와 키 관리는 "누가 들어오는가"를 통제할 뿐 "들어와서 무엇을 하는가"는 권한 범위의 문제다. 업무별 Role 세분화는 운영 단계의 과제로 두었다.

## 파이프라인: Job마다 임시 자격

CI가 AWS에 접근할 때 가장 흔한 사고는 CI 변수에 장기 Access Key를 넣어 두는 것이다. 키가 유출되면 만료도 없다. 그래서 OIDC를 썼다.

```mermaid
sequenceDiagram
  participant J as GitLab CI Job
  participant G as GitLab (OIDC 발급)
  participant S as AWS STS
  J->>G: Job 고유 ID 토큰 요청 (job별 aud)
  G-->>J: OIDC 토큰
  J->>S: 토큰으로 해당 작업 Role 맡기
  S-->>J: 임시 자격 증명 (최대 1시간)
  J->>J: 권한 범위 안에서만 작업
  Note over J,S: 만료되면 끝. 회수할 키가 없다
```

설계는 이렇다. Job마다 전용 대상(aud)의 OIDC 토큰이 발급되고 다른 Job의 Role은 요청할 수 없다. 임시 자격은 최대 1시간이고 저장된 Access Key는 없다. Role은 목적별로 6개이고, 쓰기 Role은 보호된 main 브랜치에서만 쓸 수 있다.

Terraform plan 같은 읽기 Role은 MR 검토용이라 모든 브랜치에서 쓸 수 있지만 비밀값 읽기, 복호화, State 쓰기는 Deny다. Terraform apply 같은 쓰기 Role은 보호된 main에서만, 스택별 State만 쓰게 했고 IAM 사용자·키 생성, CI Role 변경, 비밀값 읽기를 Deny한다. 이미지 발행과 웹 배포 Role은 이름으로 지정한 ECR 저장소, 버킷, 배포에만 쓸 수 있다.

특히 apply Role이 IAM 사용자·키 생성과 CI Role 변경을 Deny한다는 점이 중요하다. 파이프라인이 침해되더라도 자기 권한을 늘리는 길을 막는 장치다(Part 10 IAM 글의 권한 상승 경로 설명과 이어진다).

### OIDC 신뢰 정책은 이런 모양이다

아래는 개념을 보여 주려는 단순화한 예시이고 실제 프로젝트 코드가 아니다. 공식 문서 기준으로 GitLab self-managed는 `sub`(필요하면 `aud`) 조건으로 신뢰 범위를 좁힌다.

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Federated": "arn:aws:iam::<계정ID>:oidc-provider/<GitLab 주소>" },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": { "<GitLab 주소>:aud": "<이 Job용 대상 값>" },
      "StringLike":   { "<GitLab 주소>:sub": "project_path:<그룹>/<프로젝트>:ref_type:branch:ref:main" }
    }
  }]
}
```

"보호된 main에서만"을 실제로 어떤 조건식으로 구현했는지는 이 글에서 다루지 않는다.

### 실행 환경도 권한별로 나눴다

Runner 인스턴스도 목적별로 나눠서 역할과 구매 옵션을 다르게 했다.

| Runner | 하는 일 | 구매 옵션 | 이유 |
|---|---|---|---|
| Verify | 검사와 빌드 | Spot | 다시 실행해도 되는 작업이라 서비스에 영향이 없다 |
| Publish | 이미지와 웹 발행 | On-Demand | 중간에 끊기면 안 된다 |
| Apply | 승인된 Terraform 적용 | On-Demand | 중간에 끊기면 안 된다 |

Verify Runner는 AWS에 쓰기 권한이 없다. 코드를 검사하는 환경이 가장 신뢰하기 어려운 입력(외부 코드와 의존성)을 처리하니 권한도 가장 작게 줬다. 비용과 권한 분리가 같은 방향이 된 경우다.

## 워크로드: 서비스마다 Role

실행 중인 서비스에도 같은 기준을 적용했다. 앱 서비스 13개(사용자 백엔드, 관리자, LIVE, QoE 수집)는 서비스별 Pod Identity Role을 갖고, 지정된 SQS 큐만 쓸 수 있다. 컨트롤러 3개(Load Balancer Controller, Karpenter, EFS CSI)도 컨트롤러별로 Role을 나눴다. 비밀값은 External Secrets가 네임스페이스별로 지정된 Secrets Manager 리소스만 읽는다. 여기까지는 적용된 상태다.

캐시(Valkey)는 서비스별 사용자에 IAM 인증을 쓰고 사용할 수 있는 키와 명령을 제한하는 것을 원칙으로 둔 단계다.

Pod Identity는 공식 문서 기준으로 서비스 어카운트에 IAM Role을 연결하고, 각 클러스터 노드의 Pod Identity Agent가 해당 노드의 Pod에만 자격을 발급한다. Role 신뢰 정책이 `pods.eks.amazonaws.com` 하나의 주체를 쓰고 접근 기록이 CloudTrail에 남는다. IRSA처럼 클러스터마다 OIDC 공급자를 만들지 않아도 된다. 이 프로젝트에서는 EKS 애드온 중 VPC CNI만 IRSA를 쓰고 나머지는 Pod Identity로 맞췄으며, 인스턴스 메타데이터는 IMDSv2를 강제했다.

### 공유 자원은 주체를 나눠야 한다

캐시나 DB처럼 여러 서비스가 함께 쓰는 자원은 서비스가 공용 계정을 쓰면 한 서비스가 침해될 때 다른 서비스의 데이터까지 노출될 수 있다. 그래서 서비스별 사용자로 나누고 쓸 수 있는 키와 명령을 제한하는 것을 원칙으로 뒀다. 이런 변경은 인프라 적용 권한이 필요한 경우가 많아서 CI/CD 담당과 함께 진행해야 한다. 영역 사이의 권한이 맞물리는 부분이라, 보안 설계자 혼자 끝낼 수 있는 일이 아니었다.

## 점검하는 방법

IAM 현황은 스크립트로 모아서 확인한다(MFA 여부, 키 개수, 정책). 사람이 콘솔에서 눈으로 세는 것보다 반복할 수 있다. Role의 사용 이력은 CloudTrail에서 보고(Part 9), 쓰지 않는 권한은 줄일 후보로 본다. 파이프라인 Role의 Deny가 실제로 동작하는지는 거부되어야 하는 호출이 정말 거부되는지 시험으로 확인한다.

## Identity 다음은 Network

주체를 사람, 파이프라인, 워크로드로 나누고 각각 MFA·SSM, OIDC 임시 자격, Pod Identity로 다르게 풀었다. 파이프라인은 저장된 키 없이 Job마다 최대 1시간짜리 자격만 받고, 쓰기는 보호된 main에서만 가능하며, apply Role은 권한을 스스로 키우는 동작을 Deny한다. 더 쪼갤 수 있는 부분은 운영 단계 과제로 두었고, 공개 글이라 구체적인 현황은 적지 않는다. Network 계층이 이어진다.

## 참고 자료

- [GitLab - Configure OpenID Connect in AWS](https://docs.gitlab.com/ci/cloud_services/aws/)
- [Amazon EKS - Pod Identities](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html)
- [AWS IAM - Policy evaluation logic](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html)
- 프로젝트 자료: 최종 발표 자료 v0.57(IAM 권한 주체 분리, 부록 파이프라인·워크로드 권한 설계), IAM 점검 스크립트
