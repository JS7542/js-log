---
title: "Dockerfile 빌드 정리: 레이어 캐시, 멀티 스테이지, 보안"
description: Dockerfile 명령어, 빌드 컨텍스트와 .dockerignore, 레이어 캐시를 살리는 순서, CMD와 ENTRYPOINT, 멀티 스테이지 빌드
series: centum-edu
part: 4
order: 14
date: 2026-12-20 12:14:00 +0900
tags: [Docker, Dockerfile, 빌드, 멀티스테이지]
---

8월 13일 수업 자료가 `dockerfile을_이용한_이미지_build.pdf`와 `dot_dockerignore.txt`였다. 10월에는 게시판 프로젝트 실습에서 `Dockerfile`과 엔트리포인트 스크립트(`docker-entrypoint-tls.sh`)를 같이 다뤘다. 남이 만든 이미지를 가져다 쓰는 단계에서 내 앱을 이미지로 만드는 단계로 넘어가는 부분이다.

## Dockerfile 명령어

| 명령 | 역할 |
|---|---|
| `FROM` | 베이스 이미지 지정. 모든 Dockerfile의 시작 |
| `WORKDIR` | 이후 명령의 작업 디렉터리 (없으면 생성) |
| `COPY` | 빌드 컨텍스트의 파일을 이미지로 복사 |
| `ADD` | COPY + URL 다운로드·압축 해제. 특별한 이유가 없으면 COPY를 쓴다 |
| `RUN` | 빌드 중 명령 실행 (패키지 설치 등). 결과가 레이어가 된다 |
| `ENV` | 컨테이너 실행 시에도 남는 환경 변수 |
| `ARG` | 빌드할 때만 쓰는 변수 (`--build-arg`) |
| `EXPOSE` | 컨테이너가 쓰는 포트를 문서화. 실제 공개는 `-p`로 한다 |
| `USER` | 이후 명령과 컨테이너를 실행할 사용자 |
| `CMD` | 컨테이너 시작 시 기본 명령 (실행 시 인자로 덮어쓸 수 있음) |
| `ENTRYPOINT` | 컨테이너 시작 시 항상 실행할 명령 |
| `HEALTHCHECK` | 컨테이너 상태 검사 명령 |

## 기본 예: FastAPI 앱

```dockerfile
FROM python:3.12-slim

WORKDIR /app

# 1) 의존성 먼저 (자주 안 바뀌는 것)
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# 2) 소스 코드 나중에 (자주 바뀌는 것)
COPY . .

# 3) root가 아닌 사용자로 실행
RUN useradd -r -u 10001 appuser
USER appuser

EXPOSE 8000
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
```

```bash
docker build -t board-api:1.0 .
docker run -d -p 8000:8000 --name api board-api:1.0
docker history board-api:1.0      # 레이어별 크기
```

마지막의 `.`은 빌드 컨텍스트다. 이 디렉터리 내용이 통째로 데몬에 전달되고, `COPY`는 이 안의 파일만 가져올 수 있다.

## .dockerignore

빌드 컨텍스트에 불필요한 파일이 섞여 있으면 빌드가 느려지고, 비밀 파일이 이미지에 들어갈 위험이 생긴다. `.dockerignore`로 제외한다.

```text
.git
__pycache__/
*.pyc
.venv/
node_modules/
.env
*.pem
Dockerfile
docker-compose*.yml
```

`COPY . .`는 컨텍스트 전체를 복사하니까, `.env`나 키 파일이 `.dockerignore`에 없으면 그대로 이미지에 들어간다. 이미지는 레지스트리에 올라가서 여러 사람이 받아 가므로 이건 곧 비밀 유출이다.

## 레이어 캐시와 명령 순서

각 명령은 레이어 하나를 만들고, Docker는 명령과 입력 파일이 이전과 같으면 그 레이어를 캐시에서 재사용한다. 어떤 레이어가 바뀌면 그 아래 레이어는 전부 다시 빌드한다.

```text
FROM python:3.12-slim          캐시 ✓
COPY requirements.txt .        캐시 ✓ (requirements 안 바뀜)
RUN pip install ...            캐시 ✓  ← 오래 걸리는 단계를 재사용
COPY . .                       다시 실행 (소스 변경)
CMD ...                        다시 실행
```

그래서 자주 바뀌지 않는 건 위에, 자주 바뀌는 건 아래에 둔다. 위 예에서 `COPY . .`를 `pip install`보다 먼저 쓰면 코드 한 줄만 고쳐도 의존성 설치를 매번 다시 하게 된다.

`RUN` 줄을 합치는 것도 같은 맥락이다.

```dockerfile
# 패키지 목록 갱신과 설치를 한 레이어에서, 캐시 파일 정리까지
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*
```

`apt-get update`만 따로 한 줄로 두면 그 레이어가 캐시되어서, 나중에 설치 목록을 바꿔도 오래된 패키지 목록으로 설치하는 문제가 생긴다.

## CMD와 ENTRYPOINT

| 조합 | `docker run 이미지` | `docker run 이미지 bash` |
|---|---|---|
| `CMD ["python","app.py"]` | `python app.py` | `bash` (CMD가 대체됨) |
| `ENTRYPOINT ["python"]` + `CMD ["app.py"]` | `python app.py` | `python bash` (인자만 대체) |

쓸 때는 exec 형식(JSON 배열)으로 쓴다.

```dockerfile
CMD ["uvicorn", "main:app"]     # exec 형식: uvicorn이 PID 1
CMD uvicorn main:app            # shell 형식: /bin/sh -c 가 PID 1, uvicorn은 자식
```

shell 형식은 `/bin/sh`가 PID 1이 되어서 `docker stop`이 보낸 SIGTERM이 앱에 전달되지 않을 수 있다. 그러면 정상 종료를 기다리는 시간(기본 10초)이 지난 뒤에 강제로 종료된다.

설정 파일을 만들거나 인증서를 준비하는 것처럼 시작하기 전에 할 일이 있으면 엔트리포인트 스크립트를 쓰고, 마지막에 `exec`로 원래 명령에 PID 1을 넘긴다.

```bash
#!/bin/sh
# docker-entrypoint.sh (패턴 예시)
set -e
# 시작 전 준비 작업 (환경 변수로 설정 파일 만들기 등)
envsubst < /etc/app/config.tmpl > /etc/app/config.yml
exec "$@"     # CMD로 받은 명령을 PID 1로 실행
```

```dockerfile
COPY docker-entrypoint.sh /usr/local/bin/
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["uvicorn", "main:app", "--host", "0.0.0.0"]
```

## 멀티 스테이지 빌드

빌드에 필요한 도구(컴파일러, 빌드용 패키지)와 실행에 필요한 것은 다르다. 멀티 스테이지 빌드는 빌드 단계와 실행 단계를 나누고, 실행 이미지에는 결과물만 복사한다.

```dockerfile
# 1단계: 프런트엔드 빌드
FROM node:22-alpine AS build
WORKDIR /src
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build          # /src/dist 생성

# 2단계: 정적 파일만 nginx로 서빙
FROM nginx:1.27-alpine
COPY --from=build /src/dist /usr/share/nginx/html
EXPOSE 80
```

최종 이미지에는 node와 `node_modules`가 없어서 크기가 크게 줄고, 공격 표면(설치된 패키지 수)도 줄어든다. 빌드 단계만 따로 실행하고 싶으면 `docker build --target build .`을 쓴다.

## 이미지 보안 체크

비밀은 이미지에 넣지 않는다. `ENV`나 `ARG`로 넘긴 값은 `docker history`나 이미지 메타데이터에 남는다. 빌드에 꼭 필요한 비밀은 BuildKit의 시크릿 마운트(`RUN --mount=type=secret,...`)를 쓰고, 실행할 때의 비밀은 환경 변수나 시크릿 저장소에서 주입한다. root로 실행하지 않도록 `USER`로 일반 사용자를 지정하고, 베이스 이미지는 `python:3.12-slim`처럼 필요한 것만 든 작은 이미지에 버전을 고정해서 쓴다(`latest`는 피한다). 만든 이미지는 스캔한다. 프로젝트 파이프라인에서는 Trivy로 이미지 취약점을 검사했다(Part 7과 프로젝트 시리즈에서 다룬다).

## Dockerfile에서 자주 나는 문제

- `COPY . .`를 의존성 설치보다 먼저 써서 매번 전체를 재설치한다.
- `.dockerignore`가 없어서 `.git`, `node_modules`, `.env`까지 컨텍스트에 들어간다.
- shell 형식 `CMD` 때문에 종료 신호가 앱에 전달되지 않는다.
- `apt-get update`를 별도 레이어로 둬서 오래된 패키지 목록으로 설치한다.
- 빌드 컨텍스트 밖의 파일을 `COPY ../file`로 가져오려다 실패한다.

## 컨테이너를 서로 잇기

Dockerfile은 위에서 아래로 레이어를 쌓고 바뀐 레이어 아래는 다시 빌드하니, 자주 바뀌는 건 아래에 둔다. `.dockerignore`로 불필요한 파일과 비밀을 빼고, `CMD`와 `ENTRYPOINT`는 exec 형식으로, 엔트리포인트 스크립트는 `exec "$@"`로 끝낸다. 멀티 스테이지로 실행 이미지를 작고 안전하게 만든다. 컨테이너 네트워크와 볼륨이 그다음이다.

## 참고 자료

- [Dockerfile reference](https://docs.docker.com/reference/dockerfile/)
- [Multi-stage builds](https://docs.docker.com/build/building/multi-stage/)
- [Building best practices](https://docs.docker.com/build/building/best-practices/)
- [Build context (.dockerignore)](https://docs.docker.com/build/concepts/context/)
- [Optimize cache usage in builds](https://docs.docker.com/build/cache/optimize/)
- 수업 자료: `dockerfile을_이용한_이미지_build.pdf`, `dot_dockerignore.txt`, `docker-build.html`, 10월 게시판 실습의 `Dockerfile`, `docker-entrypoint-tls.sh`
