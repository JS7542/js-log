---
title: "파이프라인 보안: 검사한 이미지만, 검사한 그대로 배포하기"
description: Gate 1·Gate 2·Inspector 3단계 검사, 해시 재대조와 KMS 서명, Kyverno 검증, QA 기록 없는 이미지의 PROD 차단까지 CI/CD 보안 흐름
series: centum-project
part: 3
order: 19
date: 2026-12-21 00:09:00 +0900
tags: [CICD, 공급망보안, GitLab, Trivy, Kyverno, 서명]
---

CI/CD 파이프라인은 코드를 운영 환경으로 옮기는 길이다. 이 길이 뚫리면 앞단의 WAF와 네트워크 통제가 의미를 잃는다. 이 프로젝트에서 파이프라인의 구축과 운영은 CI/CD 담당 팀원이 맡았고, 나는 보안 설계 쪽에서 권한 분리, 검증 기준, 승인 경로가 지켜지는지를 정리했다. 권한 쪽(OIDC, Role 6개, Runner 분리)은 IAM 글에서 다뤘으니, 여기서는 이미지가 만들어지고 배포되는 흐름을 따라간다.

## 전체 흐름

```mermaid
flowchart LR
  C[코드 변경] --> G1[Gate 1<br/>소스 검사]
  G1 --> B[이미지 빌드]
  B --> G2[Gate 2<br/>이미지 검사]
  G2 --> H[검사한 파일의<br/>SHA-256 기록]
  H --> R{발행 직전<br/>해시 재대조}
  R -- 같음 --> P[ECR 발행<br/>불변 태그 · Digest 확정]
  R -- 다름/기록 없음 --> X[발행 거부]
  P --> S[KMS로 Digest 서명]
  P --> I[Amazon Inspector<br/>발행 뒤 재검사]
  S --> A[Argo CD 배포]
  A --> K[Kyverno<br/>서명 검증]
```

## 검사 3단계

| 구분 | Gate 1 소스 검사 | Gate 2 이미지 검사 | 발행 뒤 Inspector |
|---|---|---|---|
| 대상 | 소스, 잠금 파일, 인프라 설정, Git 이력 | 실제로 빌드된 이미지 | ECR에 발행된 이미지 |
| 도구 | Semgrep, Trivy, OSV-Scanner, Gitleaks, ClamAV | Trivy, ClamAV | Amazon Inspector |
| 찾는 것 | 취약 코드 패턴, 취약 의존성, 잘못된 설정, 비밀값 | OS 패키지와 라이브러리 취약점, 레이어의 악성 파일 | 발행 뒤 새로 공개된 취약점 |
| 결과 | 실패한 Job → Slack 알림과 로그 | 수정 가능한 HIGH·CRITICAL → 발행 차단 | Slack 알림(CRITICAL 23초) |

세 단계로 나눈 이유는 단계마다 보이는 위험이 다르기 때문이다. 소스에는 없던 취약점이 빌드된 이미지의 OS 패키지에서 나오고, 발행 시점에는 없던 취약점이 며칠 뒤 공개되기도 한다.

### 실제로 잡은 사례

Gate 1에서는 두 웹 앱에서 react-router 6.30.6의 HIGH가 각 1건씩 나왔다(의존성 검사). 7.18.7로 올리고 잠금 파일을 갱신한 뒤 재검사해서 HIGH·CRITICAL 0건으로 통과했다. Gate 2에서는 빌드는 성공했지만 이미지의 OS 패키지(zlib, 시스템 pip)에서 HIGH 6건이 나와 발행이 중단됐다. Dockerfile을 수정해서 6건이 0건이 됐고 `/health`도 200이었다.

Gate 2 사례가 단계를 둘로 나눈 이유를 보여 준다. 소스 검사만 했다면 이 취약점은 보이지 않고 발행됐을 것이다. "수정 가능한" HIGH·CRITICAL만 차단한다는 기준도 짚어 둘 만하다. 아직 패치가 없는 취약점까지 막으면 파이프라인이 멈춰서 우회하고 싶어지니, 차단은 고칠 수 있는 것에만 하고 나머지는 알림으로 돌리는 기준이다. 검사에서 0건이라는 건 그 시점의 도구 데이터베이스 기준이고, 취약점이 없다는 뜻이 아니다.

## 검사한 것과 발행한 것이 같다는 증명

검사를 통과한 이미지가 발행 직전에 다른 것으로 바뀌면 검사는 의미가 없다. 그래서 순서를 이렇게 잡았다. Gate를 통과한 파일의 SHA-256을 기록하고, 발행 직전에 대조한다. 같을 때만 발행을 진행하고 기록이 없거나 값이 다르면 ECR로 올리지 않는다(실제 거부 기록이 남아 있다). ECR에 발행하면 불변 태그와 Digest를 확정하고, Digest를 KMS 키로 서명한 다음 배포 전에 검증한다.

태그는 같은 이름에 다른 이미지를 덮어쓸 수 있지만 Digest는 내용에 대한 해시라서 바뀌지 않는다. 배포의 기준을 태그가 아니라 Digest로 둔 이유다.

EKS에서는 Kyverno가 배포되는 이미지의 KMS 서명을 확인한다. 발표 자료의 실증은 두 가지다. 운영 중인 이미지는 세 환경 모두 서명 검증을 통과했고(위반 0건), 시험용 차단 정책에서는 서명이 없는 이미지가 거부됐다.

## 환경별 승격과 승인

DEV는 자동으로 배포된다. STAGE는 승격을 요청한 뒤 Slack에서 승인하고, PROD는 승인에 더해 Release Gate가 QA 기록과 Digest를 대조한다. STAGE와 같은 Digest여야 한다. GitOps 기록이 바뀌면 Argo CD가 이를 pull해서 EKS에 반영하므로, 클러스터에 접근하는 쓰기 자격을 CI가 들고 있을 필요가 없다.

실제 차단 사례도 있다. QA 기록이 없는 Digest는 PROD 승격에서 차단됐고 그 기록이 남아 있다. 승인과 완료는 다르다고 명시했다. 승인 뒤에도 권한 확인, 봇 병합, Argo 동기화, Smoke Test까지 확인한 다음에야 끝으로 본다. 실제 기록에서 PROD는 STAGE와 같은 Digest로 HTTP 200을 확인했다.

프런트엔드는 빌드 산출물의 sha256을 대조한 뒤 비공개 S3에 올려 CloudFront로 제공하고 HTML 캐시만 무효화한다. 인프라는 Maintainer가 main에서 수동 실행하면 같은 커밋으로 Plan을 다시 만들어 지문을 대조하고, Guard를 통과한 변경만 `terraform apply`로 반영한다.

## 위협별로 정리하면

| 위협 | 대응 |
|---|---|
| 취약한 의존성과 코드가 들어옴 | Gate 1 |
| 빌드 결과물에 취약점이 포함됨 | Gate 2(발행 차단) |
| 코드나 이미지에 비밀값이 섞임 | Gitleaks |
| 검사 이후 이미지가 바뀜 | SHA-256 재대조, Digest 고정 |
| 신뢰하지 않는 이미지가 클러스터에서 실행됨 | KMS 서명과 Kyverno 검증 |
| 발행 뒤 새 취약점이 공개됨 | Inspector, Slack 알림 |
| 검증되지 않은 변경이 PROD에 감 | STAGE 승인, QA 기록과 Digest 대조 |
| 파이프라인이 침해되어 AWS를 건드림 | Verify에는 AWS 쓰기 권한 없음, Job별 임시 자격, apply Role의 Deny |

## 한계

도구는 알려진 취약점 데이터베이스에 의존한다. 알려지지 않은 취약점과 로직 결함은 이 흐름에서 잡히지 않는다. 서명 검증은 "신뢰한 키로 발행됐다"를 확인할 뿐 "안전하다"를 확인하는 게 아니다. 사설 GitLab 운영도 보안 부담이다. 백업, 패치, 장애 대응을 직접 해야 해서, 2AZ 구성과 격리 훈련(약 5분 복구, 대조 항목 유실 0건)으로 가용성을 보완했다. 발표 자료의 수치(Job 처리량, 복구 시간, 차단 기록)는 dev 환경의 실측이다.

## 상태를 어떻게 적을까

검사를 소스, 이미지, 발행 뒤 3단계로 나눠서 단계마다 다른 위험을 잡았다. 검사한 이미지가 그대로 발행되도록 해시를 다시 대조하고, Digest는 KMS로 서명해 Kyverno가 검증한다. PROD 승격은 승인에 더해 QA 기록과 Digest 대조로 막았고 실제 차단 기록이 있다. 구현은 CI/CD 담당이 했고 보안 설계는 권한 분리와 검증 기준을 세우는 쪽이었다. 여기까지가 설계와 코드이고, 이게 실제 환경에 그대로 떠 있는지는 따로 확인해야 한다.

## 참고 자료

- [GitLab - Configure OpenID Connect in AWS](https://docs.gitlab.com/ci/cloud_services/aws/)
- [Amazon EKS - Pod Identities](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html)
- Series 1: GitLab CI 파이프라인 / EKS 배포와 OIDC 글
- 프로젝트 자료: 최종 발표 자료 v0.57(인프라 및 CI/CD 보안 검증, 배포와 승격)
