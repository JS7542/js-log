---
title: "EKS 권한과 확장: IRSA와 Pod Identity, HPA와 Karpenter"
description: Pod에 AWS 권한을 주는 방법 비교, 노드 자격 증명 차단, 노드 자동 확장 Cluster Autoscaler와 Karpenter, 사전 확보 전략
series: centum-edu
part: 5
order: 21
date: 2026-12-20 12:21:00 +0900
tags: [EKS, IRSA, PodIdentity, Karpenter, HPA, IAM]
---

수업 자료 `쿠버네티스_EKS.pdf`(9월 11일)와 `EKS_Cluster에_파이프라인_구축하기.pdf`(9월 16일)에서 EKS 클러스터를 만들고 애드온과 컨트롤러를 붙였다. 앞 글의 LBC처럼 AWS API를 호출하는 Pod에는 권한이 필요하고, 부하가 늘면 Pod뿐 아니라 노드도 늘어야 한다. 이 글은 그 두 가지를 정리하고, 프로젝트에서 실제로 어떻게 썼는지 연결해 본다.

## Pod에 AWS 권한을 주는 방법

S3에 파일을 올리거나 Secrets Manager에서 비밀을 읽는 Pod는 AWS 자격 증명이 필요하다. 선택지는 네 가지다.

| 방법 | 문제 |
|---|---|
| 액세스 키를 Secret이나 환경 변수로 | 장기 키 유출 위험, 교체가 번거로움 |
| 노드 IAM 역할을 같이 사용 | 그 노드의 모든 Pod가 같은 권한을 가짐 |
| IRSA | Pod(서비스 어카운트)별 역할. OIDC 공급자 설정 필요 |
| EKS Pod Identity | Pod(서비스 어카운트)별 역할. 설정이 더 단순 |

앞의 두 방법은 최소 권한 원칙에 어긋난다. 실무에서는 IRSA나 Pod Identity를 쓴다.

### IRSA (IAM Roles for Service Accounts)

IRSA는 세 단계다. 클러스터의 OIDC 발급자를 IAM의 OIDC 공급자로 등록하고, IAM 역할의 신뢰 정책에 "이 OIDC 공급자가 발급한, 이 네임스페이스의 이 서비스 어카운트 토큰"만 허용하도록 조건을 건다. 마지막으로 서비스 어카운트에 역할 ARN을 어노테이션으로 단다.

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: uploader
  namespace: board
  annotations:
    eks.amazonaws.com/role-arn: <역할 ARN>
```

Pod가 뜨면 EKS가 서비스 어카운트 토큰 파일과 역할 정보를 환경 변수로 넣어 주고, AWS SDK가 `AssumeRoleWithWebIdentity`로 임시 자격 증명을 받는다. 클러스터마다 OIDC 공급자가 다르기 때문에, 같은 역할을 여러 클러스터에서 쓰려면 신뢰 정책을 클러스터마다 고쳐야 한다.

### EKS Pod Identity

2023년 말에 나온 방식이다. 클러스터에 EKS Pod Identity Agent 애드온을 설치하고, EKS API로 "이 네임스페이스의 이 서비스 어카운트와 이 역할"을 연결(association)한다.

```bash
aws eks create-pod-identity-association \
  --cluster-name <클러스터> \
  --namespace board \
  --service-account uploader \
  --role-arn <역할 ARN>
```

역할의 신뢰 정책은 클러스터와 무관하게 고정이다.

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "pods.eks.amazonaws.com" },
    "Action": ["sts:AssumeRole", "sts:TagSession"]
  }]
}
```

| 항목 | IRSA | Pod Identity |
|---|---|---|
| OIDC 공급자 등록 | 클러스터마다 필요 | 불필요 |
| 신뢰 정책 | 클러스터 OIDC·서비스 어카운트 조건 | `pods.eks.amazonaws.com` 고정 |
| 연결 방법 | 서비스 어카운트 어노테이션 | EKS API의 association |
| 여러 클러스터에서 재사용 | 신뢰 정책 수정 필요 | 그대로 가능 |
| 세션 태그 | 없음 | 클러스터·네임스페이스 등 태그 자동 부여 (ABAC 가능) |
| 실행 환경 | EKS 외 쿠버네티스에도 응용 가능 | EKS 전용 (에이전트 필요) |

### 노드 자격 증명은 막아 둔다

Pod별로 역할을 줘도, Pod가 노드의 인스턴스 메타데이터(IMDS)에 접근할 수 있으면 노드 역할의 자격 증명을 가져갈 수 있다. 노드에 IMDSv2를 강제하고 응답 홉 제한(hop limit)을 1로 두면, 별도 네트워크 네임스페이스에 있는 Pod는 IMDS 응답을 받지 못한다. EC2 글에서 다룬 IMDSv2가 여기서 다시 나온다.

우리 프로젝트에서는 앱 13개와 컨트롤러 3개에 Pod Identity 역할을 각각 나눠 줬고(vpc-cni만 IRSA), 노드는 IMDSv2를 강제해서 Pod가 노드 자격 증명을 쓰지 못하게 했다. 발표 자료에 그렇게 적혀 있다.

## 확장은 두 단계: Pod와 노드

```mermaid
flowchart LR
  L[부하 증가] --> H[HPA<br/>Pod 수 증가]
  H --> P{노드에 자리 있음?}
  P -- 예 --> R[Pod 실행]
  P -- 아니오 --> Pend[Pod Pending]
  Pend --> K[Karpenter / Cluster Autoscaler<br/>노드 추가]
  K --> R
```

HPA(앞 글)는 Pod 수만 늘린다. 노드에 자리가 없으면 Pod는 `Pending`에 머물고, 이때 노드를 늘리는 게 Cluster Autoscaler나 Karpenter다.

| 항목 | Cluster Autoscaler | Karpenter |
|---|---|---|
| 노드 추가 방식 | 미리 정한 노드 그룹(ASG)의 개수를 늘림 | 대기 중인 Pod에 맞는 인스턴스를 직접 골라 띄움 |
| 인스턴스 유형 | 노드 그룹마다 고정 | 조건(계열, 크기, 온디맨드/스팟) 안에서 자유롭게 |
| 축소 | 활용도가 낮은 노드 제거 | 빈 노드 정리 + 더 작은 노드로 재배치(consolidation) |
| 설정 단위 | 노드 그룹 | NodePool, EC2NodeClass |

### Karpenter NodePool

```yaml
# CENTUM 발표 자료의 설정값을 참고해 다시 쓴 예시 (실제 파일 아님)
apiVersion: karpenter.sh/v1
kind: NodePool
metadata:
  name: app
spec:
  template:
    spec:
      requirements:
        - key: karpenter.sh/capacity-type
          operator: In
          values: ["on-demand"]
        - key: karpenter.k8s.aws/instance-category
          operator: In
          values: ["t", "m", "c"]
        - key: karpenter.k8s.aws/instance-size
          operator: In
          values: ["medium", "large", "xlarge"]
      nodeClassRef:
        group: karpenter.k8s.aws
        kind: EC2NodeClass
        name: default
      expireAfter: 720h          # 30일마다 노드 교체 (새 AMI 반영)
  limits:
    cpu: "16"                    # 노드 풀 전체 vCPU 상한 (비용 폭주 방지)
  disruption:
    consolidationPolicy: WhenEmptyOrUnderutilized
    consolidateAfter: 1m         # 비거나 덜 쓰는 노드는 1분 뒤 정리
```

`requirements`는 띄울 수 있는 인스턴스의 조건이다. 범위가 넓을수록 Karpenter가 고를 여지가 많다. `limits`는 이 풀이 만들 수 있는 자원의 총량으로, 설정 실수나 공격성 트래픽 때문에 노드가 끝없이 늘어나는 걸 막아 준다. `disruption`은 노드를 언제 정리하고 합칠지 정하는 부분인데, 정리할 때도 PDB(앞 글)를 지킨다. `expireAfter`는 노드를 주기적으로 교체해서 패치된 AMI로 바꾼다.

## 자동 확장만으로는 늦다

자동 확장은 부하가 생긴 뒤에 반응한다. Pod는 수십 초가 걸리고, 새 노드가 필요하면 EC2 기동 시간(보통 1분 안팎)이 더해진다. 라이브 방송처럼 시작과 동시에 사용자가 몰리는 서비스에서는 이 시간 동안 요청이 밀린다.

CENTUM 발표 자료에는 이 부분이 수치로 남아 있다. 2만 명 규모 채팅 연결 시험에서 추가 Pod가 준비되기까지 약 2분이 걸렸고, 그래서 방송 전에 필요한 자원을 미리 확보하고 방송 중에는 HPA와 Karpenter로 추가 확장하는 Hybrid Scaling으로 설계했다. 미리 확보하는 방법은 큰 라이브 전에 GitOps MR로 최소 Pod 수를 올리는 것이었고, 자동 예약 확장 기능은 없었다. HPA는 CPU만 보고(기본 70%, 재생 권한 서비스는 60%), 요청 수나 큐 길이 기반 확장(KEDA 등)은 쓰지 않았다.

## 자주 걸리는 부분

노드 역할에 S3나 Secrets Manager 권한을 몰아주면 모든 Pod가 그 권한을 갖게 된다. IRSA 신뢰 정책의 서비스 어카운트 이름이나 네임스페이스에 오타가 있으면 `AccessDenied`가 난다. Pod Identity는 에이전트 애드온을 설치하지 않고 association만 만들면 동작하지 않고, 서비스 어카운트를 바꾼 뒤에 Pod를 재시작하지 않으면 이전 자격 증명을 그대로 쓴다. Karpenter NodePool에 `limits`가 없으면 비용이 폭주할 수 있다. HPA `maxReplicas`만 키우고 노드 확장을 고려하지 않으면 Pod가 Pending에 걸린다.

## 쿠버네티스 파트를 마치며

Pod 권한은 IRSA나 Pod Identity로 서비스 어카운트별로 준다. 새로 구성한다면 Pod Identity가 더 단순하다. IMDSv2와 hop limit 1로 Pod가 노드 자격 증명을 가져가지 못하게 막고, HPA는 Pod를, Karpenter는 노드를 늘리되 NodePool의 `limits`와 `disruption`을 꼭 설정한다. 시작과 동시에 몰리는 트래픽은 자동 확장만으로 부족해서 사전 확보를 같이 설계해야 한다. 쿠버네티스 Part는 여기까지고, 다음 Part는 Terraform이다.

## 참고 자료

- [Learn how EKS Pod Identity grants pods access to AWS services](https://docs.aws.amazon.com/eks/latest/userguide/pod-identities.html)
- [Understand how EKS Pod Identity works](https://docs.aws.amazon.com/eks/latest/userguide/pod-id-how-it-works.html)
- [Amazon EKS Pod Identity: a new way for applications on EKS to obtain IAM credentials](https://aws.amazon.com/blogs/containers/amazon-eks-pod-identity-a-new-way-for-applications-on-eks-to-obtain-iam-credentials/)
- [Identity and access management - Amazon EKS Best Practices](https://docs.aws.amazon.com/eks/latest/best-practices/identity-and-access-management.html)
- [Karpenter - NodePools](https://karpenter.sh/docs/concepts/nodepools/) / [Disruption](https://karpenter.sh/docs/concepts/disruption/)
- [Horizontal Pod Autoscaling](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/)
- 수업 자료: `쿠버네티스_EKS.pdf`, `EKS_Cluster에_파이프라인_구축하기.pdf`
- CENTUM 발표 자료(v0.57)의 EKS 선정, Hybrid Scaling, Pod Identity 슬라이드와 질의응답 참고사항
