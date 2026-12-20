---
title: "리눅스 기본 명령어와 디렉터리 구조"
description: 서버에 처음 들어가서 헤매지 않기 위한 파일 시스템 구조와 자주 쓰는 명령어 모음
series: centum-edu
part: 2
order: 6
date: 2026-12-20 12:06:00 +0900
tags: [리눅스, 명령어, 파일시스템, 쉘]
---

클라우드 서버는 대부분 리눅스라서 이 단원이 서버 운영의 기본기다. 수업 자료 `Directory__File_Basic_Command.pdf`가 이 내용이었다. 옵션을 외우기보다 "이 상황에는 이 명령"이 손에 붙는 게 중요해서, 실제로 자주 쓰는 순서대로 묶었다.

## 디렉터리 구조

리눅스는 모든 것이 `/`(루트) 아래 하나의 트리로 붙어 있다. 윈도우처럼 `C:`, `D:`로 드라이브가 나뉘지 않고, 디스크를 **특정 디렉터리에 마운트**한다(앞 글에서 `/data`에 마운트한 것처럼). 배포판마다 조금씩 다르지만 대부분 FHS(Filesystem Hierarchy Standard)를 따라 위치가 비슷하다.

| 경로 | 내용 |
|---|---|
| `/etc` | 설정 파일 (nginx, ssh, 패키지 저장소 설정 등) |
| `/var` | 계속 변하는 데이터. 특히 `/var/log`(로그), `/var/lib`(서비스 데이터, 예: MySQL) |
| `/home` | 일반 사용자 홈 디렉터리 |
| `/root` | root 사용자 홈 |
| `/usr` | 설치된 프로그램과 라이브러리 (`/usr/bin`, `/usr/local` 등) |
| `/bin`, `/sbin` | 기본 명령어 (최근 배포판은 `/usr/bin`으로 연결됨) |
| `/tmp` | 임시 파일 (재부팅 시 지워질 수 있음) |
| `/dev` | 장치 파일 (`/dev/nvme1n1` 같은 디스크) |
| `/proc`, `/sys` | 커널과 프로세스 정보를 파일처럼 보여 주는 가상 파일 시스템 |
| `/opt` | 별도로 설치하는 외부 소프트웨어 |

설정은 `/etc`, 로그는 `/var/log`, 데이터는 `/var/lib`. 이 세 개만 알아도 장애 때 어디부터 볼지 정할 수 있다.

## 이동과 조회

```bash
pwd                 # 현재 위치
ls -la              # 숨김 파일 포함, 자세히 (권한, 소유자, 크기, 시간)
ls -lh              # 크기를 읽기 쉽게 (K, M, G)
cd /var/log         # 절대 경로로 이동
cd ..               # 한 단계 위로
cd ~                # 홈으로 (cd 만 쳐도 됨)
cd -                # 직전 위치로
tree -L 2           # 2단계 깊이까지 트리로 보기 (설치 필요할 수 있음)
```

**절대 경로**(`/`로 시작)와 **상대 경로**(`./`, `../`)를 구분하는 게 첫 번째 고비다. 스크립트나 cron에서는 어디서 실행될지 모르니 절대 경로를 쓰는 게 안전하다.

## 생성, 복사, 이동, 삭제

```bash
mkdir -p app/logs        # 중간 디렉터리까지 한 번에
touch app/logs/a.txt     # 빈 파일 생성 (또는 수정 시간 갱신)
cp a.txt b.txt           # 복사
cp -r dir1 dir2          # 디렉터리 복사는 -r (재귀)
mv a.txt /tmp/           # 이동 (같은 디렉터리 안에서는 이름 변경)
rm a.txt                 # 삭제
rm -r dir1               # 디렉터리 삭제
ln -s /var/log/nginx logs   # 심볼릭 링크
```

> **`rm -rf`는 되돌릴 수 없다.** 휴지통이 없고, 변수가 비어 `rm -rf $DIR/`가 `rm -rf /`가 되는 사고도 실제로 있다. 스크립트에서는 변수를 따옴표로 감싸고, 지우기 전에 `ls`로 대상을 먼저 확인한다.

## 파일 내용 보기

```bash
cat file.txt             # 전체 출력 (짧은 파일용)
less file.txt            # 페이지 단위로 보기 (/검색, q로 종료)
head -n 20 file.txt      # 앞 20줄
tail -n 50 file.txt      # 뒤 50줄
tail -f /var/log/nginx/access.log   # 새로 추가되는 줄을 실시간으로
wc -l file.txt           # 줄 수
```

`tail -f`는 로그를 보면서 요청을 보내 볼 때 거의 항상 띄워 두는 창이다.

## 검색: grep과 find

```bash
grep "error" app.log                 # 'error'가 들어간 줄
grep -rn "listen 80" /etc/nginx      # 디렉터리를 재귀로 검색, 줄 번호 포함
grep -i -E "warn|error" app.log      # 대소문자 무시 + 정규식(OR)
grep -v "healthcheck" access.log     # 해당 문자열 제외

find /var/log -name "*.log"          # 이름으로 파일 찾기
find . -type f -mtime -1             # 최근 하루 안에 수정된 파일
find . -type f -size +100M           # 100MB 넘는 파일 (디스크가 찼을 때)
```

## 리다이렉션과 파이프

| 기호 | 뜻 | 예 |
|---|---|---|
| `>` | 출력을 파일로 (덮어쓰기) | `ls > list.txt` |
| `>>` | 출력을 파일 끝에 추가 | `echo hi >> list.txt` |
| `2>` | 에러 출력만 파일로 | `cmd 2> err.log` |
| `2>&1` | 에러를 일반 출력과 합치기 | `cmd > all.log 2>&1` |
| `\|` | 앞 명령의 출력을 뒤 명령의 입력으로 | `ps aux \| grep nginx` |

파이프는 텍스트 도구와 조합할 때 쓸모가 크다.

```bash
# 요청이 많은 IP 상위 5개 (nginx access.log 기준)
awk '{print $1}' /var/log/nginx/access.log | sort | uniq -c | sort -nr | head -5

# 상태 코드별 요청 수
awk '{print $9}' /var/log/nginx/access.log | sort | uniq -c | sort -nr
```

나중에 CloudWatch Logs Insights나 Athena로 같은 분석을 할 때도 "필터 → 묶기 → 세기 → 정렬" 흐름은 그대로다.

## 시스템 상태 확인

```bash
df -h                 # 디스크 사용량 (파일 시스템별)
du -sh /var/log/*     # 디렉터리별 크기
free -h               # 메모리
top                   # 실시간 프로세스 (htop 이 있으면 더 보기 편함)
ps aux | grep nginx   # 특정 프로세스 찾기
kill -15 <PID>        # 정상 종료 요청 (kill -9 는 최후 수단)
systemctl status nginx          # 서비스 상태
sudo systemctl restart nginx    # 서비스 재시작
journalctl -u nginx -n 100      # 서비스 로그 (systemd 기반)
```

서버가 느리다는 얘기가 나오면 `top`(CPU/메모리) → `df -h`(디스크) → `tail -f`(로그) 순서로 보는 게 기본이다.

## 환경 변수와 PATH

```bash
echo $PATH                    # 명령어를 찾는 디렉터리 목록
export APP_ENV=prod           # 현재 쉘과 자식 프로세스에 변수 설정
env | grep APP                # 환경 변수 확인
```

`which nginx`, `type ll`로 명령이 어디서 오는지 확인할 수 있다. "command not found"는 대개 설치가 안 됐거나 PATH에 없는 경우다.

## 도움말

```bash
man chmod         # 매뉴얼 (q로 종료)
chmod --help      # 짧은 도움말
```

외우기 어려운 옵션은 `man`과 `--help`가 가장 정확하다.

## 자주 하는 실수

- 공백이 들어간 경로를 따옴표 없이 써서 인자가 쪼개짐 → `"my dir/file"`처럼 감싼다.
- `>`로 리다이렉트하다가 **기존 파일을 덮어씀**. 설정 파일은 먼저 `cp file file.bak`으로 백업한다.
- 대소문자 구분: `App.log`와 `app.log`는 다른 파일이다.
- `sudo`로 만든 파일이 root 소유라 일반 사용자로 수정이 안 됨(다음 글의 권한 이야기).

## 정리

- 설정은 `/etc`, 로그는 `/var/log`, 데이터는 `/var/lib`.
- 이동(`cd`), 조회(`ls`, `less`, `tail -f`), 검색(`grep`, `find`)이 일상 작업의 대부분이다.
- 파이프와 리다이렉션으로 작은 명령을 이어 붙이는 게 리눅스 작업 방식이다.
- 다음 글은 패키지 설치, 사용자·권한, SSH 접속이다.

## 참고 자료

- [Filesystem Hierarchy Standard 3.0](https://refspecs.linuxfoundation.org/FHS_3.0/fhs-3.0.html)
- [hier(7) - Linux manual page](https://man7.org/linux/man-pages/man7/hier.7.html)
- [GNU Coreutils manual](https://www.gnu.org/software/coreutils/manual/coreutils.html)
- 수업 자료: `Directory__File_Basic_Command.pdf`
