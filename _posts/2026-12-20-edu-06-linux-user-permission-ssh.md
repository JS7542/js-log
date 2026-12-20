---
title: "패키지 관리, 사용자와 권한, SSH 접속"
description: apt/dnf로 설치하고, 사용자와 권한을 나누고, 키로 안전하게 접속하는 방법 정리
series: centum-edu
part: 2
order: 7
date: 2026-12-20 12:07:00 +0900
tags: [리눅스, 패키지, 권한, chmod, SSH, 보안]
---

수업 자료 세 개(`Package_Management.pdf`, `사용자와_권한.pdf`, `SSH_접속방법.pdf`)를 한 편으로 묶었다. 따로 배웠지만 실제 서버에서는 항상 같이 움직인다. **접속하고(SSH), 설치하고(패키지), 누가 무엇을 할 수 있는지 정한다(사용자·권한)**는 흐름으로 정리했다.

## 1. 패키지 관리

리눅스에서는 프로그램을 직접 내려받아 설치하는 대신 **패키지 관리자**가 저장소(repository)에서 받아 설치한다. 의존성 자동 해결, 서명 검증, 일괄 업데이트가 장점이다.

| 계열 | 배포판 예 | 패키지 형식 | 관리자 |
|---|---|---|---|
| Debian 계열 | Ubuntu, Debian | `.deb` | `apt`, `dpkg` |
| Red Hat 계열 | Amazon Linux, RHEL, Rocky | `.rpm` | `dnf`(또는 `yum`), `rpm` |

```bash
# Ubuntu / Debian
sudo apt update                 # 저장소 패키지 목록 갱신 (설치/업그레이드 전에 먼저)
sudo apt install -y nginx       # 설치
apt show nginx                  # 패키지 정보
apt list --installed | grep nginx
sudo apt remove nginx           # 제거 (설정 파일은 남음)
sudo apt purge nginx            # 설정 파일까지 제거
sudo apt upgrade -y             # 설치된 패키지 업그레이드

# Amazon Linux / RHEL 계열
sudo dnf install -y nginx
sudo dnf remove nginx
sudo dnf update -y
```

`apt update`와 `apt upgrade`는 이름이 비슷하지만 다르다. **update는 목록 갱신, upgrade는 실제 업그레이드**다. 서버를 만들고 가장 먼저 하는 일이라 user-data 스크립트 맨 위에 거의 항상 들어간다.

설치 후에는 서비스가 부팅 때 자동으로 켜지는지도 확인한다.

```bash
sudo systemctl enable --now nginx   # 부팅 시 자동 시작 + 지금 시작
systemctl is-enabled nginx
```

## 2. 사용자와 그룹

리눅스는 다중 사용자 시스템이다. 모든 프로세스와 파일에 **소유 사용자와 소유 그룹**이 붙고, 권한은 이를 기준으로 판단한다.

| 파일 | 내용 |
|---|---|
| `/etc/passwd` | 사용자 목록 (이름, UID, 홈, 기본 쉘). 비밀번호는 여기 없다 |
| `/etc/shadow` | 해시된 비밀번호 (root만 읽을 수 있음) |
| `/etc/group` | 그룹 목록과 구성원 |

```bash
id                              # 내 UID, GID, 소속 그룹
sudo useradd -m -s /bin/bash devuser   # 홈 디렉터리와 함께 사용자 추가
sudo passwd devuser             # 비밀번호 설정
sudo groupadd developers
sudo usermod -aG developers devuser    # 그룹에 추가 (-a 를 빼면 기존 보조 그룹이 사라짐)
sudo usermod -aG sudo devuser   # Ubuntu 에서 관리자 권한 부여 (RHEL 계열은 wheel 그룹)
sudo userdel -r devuser         # 사용자와 홈 삭제
```

`usermod -aG`에서 **`-a`(append)를 빼면** 지정한 그룹만 남고 기존 보조 그룹이 전부 빠진다. 자주 하는 실수다.

### root 대신 sudo

실무에서는 root로 직접 로그인하지 않는다. 평소에는 일반 사용자로 작업하고 필요할 때만 `sudo`로 권한을 빌린다. 누가 언제 어떤 명령을 실행했는지 로그에 남아 **추적이 가능**하고, 실수로 시스템을 망가뜨릴 위험도 줄어든다. sudo 설정은 `visudo`로 편집한다. 문법 검사를 해 줘서 잘못 고쳐 sudo가 먹통이 되는 걸 막는다.

## 3. 파일 권한: rwx

```bash
ls -l app.sh
# -rwxr-xr-- 1 devuser developers 120 Dec 20 12:00 app.sh
#  │└┬┘└┬┘└┬┘
#  │ │  │  └ 기타 사용자(others): r--
#  │ │  └ 그룹(group): r-x
#  │ └ 소유자(owner): rwx
#  └ 파일 종류 (- 파일, d 디렉터리, l 링크)
```

| 문자 | 파일에서 | 디렉터리에서 |
|---|---|---|
| r (4) | 읽기 | 목록 보기 (`ls`) |
| w (2) | 쓰기 | 안의 파일 생성/삭제/이름 변경 |
| x (1) | 실행 | 안으로 들어가기 (`cd`) |

디렉터리의 x는 "들어갈 수 있는 권한"이다. r만 있고 x가 없으면 이름은 보이는데 접근은 안 되는 상태가 된다.

권한은 rwx를 4+2+1로 더한 숫자로도 쓴다.

| 숫자 | 의미 | 쓰는 곳 |
|---|---|---|
| `600` | 소유자만 읽기/쓰기 | 비밀 설정 파일 |
| `644` | 소유자 rw, 나머지 읽기 | 일반 파일 |
| `755` | 소유자 rwx, 나머지 r-x | 실행 파일, 디렉터리 |
| `400` | 소유자 읽기만 | **SSH 개인 키(.pem)** |

```bash
chmod 755 deploy.sh        # 숫자 방식
chmod u+x,g-w file         # 기호 방식 (u 소유자, g 그룹, o 기타, a 전체)
chown devuser:developers app.log   # 소유자와 그룹 변경
chmod -R 750 /srv/app      # 재귀 적용 (범위 확인 필수)
umask                      # 새 파일 기본 권한 마스크 확인
```

원칙은 **최소 권한**이다. 필요한 만큼만 열고, `chmod 777`로 일단 되게 만드는 습관은 버린다. 777은 누구나 읽고 쓰고 실행할 수 있다는 뜻이라 보안 사고의 흔한 원인이다.

## 4. SSH

SSH는 네트워크로 서버에 안전하게 접속하는 표준 방식이다. 비밀번호 대신 **키 쌍(공개 키/개인 키)**을 쓰는 게 기본이다.

- **개인 키**는 내 컴퓨터에만 둔다. 공유하지 않는다.
- **공개 키**는 서버의 `~/.ssh/authorized_keys`에 등록한다. 접속할 때 개인 키를 가진 쪽만 서명으로 증명할 수 있어서 비밀번호가 네트워크를 지나가지 않는다.

EC2는 키 페어를 고르면 공개 키를 인스턴스에 자동으로 넣어 준다. Amazon Linux의 기본 사용자는 `ec2-user`, Ubuntu는 `ubuntu`다.

```bash
chmod 400 mykey.pem                      # 개인 키 권한 좁히기 (너무 열려 있으면 ssh가 거부)
ssh -i mykey.pem ec2-user@<퍼블릭IP>      # 접속

# 직접 키 만들기
ssh-keygen -t ed25519 -C "my laptop"     # ~/.ssh/id_ed25519(.pub) 생성
ssh-copy-id -i ~/.ssh/id_ed25519.pub user@host   # 공개 키를 서버에 등록

# 파일 전송
scp -i mykey.pem ./app.tar.gz ec2-user@<IP>:/home/ec2-user/
rsync -avz -e "ssh -i mykey.pem" ./dist/ ec2-user@<IP>:/var/www/
```

`~/.ssh/config`를 만들어 두면 긴 옵션을 매번 치지 않아도 된다.

```text
Host web1
  HostName 203.0.113.10
  User ec2-user
  IdentityFile ~/.ssh/mykey.pem
```

이후에는 `ssh web1`로 접속된다.

### 프라이빗 서브넷 서버 접속

프라이빗 서버는 퍼블릭 IP가 없어 직접 접속할 수 없다. 방법은 두 가지다.

1. **배스천(점프) 서버**: 퍼블릭 서브넷의 서버를 거쳐 들어간다.
   ```bash
   ssh -J ec2-user@<배스천IP> ec2-user@10.0.11.25
   ```
2. **SSM Session Manager**: SSH 포트를 열지 않고 AWS를 통해 접속한다(Part 10에서 따로 정리). CENTUM 프로젝트 발표 자료에는 GitLab 서버에 공인 IP 없이 SSM으로만 접근하게 구성했다고 나온다.

### SSH 보안 기본

- 보안그룹에서 22번 포트를 `0.0.0.0/0`으로 열지 않는다. 내 IP나 배스천 보안그룹으로 좁힌다.
- `/etc/ssh/sshd_config`에 `PasswordAuthentication no`, `PermitRootLogin no`를 설정해 비밀번호 대입 공격과 root 직접 로그인을 막는다. 변경 후 `sudo systemctl reload sshd`를 하고, **기존 세션은 유지한 채 새 창에서 접속을 먼저 확인**한다.
- 개인 키(`.pem`)는 Git 저장소, 메신저, 클라우드 드라이브에 올리지 않는다.

## 자주 하는 실수

- `WARNING: UNPROTECTED PRIVATE KEY FILE!` → 개인 키 권한이 너무 넓다. `chmod 400`으로 해결한다.
- `Permission denied (publickey)` → 사용자 이름(`ec2-user` vs `ubuntu`)이 틀렸거나 다른 키를 썼을 가능성이 높다. `ssh -v`로 보면 단서가 나온다.
- `Connection timed out` → 보안그룹/NACL/라우팅 문제다(VPC 글의 점검 순서 참고).
- 새 사용자에 `authorized_keys`를 넣을 때 `~/.ssh`는 700, `authorized_keys`는 600이어야 sshd가 받아들인다.

## 정리

- 패키지는 저장소에서 `apt`/`dnf`로 설치한다. `update`와 `upgrade`는 다르다.
- 사용자·그룹 기준으로 권한(rwx)을 나누고, 최소 권한과 root 직접 사용 금지가 원칙이다.
- SSH는 키 기반으로 쓰고, 개인 키는 `400`, 접속 범위는 최소로 좁힌다.
- 다음 글은 이 서버에 Nginx를 올린다.

## 참고 자료

- [chmod(1) - Linux manual page](https://www.man7.org/linux/man-pages/man1/chmod.1.html)
- [ssh(1) - OpenBSD manual pages](https://man.openbsd.org/OpenBSD-current/man1/ssh.1) / [sshd_config(5)](https://man.openbsd.org/sshd_config) / [ssh-keygen(1)](https://man.openbsd.org/OpenBSD-5.1/ssh-keygen.1)
- 수업 자료: `Package_Management.pdf`, `사용자와_권한.pdf`, `SSH_접속방법.pdf`
