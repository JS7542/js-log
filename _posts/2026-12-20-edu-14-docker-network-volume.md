---
title: "Docker 네트워크와 볼륨: 컨테이너끼리 통신하고 데이터 남기기"
description: 브리지·호스트·오버레이 네트워크, 사용자 정의 브리지의 이름 기반 통신, 볼륨·바인드 마운트·tmpfs 비교
series: centum-edu
part: 4
order: 15
date: 2026-12-20 12:15:00 +0900
tags: [Docker, 네트워크, 볼륨, 브리지, 데이터]
---

8월 12일 오후 자료가 `docker_네트워킹.pdf`였다. 컨테이너 하나만 띄울 때는 `-p`로 포트만 열면 끝이지만, 웹 서버와 DB처럼 컨테이너 여러 개가 서로 통신하고 데이터를 남겨야 하면 네트워크와 볼륨을 알아야 한다. 다음 글의 Docker Compose가 자동으로 만들어 주는 것도 결국 이 둘이다.

## 네트워크 드라이버

| 드라이버 | 특징 | 쓰는 곳 |
|---|---|---|
| `bridge` | 호스트 안의 가상 스위치. 기본값 | 단일 호스트의 일반 컨테이너 |
| `host` | 호스트 네트워크를 그대로 사용. 포트 매핑 없음 | 네트워크 성능이 중요할 때 (리눅스) |
| `none` | 네트워크 없음 | 완전히 격리할 작업 |
| `overlay` | 여러 호스트를 하나의 네트워크로 연결 | Swarm (다다음 글) |
| `macvlan` | 컨테이너에 물리 네트워크의 MAC/IP 부여 | 레거시 장비 연동 |

```bash
docker network ls
docker network inspect bridge
```

## 기본 브리지와 사용자 정의 브리지

Docker를 설치하면 `bridge`라는 기본 네트워크(호스트의 `docker0` 인터페이스)가 생긴다. `--network`를 지정하지 않은 컨테이너는 여기에 붙는다. 그런데 기본 브리지에서는 컨테이너 이름으로 서로를 찾을 수 없다. IP로만 통신이 되는데, 컨테이너 IP는 재시작할 때 바뀔 수 있다.

사용자 정의 브리지를 만들면 Docker의 내장 DNS가 컨테이너 이름을 IP로 풀어 준다.

```bash
docker network create board-net

docker run -d --name db --network board-net \
  -e MYSQL_ROOT_PASSWORD=<비밀번호> -e MYSQL_DATABASE=board \
  mysql:8.4

docker run -d --name api --network board-net -p 8000:8000 \
  -e DB_HOST=db -e DB_PORT=3306 \
  board-api:1.0
```

```mermaid
flowchart LR
  User((브라우저)) -- "호스트:8000" --> API
  subgraph board-net[사용자 정의 브리지 board-net]
    API[api 컨테이너] -- "db:3306 (이름으로 접속)" --> DB[(db 컨테이너)]
  end
```

`api`는 `db`라는 이름으로 DB에 접속하니 IP를 몰라도 된다. `db`는 `-p`를 주지 않았으니 호스트 밖에서는 접근할 수 없고 같은 네트워크의 컨테이너만 접근한다. DB 포트를 외부에 열지 않는 것 자체가 보안 설정이다. 네트워크가 다른 컨테이너끼리는 통신이 안 되고, 필요하면 `docker network connect board-net <컨테이너>`로 붙인다.

## 포트 공개

```bash
docker run -p 8080:80 nginx            # 호스트의 모든 인터페이스 8080 → 컨테이너 80
docker run -p 127.0.0.1:8080:80 nginx  # 호스트 로컬에서만 접근
docker run -P nginx                    # EXPOSE 된 포트를 임의 호스트 포트에 매핑
docker port <컨테이너>                  # 매핑 확인
```

`-p 8080:80`은 기본적으로 `0.0.0.0`에 열린다. 리눅스에서는 Docker가 iptables 규칙을 직접 넣기 때문에 호스트 방화벽(ufw 등) 설정을 우회해서 포트가 열려 버리는 경우가 있다. 클라우드에서는 보안그룹이 바깥을 막아 주지만, 로컬에서만 쓸 포트는 `127.0.0.1:`을 붙이는 습관이 안전하다.

## 데이터를 남기는 세 가지 방법

앞 글에서 봤듯이 컨테이너 쓰기 레이어의 데이터는 컨테이너를 지우면 사라진다. DB처럼 남아야 하는 데이터는 컨테이너 밖에 둔다.

| 방식 | 저장 위치 | 관리 주체 | 쓰는 곳 |
|---|---|---|---|
| 볼륨 (volume) | Docker가 관리하는 영역 (`/var/lib/docker/volumes/...`) | Docker | DB 데이터 등 영구 데이터 |
| 바인드 마운트 (bind mount) | 호스트의 지정 경로 | 사용자 | 개발 중 소스 코드, 설정 파일 |
| tmpfs | 호스트 메모리 | - | 남기면 안 되는 임시 데이터 |

```bash
# 이름 있는 볼륨
docker volume create mysql-data
docker run -d --name db --network board-net \
  -e MYSQL_ROOT_PASSWORD=<비밀번호> \
  -v mysql-data:/var/lib/mysql \
  mysql:8.4

docker rm -f db                     # 컨테이너 삭제
docker run -d --name db ... -v mysql-data:/var/lib/mysql mysql:8.4   # 데이터 그대로

# 바인드 마운트 (읽기 전용으로 설정 파일 주입)
docker run -d -p 80:80 \
  -v "$(pwd)/nginx.conf":/etc/nginx/conf.d/default.conf:ro \
  nginx:1.27

# --mount 문법 (옵션이 명확해서 스크립트에 권장)
docker run -d --mount type=volume,src=mysql-data,dst=/var/lib/mysql mysql:8.4

docker volume ls
docker volume inspect mysql-data
docker volume rm mysql-data         # 사용 중이 아닐 때만 삭제됨
```

`-v 이름:경로`는 볼륨이고, `-v /절대경로:경로`나 `-v $(pwd)/...:경로`는 바인드 마운트다. 앞이 `/`로 시작하는지로 구분하기 때문에 오타 하나로 의도와 다른 방식이 되기 쉽다. `--mount`는 `type=`을 명시해서 이런 혼동이 없다.

## 볼륨 백업

볼륨 내용은 임시 컨테이너를 띄워서 tar로 묶으면 백업된다.

```bash
docker run --rm \
  -v mysql-data:/data:ro \
  -v "$(pwd)":/backup \
  alpine tar czf /backup/mysql-data_$(date +%F).tgz -C /data .
```

다만 DB 볼륨은 실행 중에 파일을 복사하면 일관성이 깨질 수 있다. DB라면 앞서 정리한 `mysqldump --single-transaction`처럼 DB 도구로 백업하는 게 맞다.

## 바인드 마운트의 권한 문제

컨테이너 안의 프로세스는 UID로 파일 권한을 판단한다. 컨테이너가 UID 999로 돌고 호스트 디렉터리 소유자가 UID 1000이면 쓰기가 거부된다. 호스트 디렉터리의 소유자를 맞추거나, 컨테이너를 `--user $(id -u):$(id -g)`로 실행해서 맞춘다. `chmod 777`로 해결하면 안 된다.

## 자주 만나는 문제

기본 브리지에 띄워 놓고 컨테이너 이름으로 접속하려다 실패하는 경우는 사용자 정의 네트워크를 만들어서 풀어야 한다. DB 컨테이너에 `-p 3306:3306`을 열어 외부에 노출하는 것, 볼륨 없이 DB를 띄웠다가 컨테이너를 교체하면서 데이터를 잃는 것도 흔하다. `docker volume prune`이나 `docker system prune --volumes`로 필요한 볼륨까지 지우지 않게 조심하고, 바인드 마운트 경로를 상대 경로로 쓰면 의도와 다른 이름의 볼륨이 생길 수 있다.

## 다음은 Compose

컨테이너끼리 이름으로 통신하려면 사용자 정의 브리지 네트워크를 쓰고, 외부에 열 포트만 `-p`로 공개하고 DB는 내부 네트워크에만 둔다. 영구 데이터는 볼륨에, 개발 소스와 설정은 바인드 마운트에, 임시 비밀은 tmpfs에 둔다. 다음 글은 이 네트워크와 볼륨을 YAML 하나로 정의하는 Docker Compose다.

## 참고 자료

- [Network drivers](https://docs.docker.com/engine/network/drivers/)
- [Bridge network driver](https://docs.docker.com/engine/network/drivers/bridge/)
- [Storage](https://docs.docker.com/engine/storage/)
- [Volumes](https://docs.docker.com/engine/storage/volumes/)
- 수업 자료: `docker_네트워킹.pdf`
