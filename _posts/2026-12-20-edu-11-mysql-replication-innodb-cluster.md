---
title: "MySQL 복제와 InnoDB Cluster, 그리고 Aurora"
description: binlog 기반 비동기 복제, GTID, 반동기 복제, Group Replication과 InnoDB Cluster 구성, Aurora 스토리지 구조 비교
series: centum-edu
part: 3
order: 12
date: 2026-12-20 12:12:00 +0900
tags: [MySQL, 복제, GTID, InnoDBCluster, GroupReplication, Aurora]
---

8월 11일 수업 자료가 `mysql_innodb_cluster.txt`였고, 8월 28일에 `replica.sql.txt`로 복제를 다시 다뤘다. DB 한 대로는 장애에도, 늘어나는 읽기 요청에도 대응하기 어렵다. 이 글은 MySQL이 데이터를 여러 서버에 복사하는 방식을 단계별로 정리하고, 마지막에 관리형 Aurora와 비교한다.

## 복제를 쓰는 이유

| 목적 | 방법 |
|---|---|
| 읽기 분산 | 쓰기는 원본(source), 조회는 복제본(replica)으로 보낸다 |
| 고가용성 | 원본이 죽으면 복제본을 원본으로 올린다 |
| 백업 부하 분리 | 복제본에서 백업을 떠서 원본 부하를 줄인다 |
| 분석 | 무거운 집계 쿼리를 복제본에서 돌린다 |

## 기본 복제: binlog 기반 비동기

```mermaid
sequenceDiagram
  participant App as 애플리케이션
  participant S as Source
  participant R as Replica
  App->>S: INSERT / UPDATE (커밋)
  S->>S: 바이너리 로그(binlog)에 기록
  S-->>App: 커밋 완료 응답
  R->>S: 수신 스레드가 binlog 요청
  S->>R: 변경 이벤트 전송
  R->>R: 릴레이 로그에 저장
  R->>R: 적용 스레드가 재실행
```

1. 원본은 커밋한 변경을 **바이너리 로그**에 기록한다.
2. 복제본의 **수신(receiver, I/O) 스레드**가 원본에 접속해 binlog 이벤트를 받아 **릴레이 로그**에 쓴다.
3. 복제본의 **적용(applier, SQL) 스레드**가 릴레이 로그를 읽어 같은 변경을 실행한다.

기본은 **비동기**다. 원본은 복제본이 받았는지 기다리지 않고 커밋을 끝낸다. 빠르지만, 원본이 갑자기 죽으면 아직 복제본에 넘어가지 않은 트랜잭션은 잃을 수 있다. 복제본이 뒤처지는 정도를 **복제 지연(lag)**이라고 한다. 지연이 있으면 방금 쓴 글을 복제본에서 조회했을 때 안 보이는 일이 생긴다.

binlog 형식은 `ROW`(바뀐 행 자체를 기록)가 기본이고 가장 안전하다. `STATEMENT`는 SQL 문을 기록하는데, `NOW()`나 `RAND()`처럼 실행할 때마다 결과가 다른 문장은 원본과 복제본 결과가 달라질 수 있다. 앞 글에서 Stored Function에 `DETERMINISTIC` 선언을 요구한 이유가 여기에 있다.

## GTID

예전 방식은 복제본이 "원본의 몇 번 binlog 파일, 몇 번째 위치까지 읽었는지"를 직접 기억했다. 원본을 바꾸면 새 원본에서 위치를 다시 계산해야 해서 번거롭다.

**GTID(Global Transaction Identifier)**는 모든 트랜잭션에 `서버UUID:번호` 형태의 고유 ID를 붙인다. 복제본은 "어떤 GTID까지 적용했는지"만 알면 되고, 원본이 바뀌어도 아직 안 받은 GTID부터 자동으로 이어 받는다(`SOURCE_AUTO_POSITION=1`).

## 구성 예시 (MySQL 8.4 문법)

MySQL 8.0.22~8.0.23부터 MASTER/SLAVE 용어가 SOURCE/REPLICA로 바뀌었고, **8.4에서는 예전 구문(`CHANGE MASTER TO`, `START SLAVE`, `SHOW SLAVE STATUS` 등)이 제거돼 문법 오류가 난다.** 오래된 블로그 예제를 그대로 쓰면 안 되는 이유다.

```ini
# source: /etc/my.cnf
[mysqld]
server_id = 1
log_bin = binlog                  # 8.0부터 기본으로 켜져 있음
gtid_mode = ON
enforce_gtid_consistency = ON

# replica: /etc/my.cnf
[mysqld]
server_id = 2                     # 서버마다 달라야 함
gtid_mode = ON
enforce_gtid_consistency = ON
read_only = ON
super_read_only = ON              # 관리자 계정의 실수 쓰기까지 막음
```

```sql
-- source: 복제 전용 계정
CREATE USER 'repl'@'10.0.%' IDENTIFIED BY '<비밀번호>';
GRANT REPLICATION SLAVE ON *.* TO 'repl'@'10.0.%';

-- replica: 원본 지정 후 시작
CHANGE REPLICATION SOURCE TO
  SOURCE_HOST = '10.0.11.10',
  SOURCE_PORT = 3306,
  SOURCE_USER = 'repl',
  SOURCE_PASSWORD = '<비밀번호>',
  SOURCE_AUTO_POSITION = 1,
  SOURCE_SSL = 1;
START REPLICA;

SHOW REPLICA STATUS\G
--   Replica_IO_Running: Yes
--   Replica_SQL_Running: Yes
--   Seconds_Behind_Source: 0
```

`Replica_IO_Running`과 `Replica_SQL_Running`이 둘 다 `Yes`여야 정상이다. 하나라도 `No`면 `Last_IO_Error`, `Last_SQL_Error`에 원인이 나온다. 이미 데이터가 있는 원본이라면 먼저 덤프(앞 글의 `--source-data`)나 Clone 플러그인으로 복제본에 초기 데이터를 맞춘 뒤 복제를 시작한다.

## 반동기(Semisynchronous) 복제

비동기의 데이터 유실 위험을 줄이는 방법이다. 원본은 커밋 후 **최소 한 대의 복제본이 이벤트를 받았다고 응답할 때까지** 클라이언트에 완료를 알리지 않는다. 대신 그만큼 커밋 지연이 늘어난다. 정해진 시간 안에 응답이 없으면 비동기로 떨어져서 서비스는 계속된다.

| 방식 | 커밋 완료 시점 | 유실 위험 | 지연 |
|---|---|---|---|
| 비동기 | 원본 기록 직후 | 있음 | 가장 낮음 |
| 반동기 | 복제본 1대 이상 수신 확인 후 | 낮음 | 왕복 시간만큼 증가 |

## Group Replication

여기까지는 원본이 죽었을 때 **누가 새 원본이 될지를 사람이나 외부 도구가 정해야** 한다. Group Replication은 서버들이 그룹을 이뤄 이 결정을 스스로 한다.

- 서버들이 합의 프로토콜(Paxos 계열)로 트랜잭션 순서를 맞추고, **과반수**가 동의한 트랜잭션만 커밋된다.
- 기본은 **단일 원본(single-primary) 모드**다. 쓰기는 한 대만 받고, 그 서버가 죽으면 남은 멤버가 새 원본을 자동으로 뽑는다.
- 그룹은 최대 9대까지다. 과반수가 살아 있어야 하므로 장애 f대를 견디려면 2f+1대가 필요하다. 3대면 1대 장애까지 견딘다.
- 모든 테이블에 기본 키가 있어야 하고, GTID를 써야 한다.

## InnoDB Cluster

InnoDB Cluster는 Group Replication을 실제로 운영하기 쉽게 묶은 구성이다.

```mermaid
flowchart LR
  App[애플리케이션] --> Router[MySQL Router<br/>6446 읽기/쓰기<br/>6447 읽기 전용]
  Router --> P[(Primary)]
  Router --> S1[(Secondary)]
  Router --> S2[(Secondary)]
  P <-. Group Replication .-> S1
  P <-. Group Replication .-> S2
  Shell[MySQL Shell<br/>AdminAPI] -. 구성·관리 .-> P
```

| 구성 요소 | 역할 |
|---|---|
| MySQL Server × 3 이상 | Group Replication으로 묶인 DB 서버 |
| MySQL Shell (AdminAPI) | `dba.createCluster()` 같은 명령으로 클러스터 생성·멤버 추가·상태 확인 |
| MySQL Router | 앱의 접속을 받아 현재 Primary(쓰기)나 Secondary(읽기)로 넘김. 장애 전환 후에도 앱 설정을 바꿀 필요가 없다 |

수업에서 다룬 흐름을 MySQL Shell 명령으로 쓰면 다음과 같다.

```js
// mysqlsh (JavaScript 모드)
dba.checkInstanceConfiguration('clusteradmin@db1:3306')
dba.configureInstance('clusteradmin@db1:3306')      // db2, db3에도 반복

var cluster = dba.createCluster('edu')               // db1에 접속한 상태에서
cluster.addInstance('clusteradmin@db2:3306', {recoveryMethod: 'clone'})
cluster.addInstance('clusteradmin@db3:3306', {recoveryMethod: 'clone'})
cluster.status()                                     // PRIMARY / SECONDARY, ONLINE 확인
```

```bash
# Router를 클러스터 정보로 초기화하고 실행
mysqlrouter --bootstrap clusteradmin@db1:3306 --user=mysqlrouter
systemctl start mysqlrouter

# 앱은 Router로 접속
mysql -h <router> -P 6446 -u app -p     # 쓰기 (Primary로 연결)
mysql -h <router> -P 6447 -u app -p     # 읽기 (Secondary로 분산)
```

Primary를 강제로 내려 보면 `cluster.status()`에서 다른 멤버가 Primary로 바뀌고, 6446 포트로 다시 접속하면 새 Primary에 붙는 걸 확인할 수 있다.

## 관리형 DB는 어떻게 다른가: Aurora

AWS Aurora는 이 문제를 스토리지 계층에서 푼다. Aurora 논문(SIGMOD 2017)과 AWS CTO 블로그의 설명을 요약하면 다음과 같다.

- 데이터를 **3개 AZ에 걸쳐 6개 사본**(AZ당 2개)으로 저장한다.
- 쓰기는 6개 중 **4개**, 읽기는 **3개**가 응답하면 성공으로 본다(쿼럼). AZ 하나와 노드 하나가 동시에 죽어도 데이터를 잃지 않고, AZ 하나가 통째로 죽어도 쓰기를 계속할 수 있게 설계됐다.
- DB 인스턴스는 데이터 페이지 대신 **redo 로그만** 스토리지로 보내고, 페이지 재구성은 스토리지가 맡는다. 네트워크로 오가는 데이터 양이 크게 줄어든다.
- 읽기 복제본들이 같은 스토리지를 공유해서, binlog 복제보다 지연이 훨씬 작다.

| 항목 | MySQL 복제 / InnoDB Cluster | Aurora |
|---|---|---|
| 데이터 복사 위치 | DB 서버마다 전체 사본 | 공유 분산 스토리지 (6 사본, 3 AZ) |
| 복제 방식 | binlog 또는 그룹 합의 | redo 로그를 스토리지 쿼럼에 기록 |
| 장애 전환 | Router/AdminAPI 또는 직접 | 관리형 자동 전환 |
| 운영 부담 | 서버, 설정, 업그레이드를 직접 | AWS가 관리 |

CENTUM 프로젝트 발표 자료에서도 핵심 업무 데이터베이스로 Aurora를 고른 이유를 "3개 가용 영역에 걸친 분산 스토리지와 읽기 확장, 장애 전환"이라고 적었다. 수업에서 Group Replication과 Router를 직접 구성해 본 덕분에 관리형 서비스가 대신해 주는 일이 무엇인지 구체적으로 비교할 수 있었다.

## 자주 하는 실수

- 모든 서버의 `server_id`를 같게 둬서 복제가 안 됨.
- 복제본에 `read_only`를 안 걸어 복제본에 직접 쓰기가 들어가고 데이터가 어긋남.
- 8.4에서 `CHANGE MASTER TO` 같은 예전 구문을 써서 문법 오류.
- 기본 키 없는 테이블이 있어 Group Replication 참여 실패.
- 짝수 대(2대, 4대)로 구성해 과반수 계산에서 이점이 없음.
- 쓰기 직후 복제본에서 읽어 방금 쓴 데이터가 안 보임 → 직후 조회는 Primary로 보낸다.

## 정리

- 기본 복제는 binlog → 릴레이 로그 → 재실행 순서의 비동기 방식이다.
- GTID로 위치 관리를 자동화하고, 반동기로 유실 위험을 줄인다.
- Group Replication은 과반수 합의와 자동 Primary 선출, InnoDB Cluster는 여기에 Shell과 Router를 더한 운영 패키지다.
- Aurora는 6 사본·3 AZ 쿼럼 스토리지로 같은 문제를 관리형으로 푼다.
- DB 파트는 여기까지다. 다음 Part는 Docker다.

## 참고 자료

- [MySQL 8.4 Reference Manual - Replication](https://dev.mysql.com/doc/refman/8.4/en/replication.html)
- [Replication with Global Transaction Identifiers](https://dev.mysql.com/doc/refman/8.4/en/replication-gtids.html) / [GTID Format and Storage](https://dev.mysql.com/doc/refman/8.4/en/replication-gtids-concepts.html)
- [Semisynchronous Replication](https://dev.mysql.com/doc/refman/8.4/en/replication-semisync.html)
- [Group Replication](https://dev.mysql.com/doc/refman/8.4/en/group-replication.html)
- [What Is New in MySQL 8.4 since MySQL 8.0 (제거된 복제 구문)](https://dev.mysql.com/doc/refman/8.4/en/mysql-nutshell.html)
- [Introducing InnoDB Cluster](https://dev.mysql.com/doc/refman/8.0/en/mysql-innodb-cluster-introduction.html)
- [MySQL Shell - Setting up InnoDB Cluster and MySQL Router](https://dev.mysql.com/doc/mysql-shell/8.0/en/setting-up-innodb-cluster-and-mysql-router.html)
- Verbitski et al., "Amazon Aurora: Design Considerations for High Throughput Cloud-Native Relational Databases", SIGMOD 2017. [DOI 10.1145/3035918.3056101](https://doi.org/10.1145/3035918.3056101)
- 수업 자료: `mysql_innodb_cluster.txt`, `replica.sql.txt`
- CENTUM 발표 자료(v0.57)의 데이터 저장소 및 Aurora 선정 슬라이드
