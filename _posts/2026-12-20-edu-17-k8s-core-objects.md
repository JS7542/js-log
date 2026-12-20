---
title: "쿠버네티스 핵심 구조와 오브젝트: Pod, Deployment, Service"
description: 컨트롤 플레인과 노드 구성 요소, 선언형 매니페스트, Pod·ReplicaSet·Deployment·Service·ConfigMap·Secret, kubectl 기본
series: centum-edu
part: 5
order: 18
date: 2026-12-20 12:18:00 +0900
tags: [Kubernetes, 쿠버네티스, Pod, Deployment, Service, kubectl]
---

쿠버네티스는 8월 25일 `deployment기본형식.txt`와 `deployment.pdf`로 시작했다. 중간 평가(9월 1일)에서는 직접 쓴 매니페스트(`std20-test-app.yaml`)로 앱을 올렸고, 9월 11일 `쿠버네티스_EKS.pdf`에서 AWS 관리형인 EKS로 넘어갔다. 10월에는 `Kubernetes_Operations_Deployment_Study_Guide_2026.pdf`로 운영 관점까지 정리했다. 이 글은 구조와 기본 오브젝트를 다룬다.

## 배경: 선언하고 맞춘다

쿠버네티스는 구글이 내부에서 쓰던 Borg, Omega의 경험을 바탕으로 만든 오픈소스다. 구글 엔지니어들이 쓴 "Borg, Omega, and Kubernetes"(ACM Queue, 2016)는 그 핵심을 이렇게 요약한다. 사용자는 **원하는 상태**를 선언하고, 여러 **컨트롤러**가 각자 맡은 대상의 실제 상태를 관찰해 원하는 상태와 다르면 맞추는 동작을 반복한다(조정 루프, reconciliation loop). 앞 글의 Swarm과 같은 생각이지만, 쿠버네티스는 이 컨트롤러를 확장할 수 있게 설계해서 생태계가 훨씬 크다.

## 클러스터 구조

```mermaid
flowchart TB
  subgraph CP[컨트롤 플레인 - EKS에서는 AWS가 관리]
    API[kube-apiserver]
    ETCD[(etcd)]
    SCH[kube-scheduler]
    CM[kube-controller-manager]
    API <--> ETCD
    SCH --> API
    CM --> API
  end
  subgraph N1[워커 노드]
    K1[kubelet] --> R1[컨테이너 런타임<br/>containerd]
    P1[kube-proxy]
  end
  U[kubectl] --> API
  K1 --> API
  P1 --> API
```

| 구성 요소 | 위치 | 역할 |
|---|---|---|
| kube-apiserver | 컨트롤 플레인 | 모든 요청의 입구. kubectl도, 다른 구성 요소도 여기를 거친다 |
| etcd | 컨트롤 플레인 | 클러스터 상태를 저장하는 분산 키-값 저장소 |
| kube-scheduler | 컨트롤 플레인 | 새 Pod를 어느 노드에 둘지 결정 |
| kube-controller-manager | 컨트롤 플레인 | Deployment, ReplicaSet, Node 등 각종 컨트롤러 실행 |
| kubelet | 노드 | 배정된 Pod의 컨테이너를 실행하고 상태를 보고 |
| kube-proxy | 노드 | Service로 오는 트래픽을 Pod로 전달하는 네트워크 규칙 관리 |
| 컨테이너 런타임 | 노드 | 실제 컨테이너 실행 (containerd 등) |

EKS를 쓰면 컨트롤 플레인(API 서버, etcd 등)은 AWS가 여러 AZ에 걸쳐 운영하고, 사용자는 워커 노드와 그 위의 워크로드만 관리한다.

## 매니페스트 구조

모든 오브젝트는 YAML 매니페스트로 선언한다. 기본 뼈대는 네 부분이다.

```yaml
apiVersion: apps/v1        # API 그룹/버전
kind: Deployment           # 오브젝트 종류
metadata:                  # 이름, 네임스페이스, 라벨
  name: board-api
  namespace: board
  labels:
    app: board-api
spec:                      # 원하는 상태
  ...
# status: 실제 상태 (쿠버네티스가 채움)
```

필드가 기억나지 않으면 `kubectl explain deployment.spec.strategy`처럼 확인한다.

## 핵심 오브젝트

### Pod

Pod는 배포의 최소 단위로, 컨테이너 하나 이상과 네트워크(IP 하나)·볼륨을 공유하는 묶음이다. 같은 Pod의 컨테이너끼리는 `localhost`로 통신한다. Pod는 **언제든 사라지고 새로 만들어지는 대상**이다. IP도 바뀐다. 그래서 Pod를 직접 만들지 않고 Deployment로 관리한다.

### ReplicaSet과 Deployment

- **ReplicaSet**: 라벨이 맞는 Pod를 지정한 개수만큼 유지한다.
- **Deployment**: ReplicaSet을 관리하면서 버전 교체(롤링 업데이트)와 롤백을 맡는다. 이미지를 바꾸면 새 ReplicaSet을 만들고 Pod를 점진적으로 옮긴다.

```text
Deployment (board-api)
 └─ ReplicaSet (board-api-7c9f…)   ← 이미지 버전마다 하나
     ├─ Pod
     ├─ Pod
     └─ Pod
```

### Service

Pod IP는 계속 바뀌므로, 고정된 이름과 IP로 Pod 묶음에 접근하게 해 주는 게 Service다. Service는 **라벨 셀렉터**로 대상 Pod를 고른다.

| 타입 | 접근 범위 | 쓰는 곳 |
|---|---|---|
| `ClusterIP` (기본) | 클러스터 내부 | 서비스 간 내부 통신 |
| `NodePort` | 각 노드 IP의 고정 포트(기본 30000-32767) | 테스트, 외부 LB 연결 |
| `LoadBalancer` | 클라우드 로드 밸런서 생성 | 외부 공개 (EKS에서는 NLB 등) |

클러스터 안에서는 `board-api.board.svc.cluster.local`(줄여서 같은 네임스페이스에서는 `board-api`)이라는 DNS 이름으로 접근한다. Compose의 서비스 이름 통신과 같은 역할이다.

### Namespace, ConfigMap, Secret

- **Namespace**: 클러스터 안의 논리적 구역. 팀이나 서비스별로 리소스를 나누고 권한·자원 할당량을 따로 건다.
- **ConfigMap**: 설정 값을 이미지와 분리한다. 환경 변수나 파일로 Pod에 넣는다.
- **Secret**: 비밀번호, 토큰 같은 민감한 값. 기본은 **base64 인코딩일 뿐 암호화가 아니다.** etcd 암호화(EKS는 KMS 봉투 암호화)와 RBAC으로 접근을 제한해야 하고, 실무에서는 외부 비밀 저장소와 연동하는 경우가 많다. CENTUM 프로젝트에서는 Secrets Manager에 두고 External Secrets로 쿠버네티스 Secret에 옮기는 방식을 썼다.

## 전체 예시

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: board-config
  namespace: board
data:
  APP_ENV: "dev"
  DB_HOST: "board-db"
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: board-api
  namespace: board
spec:
  replicas: 3
  selector:
    matchLabels:
      app: board-api          # 이 라벨의 Pod를 관리
  template:
    metadata:
      labels:
        app: board-api        # selector와 반드시 일치
    spec:
      containers:
        - name: api
          image: <레지스트리>/board-api:1.0.3
          ports:
            - containerPort: 8000
          envFrom:
            - configMapRef:
                name: board-config
---
apiVersion: v1
kind: Service
metadata:
  name: board-api
  namespace: board
spec:
  type: ClusterIP
  selector:
    app: board-api            # 이 라벨의 Pod로 트래픽 전달
  ports:
    - port: 80
      targetPort: 8000
```

Deployment의 `selector`, Pod 템플릿의 `labels`, Service의 `selector`가 같은 라벨(`app: board-api`)로 이어져 있다는 점이 핵심이다. 하나라도 어긋나면 Deployment가 생성되지 않거나 Service가 Pod를 찾지 못한다.

## kubectl 기본

```bash
kubectl create namespace board
kubectl apply -f board.yaml                   # 선언한 상태로 생성/수정
kubectl get pods -n board -o wide             # 노드, IP 포함
kubectl get deploy,rs,svc -n board
kubectl describe pod <pod> -n board           # 이벤트(스케줄링 실패, 이미지 오류 등)
kubectl logs -f deploy/board-api -n board
kubectl exec -it <pod> -n board -- sh
kubectl port-forward svc/board-api 8080:80 -n board   # 로컬에서 내부 서비스 확인
kubectl get deploy board-api -n board -o yaml # 실제 저장된 전체 정의
kubectl delete -f board.yaml
```

`kubectl apply`는 파일에 적힌 상태로 맞추는 **선언형** 명령이다. 같은 파일을 여러 번 적용해도 결과가 같다. 운영에서는 매니페스트를 Git에 두고 apply하는 방식으로 관리한다(Part 7의 CI/CD로 이어진다).

## Swarm과 용어 대응

| Docker Swarm | Kubernetes |
|---|---|
| 매니저 노드 | 컨트롤 플레인 |
| 워커 노드 | 워커 노드 |
| 태스크 | Pod |
| 서비스 (복제 수 유지) | Deployment + ReplicaSet |
| 서비스 이름 / 라우팅 메시 | Service |
| 스택 (compose 파일) | 매니페스트 묶음 (Helm, Kustomize) |
| secret | Secret |

## 자주 하는 실수

- Deployment `selector`와 템플릿 라벨이 달라 생성 오류.
- Service 셀렉터 오타로 엔드포인트가 비어 있음 → `kubectl get endpoints <svc>`로 확인한다.
- Secret이 암호화된 줄 알고 매니페스트를 Git에 그대로 올림.
- Pod를 직접 만들어 노드 장애 때 다시 살아나지 않음.
- 네임스페이스를 빼먹고 `kubectl get pods`에서 아무것도 안 보인다고 착각 → `-n` 또는 `-A`.

## 정리

- 쿠버네티스는 원하는 상태를 선언하고 컨트롤러가 실제 상태를 맞추는 시스템이다.
- 컨트롤 플레인(API 서버, etcd, 스케줄러, 컨트롤러)과 노드(kubelet, kube-proxy, 런타임)로 나뉘고, EKS는 컨트롤 플레인을 대신 운영한다.
- Deployment → ReplicaSet → Pod, 그리고 라벨로 Pod를 찾는 Service가 기본 조합이다.
- Secret은 base64일 뿐이니 저장소와 접근 권한을 따로 관리한다.
- 다음 글은 배포 운영(롤링 업데이트, 프로브, 리소스, HPA, PDB)이다.

## 참고 자료

- [Kubernetes Components](https://kubernetes.io/docs/concepts/overview/components/)
- [Deployments](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/)
- [Service](https://kubernetes.io/docs/concepts/services-networking/service/)
- Burns, Grant, Oppenheimer, Brewer, Wilkes, "Borg, Omega, and Kubernetes", ACM Queue, 2016. [링크](https://queue.acm.org/detail.cfm?ID=2898444) / [Google Research](https://research.google/pubs/pub44843/)
- 수업 자료: `deployment기본형식.txt`, `deployment.pdf`, `std20-test-app.yaml`, `쿠버네티스_EKS.pdf`, `Kubernetes_Operations_Deployment_Study_Guide_2026.pdf`
- CENTUM 발표 자료(v0.57)의 비밀 값 관리 설명
