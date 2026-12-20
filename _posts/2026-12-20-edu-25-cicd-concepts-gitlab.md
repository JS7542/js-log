---
title: "CI/CD 개념과 GitLab 서버 구성: EC2에 GitLab 올리기"
description: CI와 CD의 구분, 파이프라인 구성 요소, GitLab 서버·러너 구조, EC2에 설치하는 순서와 접근 통제
series: centum-edu
part: 7
order: 26
date: 2026-12-20 12:26:00 +0900
tags: [CICD, GitLab, Runner, EC2, DevOps]
---

9월 11일 `CI_CD_학습인프라구축.pdf`에서 CI/CD 학습용 인프라를 만들었고, 9월 16일 `EKS_Cluster에_파이프라인_구축하기.pdf`로 EKS까지 이어졌다. 9월 22일 자료에는 배포·운영 문서(`DEPLOYMENT_FREE.md`, `OPERATIONS.md`)가 들어 있고, 9월 29일에는 `GitLab_설치_EC2_인스턴스_구성.pdf`로 GitLab을 EC2에 직접 설치하는 과정이 나온다. 10월 20일 `클라우드 CI_CD 구축 및 배포.pdf`와 `Cloud_CICD_Architecture_Deployment_Study_Guide_2026.pdf`는 이걸 한 번 더 정리한 자료다. 이 Part는 세 편으로 나눴고, 첫 글은 개념과 서버 구성이다.

## CI와 CD

CI(Continuous Integration)는 코드를 자주 합치면서 자동으로 검증하는 것이다. 빌드, 린트, 테스트, 보안 검사가 여기에 들어간다. CD가 헷갈리는데, 두 가지 뜻으로 쓰이기 때문이다.

- Continuous Delivery는 검증된 결과물을 언제든 배포할 수 있는 상태로 유지하는 것이다. 이미지 발행과 스테이징 배포까지 자동이고, 운영 반영은 사람이 승인한다.
- Continuous Deployment는 검증을 통과하면 승인 없이 운영까지 자동으로 나간다.

사람이 승인하는 단계가 있으면 Delivery, 없으면 Deployment라고 보면 되고, 어느 쪽을 쓸지는 서비스 위험도에 따라 고른다. 수작업 배포와 비교해 얻는 건 세 가지다. 같은 절차가 매번 똑같이 실행되고(재현성), 변경마다 자동 검사가 돌고(품질), 누가 언제 무엇을 배포했는지 기록이 남는다(추적).

## 파이프라인의 일반 구조

```mermaid
flowchart LR
  C[코드 푸시 / MR] --> B[빌드]
  B --> T[테스트]
  T --> S[보안 검사]
  S --> P[이미지 발행<br/>레지스트리]
  P --> D1[DEV 배포]
  D1 --> D2[STAGE 배포]
  D2 --> A{승인}
  A --> D3[PROD 배포]
```

앞 단계가 실패하면 뒤 단계는 실행되지 않는다. 문제를 빨리, 싼 곳에서 잡으려는 구조다. 또 같은 결과물(이미지)을 환경만 바꿔서 승격한다. 환경마다 다시 빌드하면 스테이징에서 테스트한 것과 운영에 나가는 것이 달라질 수 있다.

## GitLab 구성 요소

GitLab 서버는 Git 저장소, 머지 리퀘스트, 이슈, 파이프라인 정의와 상태를 관리한다(이미지 레지스트리도 옵션으로 붙는다). GitLab Runner는 파이프라인의 Job을 실제로 실행하는 에이전트고 서버와 다른 머신에서 돌릴 수 있다. Executor는 Runner가 Job을 실행하는 방식으로 shell, docker, kubernetes 등이 있다.

서버가 Job을 만들면 Runner가 서버에 Job이 있는지 물어서(pull) 가져가 실행하고 결과를 올린다. Runner 쪽에서 서버로 먼저 접속하는 구조라 Runner가 사설 서브넷에 있어도 된다. 개발자가 작성한 코드가 실제로 실행되는 곳이 Runner여서, Runner에 어떤 AWS 권한을 주느냐가 보안의 핵심이 된다. 이 이야기는 다음 글의 OIDC로 이어진다.

## EC2에 GitLab 설치

수업은 EC2에 GitLab 패키지를 설치하는 방식을 썼다. 순서는 공식 문서의 Linux 패키지 설치와 같다.

```bash
# Amazon Linux 계열 (공식 문서의 Community Edition 예)
sudo yum install -y curl
curl --location "https://packages.gitlab.com/install/repositories/gitlab/gitlab-ce/script.rpm.sh" | sudo bash
sudo EXTERNAL_URL="https://gitlab.example.com" yum install gitlab-ce
```

```bash
# 설정을 바꾼 뒤 반영
sudo vi /etc/gitlab/gitlab.rb         # external_url 등
sudo gitlab-ctl reconfigure
sudo gitlab-ctl status
```

설치하기 전에 챙길 것이 몇 가지 있다.

- **사양**: GitLab은 메모리를 많이 쓴다. 공식 문서의 설치 요구 사양을 보고 거기 맞는 인스턴스 유형을 고른다.
- **데이터 디스크**: 저장소 데이터는 별도 EBS 볼륨에 둔다(Part 1의 볼륨 마운트). 인스턴스를 교체해도 데이터가 남는다.
- **주소**: `EXTERNAL_URL`에는 실제로 접속할 도메인을 넣는다. 실제 접속 주소와 다르면 클론 URL과 리다이렉트가 어긋난다. 이 값 같은 설치 환경 변수는 첫 설치에만 적용되고, 이후 변경은 `gitlab.rb`를 고친 뒤 `reconfigure`한다.
- **초기 비밀번호**: 초기 root 비밀번호는 `/etc/gitlab/initial_root_password`에 24시간 동안만 남고 이후 자동으로 삭제된다. 첫 로그인 직후에 바꾼다.
- **HTTPS**: 인증서를 붙여서 로그인 정보가 평문으로 오가지 않게 한다.
- **백업**: `gitlab-backup create` 결과와 `/etc/gitlab`의 설정·시크릿 파일을 서버 밖에 보관한다. 둘이 같이 있어야 복원된다.

### 인터넷에 그대로 열어 두지 않기

학습용 서버라도 GitLab을 인터넷에 그대로 열어 두면 가입 페이지와 로그인 페이지가 공격에 노출된다. 접근을 줄이는 방법은 단계가 있다. 먼저 보안그룹을 내 IP나 사내 대역에서만 허용하고, 다음으로 가입을 끈다(관리자 설정의 sign-up 제한, 가입 승인 요구). 관리자 계정에는 2단계 인증을 걸고, 마지막으로 서버를 프라이빗 서브넷에 두고 접근 경로를 따로 만든다.

CENTUM 프로젝트 발표 자료는 마지막 단계까지 갔다. GitLab을 공인 IP 없는 사설 서브넷에 두고, IAM 권한이 있는 개발자만 SSM 포트 포워딩과 내부 ALB를 거쳐 접속하게 했다(SSM은 Part 10에서 따로 정리한다). 서버는 두 AZ에 하나씩 두고 데이터는 Multi-AZ EBS로 복제했다. 12월 훈련에서 한 AZ를 격리하고 반대편 대기 복제본으로 전환하는 데 약 5분이 걸렸다고 한다. 학습 단계에서 EC2 한 대에 설치하던 구성을 운영 수준으로 올리면 이런 모양이 된다.

## Runner는 서버와 따로

Runner는 GitLab 서버와 같은 머신에 두지 않는 게 일반적이다. 빌드가 서버 자원을 잡아먹기도 하고, 개발자 코드가 서버와 같은 곳에서 실행되는 것도 위험하다.

```bash
# Runner 설치 후 (새 방식: 서버에서 Runner를 먼저 만들고 받은 인증 토큰으로 등록)
sudo gitlab-runner register \
  --url https://gitlab.example.com \
  --token <runner 인증 토큰> \
  --executor docker \
  --docker-image alpine:3.20
sudo gitlab-runner list
```

서버 UI에서 Runner를 만들면 인증 토큰(`glrt-`로 시작)이 나온다. 예전의 "등록 토큰"으로 등록하던 방식은 새 방식으로 바뀌었다. `docker` executor는 Job마다 새 컨테이너에서 실행하므로 Job끼리 환경이 섞이지 않는다. 컨테이너 이미지를 빌드하는 Job은 추가 설정이 필요한데, 이건 다음 글에서 다룬다. 부하가 크다면 Runner를 필요할 때 EC2로 만들고 일이 끝나면 없애는 오토스케일링 구성도 있다.

CENTUM 발표 자료의 구성은 평소에 CI 서버 3대만 운영하고, 실제 작업은 Job이 생길 때 Runner 인스턴스를 만들어서 돌리는 방식이었다. 평소 Runner 인스턴스가 0대라 비용이 줄고, Job마다 깨끗한 인스턴스에서 실행된다. 개발자 코드가 도는 검증(Verify) Runner에는 AWS 변경 권한을 주지 않았고, 발행이나 적용 같은 작업은 역할을 분리한 Runner에서 돌렸다.

## 걸리기 쉬운 곳

초기 root 비밀번호 파일은 24시간 뒤에 삭제되니 그 안에 로그인해서 바꿔야 한다. `EXTERNAL_URL` 없이 설치하면 클론 URL이 엉뚱한 호스트 이름으로 나온다. GitLab 서버에 Runner를 같이 설치하면 빌드 중에 서버가 느려진다. `/etc/gitlab` 없이 백업 파일만 보관하면 복원이 안 된다. 인스턴스를 중지해도 EBS와 EIP 비용은 계속 나간다는 점도 자주 놓친다.

## 서버를 올렸으니 파이프라인을

CI는 자동 검증이고 CD는 배포 가능한 상태를 유지하거나(Delivery) 운영까지 자동으로 내보내는(Deployment) 것이다. GitLab 서버가 Job을 만들면 Runner가 가져가 실행하고, 그래서 코드가 실행되는 Runner의 권한이 보안의 핵심이다. 설치 자체는 패키지로 쉽지만 접근 통제, 백업, 서버와 Runner의 분리가 운영 수준을 가른다. `.gitlab-ci.yml`로 파이프라인을 작성하는 건 이어서 다룬다.

## 참고 자료

- [Install the Linux package on Amazon Linux 2 - GitLab Docs](https://docs.gitlab.com/install/package/amazonlinux_2/)
- [Registering runners - GitLab Runner](https://docs.gitlab.com/runner/register/)
- [Executors - GitLab Runner](https://docs.gitlab.com/runner/executors/)
- [Configure runner Docker Machine autoscaling on AWS EC2](https://docs.gitlab.com/runner/configuration/runner_autoscale_aws/)
- 수업 자료: `CI_CD_학습인프라구축.pdf`, `GitLab_설치_EC2_인스턴스_구성.pdf`, `DEPLOYMENT_FREE.md`, `OPERATIONS.md`, `클라우드 CI_CD 구축 및 배포.pdf`, `Cloud_CICD_Architecture_Deployment_Study_Guide_2026.pdf`
- CENTUM 발표 자료(v0.57)의 CI/CD 구축 슬라이드
