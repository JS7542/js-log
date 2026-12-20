---
title: "쿠버네티스 배포 운영: 롤링 업데이트, 프로브, 리소스, HPA, PDB"
description: 무중단 배포 설정, liveness·readiness·startup 프로브, requests와 limits, HPA 계산식, PDB, 자주 보는 오류 상태
series: centum-edu
part: 5
order: 19
date: 2026-12-20 12:19:00 +0900
tags: [Kubernetes, 롤링업데이트, Probe, HPA, PDB, 운영]
---

앞 글에서 Deployment를 띄웠다. 실제로 운영하려면 새 버전을 끊김 없이 배포하고, 아픈 Pod는 트래픽에서 빼고, 부하가 늘면 Pod를 늘리고, 점검 중에도 최소 개수는 유지해야 한다. 수업 자료로는 `deployment.pdf`와 10월의 `Kubernetes_Operations_Deployment_Study_Guide_2026.pdf`, `클라우드 컨테이너 운영 및 배포.pdf`가 이 내용이다.

## 롤링 업데이트

Deployment의 기본 전략은 `RollingUpdate`다. 새 ReplicaSet의 Pod를 조금씩 늘리면서 이전 Pod를 줄인다.

```yaml
spec:
  replicas: 4
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxSurge: 1          # 원하는 개수보다 최대 몇 개 더 띄울 수 있나 (기본 25%)
      maxUnavailable: 0    # 업데이트 중 최대 몇 개까지 줄어도 되나 (기본 25%)
  minReadySeconds: 10      # Ready 후 이 시간 동안 안정적이어야 사용 가능으로 간주
```

`maxUnavailable: 0`, `maxSurge: 1`이면 새 Pod 하나가 Ready가 된 뒤에야 기존 Pod 하나를 내린다. 가용 개수가 줄지 않는 대신 잠깐 Pod 하나만큼 자원이 더 필요하다.

```bash
kubectl set image deploy/board-api api=<레지스트리>/board-api:1.0.4 -n board
kubectl rollout status deploy/board-api -n board     # 진행 상황
kubectl rollout history deploy/board-api -n board    # 리비전 목록
kubectl rollout undo deploy/board-api -n board       # 직전 버전으로
kubectl rollout undo deploy/board-api --to-revision=3 -n board
kubectl rollout restart deploy/board-api -n board    # 같은 이미지로 Pod 재생성
```

다른 전략인 `Recreate`는 기존 Pod를 모두 내린 뒤에 새 Pod를 띄운다. 다운타임이 생기지만 두 버전이 동시에 돌면 안 되는 경우에 쓴다.

## 프로브로 Pod가 건강한지 알려 주기

롤링 업데이트가 무중단이 되려면 쿠버네티스가 "새 Pod가 요청을 받을 준비가 됐는지"를 알아야 한다. 이걸 알려 주는 게 프로브다.

| 프로브 | 실패하면 | 용도 |
|---|---|---|
| `readinessProbe` | Service 엔드포인트에서 빠짐 (재시작 안 함) | 요청을 받을 준비가 됐는지 |
| `livenessProbe` | 컨테이너 재시작 | 멈춰서 스스로 회복 못 하는 상태 감지 |
| `startupProbe` | 성공할 때까지 다른 프로브 보류, 시간 초과 시 재시작 | 시작이 느린 앱 보호 |

```yaml
containers:
  - name: api
    image: <레지스트리>/board-api:1.0.4
    ports:
      - containerPort: 8000
    startupProbe:
      httpGet: { path: /health, port: 8000 }
      periodSeconds: 5
      failureThreshold: 24        # 최대 2분까지 기동 대기
    readinessProbe:
      httpGet: { path: /ready, port: 8000 }
      periodSeconds: 5
    livenessProbe:
      httpGet: { path: /health, port: 8000 }
      periodSeconds: 10
      failureThreshold: 3
```

readiness는 DB 연결 같은 의존성까지 확인해도 되지만, liveness에 외부 의존성을 넣으면 안 된다. DB가 잠깐 느려졌을 뿐인데 모든 Pod가 재시작되는 연쇄 장애가 생길 수 있다. 프로브 방식은 `httpGet`, `tcpSocket`, `exec`, `grpc`가 있다.

## 정상 종료

Pod가 내려갈 때는 SIGTERM을 받고 `terminationGracePeriodSeconds`(기본 30초) 안에 끝내야 한다. 그 사이에 Service 엔드포인트에서 빠지는 처리와 앱 종료가 동시에 진행되기 때문에, 아직 들어오는 요청을 놓치지 않도록 `preStop`에서 잠깐 기다리는 패턴을 많이 쓴다.

```yaml
lifecycle:
  preStop:
    exec:
      command: ["sh", "-c", "sleep 5"]
```

Dockerfile 글에서 다룬 exec 형식 `CMD`가 여기서 중요해진다. shell 형식이면 SIGTERM이 앱에 전달되지 않아서 30초를 다 채우고 강제 종료된다.

## 리소스: requests와 limits

```yaml
resources:
  requests:
    cpu: "250m"        # 0.25 vCPU
    memory: "256Mi"
  limits:
    cpu: "500m"
    memory: "512Mi"
```

| 항목 | 의미 | 초과하면 |
|---|---|---|
| `requests` | 스케줄러가 노드를 고를 때 예약하는 양 | (보장되는 기준값) |
| `limits` CPU | 사용 상한 | 스로틀링(느려짐) |
| `limits` 메모리 | 사용 상한 | 컨테이너 종료 (`OOMKilled`) |

requests와 limits를 어떻게 설정했는지에 따라 Pod의 QoS 등급이 정해지고, 노드 메모리가 부족하면 낮은 등급부터 쫓겨난다.

| QoS | 조건 | 축출 우선순위 |
|---|---|---|
| Guaranteed | 모든 컨테이너가 CPU·메모리 requests = limits | 가장 늦게 |
| Burstable | requests나 limits가 일부만 있음 | 중간 |
| BestEffort | 아무것도 없음 | 가장 먼저 |

requests를 너무 크게 잡으면 노드가 비어 있는데도 Pod를 못 올리고, 너무 작게 잡으면 한 노드에 몰려서 서로 자원을 뺏는다. 실제 사용량을 모니터링(Part 9)으로 보면서 조정한다.

## HPA로 부하에 따라 Pod 수 조절

HorizontalPodAutoscaler는 지표를 보고 Deployment의 replicas를 바꾼다. CPU와 메모리 지표를 쓰려면 클러스터에 metrics-server가 있어야 한다.

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: board-api
  namespace: board
spec:
  scaleTargetRef:
    apiVersion: apps/v1
    kind: Deployment
    name: board-api
  minReplicas: 3
  maxReplicas: 20
  metrics:
    - type: Resource
      resource:
        name: cpu
        target:
          type: Utilization
          averageUtilization: 60     # requests 대비 평균 60% 유지
```

계산식은 이렇다.

```text
원하는 replicas = ceil( 현재 replicas × 현재 지표 값 / 목표 지표 값 )
예) 4개가 평균 CPU 90% → ceil(4 × 90 / 60) = 6개
```

CPU 사용률은 requests 대비 비율이라서 requests가 없으면 HPA가 계산하지 못한다. 늘리는 건 빠르게, 줄이는 건 천천히 한다. 축소에는 기본 5분의 안정화 기간이 있어서 지표가 출렁여도 Pod 수가 흔들리지 않는다. 그리고 HPA는 Pod를 늘릴 뿐 노드를 늘리지는 않는다. 노드가 꽉 차면 Pod는 `Pending`에 머문다. 노드를 늘리는 건 다음 글의 Karpenter 몫이다.

## PDB로 점검 중에도 최소 개수 지키기

노드 업그레이드나 `kubectl drain`처럼 계획된 중단(voluntary disruption) 때 한꺼번에 Pod가 빠지지 않게 막는다.

```yaml
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: board-api
  namespace: board
spec:
  minAvailable: 2          # 또는 maxUnavailable: 1
  selector:
    matchLabels:
      app: board-api
```

PDB는 노드 장애 같은 비계획 중단은 막지 못한다. 그쪽은 replicas를 여러 개 두고 여러 AZ에 분산하는 것으로 대비한다. 반대로 replicas가 2인데 `minAvailable: 2`로 두면 drain이 영원히 끝나지 않으니 주의한다.

## 자주 보는 오류 상태

| 상태 | 뜻 | 확인할 것 |
|---|---|---|
| `Pending` | 배치될 노드가 없음 | `describe`의 이벤트: 자원 부족, nodeSelector/taint 불일치 |
| `ImagePullBackOff` | 이미지를 못 받음 | 이미지 이름·태그 오타, 레지스트리 권한, 프라이빗 서브넷의 NAT/엔드포인트 |
| `CrashLoopBackOff` | 시작 후 계속 죽음 | `kubectl logs --previous`, 설정·비밀 값 누락 |
| `OOMKilled` | 메모리 limit 초과 | limit 조정, 메모리 누수 |
| `Running`인데 0/1 Ready | readiness 실패 | 프로브 경로·포트, 의존 서비스 |

```bash
kubectl describe pod <pod> -n board        # 맨 아래 Events가 핵심
kubectl logs <pod> -n board --previous     # 직전에 죽은 컨테이너 로그
kubectl get events -n board --sort-by=.lastTimestamp
kubectl top pods -n board                  # 실제 사용량 (metrics-server 필요)
```

## 다음은 EKS의 ALB Ingress

롤링 업데이트는 `maxSurge`와 `maxUnavailable`로 속도와 가용성을 조절하고 `rollout undo`로 되돌린다. readiness는 트래픽 제외, liveness는 재시작, startup은 느린 기동 보호이고 liveness에는 외부 의존성을 넣지 않는다. requests는 배치 기준, limits는 상한이며 메모리를 넘으면 OOMKilled다. HPA는 requests 대비 지표로 Pod 수를, PDB는 계획된 중단 때 최소 개수를 지킨다. 다음 글은 EKS에서 외부 트래픽을 받는 ALB Ingress다.

## 참고 자료

- [Performing a Rolling Update](https://kubernetes.io/docs/tasks/run-application/update-deployment-rolling/)
- [Liveness, Readiness, and Startup Probes](https://kubernetes.io/docs/concepts/workloads/pods/probes/)
- [Resource Management for Pods and Containers](https://kubernetes.io/docs/concepts/configuration/manage-resources-containers/)
- [Pod Quality of Service Classes](https://kubernetes.io/docs/concepts/workloads/pods/pod-qos/)
- [Horizontal Pod Autoscaling](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale/)
- [Specifying a Disruption Budget for your Application](https://kubernetes.io/docs/tasks/run-application/configure-pdb/) / [Disruptions](https://kubernetes.io/docs/concepts/workloads/pods/disruptions/)
- 수업 자료: `deployment.pdf`, `Kubernetes_Operations_Deployment_Study_Guide_2026.pdf`, `클라우드 컨테이너 운영 및 배포.pdf`
