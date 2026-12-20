---
title: "MySQL 백업과 복원, crontab으로 자동 백업 만들기"
description: 논리·물리 백업 차이, mysqldump 핵심 옵션, 복원 절차, cron 자동화와 보관 주기, binlog 시점 복구까지
series: centum-edu
part: 3
order: 11
date: 2026-12-20 12:11:00 +0900
tags: [MySQL, 백업, mysqldump, crontab, 자동화]
---

8월 6일 수업 자료에 `데이터베이스_백업.pdf`, `데이터베이스_복원.pdf`, `CronTab을_이용한_자동_백업.pdf`가 같이 있고, 실습 메모 `mysql-backup.txt`도 같은 날짜다. 백업은 만드는 것보다 복원이 되는지 확인하는 쪽이 더 중요하다고 생각한다. 이 글은 mysqldump로 백업하고, 복원하고, cron으로 자동화하는 흐름을 정리한다.

## 백업의 종류

| 기준 | 종류 | 설명 |
|---|---|---|
| 형태 | 논리 백업 | SQL 문(`CREATE`, `INSERT`)으로 내보냄. 사람이 읽을 수 있고 버전 간 이동이 쉬움. 크면 느림 |
| | 물리 백업 | 데이터 파일을 그대로 복사. 크고 빠른 복구에 유리 |
| 범위 | 전체 / 증분 | 전체를 매번 vs 마지막 백업 이후 변경분만 |
| 서비스 상태 | 핫 / 콜드 | 서비스 중에 vs 멈추고 |

수업에서 쓴 `mysqldump`는 논리 백업 도구다. MySQL 공식 문서는 대용량에는 물리 백업이 더 적합하다고 안내하고, 병렬 덤프가 필요하면 MySQL Shell의 덤프 유틸리티를 권한다. 교육 실습 규모에서는 mysqldump면 충분하다.

## mysqldump 기본

```bash
# DB 하나
mysqldump -u root -p board > board_$(date +%F).sql

# 여러 DB / 전체
mysqldump -u root -p --databases board shop > multi.sql
mysqldump -u root -p --all-databases > all.sql

# 운영에서 쓰는 형태 (InnoDB 기준)
mysqldump -u backup -p \
  --single-transaction \
  --routines --events --triggers \
  --databases board | gzip > board_$(date +%F_%H%M).sql.gz
```

| 옵션 | 의미 |
|---|---|
| `--single-transaction` | 덤프 시작 시 트랜잭션을 열어 그 시점의 일관된 스냅샷을 읽음. 테이블을 잠그지 않아 서비스 중에도 가능. InnoDB 같은 트랜잭션 테이블에서만 의미가 있다 |
| `--routines` | Stored Procedure/Function 포함 (기본은 포함 안 됨) |
| `--events` | 이벤트 스케줄러 작업 포함 (기본은 포함 안 됨) |
| `--triggers` | 트리거 포함 (기본 포함) |
| `--databases` | `CREATE DATABASE`/`USE` 문까지 넣어서 복원 시 DB를 자동으로 만들게 함 |
| `--source-data` | 바이너리 로그 파일과 위치를 기록 (복제 구성, 시점 복구용). 예전 이름 `--master-data` |

`--single-transaction` 덤프가 도는 동안 다른 세션에서 `ALTER TABLE`, `DROP TABLE`, `TRUNCATE TABLE` 같은 DDL을 실행하면 덤프가 일관되지 않을 수 있다. 백업 시간대에는 스키마 변경을 피한다. 앞 글에서 만든 Stored Function이 있다면 `--routines`도 빠뜨리면 안 된다. 빠뜨리면 테이블은 복원되는데 함수가 없어서 앱이 실패한다.

## 복원

```bash
# DB를 먼저 만들고 복원 (--databases 없이 뜬 덤프)
mysql -u root -p -e "CREATE DATABASE board DEFAULT CHARACTER SET utf8mb4"
mysql -u root -p board < board_2026-08-06.sql

# 압축 파일 바로 복원
gunzip < board_2026-08-06_0300.sql.gz | mysql -u root -p

# mysql 클라이언트 안에서
mysql> USE board;
mysql> SOURCE /backup/board_2026-08-06.sql;
```

복원은 기존 테이블을 `DROP`하고 다시 만드는 형태라서 운영 DB에 바로 하지 않는다. 별도 DB나 별도 인스턴스에 먼저 복원해서 데이터가 맞는지 확인하는 게 순서다.

## 비밀번호를 명령어에 쓰지 않기

`mysqldump -p비밀번호`처럼 쓰면 프로세스 목록(`ps`)과 쉘 히스토리에 비밀번호가 남는다. 백업 계정의 접속 정보는 옵션 파일에 두고 권한을 좁힌다.

```ini
# /home/backup/.my.cnf  (chmod 600)
[client]
user=backup
password=<백업 계정 비밀번호>
```

```bash
chmod 600 ~/.my.cnf
mysqldump --single-transaction --databases board > board.sql   # -u, -p 없이 동작
```

MySQL에는 접속 정보를 난독화해서 저장하는 `mysql_config_editor`(login-path)도 있다. 어느 쪽이든 핵심은 파일 권한 600과 백업 전용 최소 권한 계정이다. 백업 계정에는 `SELECT`, `SHOW VIEW`, `TRIGGER`, `EVENT`처럼 덤프에 필요한 권한만 준다. 옵션에 따라 필요한 권한이 달라지니 공식 문서의 권한 항목을 확인한다.

## crontab으로 자동화

cron은 정해진 시각에 명령을 실행하는 스케줄러다. `crontab -e`로 편집하고 `crontab -l`로 확인한다.

```text
# ┌ 분 (0-59)
# │ ┌ 시 (0-23)
# │ │ ┌ 일 (1-31)
# │ │ │ ┌ 월 (1-12)
# │ │ │ │ ┌ 요일 (0-7, 0과 7은 일요일)
# │ │ │ │ │
  0 3 * * *  /home/backup/bin/mysql_backup.sh >> /home/backup/logs/backup.log 2>&1
```

| 예 | 의미 |
|---|---|
| `0 3 * * *` | 매일 03:00 |
| `*/10 * * * *` | 10분마다 |
| `0 2 * * 0` | 매주 일요일 02:00 |
| `30 1 1 * *` | 매월 1일 01:30 |

백업 스크립트는 이런 모양이다.

```bash
#!/bin/bash
set -euo pipefail

BACKUP_DIR=/home/backup/dump
KEEP_DAYS=7
TS=$(date +%Y%m%d_%H%M)

mkdir -p "$BACKUP_DIR"

/usr/bin/mysqldump --defaults-file=/home/backup/.my.cnf \
  --single-transaction --routines --events --triggers \
  --databases board | /usr/bin/gzip > "$BACKUP_DIR/board_$TS.sql.gz"

# 보관 기간이 지난 백업 삭제
/usr/bin/find "$BACKUP_DIR" -name 'board_*.sql.gz' -mtime +$KEEP_DAYS -delete

echo "$(date '+%F %T') backup ok: board_$TS.sql.gz"
```

cron에서 돌릴 때 알아 둘 점이 몇 가지 있다.

- cron의 환경은 로그인 쉘과 다르다. `PATH`가 짧아서 평소 되던 명령을 못 찾는 경우가 많으니, 스크립트 안에서 절대 경로를 쓰거나 crontab 맨 위에 `PATH=`를 지정한다.
- crontab 명령 줄의 `%`는 줄바꿈으로 해석된다. `date +%F`를 crontab에 직접 쓰려면 `\%`로 이스케이프해야 해서, 날짜 계산은 스크립트 안에서 하는 편이 낫다.
- 출력을 로그로 남긴다. `>> backup.log 2>&1`이 없으면 실패해도 알 길이 없다.
- `set -euo pipefail`을 넣어서 중간 단계가 실패하면 바로 멈추게 한다. 파이프(`mysqldump | gzip`)에서 앞쪽 실패를 잡으려면 `pipefail`이 필요하다.

## 백업은 서버 밖으로

백업 파일이 DB와 같은 디스크에 있으면 디스크 장애 때 같이 사라진다. 최소한 다른 볼륨으로, 가능하면 S3 같은 별도 저장소로 옮긴다.

```bash
aws s3 cp "$BACKUP_DIR/board_$TS.sql.gz" s3://<백업버킷>/mysql/ --sse AES256
```

EC2에 IAM 역할을 붙여 두면 액세스 키 없이 업로드할 수 있다(EC2 글의 인스턴스 프로파일 참고). S3 수명 주기 규칙을 쓰면 오래된 백업을 자동으로 지우거나 저렴한 스토리지 클래스로 옮길 수 있다.

## 시점 복구: 백업과 바이너리 로그

매일 03:00에 백업했는데 15:00에 실수로 테이블을 지웠다면, 03:00 백업만으로는 12시간치 데이터를 잃는다. 바이너리 로그(binlog)에는 백업 이후의 변경이 순서대로 남아 있어서, 이걸 이어서 적용하면 사고 직전까지 복구할 수 있다.

```bash
# 1) 마지막 전체 백업 복원
gunzip < board_20260806_0300.sql.gz | mysql

# 2) 백업 이후 ~ 사고 직전까지 binlog 재생
mysqlbinlog --start-datetime="2026-08-06 03:00:00" \
            --stop-datetime="2026-08-06 14:59:00" \
            binlog.000012 binlog.000013 | mysql
```

`--source-data`로 덤프하면 백업 시점의 binlog 위치가 파일에 기록돼서 시작 지점을 정확히 잡을 수 있다. binlog는 다음 글의 복제에서도 핵심 재료다.

## 백업이 있는데도 못 살리는 경우

가장 흔한 건 복원 테스트를 한 번도 안 한 경우다. 백업 파일이 깨져 있거나 함수가 빠진 걸 사고가 나고서야 알게 된다. `--routines`를 빠뜨려 Stored Function이 누락되는 것, crontab에 `%`를 그대로 써서 명령이 잘리는 것, 비밀번호를 명령 줄이나 스크립트에 평문으로 쓰는 것도 비슷한 부류다. 보관 주기 없이 계속 쌓다가 디스크가 가득 차는 일도 있다.

## 백업 다음은 복제

mysqldump는 논리 백업이고, InnoDB에서는 `--single-transaction`으로 잠금 없이 일관된 백업을 뜬다. 함수와 이벤트까지 받으려면 `--routines --events`를 붙인다. 접속 정보는 `~/.my.cnf`(600)에, 스케줄은 crontab에, 결과는 로그에 남기고, 백업은 서버 밖으로 옮겨서 복원을 주기적으로 시험한다. 복제와 InnoDB Cluster가 그다음 주제다.

## 참고 자료

- [mysqldump — A Database Backup Program (MySQL 8.4)](https://dev.mysql.com/doc/refman/8.4/en/mysqldump.html)
- [Point-in-Time Recovery Using Binary Log](https://dev.mysql.com/doc/refman/8.4/en/point-in-time-recovery-binlog.html)
- [mysqlbinlog — Utility for Processing Binary Log Files](https://dev.mysql.com/doc/refman/8.4/en/mysqlbinlog.html)
- [crontab(5) - Linux manual page](https://man7.org/linux/man-pages/man5/crontab.5.html)
- 수업 자료: `데이터베이스_백업.pdf`, `데이터베이스_복원.pdf`, `CronTab을_이용한_자동_백업.pdf`, `mysql-backup.txt`
