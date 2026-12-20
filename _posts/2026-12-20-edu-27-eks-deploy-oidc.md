---
title: "파이프라인에서 AWS와 EKS에 안전하게 접근하기: OIDC와 GitOps"
description: 고정 액세스 키 대신 OIDC 임시 자격 증명, 신뢰 정책 조건, Runner 역할 분리, EKS 접근 항목, push 방식과 GitOps(Argo CD) 방식 비교
series: centum-edu
part: 7
order: 28
date: 2026-12-20 12:28:00 +0900
tags: [GitLabCI, OIDC, STS, EKS, ArgoCD, GitOps]
---

파이프라인이 ECR에 이미지를 올리고 EKS에 배포하려면 AWS 권한이 필요하다. 가장 쉬운 방법은 IAM 사용자의 액세스 키를 CI/CD 변수에 넣는 것인데, 이 키는 만료되지 않고 유출되면 누구든 쓸 수 있다. 이 글은 키를 없애는 OIDC 방식과, 배포 방식인 push와 GitOps의 차이를 정리한다. 수업 자료로는 `EKS_Cluster에_파이프라인_구축하기.pdf`(9월 16일)와 10월의 CI/CD 학습 정리 PDF가 이 주제와 이어진다.

## 고정 키의 문제

| 문제 | 설명 |
|---|---|
| 유출 위험 | CI/CD 변수, Runner 서버, 로그 어디서든 새어 나갈 수 있다 |
| 만료 없음 | 사람이 교체하지 않으면 영원히 유효하다 |
| 범위 불명확 | 이 키로 누가 어느 파이프라인에서 무엇을 했는지 구분하기 어렵다 |
| 모든 Job에 노출 | 개발자 코드가 실행되는 Job에서도 읽을 수 있다 |

## OIDC로 임시 자격 받기

GitLab은 Job마다 **ID 토큰**(서명된 JWT)을 발급할 수 있다. 이 토큰에는 어느 프로젝트의 어느 브랜치에서 실행되는 Job인지가 claim으로 들어 있다. AWS는 이 토큰의 서명을 검증하고, 조건이 맞으면 STS가 **임시 자격 증명**을 준다.

```mermaid
sequenceDiagram
  participant J as GitLab Job
  participant G as GitLab (OIDC 발급자)
  participant S as AWS STS
  participant A as AWS 서비스 (ECR 등)
  J->>G: ID 토큰 요청 (aud 지정)
  G-->>J: 서명된 JWT (project, ref 등 claim)
  J->>S: AssumeRoleWithWebIdentity(역할, JWT)
  S->>G: 공개 키로 서명 검증
  S->>S: 신뢰 정책 조건 확인 (sub 등)
  S-->>J: 임시 자격 증명 (최대 1시간)
  J->>A: 임시 자격으로 API 호출
```

### 설정 순서

GitLab 공식 문서의 AWS 연동 절차를 요약하면 다음과 같다.

1. IAM에서 **OIDC 공급자**를 만든다. 공급자 URL은 GitLab 주소(인터넷에서 접근 가능해야 한다)이고, 대상(audience)은 토큰의 `aud` 값과 맞춘다. 공식 문서는 `sts.amazonaws.com` 같은 값을 쓰거나 인스턴스 URL을 쓸 수 있다고 안내한다.
2. 이 공급자를 신뢰하는 **웹 아이덴티티 역할**을 만들고 신뢰 정책에 조건을 건다.
3. 파이프라인에서 ID 토큰을 요청해 `assume-role-with-web-identity`로 자격 증명을 받는다.

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Federated": "arn:aws:iam::<계정ID>:oidc-provider/<GitLab 도메인>" },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "<GitLab 도메인>:aud": "sts.amazonaws.com",
        "<GitLab 도메인>:sub": "project_path:mygroup/myproject:ref_type:branch:ref:main"
      }
    }
  }]
}
```

```yaml
publish-image:
  stage: publish
  id_tokens:
    GITLAB_OIDC_TOKEN:
      aud: sts.amazonaws.com
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  script:
    - >
      CREDS=$(aws sts assume-role-with-web-identity
      --role-arn "$PUBLISH_ROLE_ARN"
      --role-session-name "gitlab-${CI_PROJECT_ID}-${CI_PIPELINE_ID}"
      --web-identity-token "$GITLAB_OIDC_TOKEN"
      --duration-seconds 3600
      --query 'Credentials.[AccessKeyId,SecretAccessKey,SessionToken]'
      --output text)
    - export AWS_ACCESS_KEY_ID=$(echo $CREDS | cut -d' ' -f1)
    - export AWS_SECRET_ACCESS_KEY=$(echo $CREDS | cut -d' ' -f2)
    - export AWS_SESSION_TOKEN=$(echo $CREDS | cut -d' ' -f3)
    - aws sts get-caller-identity          # 어떤 역할로 실행 중인지 확인
```

위 코드의 역할 ARN은 CI/CD 변수로 넘기는 값이고 비밀이 아니다. 비밀은 어디에도 저장되지 않는다. 토큰도 자격 증명도 Job이 끝나면 의미가 없어진다.

### 신뢰 정책 조건이 보안의 전부다

신뢰 정책이 느슨하면 OIDC는 오히려 위험하다. 공식 문서의 주의 사항은 다음과 같다.

- **조건 없이 두면 해당 GitLab의 어떤 프로젝트든** 이 역할을 맡을 수 있다. 반드시 `sub`로 프로젝트와 브랜치를 좁힌다.
- `sub` 값의 프로젝트 경로는 그룹이나 프로젝트 이름을 바꾸면 달라진다. GitLab.com에서는 변하지 않는 `namespace_id`, `project_id` 조건을 같이 거는 방법이 있다. 다만 `namespace_id`, `project_id`, `ref_protected` 같은 추가 claim 키는 **GitLab.com에서만** 제공되고, 자체 호스팅에서는 `sub`와 `aud`만 쓸 수 있다고 문서에 나와 있다.
- 와일드카드를 쓰려면 `StringEquals`가 아니라 `StringLike`를 써야 한다. 잘못 쓰면 `Not authorized to perform sts:AssumeRoleWithWebIdentity`가 난다.
- 역할을 특정 브랜치나 태그로 제한한다. 그렇지 않으면 claim이 맞는 아무 파이프라인이나 역할을 맡을 수 있다.

### Runner와 역할을 나누기

한 역할에 모든 권한을 주지 않고 **작업별로 역할을 나눈다.**

| 작업 | 필요한 권한 | 신뢰 조건 |
|---|---|---|
| 검증(린트, 테스트, 스캔) | AWS 변경 권한 **없음** | 필요 없으면 OIDC 자체를 쓰지 않는다 |
| 이미지 발행 | 특정 ECR 저장소에 push | 기본 브랜치에서 실행된 Job만 |
| 인프라 적용 | Terraform이 만드는 리소스 권한 | 기본 브랜치, 승인된 Job만 |
| 인프라 계획(plan) | 읽기 전용 | 모든 브랜치 허용 가능 |

CENTUM의 발표 자료는 이 구분을 Runner까지 내려서 적용했다. 개발자 코드가 실행되는 Verify Runner에는 AWS 변경 권한을 주지 않고, Publish Runner는 이미지·웹 발행 권한만, Apply Runner는 승인된 Terraform 적용 권한만 갖게 했다. AWS 권한은 고정 키 없이 OIDC 임시 자격으로만 받고, STS가 프로젝트와 브랜치 조건을 확인한 뒤 역할별로 발급했다. 임시 자격은 최대 1시간이다. 검증되지 않은 코드가 실제 서비스에 영향을 줄 수 없게 하려는 구성이다.

## ECR 발행

```bash
aws ecr get-login-password --region ap-northeast-2 \
  | docker login --username AWS --password-stdin <계정ID>.dkr.ecr.ap-northeast-2.amazonaws.com
docker tag board-api:$CI_COMMIT_SHORT_SHA <계정ID>.dkr.ecr.ap-northeast-2.amazonaws.com/board-api:$CI_COMMIT_SHORT_SHA
docker push <계정ID>.dkr.ecr.ap-northeast-2.amazonaws.com/board-api:$CI_COMMIT_SHORT_SHA
```

발행 역할은 `ecr:GetAuthorizationToken`과 **대상 저장소에 대한 push 권한**만 갖게 한다. 저장소를 `*`로 열어 두면 발행 역할이 뚫렸을 때 모든 이미지를 덮어쓸 수 있다.

## EKS에 접근하기: Access Entry

사람이나 파이프라인이 `kubectl`로 EKS API를 호출하려면 클러스터가 그 IAM 주체를 알아야 한다. 최근에는 **접근 항목(access entry)** 방식으로 IAM 주체와 쿠버네티스 권한을 EKS API로 연결한다. 예전에 `aws-auth` ConfigMap을 직접 고치던 방식보다 오류가 적고 감사가 쉽다.

```bash
aws eks create-access-entry --cluster-name <클러스터> \
  --principal-arn <IAM 역할 ARN>
aws eks associate-access-policy --cluster-name <클러스터> \
  --principal-arn <IAM 역할 ARN> \
  --policy-arn arn:aws:eks::aws:cluster-access-policy/AmazonEKSViewPolicy \
  --access-scope type=namespace,namespaces=board
```

네임스페이스 범위로 읽기 전용만 주는 식으로 좁힌다. 클러스터 관리자 권한(`ClusterAdmin`)을 파이프라인에 주지 않는다. API 엔드포인트도 퍼블릭 접근을 허용 CIDR로 제한하거나 프라이빗만 열어 둔다. 프로젝트 발표 자료는 Private 엔드포인트만 켜고, 팀원 IAM을 접근 항목으로 목록 관리했으며, 감사·인증 로그를 CloudWatch에 남겼다고 설명한다.

## 배포 방식: push와 pull(GitOps)

| 항목 | push 방식 | GitOps(pull) 방식 |
|---|---|---|
| 동작 | 파이프라인이 `kubectl apply`/`helm upgrade`를 직접 실행 | 파이프라인은 Git의 설정만 바꾸고, 클러스터 안의 Argo CD가 변경을 **가져가서** 반영 |
| 클러스터 권한 | CI가 클러스터 접근 권한을 가져야 함 | CI는 클러스터에 접근하지 않음 |
| 원하는 상태 | 파이프라인 실행 결과에 흩어짐 | **Git이 유일한 기준** |
| 드리프트 | 누군가 직접 바꿔도 모름 | Argo CD가 차이를 감지하고 되돌리거나 알림 |
| 롤백 | 이전 파이프라인 재실행 | Git 커밋을 되돌림 |

```mermaid
flowchart LR
  Dev[개발자 MR 머지] --> CI[GitLab CI<br/>빌드·검사·발행]
  CI -->|이미지 푸시| ECR[(ECR)]
  CI -->|이미지 태그를 values 파일에 기록| GitOps[(gitops 저장소)]
  Argo[Argo CD<br/>클러스터 안] -->|pull| GitOps
  Argo -->|적용| EKS[EKS]
```

Argo CD의 `Application`은 "이 Git 경로를 이 클러스터·네임스페이스에 맞춰라"를 선언한다.

```yaml
apiVersion: argoproj.io/v1alpha1
kind: Application
metadata:
  name: board-api-dev
  namespace: argocd
spec:
  project: default
  source:
    repoURL: https://gitlab.example.com/platform/gitops.git
    targetRevision: main
    path: apps/board-api
    helm:
      valueFiles: [values-dev.yaml]
  destination:
    server: https://kubernetes.default.svc
    namespace: board
  syncPolicy:
    automated:
      prune: true        # Git에서 사라진 리소스는 클러스터에서도 삭제
      selfHeal: true     # 클러스터에서 직접 바꾼 것은 Git 상태로 되돌림
```

- `automated`는 Git 변경을 자동 반영한다. 운영은 자동 동기화 대신 수동 동기화나 승인 후 병합으로 속도를 조절하기도 한다.
- `selfHeal`을 켜면 `kubectl`로 급하게 고친 내용이 되돌려지므로, 긴급 수정도 Git에 반영하는 규칙이 필요하다.

CENTUM 발표 자료는 이 GitOps 구조였다. CI가 이미지를 ECR에 발행하고 배포할 이미지를 GitOps 저장소에 기록하면 Argo CD가 pull해서 DEV, STAGE, PROD에 배포한다. DEV는 자동이고, STAGE와 PROD는 Slack에서 승인한 뒤에만 넘어간다. PROD 승격은 STAGE와 **같은 이미지 다이제스트**만 허용하고, STAGE에서 QA 기록이 없는 이미지는 차단한다. 실제로 QA 기록 없는 다이제스트의 승격이 차단된 기록이 있다. 사람이 `kubectl`로 배포하지 않는다는 원칙이 포함되어 있다.

## 자주 하는 실수

- 신뢰 정책에 `sub` 조건이 없어 다른 프로젝트가 역할을 맡을 수 있음.
- OIDC 공급자 URL이 인터넷에서 접근되지 않아 STS가 서명 검증에 실패(자체 호스팅 GitLab이 사설망에 있는 경우 문서의 우회 방법 필요).
- `aud` 값이 토큰과 공급자 설정 사이에 불일치.
- 파이프라인 역할에 `AdministratorAccess`를 붙여 편하게 해결.
- 검증 Job과 발행 Job이 같은 Runner·같은 역할을 사용.
- GitOps에서 `selfHeal` 때문에 수동 수정이 되돌려지는 걸 모르고 장애 대응에서 혼란.

## 정리

- 고정 액세스 키 대신 Job마다 발급되는 OIDC 토큰으로 임시 자격을 받는다.
- 안전성은 신뢰 정책 조건(프로젝트, 브랜치)과 역할 분리(검증, 발행, 적용)에서 나온다.
- EKS 접근은 접근 항목으로 네임스페이스 범위 최소 권한을 주고, 배포는 가능하면 GitOps로 파이프라인에서 클러스터 권한을 없앤다.
- CI/CD Part는 여기까지다. 다음 Part는 Python과 서버리스 자동화다.

## 참고 자료

- [Configure OpenID Connect in AWS to retrieve temporary credentials - GitLab Docs](https://docs.gitlab.com/ci/cloud_services/aws/)
- [OpenID Connect (OIDC) Authentication Using ID Tokens - GitLab Docs](https://docs.gitlab.com/ci/secrets/id_token_authentication/)
- [Setting up OpenID Connect with GitLab CI/CD - AWS Partner Network Blog](https://aws.amazon.com/blogs/apn/setting-up-openid-connect-with-gitlab-ci-cd-to-provide-secure-access-to-environments-in-aws-accounts/)
- [Grant IAM users and roles access to Kubernetes APIs - Amazon EKS](https://docs.aws.amazon.com/eks/latest/userguide/grant-k8s-access.html)
- [Automated Sync Policy - Argo CD](https://argo-cd.readthedocs.io/en/stable/user-guide/auto_sync/)
- 수업 자료: `EKS_Cluster에_파이프라인_구축하기.pdf`, `Cloud_CICD_Architecture_Deployment_Study_Guide_2026.pdf`
- CENTUM 발표 자료(v0.57)의 Runner 역할 분리, 배포 경로, EKS 접근 설명
