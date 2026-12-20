---
title: ".gitlab-ci.yml 작성: 빌드, 테스트, 이미지 발행 파이프라인"
description: stages와 jobs, rules, variables, artifacts·cache, 환경과 수동 승인, 이미지 빌드·ECR 발행과 보안 검사 단계 구성
series: centum-edu
part: 7
order: 27
date: 2026-12-20 12:27:00 +0900
tags: [GitLabCI, 파이프라인, Docker, ECR, DevSecOps]
---

GitLab 서버와 Runner가 준비됐으면 파이프라인을 코드로 쓸 차례다. 저장소 루트의 `.gitlab-ci.yml` 한 파일이 파이프라인 정의이고, 그래서 파이프라인도 Git으로 버전 관리된다. 이 글과 관련된 수업 자료는 `EKS_Cluster에_파이프라인_구축하기.pdf`(9월 16일), `CI-CD-Terra.zip`(9월 21일), CodeDeploy를 다룬 `CI-CD-Terra-codedeploy-*.zip` 실습, 그리고 10월의 `Cloud_CICD_Architecture_Deployment_Study_Guide_2026.pdf`다.

## 기본 구조

```yaml
stages: [verify, build, scan, publish, deploy]

default:
  image: alpine:3.20

variables:
  APP_NAME: board-api

lint:
  stage: verify
  image: python:3.12-slim
  script:
    - pip install ruff
    - ruff check .

unit-test:
  stage: verify
  image: python:3.12-slim
  script:
    - pip install -r requirements.txt pytest
    - pytest -q --junitxml=report.xml
  artifacts:
    when: always
    reports:
      junit: report.xml
```

`stages`는 단계 순서를 정한다. 같은 단계의 Job은 병렬로 돌고, 앞 단계가 모두 성공해야 다음 단계가 시작된다. Job은 최상위 키 하나이고 `script`가 실제로 실행할 명령이다. `image`는 Job을 실행할 컨테이너 이미지(docker executor), `variables`는 환경 변수로 전역에도 Job 단위에도 쓴다. `default`에는 모든 Job의 기본값(image 등)을 두는데, Job에서 같은 키를 쓰면 그 값이 우선하고 병합되지는 않는다.

## 실행 조건: rules

모든 브랜치에서 모든 Job을 돌리면 낭비이고 위험하다. 언제 실행할지는 `rules`로 정한다.

```yaml
publish-image:
  stage: publish
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH     # main 브랜치에서만
  script:
    - echo "publish"

mr-only-check:
  stage: verify
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
  script:
    - echo "MR 파이프라인에서만 실행"

docs-job:
  stage: verify
  rules:
    - changes: ["docs/**/*"]                          # docs 아래가 바뀌었을 때만
  script:
    - echo "docs changed"
```

조건에는 `$CI_COMMIT_BRANCH`, `$CI_DEFAULT_BRANCH`, `$CI_PIPELINE_SOURCE`처럼 GitLab이 넣어 주는 미리 정의된 변수를 쓴다. `rules`는 위에서부터 평가해서 처음 맞는 규칙을 적용하고, 맞는 규칙이 하나도 없으면 Job이 만들어지지 않는다. 예전 `only`/`except`는 구식 문법이므로 `rules`를 쓴다. 파이프라인 전체를 만들지 말지는 `workflow: rules`에서 정하며, MR 파이프라인과 브랜치 파이프라인이 중복 생성되는 문제도 여기서 정리한다.

## 산출물과 캐시

artifacts는 Job의 결과물을 다음 단계로 전달하고 보관하는 용도이고 전달이 보장된다. cache는 `node_modules`나 pip 캐시처럼 재료를 파이프라인 사이에 재사용해서 속도를 높이는 용도인데, 보장은 되지 않으니 "없을 수도 있다"는 전제로 작성한다. 단계 사이에 파일을 넘기려고 cache를 쓰면 안 되는 이유가 이것이다.

```yaml
build-frontend:
  stage: build
  image: node:22-alpine
  cache:
    key:
      files: [package-lock.json]        # lock 파일이 바뀌면 캐시 키도 바뀜
    paths: [.npm/]
  script:
    - npm ci --cache .npm
    - npm run build
  artifacts:
    paths: [dist/]
    expire_in: 1 week                   # 보관 기간 (비용·용량 관리)
```

artifacts의 `paths`는 프로젝트 디렉터리 기준 상대 경로이고 `expire_in`은 `1 week`처럼 적는다. cache의 `key`에 lock 파일을 쓰면 의존성이 바뀔 때만 캐시가 갱신된다.

## 이미지 빌드와 발행

컨테이너 이미지를 만드는 Job은 Job 자체가 컨테이너에서 도는데 그 안에서 Docker 빌드를 해야 한다는 문제가 있다. 대표적인 해법이 Docker-in-Docker(DinD) 서비스를 붙이는 것이다.

```yaml
build-image:
  stage: build
  image: docker:27
  services:
    - docker:27-dind
  variables:
    DOCKER_TLS_CERTDIR: "/certs"
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  script:
    - docker build -t $APP_NAME:$CI_COMMIT_SHORT_SHA .
    - docker save $APP_NAME:$CI_COMMIT_SHORT_SHA -o image.tar
  artifacts:
    paths: [image.tar]
    expire_in: 1 day
```

DinD는 보통 Runner를 `privileged` 모드로 돌려야 한다. 컨테이너가 호스트에 가까운 권한을 갖는다는 뜻이라서, 누구나 Job을 만들 수 있는 Runner에서는 위험하다. 이 설정을 쓸 거면 Runner를 전용으로 분리하는 편이 안전하고, 권한 없이 빌드하는 대안도 있다. 방법별 장단점은 GitLab 문서 "Use Docker to build Docker images"에 정리돼 있다.

이미지 태그는 `latest` 대신 커밋 해시(`$CI_COMMIT_SHORT_SHA`)로 붙인다. 어떤 코드로 만든 이미지인지 추적되고 롤백도 쉽다.

## 보안 검사를 파이프라인에 넣기

검사를 빌드와 발행 사이에 넣으면 문제 있는 이미지는 레지스트리에 올라가기 전에 막을 수 있다.

```yaml
image-scan:
  stage: scan
  image:
    name: aquasec/trivy:latest         # 실제로는 버전을 고정한다
    entrypoint: [""]
  needs: [build-image]
  script:
    - trivy image --input image.tar --severity HIGH,CRITICAL --exit-code 1 --ignore-unfixed
```

`--exit-code 1`을 주면 지정한 심각도의 취약점이 나왔을 때 Job이 실패하고 `publish` 단계로 넘어가지 않는다. `--ignore-unfixed`는 패치가 아직 없는 취약점을 제외하는 옵션이라서, 합치면 "고칠 수 있는 HIGH·CRITICAL만 차단"하는 설정이 된다. `needs`를 쓰면 단계 순서를 기다리지 않고 지정한 Job이 끝나는 즉시 시작한다(DAG 방식). 소스 코드 검사(SAST), 의존성 취약점 검사, 비밀 값 유출 검사도 `verify` 단계에 같은 식으로 추가할 수 있다.

CENTUM 발표 자료의 파이프라인은 이 구조를 확장해서 검사를 세 번으로 나눴다.

| 단계 | 대상 | 도구 | 결과 처리 |
|---|---|---|---|
| Gate 1 (빌드 전) | 소스 코드, 잠금 파일, 인프라 설정, Git 이력 | Semgrep, Trivy, OSV-Scanner, Gitleaks, ClamAV | HIGH·CRITICAL이면 Job 중단 |
| Gate 2 (빌드 후) | 실제로 빌드된 이미지 | Trivy, ClamAV | 수정 가능한 HIGH·CRITICAL이면 발행 차단 |
| 발행 뒤 | ECR에 올라간 이미지 | Amazon Inspector | 새로 공개된 취약점을 Slack으로 알림 |

발행하기 전에는 이미지 해시(SHA-256)가 일치하는지 확인하고, 발행한 이미지는 KMS 키로 서명해서 EKS의 정책 엔진(Kyverno)이 서명을 검증하게 했다. 발행 뒤에도 Inspector를 도는 이유는, 발행 시점에는 없던 취약점이 나중에 새로 공개될 수 있어서다. 발표 자료에는 Gate 2에서 OS 패키지 취약점이 걸려 발행이 중단되고 Dockerfile을 고친 사례, 그리고 Inspector가 찾은 CRITICAL 한 건이 23초 만에 Slack에 전달된 기록이 있다. 자세한 구성은 프로젝트 시리즈의 파이프라인 보안 글에서 다룬다.

## 환경과 수동 승인

```yaml
deploy-stage:
  stage: deploy
  environment:
    name: stage
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  script:
    - ./deploy.sh stage $CI_COMMIT_SHORT_SHA

deploy-prod:
  stage: deploy
  environment:
    name: production
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
      when: manual                      # 사람이 버튼을 눌러야 실행
  needs: [deploy-stage]
  script:
    - ./deploy.sh prod $CI_COMMIT_SHORT_SHA
```

`environment`를 쓰면 GitLab 화면에서 환경별 배포 이력을 볼 수 있다. `when: manual`은 사람이 승인하는 지점을 만든다(Continuous Delivery). 수동 Job은 `allow_failure`의 기본값이 `true`라서 실행하지 않아도 파이프라인이 막히지 않는다. 뒤 단계를 막고 싶으면 `allow_failure: false`를 쓴다. 운영 배포 권한은 보호 브랜치와 보호 환경으로 제한해서, 아무 브랜치에서나 운영 Job을 실행하지 못하게 한다.

## 비밀 값과 변수

저장소(`.gitlab-ci.yml`)에는 비밀을 쓰지 않고, 프로젝트의 CI/CD 변수에 등록한다. 등록할 때 마스킹(로그에 값이 `[MASKED]`로 표시)과 보호(보호 브랜치·태그의 파이프라인에서만 주입)를 켠다. 다만 변수에 장기 AWS 키를 넣는 방식은 피하고, 다음 글의 OIDC로 임시 자격을 받는 쪽이 낫다. `set -x`나 `env` 출력 때문에 비밀이 로그에 찍히는 일도 조심한다.

## 코드 재사용: extends, include

```yaml
.deploy-template:
  image: alpine:3.20
  before_script: [apk add --no-cache curl]

deploy-dev:
  extends: .deploy-template
  script: ./deploy.sh dev

include:
  - local: ci/security.yml
  - project: platform/ci-templates
    file: /templates/build.yml
    ref: v1.2.0                         # 템플릿 저장소의 버전을 고정
```

`.`으로 시작하는 Job은 실행되지 않는 템플릿이다. 여러 프로젝트가 공통 파이프라인을 `include`하면 보안 검사를 한곳에서 관리할 수 있고, 가져오는 쪽은 버전(ref)을 고정한다.

## 파이프라인이 안 돌 때

문법은 GitLab의 CI Lint 기능으로 먼저 검사한다. 로그에서는 첫 오류 줄을 본다. 대부분 이미지가 없거나, 명령이 없거나, 권한이 없거나, 변수가 비어 있는 경우다. 같은 이미지를 로컬에서 `docker run -it`으로 열어 `script`의 명령을 하나씩 실행해 보는 방법도 있다. 변수가 비어 보인다면 보호 변수가 보호되지 않은 브랜치에서 주입되지 않은 건 아닌지 의심한다.

## 흔한 함정

`rules` 없이 두면 모든 브랜치에서 발행과 배포 Job이 돈다. artifacts 대신 cache로 단계 간 전달을 하려는 것, 이미지 태그를 `latest`만 쓰는 것, DinD 때문에 Runner를 privileged로 열어 두고 누구나 쓰게 두는 것도 자주 보이는 실수다. 비밀 변수를 마스킹과 보호 없이 등록하거나 스캔 단계에 `allow_failure: true`를 붙여 검사 실패를 무시하는 것도 마찬가지다.

## 다음은 AWS 접근 방식

파이프라인은 `stages`와 Job으로 짜고, 실행 조건은 `rules`, 순서 조정은 `needs`로 한다. 결과물은 artifacts로 넘기고 속도는 cache로 챙기며, 태그는 커밋 해시를 쓴다. 보안 검사는 발행 전에 넣고 실패하면 막는다. 다음 글에서는 이 파이프라인이 AWS와 EKS에 접근하는 방식, 곧 OIDC와 GitOps 배포를 다룬다.

## 참고 자료

- [CI/CD YAML syntax reference](https://docs.gitlab.com/ci/yaml/)
- [CI/CD Jobs](https://docs.gitlab.com/ci/jobs/)
- [Control how jobs run](https://docs.gitlab.com/ci/jobs/job_control/)
- [Job artifacts](https://docs.gitlab.com/ci/jobs/job_artifacts/)
- [Caching in GitLab CI/CD](https://docs.gitlab.com/18.6/ci/caching/)
- [Use Docker to build Docker images](https://docs.gitlab.com/ci/docker/using_docker_build/)
- 수업 자료: `EKS_Cluster에_파이프라인_구축하기.pdf`, `CI-CD-Terra.zip`, `CI-CD-Terra-codedeploy-Stockholm-main.zip`, `CI-CD-Terra-codedeploy-Tokyo.zip`, `Cloud_CICD_Architecture_Deployment_Study_Guide_2026.pdf`
- CENTUM 발표 자료(v0.57)의 CI/CD 검사·발행 슬라이드
