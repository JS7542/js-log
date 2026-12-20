---
title: "Nginx 리버스 프록시: location 규칙과 proxy_pass 슬래시"
description: 정적 파일 서빙, location 매칭 우선순위, proxy_pass 슬래시 차이, 로드 밸런싱까지
series: centum-edu
part: 2
order: 8
date: 2026-12-20 12:08:00 +0900
tags: [Nginx, 웹서버, 리버스프록시, 로드밸런싱]
---

8월 중순에 `Nginx명령 및 설정.pdf`를 받았고, 곧바로 Nginx와 FastAPI를 묶은 게시판 실습(`nginx-jinja2-board`)이 이어졌다. 실습 폴더는 `nginx/html`(정적 페이지)과 `fastapi/app/templates`(Jinja2 템플릿)로 나뉘어 있다. Nginx는 이후 Docker, Kubernetes 실습에도 계속 나와서, 이 글은 설정 문법보다 Nginx가 요청을 처리하는 원리에 힘을 줬다.

## Nginx는 뭘 하나

Nginx는 웹서버이면서 리버스 프록시, 로드 밸런서로도 쓰는 소프트웨어다. 이벤트 기반 구조라 적은 자원으로 많은 동시 연결을 처리한다. 실제로는 세 가지 일을 맡는다.

```mermaid
flowchart LR
  C[브라우저] --> N[Nginx]
  N -- 정적 파일 직접 응답 --> C
  N -- "/api/ 요청 전달" --> A1[FastAPI 앱 1]
  N -- "/api/ 요청 전달" --> A2[FastAPI 앱 2]
```

첫째는 정적 파일 서버다. HTML, CSS, 이미지를 디스크에서 바로 응답한다. 둘째는 리버스 프록시다. 요청을 뒤쪽 애플리케이션 서버(FastAPI, Node 등)로 넘기고 응답을 대신 돌려주기 때문에 클라이언트는 뒤에 뭐가 있는지 모른다. 셋째는 로드 밸런서로, 요청을 여러 서버에 나눠 보낸다.

프록시는 방향에 따라 이름이 다르다. 포워드 프록시는 클라이언트 쪽에서 밖으로 나가는 요청을 대신하고(예: 사내 프록시), 리버스 프록시는 서버 쪽에서 들어오는 요청을 대신 받는다.

## 설치와 기본 명령

```bash
sudo apt install -y nginx        # Ubuntu (Amazon Linux는 dnf install nginx)
sudo systemctl enable --now nginx

sudo nginx -t                    # 설정 문법 검사 (수정 후 항상)
sudo systemctl reload nginx      # 무중단 설정 반영 (연결을 끊지 않고 워커만 교체)
sudo systemctl restart nginx     # 프로세스 완전 재시작
```

`reload`와 `restart`의 차이는 실무에서 중요하다. reload는 새 설정으로 워커를 교체하면서 기존 연결은 마무리하니 서비스가 끊기지 않는다. 그리고 `nginx -t`를 항상 먼저 돌린다. 문법 오류가 있으면 reload는 반영이 거부되고, restart는 서비스가 아예 안 뜰 수 있다.

## 설정 파일 구조

```text
/etc/nginx/
├── nginx.conf          # 메인 설정 (worker, http 블록)
├── conf.d/*.conf       # 서버별 설정 조각 (여기에 두는 방식이 흔함)
└── sites-enabled/      # Debian 계열의 가상 호스트 방식
```

설정은 중괄호 블록 구조이고, 바깥에서 안쪽으로 `http → server → location` 순서다.

```nginx
http {
  server {
    listen 80;
    server_name example.com;

    root /usr/share/nginx/html;
    index index.html;

    location / {
      try_files $uri $uri/ =404;      # 파일이 있으면 응답, 없으면 404
    }

    location /api/ {
      proxy_pass http://127.0.0.1:8000;   # 뒤쪽 앱으로 전달
    }
  }
}
```

## location은 어떤 순서로 고르나

요청이 오면 Nginx는 먼저 `server`를 고르고(listen 포트와 `server_name`), 그 안에서 `location`을 고른다.

| 형태 | 이름 | 의미 |
|---|---|---|
| `location = /path` | 정확히 일치 | 경로가 완전히 같을 때만 |
| `location ^~ /static/` | 우선 접두사 | 이게 가장 긴 접두사면 정규식 검사를 건너뜀 |
| `location ~ \.php$` | 정규식(대소문자 구분) | 선언 순서대로 첫 일치 |
| `location ~* \.(jpg|png)$` | 정규식(대소문자 무시) | 위와 같음 |
| `location /docs/` | 일반 접두사 | 가장 긴 접두사를 기억해 둠 |

처리 순서는 이렇다.

1. `=` 정확 일치가 있으면 바로 확정한다.
2. 접두사 location 중 가장 긴 일치를 기억해 둔다. 그게 `^~`면 여기서 확정한다.
3. 정규식 location을 설정 파일에 적힌 순서대로 검사해서 처음 맞는 것을 확정한다.
4. 맞는 정규식이 없으면 2번에서 기억해 둔 접두사 location을 쓴다.

정규식은 순서가, 접두사는 길이가 중요하다고 기억하면 된다. 수업 자료 `경로변환-정규표현식.txt`가 정규식으로 경로를 바꾸는 내용이었는데, 같은 발상이 쿠버네티스 Ingress에서 경로를 바꿔 전달할 때(Part 5) 다시 나온다.

## proxy_pass 끝의 슬래시

리버스 프록시에서 제일 많이 틀리는 부분이다. `proxy_pass` 뒤에 URI가 붙느냐에 따라 백엔드로 전달되는 경로가 달라진다.

```nginx
# (A) URI 없음: 요청 경로를 그대로 전달
location /api/ {
  proxy_pass http://127.0.0.1:8000;
}
# 요청 /api/users  →  백엔드가 받는 경로: /api/users

# (B) URI 있음(슬래시 하나라도): location 일치 부분을 이 URI로 대체
location /api/ {
  proxy_pass http://127.0.0.1:8000/;
}
# 요청 /api/users  →  백엔드가 받는 경로: /users
```

백엔드 라우트가 `/users`면 (B)를, `/api/users`면 (A)를 쓴다. 정규식 location(`~`) 안에서는 `proxy_pass`에 URI를 쓸 수 없어서 `rewrite`와 같이 써야 한다.

### 프록시 헤더

프록시를 거치면 백엔드는 클라이언트가 아니라 Nginx가 요청한 것으로 본다. 원래 정보는 헤더로 넘겨 줘야 한다.

```nginx
location /api/ {
  proxy_pass http://127.0.0.1:8000/;
  proxy_set_header Host              $host;
  proxy_set_header X-Real-IP         $remote_addr;
  proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}
```

이 헤더가 없으면 백엔드 로그에 모든 요청 IP가 `127.0.0.1`로 찍히고, 리다이렉트 URL의 http/https도 어긋난다. `X-Forwarded-For`는 클라이언트가 위조할 수 있으니 신뢰할 프록시 경계를 정해 두고 쓴다(앞단에 WAF나 ALB가 있으면 특히).

## 로드 밸런싱

앱 서버가 여러 대면 `upstream` 블록으로 묶는다.

```nginx
upstream api_backend {
  least_conn;                      # 기본은 round-robin
  server 10.0.11.10:8000 max_fails=3 fail_timeout=10s;
  server 10.0.11.11:8000;
  server 10.0.11.12:8000 backup;   # 다른 서버가 모두 실패했을 때만 사용
}

server {
  location /api/ {
    proxy_pass http://api_backend;
  }
}
```

방식은 순서대로 돌리는 round-robin(기본), 연결이 가장 적은 서버로 보내는 `least_conn`, 클라이언트 IP 기준으로 같은 서버에 붙이는 `ip_hash` 등이 있다. `max_fails`와 `fail_timeout`으로 응답 없는 서버를 잠시 빼는 게 기본적인 장애 대응이다. 오픈소스 Nginx는 실제 요청이 실패했을 때 반응하는 수동 방식이라서, 능동 헬스 체크가 필요하면 ALB 같은 전용 로드 밸런서를 쓰는 게 일반적이다.

## 로그와 문제 해결

```bash
sudo tail -f /var/log/nginx/access.log   # 어떤 요청이 들어왔는지
sudo tail -f /var/log/nginx/error.log    # 왜 실패했는지
```

| 증상 | 흔한 원인 |
|---|---|
| 502 Bad Gateway | 백엔드가 꺼져 있음, 주소/포트 오류, 백엔드가 연결을 끊음 |
| 504 Gateway Timeout | 백엔드 응답이 너무 느림 (`proxy_read_timeout` 확인) |
| 403 Forbidden | 파일/디렉터리 권한, `root` 경로, SELinux 정책 |
| 404 Not Found | `root`/`alias` 경로 착오, `try_files` 설정 |
| 설정 변경이 반영 안 됨 | `nginx -t` 후 `reload`를 안 함, 다른 설정 파일이 우선 적용됨 |

게시판 실습처럼 Nginx가 정적 HTML과 `/api` 프록시를 맡고 FastAPI가 뒤에서 로직을 처리하는 구조는 Docker Compose(Part 4)에서 컨테이너 두 개로 다시 나온다. 그때는 `proxy_pass http://app:8000`처럼 컨테이너 이름이 곧 호스트 이름이 된다는 점만 다르다.

## 이것만 기억하면

location은 `=`, 가장 긴 접두사(`^~`면 확정), 정규식(순서대로), 접두사 순서로 고른다. `proxy_pass` 끝의 슬래시는 백엔드 라우트에 맞춰 정한다. 설정을 고친 뒤에는 `nginx -t`를 돌리고 `reload`하고, 장애가 나면 `error.log`부터 본다. Nginx는 여기까지 하고 다음 Part에서는 데이터베이스(MySQL)로 넘어간다.

## 참고 자료

- [Nginx Beginner's Guide](https://nginx.org/en/docs/beginners_guide.html)
- [Module ngx_http_proxy_module (proxy_pass, proxy_set_header)](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)
- [How nginx processes a request](https://nginx.org/en/docs/http/request_processing.html)
- [Using nginx as HTTP load balancer](https://nginx.org/en/docs/http/load_balancing.html)
- 수업 자료: `Nginx명령 및 설정.pdf`, `경로변환-정규표현식.txt`, `nginx-jinja2-board`
