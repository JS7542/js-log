---
title: "SQL 쿼리 정리: CRUD, JOIN, 집계, 트랜잭션, Stored Function"
description: DML 기본기와 SELECT 실행 순서, JOIN과 GROUP BY, 트랜잭션, 그리고 Stored Function 만드는 법
series: centum-edu
part: 3
order: 10
date: 2026-12-20 12:10:00 +0900
tags: [MySQL, SQL, JOIN, 트랜잭션, StoredFunction]
---

앞 글에서 테이블을 만들었으니 이번에는 데이터를 넣고 꺼내는 쪽이다. 수업 자료는 `SQL쿼리(Query)_개요.pdf`(8/6)와 `Stored_Function.pdf`(8/7)다. 예제는 앞 글의 `member`, `post` 테이블을 그대로 쓴다.

## SQL 분류

| 분류 | 뜻 | 명령 |
|---|---|---|
| DDL | 정의 (Data Definition) | `CREATE`, `ALTER`, `DROP`, `TRUNCATE` |
| DML | 조작 (Data Manipulation) | `SELECT`, `INSERT`, `UPDATE`, `DELETE` |
| DCL | 권한 (Data Control) | `GRANT`, `REVOKE` |
| TCL | 트랜잭션 (Transaction Control) | `START TRANSACTION`, `COMMIT`, `ROLLBACK` |

## INSERT, SELECT, UPDATE, DELETE

```sql
-- 한 행 / 여러 행 넣기
INSERT INTO member (email, name) VALUES ('a@example.com', '김에이');
INSERT INTO member (email, name) VALUES
  ('b@example.com', '이비'),
  ('c@example.com', '박씨');

INSERT INTO post (member_id, title, body) VALUES (1, '첫 글', '안녕하세요');

-- 조회
SELECT id, email, name FROM member WHERE status = 1 ORDER BY id DESC LIMIT 10;
SELECT * FROM post WHERE title LIKE '%공지%';
SELECT * FROM post WHERE created_at >= '2026-08-01' AND created_at < '2026-09-01';
SELECT * FROM member WHERE id IN (1, 3);

-- 수정
UPDATE post SET view_count = view_count + 1 WHERE id = 1;

-- 삭제
DELETE FROM post WHERE id = 1;
```

`UPDATE`와 `DELETE`에서 `WHERE`를 빼면 테이블 전체가 바뀐다. 실행 전에 같은 조건으로 `SELECT`를 먼저 돌려 대상 행 수를 확인하는 습관을 들인다. `mysql` 클라이언트의 `--safe-updates` 옵션을 켜면 키 조건 없는 `UPDATE`/`DELETE`를 거부해 준다.

NULL 비교도 자주 틀린다. `WHERE updated_at = NULL`은 항상 참이 아니다. `IS NULL` / `IS NOT NULL`을 쓴다.

## SELECT 실행 순서

SQL은 적는 순서와 실행 순서가 다르다.

```mermaid
flowchart LR
  A[FROM / JOIN] --> B[WHERE] --> C[GROUP BY] --> D[HAVING] --> E[SELECT] --> F[ORDER BY] --> G[LIMIT]
```

그래서 `WHERE`에서는 `SELECT`에서 붙인 별칭을 쓸 수 없고, 집계 결과로 거르려면 `WHERE`가 아니라 `HAVING`을 쓴다.

## JOIN

```sql
-- INNER JOIN: 양쪽에 다 있는 행만
SELECT p.id, p.title, m.name AS writer
FROM post p
JOIN member m ON m.id = p.member_id;

-- LEFT JOIN: 왼쪽(member)은 전부, 오른쪽은 있으면 붙이고 없으면 NULL
SELECT m.name, p.title
FROM member m
LEFT JOIN post p ON p.member_id = m.id;

-- 글을 한 번도 안 쓴 회원 찾기
SELECT m.*
FROM member m
LEFT JOIN post p ON p.member_id = m.id
WHERE p.id IS NULL;
```

| 종류 | 결과 |
|---|---|
| `INNER JOIN` | 조건이 맞는 행만 |
| `LEFT JOIN` | 왼쪽 전부 + 맞는 오른쪽 (없으면 NULL) |
| `RIGHT JOIN` | 오른쪽 전부 + 맞는 왼쪽 |
| `CROSS JOIN` | 모든 조합 (조건 없음) |

MySQL은 `FULL OUTER JOIN`을 지원하지 않는다. 필요하면 `LEFT JOIN`과 `RIGHT JOIN` 결과를 `UNION`으로 합친다.

## 집계: GROUP BY와 HAVING

```sql
-- 회원별 글 수와 총 조회수, 글이 3개 이상인 회원만
SELECT m.name,
       COUNT(p.id)        AS post_count,
       SUM(p.view_count)  AS total_views
FROM member m
JOIN post p ON p.member_id = m.id
GROUP BY m.id, m.name
HAVING COUNT(p.id) >= 3
ORDER BY total_views DESC;
```

MySQL 8.0은 기본으로 `ONLY_FULL_GROUP_BY` 모드라서, `SELECT`에 집계하지 않은 컬럼을 넣으려면 `GROUP BY`에도 넣어야 한다. 예전 버전 예제를 그대로 쓰면 이 오류가 자주 난다.

서브쿼리도 같이 알아 둔다.

```sql
-- 평균보다 조회수가 높은 글
SELECT id, title, view_count
FROM post
WHERE view_count > (SELECT AVG(view_count) FROM post);
```

## 트랜잭션

여러 변경을 하나로 묶어서 전부 반영하거나 전부 취소하는 단위다. 계좌 이체처럼 중간에 멈추면 안 되는 작업에 쓴다.

```sql
START TRANSACTION;
UPDATE account SET balance = balance - 10000 WHERE id = 1;
UPDATE account SET balance = balance + 10000 WHERE id = 2;
COMMIT;      -- 문제가 있으면 ROLLBACK;
```

| ACID | 뜻 |
|---|---|
| Atomicity (원자성) | 전부 반영되거나 전부 취소된다 |
| Consistency (일관성) | 제약 조건을 어기는 상태로 끝나지 않는다 |
| Isolation (격리성) | 동시에 실행되는 트랜잭션이 서로 간섭하지 않는다 (InnoDB 기본: REPEATABLE READ) |
| Durability (지속성) | 커밋한 결과는 장애가 나도 남는다 |

MySQL은 기본이 `autocommit=1`이라 문장 하나가 끝나면 바로 커밋된다. 묶어서 처리하려면 `START TRANSACTION`으로 명시한다. 그리고 `CREATE`, `ALTER`, `DROP`, `TRUNCATE` 같은 DDL은 **암묵적으로 커밋**을 일으켜서 트랜잭션 안에 넣어도 되돌릴 수 없다.

## 인덱스와 EXPLAIN

조회가 느리면 실행 계획부터 본다.

```sql
EXPLAIN SELECT * FROM post WHERE member_id = 1 ORDER BY created_at DESC;
```

`type`이 `ALL`이면 테이블 전체를 읽는다는 뜻이다. `WHERE`와 `ORDER BY`에 자주 쓰는 컬럼에 인덱스를 두면 `ref`, `range`로 바뀐다. 다만 인덱스는 쓰기 비용과 저장 공간을 늘리므로 필요한 곳에만 둔다.

## Stored Function

Stored Function은 DB 안에 저장해 두는 함수다. 값을 하나 돌려주고, `SELECT` 안에서 일반 함수처럼 쓴다. 비슷한 Stored Procedure는 `CALL`로 실행하고 여러 결과나 OUT 파라미터를 다룬다.

| 구분 | Function | Procedure |
|---|---|---|
| 호출 | `SELECT fn(...)` | `CALL proc(...)` |
| 반환 | 값 하나 (`RETURNS`) | 없음 또는 OUT 파라미터, 결과 집합 |
| SQL 안에서 사용 | 가능 | 불가 |

```sql
DELIMITER $$

CREATE FUNCTION fn_post_count(p_member_id INT UNSIGNED)
RETURNS INT
READS SQL DATA
DETERMINISTIC
BEGIN
  DECLARE v_cnt INT DEFAULT 0;
  SELECT COUNT(*) INTO v_cnt FROM post WHERE member_id = p_member_id;
  RETURN v_cnt;
END $$

DELIMITER ;

SELECT name, fn_post_count(id) AS posts FROM member;

SHOW FUNCTION STATUS WHERE Db = 'board';
SHOW CREATE FUNCTION fn_post_count\G
DROP FUNCTION IF EXISTS fn_post_count;
```

- `DELIMITER`: 함수 본문 안의 `;`에서 문장이 끝나지 않도록 구분자를 잠시 `$$`로 바꾼다. 끝나면 다시 `;`로 돌려놓는다.
- `READS SQL DATA`, `DETERMINISTIC`: 함수의 성격을 선언한다. 바이너리 로그가 켜져 있으면(MySQL 8.0부터 기본으로 켜져 있음) 함수를 만들 때 `DETERMINISTIC`, `NO SQL`, `READS SQL DATA` 중 하나 이상을 선언해야 한다. 안 그러면 오류가 나고, 이를 우회하는 서버 설정이 `log_bin_trust_function_creators`다. 복제 환경에서 원본과 복제본의 결과가 달라지는 걸 막기 위한 규칙이다.
- 같은 입력에 항상 같은 결과를 내지 않는 함수(`NOW()`, `RAND()` 사용 등)를 `DETERMINISTIC`으로 선언하면 안 된다.

Stored Function은 로직이 DB에 들어가서 배포·버전 관리·테스트가 애플리케이션 코드보다 어렵다. 간단한 계산이나 여러 앱이 공통으로 쓰는 규칙 정도에만 쓰는 편이 관리하기 쉽다.

## SQL 인젝션 주의

애플리케이션에서 사용자 입력을 문자열로 이어 붙여 SQL을 만들면 인젝션 공격이 가능하다.

```python
# 위험: 입력에 ' OR '1'='1 이 들어오면 조건이 무력화됨
cur.execute(f"SELECT * FROM member WHERE email = '{email}'")

# 안전: 파라미터 바인딩
cur.execute("SELECT * FROM member WHERE email = %s", (email,))
```

Python에서 PyMySQL로 DB를 다룰 때(Part 8) 이 방식을 그대로 쓴다. 프로젝트에서 WAF의 SQLi 관리형 규칙을 켜는 것도 같은 위협을 막기 위한 것이지만, 1차 방어는 항상 코드의 파라미터 바인딩이다.

## 자주 하는 실수

- `WHERE` 없는 `UPDATE`/`DELETE`.
- `= NULL`로 NULL 비교.
- `ONLY_FULL_GROUP_BY` 오류를 모드를 꺼서 해결함. 쿼리를 고치는 게 맞다.
- 트랜잭션 안에 DDL을 넣고 롤백되리라 기대함.
- 함수 정의에서 `DELIMITER`를 안 바꿔 본문 중간에서 문장이 끊김.

## 정리

- DML 네 가지(`INSERT`, `SELECT`, `UPDATE`, `DELETE`)가 기본이고, `UPDATE`/`DELETE`는 `SELECT`로 대상부터 확인한다.
- SELECT 실행 순서는 FROM → WHERE → GROUP BY → HAVING → SELECT → ORDER BY → LIMIT.
- 트랜잭션은 `START TRANSACTION` ~ `COMMIT`/`ROLLBACK`, DDL은 암묵적 커밋.
- Stored Function은 `DELIMITER`와 특성 선언(`DETERMINISTIC` 등)을 챙긴다.
- 다음 글은 백업, 복원, crontab 자동화다.

## 참고 자료

- [START TRANSACTION, COMMIT, and ROLLBACK Statements](https://dev.mysql.com/doc/refman/8.4/en/commit.html)
- [Statements That Cause an Implicit Commit](https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html)
- [CREATE PROCEDURE and CREATE FUNCTION Statements](https://dev.mysql.com/doc/refman/8.4/en/create-procedure.html)
- [Stored Program Binary Logging](https://dev.mysql.com/doc/refman/8.4/en/stored-programs-logging.html)
- [Stored Routines](https://dev.mysql.com/doc/refman/8.4/en/stored-routines-syntax.html)
- 수업 자료: `SQL쿼리(Query)_개요.pdf`, `Stored_Function.pdf`
