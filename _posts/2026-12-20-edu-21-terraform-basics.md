---
title: "Terraform 시작하기: IaC 개념과 init·plan·apply"
description: 인프라를 코드로 관리하는 이유, HCL 블록 구조, 프로바이더와 상태 파일, 기본 작업 흐름과 첫 S3 버킷
series: centum-edu
part: 6
order: 22
date: 2026-12-20 12:22:00 +0900
tags: [Terraform, IaC, HCL, AWS, S3]
---

9월 3일 `테라폼설치.txt`와 `Terraform_설치_및_설정(데모).pdf`로 Terraform 파트가 시작됐다. 다음 날 `테라폼_내장함수.pdf`, 9월 9일에는 S3·컴퓨팅·네트워크·로드 밸런서·오토스케일링 그룹 자료가 한꺼번에 나왔고, 9월 10일 RDS, 9월 17일 모듈 협업 실습으로 이어졌다. 이 Part는 네 편으로 나눠 정리한다. 첫 글은 개념과 기본 흐름이다.

## 왜 코드로 인프라를 관리하나

Part 1에서 VPC를 콘솔로도, CLI 스크립트(`create_network.sh`)로도 만들었다. 콘솔은 직관적이지만 무엇을 어떻게 만들었는지 기록이 남지 않고, 같은 환경을 다시 만들기 어렵다. CLI 스크립트는 기록이 남지만 "이미 있으면 건너뛰기", "바뀐 것만 고치기"를 직접 짜야 한다.

| 방식 | 재현성 | 변경 추적 | 변경 전 미리보기 | 이미 있는 리소스 처리 |
|---|---|---|---|---|
| 콘솔 클릭 | 낮음 | 없음 | 없음 | 사람이 판단 |
| CLI 스크립트 | 중간 | Git으로 가능 | 없음 | 직접 구현 |
| Terraform | 높음 | Git으로 가능 | `plan` | 도구가 비교해서 처리 |

Terraform은 **선언형**이다. "VPC를 만들어라"가 아니라 "VPC가 이렇게 있어야 한다"를 쓰면, 현재 상태와 비교해 필요한 작업(생성·수정·삭제)을 계산한다. 쿠버네티스의 원하는 상태 선언과 같은 생각이다.

## 설치와 자격 증명

```bash
# Amazon Linux 계열 (HashiCorp 공식 저장소)
sudo dnf install -y dnf-plugins-core
sudo dnf config-manager --add-repo https://rpm.releases.hashicorp.com/AmazonLinux/hashicorp.repo
sudo dnf install -y terraform
terraform version
```

AWS 자격 증명은 코드에 쓰지 않는다. AWS CLI 프로필, 환경 변수, EC2라면 인스턴스 역할에서 읽게 둔다. `.tf` 파일에 `access_key`를 적으면 Git 이력에 영구히 남는다.

## HCL 블록 구조

```hcl
# versions.tf
terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

# provider.tf
provider "aws" {
  region = "ap-northeast-2"
  default_tags {
    tags = {
      Project   = "edu"
      ManagedBy = "terraform"
    }
  }
}
```

| 블록 | 역할 |
|---|---|
| `terraform` | Terraform 버전, 프로바이더 버전, 백엔드(상태 저장 위치) 설정 |
| `provider` | AWS 같은 대상 플랫폼과 연결. 리전, 기본 태그 |
| `resource` | 만들고 관리할 리소스 |
| `data` | 이미 있는 리소스나 정보를 읽기만 함 (최신 AMI 조회 등) |
| `variable` / `locals` / `output` | 입력 값, 내부 계산 값, 출력 값 (다음 글) |
| `module` | 다른 Terraform 코드 묶음을 불러옴 (Part 6 마지막 글) |

**프로바이더**는 Terraform 본체와 AWS API 사이의 플러그인이다. `version = "~> 6.0"`은 6.x 안에서만 올린다는 뜻이다. 버전을 고정하지 않으면 어느 날 `init`에서 새 메이저 버전을 받아 기존 코드가 깨질 수 있다.

## 첫 리소스: S3 버킷

`테라폼-S3버킷.pdf` 실습을 정리한 예시다.

```hcl
# main.tf
resource "aws_s3_bucket" "logs" {
  bucket = "edu-logs-<고유한 접미사>"     # S3 버킷 이름은 전 세계에서 유일해야 함
}

resource "aws_s3_bucket_versioning" "logs" {
  bucket = aws_s3_bucket.logs.id
  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_public_access_block" "logs" {
  bucket                  = aws_s3_bucket.logs.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

output "bucket_arn" {
  value = aws_s3_bucket.logs.arn
}
```

- 리소스 주소는 `리소스유형.이름`(예: `aws_s3_bucket.logs`)이다. 속성은 `aws_s3_bucket.logs.id`처럼 참조한다.
- 다른 리소스의 속성을 참조하면 Terraform이 **의존 관계**를 알아서 파악한다. 위 예에서 버킷이 먼저 만들어지고 버전 관리 설정이 그 뒤에 적용된다. 참조로 표현되지 않는 의존 관계만 `depends_on`으로 명시한다.
- AWS 프로바이더 4.x부터 버킷의 버전 관리, 암호화, 공개 차단 설정은 별도 리소스로 나뉘었다. 예전 예제처럼 `aws_s3_bucket` 안에 `versioning {}`을 쓰면 경고나 오류가 난다.

## 기본 작업 흐름

```bash
terraform init       # 프로바이더 다운로드, 백엔드 초기화 (.terraform/, .terraform.lock.hcl 생성)
terraform fmt        # 코드 정렬
terraform validate   # 문법·참조 검사
terraform plan       # 무엇이 바뀔지 미리보기
terraform apply      # plan 결과를 확인하고 yes 입력 시 적용
terraform output     # output 값 확인
terraform destroy    # 관리 중인 리소스 전부 삭제
```

`plan` 출력의 기호는 꼭 읽고 넘어간다.

| 기호 | 의미 |
|---|---|
| `+` | 생성 |
| `~` | 그 자리에서 수정 |
| `-/+` | **삭제 후 다시 생성** (교체) |
| `-` | 삭제 |

`-/+`는 이름이나 서브넷처럼 바꿀 수 없는 속성을 고쳤을 때 나온다. DB나 EC2가 교체되면 데이터가 사라질 수 있으니, plan에서 이 기호가 보이면 멈추고 이유를 확인한다.

## 상태 파일 (terraform.tfstate)

Terraform은 "코드의 `aws_s3_bucket.logs`가 AWS의 어느 버킷인지"를 **상태 파일**에 기록한다. plan은 코드, 상태, 실제 AWS를 비교해서 계산한다.

- 상태 파일에는 리소스 속성이 그대로 저장되고, **DB 비밀번호 같은 민감한 값이 평문으로 들어갈 수 있다.** Git에 올리지 않는다.
- 손으로 편집하지 않는다. 필요하면 `terraform state` 명령을 쓴다.
- 혼자 쓸 때는 로컬 파일로 충분하지만, 팀이 같이 쓰려면 S3 같은 원격 백엔드와 잠금이 필요하다(Part 6 마지막 글).

```gitignore
# .gitignore
.terraform/
*.tfstate
*.tfstate.*
*.tfvars          # 값에 비밀이 들어가는 경우
crash.log
```

`.terraform.lock.hcl`(프로바이더 버전 잠금 파일)은 Git에 **올린다.** 팀원 모두가 같은 프로바이더 버전을 쓰게 하는 파일이다.

## 콘솔에서 바꾸면 생기는 일

Terraform으로 만든 리소스를 콘솔에서 고치면 코드와 실제가 달라진다(드리프트). 다음 `plan`에서 Terraform은 코드대로 되돌리려고 한다. 긴급 대응으로 콘솔에서 고쳤다면 반드시 코드에도 반영한다. "Terraform으로 관리하는 리소스는 Terraform으로만 바꾼다"가 원칙이다.

## 자주 하는 실수

- 프로바이더 버전을 고정하지 않아 `init` 때 메이저 업그레이드.
- 상태 파일이나 `.tfvars`를 Git에 커밋.
- `plan`을 안 보고 `apply -auto-approve`.
- `-/+` 교체를 못 보고 DB 재생성.
- 콘솔 수정 후 코드 미반영으로 다음 apply에서 되돌아감.

## 정리

- Terraform은 원하는 상태를 선언하고, 상태 파일과 실제를 비교해 변경을 계산한다.
- `init → fmt/validate → plan → apply` 순서를 지키고, plan의 `-/+`를 반드시 확인한다.
- 상태 파일에는 민감한 값이 들어갈 수 있다. Git에 올리지 않는다. 잠금 파일은 올린다.
- 다음 글은 변수, locals, 반복(count/for_each), 내장 함수다.

## 참고 자료

- [Terraform Configuration Language overview](https://developer.hashicorp.com/terraform/language)
- [References to Values (Expressions)](https://developer.hashicorp.com/terraform/language/expressions/references)
- [Manage sensitive data in your configuration](https://developer.hashicorp.com/terraform/language/manage-sensitive-data)
- 수업 자료: `테라폼설치.txt`, `Terraform_설치_및_설정(데모).pdf`, `테라폼-S3버킷.pdf`
