---
title: "Terraform 모듈과 원격 상태: 팀이 함께 쓰는 방법"
description: 모듈 구조와 입력·출력, 환경 분리, S3 백엔드와 잠금(use_lockfile), 상태 명령과 moved 블록, 협업 규칙
series: centum-edu
part: 6
order: 25
date: 2026-12-20 12:25:00 +0900
tags: [Terraform, 모듈, 원격상태, S3백엔드, 협업]
---

앞 글의 코드는 파일 하나에 VPC, ALB, ASG, RDS가 모두 들어 있다. 환경이 dev와 prod로 늘고 사람이 여럿이 되면 두 가지 문제가 생긴다. 같은 코드를 복사해서 쓰게 되고, 상태 파일을 누가 갖고 있느냐가 문제가 된다. 9월 9일 `modules.zip`과 9월 17일 `테라폼_모듈_심플협업.zip` 실습이 이 두 가지를 다뤘다.

## 모듈

모듈은 `.tf` 파일이 들어 있는 디렉터리다. 지금까지 쓴 코드도 `main.tf`가 있는 디렉터리 하나이므로 이미 **루트 모듈**이다. 이걸 다른 코드에서 불러 쓰도록 나눈 것이 **자식 모듈**이다.

```text
infra/
├── modules/
│   ├── network/
│   │   ├── main.tf          # VPC, 서브넷, 라우팅
│   │   ├── variables.tf     # 입력
│   │   └── outputs.tf       # 출력
│   ├── compute/             # 시작 템플릿, ASG, ALB
│   └── database/            # RDS
└── envs/
    ├── dev/
    │   ├── main.tf          # 모듈을 불러서 조립
    │   ├── backend.tf
    │   └── dev.tfvars
    └── prod/
        ├── main.tf
        ├── backend.tf
        └── prod.tfvars
```

```hcl
# modules/network/variables.tf
variable "name"     { type = string }
variable "vpc_cidr" { type = string }
variable "azs"      { type = list(string) }

# modules/network/outputs.tf
output "vpc_id"             { value = aws_vpc.main.id }
output "public_subnet_ids"  { value = [for s in aws_subnet.public : s.id] }
output "app_subnet_ids"     { value = [for s in aws_subnet.app : s.id] }
output "db_subnet_ids"      { value = [for s in aws_subnet.db : s.id] }
```

```hcl
# envs/dev/main.tf
module "network" {
  source   = "../../modules/network"
  name     = "edu-dev"
  vpc_cidr = "10.10.0.0/16"
  azs      = ["ap-northeast-2a", "ap-northeast-2c"]
}

module "database" {
  source     = "../../modules/database"
  name       = "edu-dev"
  vpc_id     = module.network.vpc_id
  subnet_ids = module.network.db_subnet_ids      # 한 모듈의 출력이 다른 모듈의 입력
}
```

- **입력(variable)**이 모듈의 인터페이스다. 필요한 값만 받는다.
- **출력(output)**으로 꺼내 준 값만 밖에서 `module.이름.출력이름`으로 쓸 수 있다. 모듈 안의 리소스를 밖에서 직접 참조할 수는 없다.
- 모듈은 `source`로 로컬 경로, Git 저장소, Terraform Registry에서 가져온다. 외부 모듈은 `version`(Registry)이나 `?ref=태그`(Git)로 **버전을 고정**한다. 고정하지 않으면 어느 날 apply가 다른 코드로 실행된다.
- 모듈을 추가하거나 `source`를 바꾸면 `terraform init`을 다시 한다.

### 모듈을 나누는 기준

- **변경 주기와 책임이 같은 것끼리** 묶는다. 네트워크는 거의 안 바뀌고, 앱 서버는 자주 바뀐다.
- 너무 잘게 쪼개면 변수를 전달하는 코드만 늘어난다. 리소스 하나를 감싸기만 하는 모듈은 이득이 거의 없다.
- 환경 차이는 모듈 코드가 아니라 **입력 값**으로 표현한다(앞 글의 tfvars).

CENTUM 프로젝트의 Terraform 코드는 환경(`environments/dev`) 아래를 `50-app`처럼 번호를 붙인 단계별 디렉터리로 나눠 두었다. 네트워크 같은 기반 층을 먼저 적용하고 그 위에 앱 층을 올리는 순서를 디렉터리 이름으로 드러낸 구조다. 층마다 상태 파일이 따로 있으면 한 번의 실수로 전체가 영향받는 범위가 줄어든다.

## 원격 상태

혼자 쓰는 로컬 `terraform.tfstate`를 팀에서 쓰면 이런 일이 생긴다.

- 각자 다른 상태를 갖고 있어서 서로의 변경을 모르고 리소스를 중복 생성하거나 덮어쓴다.
- 두 사람이 동시에 `apply`하면 상태 파일이 깨질 수 있다.
- 상태 파일이 한 사람의 노트북에만 있으면 그 사람이 없을 때 아무도 관리하지 못한다.

그래서 상태를 공유 저장소(백엔드)에 두고 **잠금**을 건다. AWS에서는 S3가 표준이다.

```hcl
# backend.tf
terraform {
  backend "s3" {
    bucket       = "<상태 버킷 이름>"
    key          = "edu/dev/terraform.tfstate"
    region       = "ap-northeast-2"
    encrypt      = true
    use_lockfile = true        # S3에 .tflock 파일을 만들어 잠금
  }
}
```

공식 문서의 S3 백엔드 설명 요점은 이렇다.

- 잠금은 `use_lockfile = true`로 S3 안에 `<key>.tflock` 파일을 만드는 방식이 현재 방식이다.
- 예전의 **DynamoDB 테이블 잠금(`dynamodb_table`)은 지원 중단(deprecated)** 상태이고 이후 마이너 버전에서 제거될 예정이다. 오래된 블로그의 설정을 그대로 따라 하면 이 설정이 나온다.
- 상태 버킷은 **버전 관리를 켜 두라**고 강하게 권한다. 실수로 지우거나 덮어쓴 상태를 되돌릴 수 있다.
- `encrypt`와 `kms_key_id`로 상태와 잠금 파일을 암호화한다.

상태 버킷에는 비밀이 들어갈 수 있으므로 버킷 자체를 퍼블릭 차단, 암호화, 접근 권한 최소화로 보호한다. 상태 버킷을 만드는 코드는 이 백엔드를 쓰는 스택이 아니라 별도 부트스트랩 코드나 수동으로 만든다. 상태를 저장할 곳이 아직 없기 때문이다.

백엔드 설정을 바꾼 뒤에는 `terraform init -migrate-state`로 기존 상태를 새 위치로 옮긴다.

### 잠금이 걸렸을 때

```text
Error: Error acquiring the state lock
Lock Info:
  ID:        3f2c...
  Who:       user@host
  Created:   2026-09-17 ...
```

다른 사람이 apply 중이면 기다린다. 사람이 없는데 잠금이 남아 있으면(작업 중 비정상 종료) 확인 후 `terraform force-unlock <ID>`로 푼다. 실제로 실행 중인 apply가 없는지 먼저 확인하지 않고 풀면 상태가 깨진다.

## 상태 다루기

```bash
terraform state list                         # 관리 중인 리소스 주소 목록
terraform state show aws_s3_bucket.logs      # 한 리소스의 저장된 속성
terraform state rm aws_s3_bucket.logs        # 상태에서만 제거 (실제 리소스는 유지)
terraform import aws_s3_bucket.logs <버킷 이름>   # 이미 있는 리소스를 상태로 가져오기
terraform plan -refresh-only                 # 코드는 두고 실제와 상태의 차이만 확인
```

코드의 리소스 이름을 바꾸면 Terraform은 "옛 것을 삭제하고 새 것을 생성"으로 판단한다. 이름만 바꾸는 리팩터링이라면 `moved` 블록으로 상태의 주소를 옮겨 주면 교체 없이 끝난다.

```hcl
moved {
  from = aws_instance.web
  to   = module.compute.aws_instance.web
}
```

콘솔로 만들어 둔 리소스를 Terraform 관리로 넘길 때는 `import`를 쓴다. 리소스 블록을 먼저 쓰고 import한 뒤 `plan`에서 변경 사항이 없을 때까지 코드를 맞춘다.

## 협업 규칙

- 변경은 브랜치에서 하고 `plan` 결과를 리뷰한 뒤 머지한다. 리뷰어는 코드뿐 아니라 plan의 `-/+`(교체)를 본다.
- `apply`는 사람의 노트북이 아니라 파이프라인에서 실행하는 쪽으로 간다(Part 7).
- 환경(dev/prod)마다 상태 파일 `key`를 분리한다.
- `.terraform.lock.hcl`은 커밋하고, 상태와 `.tfvars`는 커밋하지 않는다.
- `terraform fmt -check`, `terraform validate`를 PR 검사에 넣는다.
- 상태 버킷과 `apply` 권한은 최소 인원에게만 준다. 상태를 읽을 수 있으면 비밀도 읽을 수 있다.

## 자주 하는 실수

- 외부 모듈 버전을 고정하지 않아 apply 결과가 바뀜.
- 모듈이 출력하지 않은 값을 밖에서 참조하려다 실패 → 모듈에 output 추가.
- 환경마다 같은 `key`를 써서 dev apply가 prod 상태를 덮음.
- 상태 버킷 버전 관리를 안 켜고 상태 파일을 지움.
- `force-unlock`을 apply가 실제로 끝났는지 확인하지 않고 실행.
- 리소스 이름만 바꿨는데 `moved` 없이 apply해서 DB가 교체됨.

## 정리

- 모듈은 입력과 출력으로 연결되는 코드 묶음이고, 환경 차이는 입력 값으로 표현한다.
- 팀에서는 상태를 S3 같은 원격 백엔드에 두고 `use_lockfile`로 잠근다. `dynamodb_table`은 지원 중단이다.
- 상태 버킷은 버전 관리와 암호화를 켜고 접근을 좁힌다.
- 이름 변경은 `moved`, 기존 리소스 편입은 `import`, 실제와의 차이는 `-refresh-only`로 본다.
- Terraform Part는 여기까지다. 다음 Part는 이 코드를 자동으로 검증하고 배포하는 CI/CD다.

## 참고 자료

- [Modules - Configuration Language](https://developer.hashicorp.com/terraform/language/modules/syntax)
- [Backend Type: s3](https://developer.hashicorp.com/terraform/language/backend/s3)
- [moved block reference](https://developer.hashicorp.com/terraform/language/block/moved)
- [Refactor Terraform state](https://developer.hashicorp.com/terraform/language/state/refactor)
- [Manage sensitive data in your configuration](https://developer.hashicorp.com/terraform/language/manage-sensitive-data)
- 수업 자료: `modules.zip`, `테라폼_모듈_심플협업.zip`
- CENTUM 인프라 저장소의 디렉터리 구성(`environments/dev/50-app` 등)
