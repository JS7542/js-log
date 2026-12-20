---
title: "Docker 이미지와 컨테이너: 개념부터 기본 명령까지"
description: VM과 컨테이너의 차이, 네임스페이스와 cgroup, 이미지 레이어, 컨테이너 생명주기와 자주 쓰는 명령
series: centum-edu
part: 4
order: 13
date: 2026-12-20 12:13:00 +0900
tags: [Docker, 컨테이너, 이미지, 리눅스]
---

Docker 파트는 8월 12일에 `docker_이미지와_컨테이너.pdf`와 `도커_개발환경_구축.pdf`가 들어오면서 시작됐다. 중간 평가 즈음에는 설치, 명령, 빌드, Compose, Swarm을 각각 정리한 페이지(`docker-install.html`, `docker-command.html` 등)도 직접 만들어 뒀다. 이 글은 그중 기본 개념과 명령을 다룬다.

## 컨테이너가 필요한 이유

앞에서 user-data로 서버 세팅을 자동화했지만, 같은 스크립트도 OS 버전이나 이미 깔려 있는 라이브러리에 따라 결과가 달라질 수 있다. "내 PC에서는 되는데 서버에서는 안 된다"는 바로 그 문제다. 컨테이너는 앱과 실행 환경(런타임, 라이브러리, 설정)을 이미지 하나로 묶어서, 어디서 실행해도 같은 환경을 만든다.

## VM과 컨테이너

| 항목 | 가상 머신(VM) | 컨테이너 |
|---|---|---|
| 격리 단위 | 하드웨어 가상화, 게스트 OS 전체 | 호스트 커널을 공유하는 프로세스 |
| 크기 | 수 GB | 수십~수백 MB |
| 시작 시간 | 수십 초 ~ 분 | 보통 1초 안팎 |
| 격리 강도 | 강함 | VM보다 약함 (커널 공유) |

컨테이너는 결국 격리된 리눅스 프로세스다. 커널 기능 두 가지로 만든다.

하나는 네임스페이스(namespace)로, 프로세스가 보는 세상을 나눈다. PID, 네트워크, 마운트, 호스트명(UTS), IPC, 사용자 네임스페이스가 있다. 컨테이너 안에서 `ps`를 치면 자기 프로세스만 보이는 이유다. 다른 하나는 cgroup으로, 프로세스가 쓸 수 있는 CPU와 메모리 같은 자원을 제한하고 측정한다.

커널을 공유하기 때문에 리눅스 컨테이너는 리눅스 커널 위에서 돈다. 윈도우나 맥의 Docker Desktop은 내부에 리눅스 VM을 하나 띄우고 그 위에서 컨테이너를 실행한다.

## Docker는 이렇게 생겼다

```mermaid
flowchart LR
  CLI[docker CLI] -- REST API --> D[dockerd<br/>Docker 데몬]
  D -- pull / push --> R[(레지스트리<br/>Docker Hub, ECR)]
  D --> I[이미지]
  I --> C1[컨테이너 1]
  I --> C2[컨테이너 2]
```

내가 치는 `docker` 명령은 클라이언트(CLI)이고, 데몬에 API 요청을 보낸다. 데몬(dockerd)이 이미지 빌드, 컨테이너 실행, 네트워크와 볼륨 관리를 실제로 한다. 레지스트리는 이미지 저장소로, 공개 저장소인 Docker Hub나 AWS의 ECR 등이 있다.

## 이미지와 컨테이너

이미지는 읽기 전용 레이어를 쌓은 실행 환경의 스냅샷이다. `이름:태그`(예: `nginx:1.27`)로 부르고, 내용이 같은지 정확히 가리킬 때는 다이제스트(`sha256:...`)를 쓴다. 컨테이너는 이미지 위에 쓰기 가능한 레이어 하나를 얹어서 실행한 것이다. 컨테이너 안에서 만든 파일은 이 레이어에 쌓이고, 컨테이너를 지우면 같이 사라진다.

```text
┌─────────────────────────┐
│ 쓰기 레이어 (컨테이너별)   │  ← 컨테이너 삭제 시 사라짐
├─────────────────────────┤
│ 앱 코드 레이어            │
│ 라이브러리 설치 레이어      │  ← 이미지 (읽기 전용, 여러 컨테이너가 공유)
│ 베이스 OS 레이어          │
└─────────────────────────┘
```

같은 이미지로 컨테이너를 10개 띄워도 이미지 레이어는 한 벌만 디스크에 있다. 이 레이어 구조는 다음 글(Dockerfile)의 빌드 캐시와도 이어진다.

## 설치

```bash
# Amazon Linux 2023
sudo dnf install -y docker
sudo systemctl enable --now docker
sudo usermod -aG docker ec2-user     # 다시 로그인해야 적용
docker version
docker run --rm hello-world
```

`docker` 그룹에 들어가면 `sudo` 없이 명령을 쓸 수 있다. 다만 Docker 데몬은 root 권한으로 돌아서 docker 그룹은 사실상 root 권한이나 마찬가지다. 아무 계정이나 넣으면 안 된다.

## 자주 쓰는 명령

```bash
# 이미지
docker pull nginx:1.27            # 내려받기
docker images                     # 목록
docker rmi nginx:1.27             # 삭제
docker image inspect nginx:1.27   # 레이어, 환경 변수, 기본 명령 확인

# 컨테이너 실행
docker run -d --name web -p 8080:80 nginx:1.27   # 백그라운드 실행, 호스트 8080 → 컨테이너 80
docker run --rm -it ubuntu:24.04 bash            # 대화형 실행, 종료 시 자동 삭제
docker run -d -e APP_ENV=dev --name app myapp:1.0

# 상태 확인
docker ps                 # 실행 중
docker ps -a              # 종료된 것 포함
docker logs -f web        # 로그 따라가기
docker exec -it web sh    # 실행 중인 컨테이너 안에서 명령
docker inspect web        # IP, 마운트, 설정 전체
docker stats              # CPU/메모리 실시간

# 정지·삭제
docker stop web && docker rm web
docker system df          # 이미지·컨테이너·볼륨이 쓰는 디스크
docker system prune       # 안 쓰는 리소스 정리 (지우기 전에 목록 확인)
```

`-p 호스트포트:컨테이너포트` 순서가 헷갈리기 쉽다. 왼쪽이 밖(호스트), 오른쪽이 안(컨테이너)이다.

## 컨테이너 생명주기

```mermaid
stateDiagram-v2
  [*] --> Created: docker create
  Created --> Running: docker start
  Running --> Paused: docker pause
  Paused --> Running: docker unpause
  Running --> Exited: docker stop / 메인 프로세스 종료
  Exited --> Running: docker start
  Exited --> [*]: docker rm
```

컨테이너는 메인 프로세스(PID 1)가 살아 있는 동안만 실행된다. `docker run ubuntu`가 바로 종료되는 건 기본 명령 `bash`가 입력 없이 끝나 버리기 때문이다. 웹서버처럼 계속 떠 있어야 하는 프로세스를 포그라운드로 실행해야 컨테이너가 유지된다.

## 개발 환경으로 쓰기

`도커_개발환경_구축.pdf`의 요점은 로컬에 런타임을 설치하지 않고 컨테이너로 개발 환경을 만드는 것이다. 소스 코드를 바인드 마운트하면 편집은 호스트에서, 실행은 컨테이너에서 하게 된다.

```bash
docker run --rm -it \
  -v "$(pwd)":/app -w /app \
  -p 8000:8000 \
  python:3.12-slim bash
# 컨테이너 안에서 pip install, 앱 실행
```

팀원 모두가 같은 이미지로 개발하면 버전 차이로 생기는 문제가 줄어든다.

## 레지스트리에 올리기

```bash
docker tag myapp:1.0 <사용자명>/myapp:1.0
docker login
docker push <사용자명>/myapp:1.0

# AWS ECR
aws ecr get-login-password --region ap-northeast-2 \
  | docker login --username AWS --password-stdin <계정ID>.dkr.ecr.ap-northeast-2.amazonaws.com
docker tag myapp:1.0 <계정ID>.dkr.ecr.ap-northeast-2.amazonaws.com/myapp:1.0
docker push <계정ID>.dkr.ecr.ap-northeast-2.amazonaws.com/myapp:1.0
```

ECR 로그인 토큰은 12시간 유효하다. CI/CD 파이프라인(Part 7)에서는 이 과정을 자동화한다.

## 자주 만나는 문제

`latest` 태그만 쓰면 어느 버전이 돌고 있는지 알 수 없게 된다. 버전 태그나 커밋 해시 태그를 쓴다. 컨테이너 안에 데이터를 저장했다가 `docker rm`으로 날리는 일도 흔한데, 이건 볼륨으로 풀어야 한다(다다음 글). 컨테이너가 바로 종료되면 메인 프로세스가 포그라운드로 도는지 확인하고, `docker logs`로 종료 원인을 본다. 호스트 포트가 겹치면 `port is already allocated`가 나오니 다른 호스트 포트로 매핑한다. `docker system prune -a`는 필요한 이미지까지 지워 버리니 조심한다.

## 다음은 Dockerfile

컨테이너는 네임스페이스로 격리하고 cgroup으로 자원을 제한한 프로세스다. 이미지는 읽기 전용 레이어이고 컨테이너는 그 위의 쓰기 레이어이며, 메인 프로세스가 살아 있는 동안만 실행된다. 다음 글에서는 Dockerfile로 직접 이미지를 만드는 방법을 본다.

## 참고 자료

- [What is a container? (Docker overview)](https://docs.docker.com/get-started/docker-overview/)
- [How image layers and the build cache work](https://docs.docker.com/learn/content/how-image-layers-and-the-build-cache-work/)
- [namespaces(7) - Linux manual page](https://man7.org/linux/man-pages/man7/namespaces.7.html)
- [cgroups(7) - Linux manual page](https://man7.org/linux/man-pages/man7/cgroups.7.html)
- 수업 자료: `docker_이미지와_컨테이너.pdf`, `도커_개발환경_구축.pdf`, `docker-install.html`, `docker-command.html`
