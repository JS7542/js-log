---
title: "MySQL 기초: 데이터 유형 고르기와 테이블 설계(DDL)"
description: 관계형 DB 구성 요소, MySQL 데이터 유형 고르는 기준, CREATE·ALTER·DROP까지 DDL 정리
series: centum-edu
part: 3
order: 9
date: 2026-12-20 12:09:00 +0900
tags: [MySQL, RDBMS, DDL, 데이터유형, 스키마]
---

MySQL은 7월 중순(`MySQL_관련리소스.pdf`)에 처음 나왔고, 8월 초에 본격적으로 다뤘다. 8월 6일 하루에 `데이터베이스와_MySQL.pdf`, `RDBMS_구성_요소.pdf`, `데이터베이스(스키마)_관리.pdf`, `테이블_생성문.pdf`, `테이블_수정.pdf`가 한꺼번에 들어왔고, 다음 날 `테이블_구조_확인_및_삭제.pdf`가 이어졌다. 이 글에는 그중 테이블을 만들고 고치는 쪽(DDL)과 데이터 유형을 담았다. 데이터를 넣고 조회하는 쪽(DML)은 다음 글에서 다룬다.

## 데이터베이스, DBMS, RDBMS

데이터베이스는 구조화된 데이터의 모음이고, DBMS는 그 데이터를 저장하고 조회하고 수정하면서 동시 접근과 장애로부터 지켜 주는 소프트웨어다. RDBMS는 데이터를 테이블(관계, relation)로 표현하고 SQL로 다루는 DBMS를 말한다. MySQL, PostgreSQL, Oracle, SQL Server가 여기에 속한다.

파일에 직접 저장하지 않고 RDBMS를 쓰는 이유는 세 가지다. 제약 조건으로 잘못된 데이터가 들어오지 못하게 막고, 트랜잭션으로 여러 변경을 한 덩어리로 처리하고(ACID), 표준 SQL로 누구나 같은 방식으로 데이터를 다룰 수 있다.

## RDBMS 구성 요소

| 용어 | 다른 이름 | 의미 |
|---|---|---|
| 테이블 | 릴레이션 | 같은 형태의 데이터 모음 |
| 행 | 레코드, 튜플 | 데이터 한 건 |
| 열 | 컬럼, 필드, 속성 | 데이터 항목 하나. 유형이 정해져 있다 |
| 스키마 | (MySQL에서는) 데이터베이스 | 테이블, 뷰, 함수 등을 묶는 단위 |
| 기본 키(PK) | Primary Key | 행을 유일하게 식별. 중복과 NULL 불가 |
| 외래 키(FK) | Foreign Key | 다른 테이블의 키를 참조해 관계를 표현 |
| 인덱스 | Index | 검색을 빠르게 하는 별도 자료구조 |
| 제약 조건 | Constraint | NOT NULL, UNIQUE, CHECK, DEFAULT 등 |

MySQL에서는 `SCHEMA`와 `DATABASE`가 같은 뜻이라서 `CREATE SCHEMA`와 `CREATE DATABASE`는 같은 명령이다.

게시판을 예로 들면 회원과 게시글의 관계는 이렇게 그린다.

```mermaid
erDiagram
  MEMBER ||--o{ POST : writes
  MEMBER {
    int id PK
    varchar email
    varchar name
  }
  POST {
    bigint id PK
    int member_id FK
    varchar title
    text body
    datetime created_at
  }
```

회원 한 명이 글을 0개 이상 쓰고, 글은 반드시 회원 한 명에 속한다. 이 관계가 `post.member_id → member.id` 외래 키로 표현된다.

## MySQL의 구조

MySQL 서버는 SQL을 해석하고 실행 계획을 세우는 서버 계층과, 실제로 데이터를 저장하는 스토리지 엔진 계층으로 나뉜다. 기본 엔진은 InnoDB이고, 트랜잭션, 행 단위 잠금, 외래 키를 지원한다. 특별한 이유가 없으면 InnoDB를 쓴다.

```bash
sudo systemctl status mysqld       # Ubuntu 패키지는 서비스 이름이 mysql
mysql -u root -p                   # 로컬 접속
mysql -h <DB주소> -P 3306 -u app -p board   # 원격 접속 + 기본 DB 지정
```

## 데이터베이스(스키마) 관리

```sql
SHOW DATABASES;
CREATE DATABASE board
  DEFAULT CHARACTER SET utf8mb4
  COLLATE utf8mb4_0900_ai_ci;
USE board;
SELECT DATABASE();          -- 현재 선택된 DB
DROP DATABASE IF EXISTS board;
```

문자셋은 utf8mb4를 쓴다. MySQL의 `utf8`은 `utf8mb3`(문자당 최대 3바이트)의 별칭이고 지원 중단 예정이다. 한글은 3바이트라 utf8mb3에도 들어가지만 이모지 같은 4바이트 문자는 저장하지 못한다. MySQL 8.0부터는 기본 문자셋이 utf8mb4다.

DB를 만들면 애플리케이션 전용 계정도 같이 만든다. root를 앱에서 쓰지 않는다.

```sql
CREATE USER 'app'@'10.0.%' IDENTIFIED BY '<비밀번호>';
GRANT SELECT, INSERT, UPDATE, DELETE ON board.* TO 'app'@'10.0.%';
SHOW GRANTS FOR 'app'@'10.0.%';
```

MySQL 계정은 `'사용자'@'호스트'` 쌍으로 식별한다. `'app'@'localhost'`와 `'app'@'%'`는 서로 다른 계정이라서, 접속이 거부되면 호스트 부분부터 확인한다.

## 데이터 유형

### 숫자형

| 유형 | 크기 | 범위 / 특징 | 쓰는 곳 |
|---|---|---|---|
| `TINYINT` | 1B | -128~127 (UNSIGNED 0~255) | 상태 코드, 불리언 |
| `INT` | 4B | 약 ±21억 (UNSIGNED 약 42억) | 일반 ID |
| `BIGINT` | 8B | 약 ±922경 | 큰 ID, 누적 카운터 |
| `DECIMAL(M,D)` | 가변 | 정확한 고정 소수점 | 금액 |
| `FLOAT` / `DOUBLE` | 4B / 8B | 근삿값(부동 소수점) | 측정값 |

금액에 `FLOAT`나 `DOUBLE`을 쓰면 `0.1 + 0.2`가 정확히 `0.3`이 되지 않는 오차가 생긴다. 금액은 `DECIMAL`이다. `INT(11)`의 괄호 숫자는 저장 범위가 아니라 표시 폭이고, MySQL 8.0.17부터 정수형의 표시 폭은 지원 중단 예정이다.

### 문자형

| 유형 | 특징 | 쓰는 곳 |
|---|---|---|
| `CHAR(n)` | 고정 길이, 남는 자리는 공백으로 채움 | 길이가 일정한 코드 |
| `VARCHAR(n)` | 가변 길이 + 길이 정보 1~2바이트 | 이름, 이메일, 제목 |
| `TEXT` | 긴 문자열 | 본문 |
| `ENUM(...)` | 정해진 값 중 하나 | 값이 거의 안 바뀌는 상태값 |
| `JSON` | JSON 문서, 저장 시 유효성 검사 | 구조가 자주 바뀌는 부가 속성 |

`VARCHAR(n)`의 n은 바이트가 아니라 문자 수다. utf8mb4에서 `VARCHAR(100)`은 최대 400바이트를 쓸 수 있다. `ENUM`은 값을 추가하려면 `ALTER TABLE`이 필요해서, 값이 자주 바뀐다면 별도 코드 테이블이나 `TINYINT`가 낫다.

### 날짜·시간형

| 유형 | 형식 | 범위 / 특징 |
|---|---|---|
| `DATE` | `YYYY-MM-DD` | 1000-01-01 ~ 9999-12-31 |
| `DATETIME` | 날짜 + 시간 | 1000-01-01 00:00:00 ~ 9999-12-31 23:59:59. 시간대 변환 없음 |
| `TIMESTAMP` | 날짜 + 시간 | 1970-01-01 00:00:01 ~ 2038-01-19 03:14:07 (UTC). 저장할 때 UTC로 바꾸고 조회할 때 세션 시간대로 바꿈 |

`TIMESTAMP`는 2038년이 상한이다. 시간대를 어떻게 다룰지(DB는 UTC로 저장하고 화면에서 변환한다든지)는 팀에서 먼저 정해 두는 게 좋다.

유형을 고르는 기준은 단순하다. 값을 담을 수 있는 가장 작은 유형을 고르고, 금액은 `DECIMAL`, 문자셋은 utf8mb4로 하고, 시간대 정책을 분명하게 정한다.

## 테이블 만들기

```sql
CREATE TABLE member (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  email       VARCHAR(255) NOT NULL,
  name        VARCHAR(50)  NOT NULL,
  status      TINYINT      NOT NULL DEFAULT 1,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_member_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE post (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  member_id   INT UNSIGNED    NOT NULL,
  title       VARCHAR(200)    NOT NULL,
  body        TEXT,
  view_count  INT UNSIGNED    NOT NULL DEFAULT 0,
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME        NULL ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_post_member (member_id),
  CONSTRAINT fk_post_member FOREIGN KEY (member_id)
    REFERENCES member (id) ON DELETE CASCADE,
  CONSTRAINT chk_post_title CHECK (CHAR_LENGTH(title) > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

- `AUTO_INCREMENT`는 행을 넣을 때 번호를 자동으로 매긴다.
- `UNIQUE KEY`로 이메일 중복 가입을 DB 수준에서 막는다. 애플리케이션 검사만으로는 동시 요청을 다 막지 못한다.
- `FOREIGN KEY ... ON DELETE CASCADE`는 회원이 지워지면 그 회원의 글도 같이 지운다. `SET NULL`, `RESTRICT`(기본 동작과 같음) 중에서 업무 규칙에 맞게 고른다.
- `CHECK`는 MySQL 8.0.16부터 실제로 검사한다. 그 전 버전은 문법만 받고 무시했다.
- 외래 키로 묶는 두 컬럼은 유형이 같아야 한다. `INT`와 `INT UNSIGNED`처럼 부호가 다르면 외래 키를 만들 수 없다.

## 구조 확인, 수정, 삭제

```sql
SHOW TABLES;
DESC post;                   -- 컬럼 목록 (DESCRIBE)
SHOW CREATE TABLE post\G     -- 테이블을 만든 전체 DDL
SHOW INDEX FROM post;

ALTER TABLE member ADD COLUMN phone VARCHAR(20) NULL AFTER name;   -- 컬럼 추가
ALTER TABLE member MODIFY COLUMN name VARCHAR(100) NOT NULL;      -- 유형만 변경
ALTER TABLE member CHANGE COLUMN phone mobile VARCHAR(20) NULL;   -- 이름과 유형 변경
ALTER TABLE member RENAME COLUMN mobile TO phone;                 -- 이름만 변경 (8.0+)
ALTER TABLE member DROP COLUMN phone;                             -- 컬럼 삭제
ALTER TABLE post ADD INDEX idx_post_created (created_at);         -- 인덱스 추가
RENAME TABLE post TO article;                                     -- 테이블 이름 변경

TRUNCATE TABLE article;      -- 구조는 두고 데이터만 전부 삭제
DROP TABLE IF EXISTS article;
```

`SHOW CREATE TABLE`은 다른 환경에 같은 테이블을 만들 때나 현재 제약 조건과 인덱스를 한 번에 볼 때 쓴다.

삭제 계열 명령은 차이를 정확히 알아 둬야 한다.

| 명령 | 대상 | 분류 | 롤백 | 비고 |
|---|---|---|---|---|
| `DELETE` | 조건에 맞는 행 | DML | 트랜잭션 안에서 가능 | 행마다 처리해서 느릴 수 있음 |
| `TRUNCATE` | 모든 행 | DDL | 불가 | AUTO_INCREMENT 초기화 |
| `DROP` | 테이블 자체 | DDL | 불가 | 구조와 데이터 모두 삭제 |

운영 중인 큰 테이블에 `ALTER TABLE`을 걸 때는 잠금과 소요 시간을 먼저 확인한다. InnoDB는 많은 변경을 온라인 DDL로 처리하고, MySQL 8.0부터는 컬럼 추가 같은 일부 작업을 `ALGORITHM=INSTANT`로 메타데이터만 바꿔 처리할 수도 있다. 그래도 운영 DB는 백업을 받고 점검 시간에 하는 게 원칙이다.

## 실수하기 쉬운 곳

문자셋을 `utf8`로 만들면 이모지를 저장할 때 `Incorrect string value` 오류가 난다. 금액을 `FLOAT`로 저장하면 합계가 어긋난다. 외래 키 컬럼의 유형(부호, 길이)이 다르면 FK 생성이 실패한다. `'app'@'localhost'`만 만들어 놓고 원격에서 접속하면 거부당한다. `DROP`이나 `TRUNCATE`를 백업 없이 실행하는 것도 조심해야 하는데, 이 부분은 백업을 다루는 글에서 이어서 본다.

## 다음은 DML

RDBMS는 테이블, 키, 제약 조건, 트랜잭션으로 데이터 정합성을 지킨다. 유형은 가장 작은 충분한 것으로 고르고, DDL은 `CREATE`, `DESC`나 `SHOW CREATE TABLE`로 확인, `ALTER`로 수정, `DROP`으로 삭제하는 흐름이다. 다음 글에서는 데이터를 넣고 조회하는 SQL(DML)과 Stored Function을 본다.

## 참고 자료

- [MySQL 8.4 Reference Manual - Data Types](https://dev.mysql.com/doc/refman/8.4/en/data-types.html)
- [The DATE, DATETIME, and TIMESTAMP Types](https://dev.mysql.com/doc/refman/8.4/en/datetime.html)
- [String Data Type Syntax](https://dev.mysql.com/doc/refman/8.4/en/string-type-syntax.html)
- [CREATE TABLE Statement](https://dev.mysql.com/doc/refman/8.4/en/create-table.html)
- [Unicode Character Sets](https://dev.mysql.com/doc/refman/8.4/en/charset-unicode-sets.html)
- 수업 자료: `MySQL_관련리소스.pdf`, `데이터베이스와_MySQL.pdf`, `RDBMS_구성_요소.pdf`, `MySQL_데이터_유형.pdf`, `데이터베이스(스키마)_관리.pdf`, `테이블_생성문.pdf`, `테이블_수정.pdf`, `테이블_구조_확인_및_삭제.pdf`
