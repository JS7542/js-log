---
title: "Docker Compose로 Nginx, FastAPI, MySQL을 YAML 하나에 묶기"
description: compose 파일 구조, 서비스 이름 기반 통신, depends_on과 healthcheck, 환경 변수와 비밀, 자주 쓰는 명령
series: centum-edu
part: 4
order: 16
date: 2026-12-20 12:16:00 +0900
tags: [Docker, DockerCompose, Nginx, FastAPI, MySQL]
---

8월 14일에 `docker_compose.pdf`를 배웠고, 8월 18일 `nginx-jinja2-board` 실습에서 바로 적용했다. 실습 폴더는 `nginx/html`(정적 페이지 `index`, `about`, `status`)과 `fastapi/app/templates`(Jinja2 템플릿 `board`, `kubernetes`)로 나뉘어 있다. 9월 중순에는 같은 실습을 `docker-compose.yaml`과 user-data로 EC2에 올리는 형태로 다시 다뤘고, 10월에는 `Docker_Compose_Study_Guide_2026.pdf`로 정리했다.

## Compose가 하는 일

앞 글에서는 네트워크를 만들고, 볼륨을 만들고, 컨테이너마다 긴 `docker run`을 쳤다. Compose는 이걸 YAML 파일 하나에 선언해 두고 `docker compose up` 한 번으로 실행한다. 서비스(컨테이너), 네트워크, 볼륨을 한 파일에서 정의하고, 프로젝트 단위로 기본 네트워크를 자동으로 만들어서 서비스 이름으로 서로 접속하게 해 준다. 파일이 곧 문서라서 팀원 누구나 같은 구성을 띄울 수 있다는 점도 좋다.

지금은 Docker CLI 플러그인인 `docker compose`(v2)를 쓴다. 예전 `docker-compose`(하이픈, v1)는 지원이 끝났다. 파일 맨 위의 `version:` 항목도 이제 필요 없고, 쓰면 무시된다는 경고가 나온다.

## 구성 예시

게시판 실습의 구조(Nginx가 정적 페이지와 프록시, FastAPI가 템플릿 렌더링과 API)에 DB까지 붙인 예시다. 실습 파일 그대로가 아니라 구조를 다시 짠 것이다.

```text
board/
├── compose.yaml
├── .env                   # Git에 올리지 않음
├── nginx/
│   ├── default.conf
│   └── html/              # index.html, about.html, status.html
└── fastapi/
    ├── Dockerfile
    ├── requirements.txt
    └── app/
        ├── main.py
        └── templates/     # board.html, kubernetes.html
```

```yaml
# compose.yaml
services:
  nginx:
    image: nginx:1.27-alpine
    ports:
      - "80:80"
    volumes:
      - ./nginx/default.conf:/etc/nginx/conf.d/default.conf:ro
      - ./nginx/html:/usr/share/nginx/html:ro
    depends_on:
      - api

  api:
    build: ./fastapi
    environment:
      DB_HOST: db
      DB_PORT: "3306"
      DB_NAME: board
      DB_USER: app
      DB_PASSWORD: ${DB_PASSWORD}
    depends_on:
      db:
        condition: service_healthy

  db:
    image: mysql:8.4
    environment:
      MYSQL_ROOT_PASSWORD: ${DB_ROOT_PASSWORD}
      MYSQL_DATABASE: board
      MYSQL_USER: app
      MYSQL_PASSWORD: ${DB_PASSWORD}
    volumes:
      - db-data:/var/lib/mysql
    healthcheck:
      test: ["CMD", "mysqladmin", "ping", "-h", "localhost"]
      interval: 5s
      timeout: 3s
      retries: 20

volumes:
  db-data:
```

```nginx
# nginx/default.conf
server {
  listen 80;
  root /usr/share/nginx/html;

  location / {
    try_files $uri $uri/ @api;
  }

  location /api/ {
    proxy_pass http://api:8000;        # 서비스 이름이 곧 호스트 이름
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }

  location @api {
    proxy_pass http://api:8000;        # 정적 파일이 없으면 FastAPI 템플릿 페이지로
  }
}
```

```mermaid
flowchart LR
  B((브라우저)) -- ":80" --> N[nginx]
  subgraph board_default[네트워크 board_default]
    N -- "api:8000" --> A[api FastAPI]
    A -- "db:3306" --> D[(db MySQL)]
  end
  D --- V[(볼륨 db-data)]
```

외부에 공개한 포트는 `nginx`의 80번 하나다. `api`와 `db`는 프로젝트 네트워크 안에서만 접근된다. Compose는 `<프로젝트명>_default` 네트워크를 만들고 서비스 이름(`nginx`, `api`, `db`)을 DNS 이름으로 등록한다. `db-data` 볼륨 덕분에 `docker compose down` 뒤에 다시 올려도 데이터가 남는다.

## depends_on과 healthcheck

`depends_on: [api]`만 쓰면 시작 순서만 보장한다. `db` 컨테이너가 시작됐다고 MySQL이 접속을 받을 준비가 된 건 아니다. MySQL은 초기화에 수십 초가 걸리기도 한다. 그래서 `db`에 `healthcheck`를 두고, `api`는 `condition: service_healthy`로 db가 건강해질 때까지 기다리게 한다.

| 조건 | 의미 |
|---|---|
| `service_started` | 컨테이너가 시작되면 (기본) |
| `service_healthy` | healthcheck가 성공하면 |
| `service_completed_successfully` | 컨테이너가 정상 종료되면 (마이그레이션 같은 1회성 작업) |

그래도 앱 쪽에 DB 접속 재시도 로직을 두는 게 맞다. 운영 중에 DB가 재시작되는 경우도 있기 때문이다.

## 환경 변수와 비밀

```bash
# .env  (compose.yaml과 같은 위치, Git에는 올리지 않음)
DB_ROOT_PASSWORD=<root 비밀번호>
DB_PASSWORD=<앱 비밀번호>
```

Compose는 같은 디렉터리의 `.env`를 읽어서 `${DB_PASSWORD}` 같은 변수를 채운다. `.env`는 `.gitignore`에 넣고, 저장소에는 값이 빈 `.env.example`만 둔다. `docker compose config`로 변수가 채워진 최종 설정을 볼 수 있는데, 이 출력에는 비밀번호가 그대로 보이니 공유하지 않는다.

## 자주 쓰는 명령

```bash
docker compose up -d            # 빌드(필요 시) + 생성 + 시작
docker compose up -d --build    # 이미지 다시 빌드
docker compose ps               # 서비스 상태
docker compose logs -f api      # 특정 서비스 로그
docker compose exec db mysql -u app -p board
docker compose restart api
docker compose down             # 컨테이너·네트워크 삭제 (볼륨은 유지)
docker compose down -v          # 볼륨까지 삭제 (DB 데이터도 사라짐)
docker compose config           # 최종 설정 확인
```

`down`과 `down -v`의 차이는 꼭 기억해 둔다. `-v`를 붙이면 DB 데이터가 같이 지워진다.

## 늘리기, 그리고 한계

```bash
docker compose up -d --scale api=3
```

`api`를 3개로 늘리면 Nginx가 `api`라는 이름으로 여러 컨테이너에 요청을 나눠 보낸다. 다만 확장하려는 서비스에 `container_name`이나 고정 호스트 포트(`"8000:8000"`)가 있으면 이름과 포트가 충돌해서 늘릴 수 없다.

Compose는 호스트 한 대 안에서 동작한다. 서버가 죽으면 전부 멈추고 여러 서버에 분산할 수도 없다. 이 한계를 넘는 게 다음 글의 Docker Swarm과 Part 5의 Kubernetes다.

## 실수하기 쉬운 곳

`depends_on`만 믿으면 DB가 준비되기 전에 앱이 접속을 시도해서 실패한다. `.env`를 Git에 커밋하는 것, `docker compose down -v`로 DB 데이터를 지우는 것도 자주 나오는 실수다. Nginx 설정에서 `localhost:8000`으로 프록시하는 것도 틀린 방법이다. 컨테이너 안의 localhost는 Nginx 자신이라서 서비스 이름(`api:8000`)을 써야 한다. 서비스 이름에 대문자나 밑줄을 섞으면 호스트 이름 규칙과 부딪힐 수 있다.

## 다음은 Swarm

Compose는 서비스, 네트워크, 볼륨을 YAML 하나로 선언하고 서비스 이름으로 통신하게 해 준다. 시작 순서가 아니라 준비 상태를 기다리려면 `healthcheck`와 `service_healthy`를 같이 쓰고, 비밀은 `.env`로 분리해서 Git에 올리지 않는다. 그리고 단일 호스트용이다. 다음 글은 여러 호스트로 넓히는 Swarm이다.

## 참고 자료

- [Define services in Docker Compose](https://docs.docker.com/reference/compose-file/services/)
- [Control startup and shutdown order in Compose](https://docs.docker.com/compose/how-tos/startup-order/)
- [Networking in Compose](https://docs.docker.com/compose/how-tos/networking/)
- 수업 자료: `docker_compose.pdf`, `nginx-jinja2-board`, `docker-compose.yaml`, `Docker_Compose_Study_Guide_2026.pdf`, `docker-compose.html`
