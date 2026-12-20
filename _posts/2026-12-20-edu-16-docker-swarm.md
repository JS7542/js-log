---
title: "Docker Swarm으로 여러 서버에 컨테이너 운영하기"
description: 매니저와 워커, Raft 합의와 과반수, 서비스·태스크·스택, 라우팅 메시, 롤링 업데이트, AWS 보안그룹 포트까지
series: centum-edu
part: 4
order: 17
date: 2026-12-20 12:17:00 +0900
tags: [Docker, Swarm, 오케스트레이션, Raft, 오버레이]
---

8월 19일에 Docker Swarm 실습을 했고, 같은 날 AWS에서 Swarm을 구성한 과정을 벨로그용 글(`AWS_Docker_Swarm_Velog_게시용.md`)로 따로 정리해 뒀다. Compose는 서버 한 대 안에서만 동작한다. Swarm은 Docker에 내장된 오케스트레이션 기능이라서, 여러 서버를 하나의 클러스터로 묶어 컨테이너를 나눠 띄우고 죽은 컨테이너를 다시 살려 준다. Kubernetes로 넘어가기 전에 오케스트레이션의 기본 개념을 익히기 좋은 단계다.

## 용어부터

| 용어 | 의미 |
|---|---|
| 노드 (node) | 스웜에 참여한 Docker 엔진(서버) |
| 매니저 (manager) | 클러스터 상태를 관리하고 작업을 배치하는 노드. 기본적으로 작업도 실행한다 |
| 워커 (worker) | 배치받은 작업만 실행하는 노드 |
| 서비스 (service) | "이 이미지로 컨테이너 3개를 유지하라" 같은 원하는 상태의 선언 |
| 태스크 (task) | 서비스가 만든 개별 컨테이너 하나. 노드에 배치되는 단위 |
| 스택 (stack) | compose 파일로 정의한 여러 서비스의 묶음 |

사용자는 원하는 상태(desired state)를 선언하고, 매니저는 실제 상태가 그와 같아지도록 계속 맞춘다. 태스크 하나가 죽거나 노드가 빠지면 다른 노드에 새 태스크를 띄운다. 이 "선언하고 조정(reconcile)하는" 방식은 Kubernetes에서도 똑같이 나온다.

## 매니저와 Raft

매니저들은 Raft 합의 알고리즘으로 클러스터 상태를 공유한다. 상태 변경은 매니저 과반수가 동의해야 반영된다.

| 매니저 수 | 과반수 | 견딜 수 있는 매니저 장애 |
|---|---|---|
| 1 | 1 | 0 |
| 3 | 2 | 1 |
| 5 | 3 | 2 |
| 7 | 4 | 3 |

N대일 때 (N-1)/2대까지 장애를 견딘다. 4대는 3대와 견디는 수가 같으니 홀수로 둔다. 과반수를 잃으면 이미 돌던 컨테이너는 계속 돌지만, 새 배포나 노드 추가 같은 관리 작업을 할 수 없다. MySQL Group Replication의 과반수 규칙(Part 3)과 같은 원리다.

## AWS에서 구성할 때 열어야 할 포트

| 포트 | 프로토콜 | 용도 |
|---|---|---|
| 2377 | TCP | 클러스터 관리 (매니저와 통신) |
| 7946 | TCP/UDP | 노드 간 통신, 노드 탐색 |
| 4789 | UDP | 오버레이 네트워크 데이터(VXLAN) |

EC2 여러 대로 구성하면 보안그룹에서 이 포트들을 노드끼리만 허용해야 한다. 가장 간단한 방법은 노드 보안그룹이 자기 자신(같은 보안그룹)을 출처로 위 포트를 허용하는 규칙이다. Part 1에서 정리한 "보안그룹이 보안그룹을 참조하는" 방식이다. 이 포트가 막혀 있으면 `join`은 되는데 다른 노드의 컨테이너와는 통신이 안 되는 식으로 증상이 애매하게 나타난다.

## 클러스터 만들기

```bash
# 매니저 노드
docker swarm init --advertise-addr <매니저 사설IP>
# 출력된 join 명령을 워커에서 실행
docker swarm join --token <워커 토큰> <매니저 사설IP>:2377

# 매니저에서 확인
docker node ls
docker swarm join-token worker     # 토큰 다시 보기
docker swarm join-token manager    # 매니저로 참여시킬 토큰
```

join 토큰은 클러스터에 들어올 수 있는 자격 증명이라서 노출되면 안 된다. 유출이 의심되면 `docker swarm join-token --rotate worker`로 바꾼다.

## 서비스 배포와 확장

```bash
docker service create --name web --replicas 3 -p 80:80 nginx:1.27
docker service ls
docker service ps web            # 태스크가 어느 노드에 떴는지
docker service scale web=5
docker service logs -f web
docker service rm web
```

### 라우팅 메시

`-p 80:80`으로 공개하면 모든 노드의 80번 포트가 이 서비스로 연결된다. 태스크가 없는 노드로 요청이 와도 스웜의 ingress 네트워크가 태스크가 있는 노드로 넘겨 준다. 그래서 앞단 로드 밸런서(ALB 등)는 아무 노드에나 트래픽을 보내면 된다.

```mermaid
flowchart LR
  LB[로드 밸런서] --> N1[노드1 :80]
  LB --> N2[노드2 :80]
  LB --> N3[노드3 :80]
  subgraph mesh[ingress 라우팅 메시]
    N1 --> T1[web 태스크]
    N2 --> T2[web 태스크]
    N3 -. 태스크 없음, 다른 노드로 전달 .-> T1
  end
```

## 롤링 업데이트와 롤백

```bash
docker service update \
  --image nginx:1.27.3 \
  --update-parallelism 1 \
  --update-delay 10s \
  web

docker service rollback web       # 직전 설정으로 되돌리기
```

태스크를 한 번에 하나씩, 10초 간격으로 교체한다. 전체를 한꺼번에 바꾸지 않으니 서비스가 계속 응답한다.

## 노드 점검

```bash
docker node update --availability drain <노드>    # 태스크를 다른 노드로 옮기고 새 배치 중단
# 패치, 재부팅 등 작업
docker node update --availability active <노드>
```

## 스택: compose 파일로 배포

Compose 파일에 `deploy` 항목을 더하면 Swarm에 그대로 배포할 수 있다.

```yaml
services:
  web:
    image: nginx:1.27
    ports:
      - "80:80"
    deploy:
      replicas: 3
      update_config:
        parallelism: 1
        delay: 10s
      restart_policy:
        condition: on-failure
      resources:
        limits:
          cpus: "0.5"
          memory: 256M
      placement:
        constraints:
          - node.role == worker
    networks: [front]

networks:
  front:
    driver: overlay
```

```bash
docker stack deploy -c stack.yaml board
docker stack services board
docker stack rm board
```

`build:`는 스택 배포에서 지원되지 않는다. 이미지를 미리 빌드해서 레지스트리에 올려 두고 `image:`로 지정해야 각 노드가 내려받을 수 있다.

비밀 값은 `docker secret create db_password -`로 만들고 서비스에 연결하면 컨테이너 안의 `/run/secrets/db_password` 파일로 전달된다. 환경 변수보다 노출 범위가 좁다.

## Swarm과 Kubernetes

| 항목 | Docker Swarm | Kubernetes |
|---|---|---|
| 설치 | Docker에 내장, `swarm init` 한 줄 | 별도 구성 요소 다수 (관리형 EKS 등 사용) |
| 배포 단위 | 서비스 / 태스크 | Deployment / Pod |
| 설정 형식 | compose 파일 + `deploy` | 매니페스트 YAML (오브젝트 종류가 많음) |
| 확장성·생태계 | 단순, 기능 제한적 | 자동 확장, 다양한 컨트롤러, 큰 생태계 |

Swarm은 배우기 쉽고 작은 규모에는 충분하다. 다만 자동 확장, 세밀한 네트워크·권한 정책, 클라우드 연동 같은 기능은 Kubernetes가 훨씬 풍부하다. 교육과정도 Swarm 다음에 Kubernetes로 넘어갔고, 프로젝트에서는 EKS를 썼다.

## 막히기 쉬운 곳

보안그룹에서 2377, 7946, 4789를 안 열면 노드 간 통신이 실패한다. 특히 4789는 UDP다. 매니저를 2대나 4대로 구성하는 것, 매니저 1대로 운영하다가 그 서버가 죽어서 관리가 안 되는 것도 흔하다. 스택 파일에 `build:`만 두고 배포하면 다른 노드가 이미지를 받지 못한다. `--advertise-addr`에 퍼블릭 IP를 쓰면 노드 간 통신이 인터넷을 거치게 된다.

## Swarm 다음은 쿠버네티스

Swarm은 원하는 상태를 선언하면 매니저가 실제 상태를 맞추는 오케스트레이터다. 매니저는 Raft 과반수로 동작하니 홀수로 두고, 노드 사이에는 2377/TCP, 7946/TCP·UDP, 4789/UDP를 허용한다. 라우팅 메시, 롤링 업데이트, drain으로 무중단 운영의 기본을 익힐 수 있다. 다음 Part는 Kubernetes와 EKS다.

## 참고 자료

- [Swarm mode key concepts](https://docs.docker.com/engine/swarm/key-concepts/)
- [Getting started with Swarm mode](https://docs.docker.com/engine/swarm/swarm-tutorial/)
- [Administer and maintain a swarm of Docker Engines](https://docs.docker.com/engine/swarm/admin_guide/)
- [Raft consensus in swarm mode](https://docs.docker.com/engine/swarm/raft/)
- [Use Swarm mode routing mesh](https://docs.docker.com/engine/swarm/ingress/)
- [Overlay network driver](https://docs.docker.com/engine/network/drivers/overlay/)
- 수업 자료: `AWS_Docker_Swarm_Velog_게시용.md`, `docker-swarm.html`
