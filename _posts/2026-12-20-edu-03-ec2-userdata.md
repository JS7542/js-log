---
title: "EC2와 user-data: 서버가 켜질 때 자동으로 세팅되게 하기"
description: 인스턴스를 띄울 때 정하는 항목, 키 페어와 보안그룹, 최초 부팅 때 한 번 도는 user-data 스크립트의 규칙
series: centum-edu
part: 1
order: 4
date: 2026-12-20 12:04:00 +0900
tags: [AWS, EC2, user-data, cloud-init, 부트스트랩]
---

실습 자료 폴더에는 `user-data-20260722.txt`, `volume-userdata.txt`, `mount-nginx-mysql-userdata.txt`, `nat-user-data.txt`처럼 **user-data가 붙은 파일이 많다.** 실습마다 서버를 새로 만들고 부수다 보니, 매번 손으로 세팅하는 대신 켜지는 순간 자동으로 세팅되게 만드는 방법이 계속 나왔다. 이 글은 EC2를 띄우는 흐름과 user-data의 규칙을 정리한다.

## EC2를 띄울 때 정하는 것

콘솔에서 인스턴스를 만들 때 정하는 항목은 결국 아래 질문의 답이다.

| 질문 | 항목 |
|---|---|
| 어떤 OS로? | AMI (Amazon Linux, Ubuntu 등) |
| 서버 크기는? | 인스턴스 유형 (vCPU, 메모리, 네트워크 성능) |
| 어디에? | VPC와 서브넷(→ AZ), 퍼블릭 IP 할당 여부 |
| 누가 접속하나? | 보안그룹, 키 페어 |
| 디스크는? | EBS 루트 볼륨 크기와 유형 (+ 추가 볼륨) |
| AWS API는 어떤 권한으로? | IAM 인스턴스 프로파일(역할) |
| 켜지면 뭘 하나? | **user-data** |

- **AMI**는 서버의 초기 이미지다. 같은 AMI로 만든 인스턴스는 처음 상태가 같아서 재현성이 생긴다.
- **키 페어**는 SSH 접속용이다. 개인 키(`.pem`)는 만들 때 한 번만 내려받을 수 있고 잃어버리면 복구가 안 된다. 저장소에 절대 올리면 안 되는 비밀이기도 하다.
- **IAM 인스턴스 프로파일**은 인스턴스 안의 프로그램이 액세스 키 없이 AWS API를 호출하게 해 준다. 서버에 키를 저장하는 것보다 역할을 붙이는 게 안전하다.

## user-data

user-data는 인스턴스를 만들 때 같이 넣는 텍스트로, 인스턴스가 **처음 부팅할 때 자동으로 실행**된다. 가장 흔한 형태는 `#!`로 시작하는 쉘 스크립트다.

```bash
#!/bin/bash
dnf -y update
dnf -y install nginx
systemctl enable --now nginx
echo "<h1>$(hostname -f)</h1>" > /usr/share/nginx/html/index.html
```

이 스크립트를 넣고 인스턴스를 만들면 부팅이 끝날 즈음 Nginx가 떠 있다. 예시는 Amazon Linux 계열 `dnf` 기준이고, Ubuntu라면 `apt-get`을 쓴다.

### 동작 원리: cloud-init

리눅스 AMI에서는 **cloud-init**이 부팅 때 EC2 메타데이터 서비스에서 user-data를 읽어 실행한다. 알아 둘 규칙은 다음과 같다.

- **기본적으로 최초 부팅 때 한 번만 실행된다.** 중지했다 다시 시작해도 다시 돌지 않는다(설정으로 바꿀 수는 있다).
- **root 권한으로 실행된다.** 스크립트 안에서 `sudo`가 필요 없다.
- **스크립트가 실패해도 인스턴스는 "running"으로 보인다.** 그래서 "인스턴스는 떴는데 Nginx가 없다"는 상황이 생긴다. 이때는 `/var/log/cloud-init-output.log`부터 본다. 스크립트 출력이 여기에 쌓인다.
- **크기 제한(16KB)이 있다.** 긴 설정은 스크립트가 S3 등에서 내려받게 만든다.
- 쉘 스크립트 대신 **cloud-config(YAML)** 형식도 쓸 수 있다. 패키지 설치나 파일 생성을 선언형으로 쓸 수 있다.

```yaml
#cloud-config
packages:
  - nginx
runcmd:
  - systemctl enable --now nginx
write_files:
  - path: /usr/share/nginx/html/index.html
    content: "<h1>hello</h1>"
```

## 수업에서 user-data로 자동화한 것

파일 이름만 봐도 흐름이 보인다.

| 파일 | 자동화한 내용 |
|---|---|
| `nat_instance_userdata.sh`, `nat-user-data.txt` | NAT 인스턴스 설정(IP 포워딩, masquerade) |
| `volume-userdata.txt` | 추가 EBS 볼륨 포맷과 마운트 |
| `mount-mysql-userdata.txt`, `mount-mysql-2part-userdata.txt` | 데이터 볼륨을 붙여 MySQL 데이터 경로로 사용 |
| `mount-nginx-mysql-userdata.txt` | Nginx와 MySQL을 함께 올린 서버 |
| `Docker 및 CloudWatchAgent 설치user-data.txt` | Docker와 CloudWatch Agent 설치 |

서버를 여러 번 부수고 다시 만들다 보면 **서버 설정을 코드로 남겨 두는 이유**가 분명해진다. 뒤에 나오는 Terraform, AMI 베이킹, 컨테이너도 같은 생각에서 나온다. 서버를 손으로 가꾸는 대상이 아니라 언제든 다시 만들 수 있는 대상으로 다루는 것이고, 그 시작이 user-data다.

## 디버깅

```bash
# user-data 스크립트가 실제로 어떻게 실행됐는지
sudo tail -n 100 /var/log/cloud-init-output.log

# cloud-init 단계별 상태와 오류
cloud-init status --long

# 이 인스턴스에 설정된 user-data 확인 (IMDSv2 토큰 사용)
TOKEN=$(curl -s -X PUT "http://169.254.169.254/latest/api/token" \
  -H "X-aws-ec2-metadata-token-ttl-seconds: 60")
curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/user-data
```

마지막 줄의 `169.254.169.254`가 **인스턴스 메타데이터 서비스(IMDS)** 주소다. IMDSv2는 토큰을 먼저 받아야 읽을 수 있어서 SSRF 같은 공격에 더 안전하다. CENTUM 프로젝트 발표 자료에도 노드에 IMDSv2를 강제해 파드가 노드 자격 증명을 가져가지 못하게 했다는 설명이 있다.

> **보안 주의**
> user-data는 인스턴스 안에서 읽을 수 있고 콘솔에서도 보인다. **비밀번호나 액세스 키를 user-data에 직접 쓰면 안 된다.** Secrets Manager나 Parameter Store에서 부팅 후에 가져오게 만드는 게 정석이다.

## 자주 하는 실수

- 첫 줄에 `#!/bin/bash`가 없어서 실행되지 않음.
- 대화형 입력(`yes/no`)을 기다리다 멈춤 → `-y` 옵션을 붙인다.
- 윈도우 편집기에서 만든 파일의 줄바꿈(CRLF) 때문에 `bad interpreter` 오류 → LF로 저장한다.
- 패키지 설치 중 네트워크가 안 돼서 실패 → 프라이빗 서브넷이면 NAT 경로부터 확인한다(앞 글 참고).
- 이미 떠 있는 인스턴스의 user-data를 바꿔도 **재실행되지 않는다.** 새로 만들거나 수동으로 실행해야 한다.

## 정리

- EC2는 AMI, 유형, 네트워크, 보안그룹, 키 페어, 스토리지, IAM 역할, user-data를 조합해 만든다.
- user-data는 cloud-init이 최초 부팅 때 root로 한 번 실행하는 초기화 스크립트다.
- 문제가 생기면 `/var/log/cloud-init-output.log`부터 본다. 비밀 값은 user-data에 넣지 않는다.
- 다음 글은 디스크를 추가로 붙이고 마운트하는 과정(EBS)이다.

## 참고 자료

- [Run commands when you launch an EC2 instance with user data input](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/user-data.html)
- [Using cloud-init on AL2 - Amazon Linux 2](https://docs.aws.amazon.com/linux/al2/ug/amazon-linux-cloud-init.html)
- 수업 자료: `user-data-20260722.txt`, `volume-userdata.txt`, `mount-nginx-mysql-userdata.txt`, `nat-user-data.txt`, `Docker 및 CloudWatchAgent 설치user-data.txt`
