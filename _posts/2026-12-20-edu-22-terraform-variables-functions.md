---
title: "Terraform 변수, locals, 반복문, 내장 함수"
description: variable과 tfvars 우선순위, locals와 output, count와 for_each, for 표현식, dynamic 블록, cidrsubnet 등 자주 쓰는 함수
series: centum-edu
part: 6
order: 23
date: 2026-12-20 12:23:00 +0900
tags: [Terraform, HCL, 변수, for_each, 내장함수]
---

9월 4일 수업 자료가 `테라폼_내장함수.pdf`였다. 앞 글처럼 값을 코드에 직접 쓰면 개발용, 운영용마다 파일을 복사해야 한다. 코드를 재사용하려면 변수, 반복, 함수가 필요하고, 이 글에서 그 셋을 한꺼번에 정리해 둔다.

## variable: 입력 값

```hcl
# variables.tf
variable "project" {
  type        = string
  description = "리소스 이름 접두사"
}

variable "env" {
  type    = string
  default = "dev"
  validation {
    condition     = contains(["dev", "stage", "prod"], var.env)
    error_message = "env는 dev, stage, prod 중 하나여야 한다."
  }
}

variable "vpc_cidr" {
  type    = string
  default = "10.0.0.0/16"
}

variable "azs" {
  type    = list(string)
  default = ["ap-northeast-2a", "ap-northeast-2c"]
}

variable "db_password" {
  type      = string
  sensitive = true          # plan/apply 출력에서 값을 가림
}
```

타입은 `string`, `number`, `bool` 같은 기본형 말고도 순서가 있는 `list(string)`, 중복 없는 `set(string)`, 키-값 구조의 `map(string)`, 필드마다 타입이 다른 `object({...})`가 있다. 입력 검사는 `validation` 블록에서 한다.

`sensitive = true`는 화면 출력만 가린다. 상태 파일에는 그대로 저장되니까 상태 파일 쪽 보호(암호화, 접근 제한)는 따로 해야 한다.

### 값은 어디서 넣고, 뭐가 이기나

우선순위는 낮은 것부터 이렇다. `default`가 가장 낮고, 그 위에 환경 변수 `TF_VAR_이름`, 그 위에 `terraform.tfvars`(또는 `.json`), 그다음 `*.auto.tfvars`(파일 이름 순), 가장 높은 건 명령줄의 `-var`와 `-var-file`이다. 나중 것이 앞의 것을 덮어쓴다.

```hcl
# dev.tfvars
project  = "edu"
env      = "dev"
vpc_cidr = "10.10.0.0/16"
```

```bash
terraform plan -var-file=dev.tfvars
export TF_VAR_db_password='<비밀번호>'   # 비밀은 파일 대신 환경 변수나 비밀 저장소에서
```

## locals와 output

```hcl
locals {
  name_prefix = "${var.project}-${var.env}"
  common_tags = {
    Project = var.project
    Env     = var.env
  }
}

output "vpc_id" {
  value       = aws_vpc.main.id
  description = "다른 모듈이나 스택에서 쓸 VPC ID"
}
```

`locals`는 코드 안에서 반복되는 계산 결과에 이름을 붙이는 용도라 바깥에서는 못 바꾼다. `output`은 apply가 끝난 뒤 값을 보여 주고, 모듈에서는 부모 모듈로 값을 넘기는 통로가 된다.

## 반복: count와 for_each

같은 리소스를 여러 개 만들 때 쓴다.

```hcl
# count: 개수 기반 (인덱스로 구분)
resource "aws_subnet" "public" {
  count             = length(var.azs)
  vpc_id            = aws_vpc.main.id
  availability_zone = var.azs[count.index]
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, count.index)        # 10.0.0.0/24, 10.0.1.0/24
}

# for_each: 키 기반 (이름으로 구분)
resource "aws_subnet" "private" {
  for_each          = { for i, az in var.azs : az => i }
  vpc_id            = aws_vpc.main.id
  availability_zone = each.key
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, each.value + 10)    # 10.0.10.0/24, 10.0.11.0/24
}
```

둘의 차이는 주소와 삭제 때 나타난다. `count`는 `aws_subnet.public[0]`처럼 숫자 인덱스를 쓰고, `for_each`는 map이나 set을 받아서 `aws_subnet.private["ap-northeast-2a"]`처럼 키로 구분한다. 목록 한가운데 하나를 뺄 때가 문제다. `count`는 그 뒤 리소스의 인덱스가 전부 밀려서 삭제 후 재생성이 연쇄로 일어난다. `for_each`는 지운 키만 사라진다.

그래서 항목이 바뀔 수 있는 목록은 `for_each`가 안전하고, `count`는 "0개 아니면 1개"처럼 리소스를 켜고 끄는 용도에 잘 맞는다.

```hcl
resource "aws_nat_gateway" "this" {
  count = var.enable_nat ? 1 : 0     # 조건부 생성
  ...
}
```

## for 표현식과 조건식

```hcl
locals {
  # 리스트 → 대문자 리스트
  upper_azs = [for az in var.azs : upper(az)]

  # 리스트 → map (키 => 값)
  subnet_ids_by_az = { for k, s in aws_subnet.private : k => s.id }

  # 필터
  prod_only = [for name, cfg in var.services : name if cfg.env == "prod"]

  # 조건식
  instance_type = var.env == "prod" ? "m7i.large" : "t3.micro"
}
```

`aws_subnet.private[*].id` 같은 스플랫(`[*]`)은 `count` 리소스에 쓴다. `for_each` 리소스는 map이므로 `values(aws_subnet.private)[*].id`나 for 표현식으로 꺼낸다.

## dynamic 블록

리소스 안의 중첩 블록을 반복할 때 쓴다. 보안그룹의 `ingress`가 전형적인 예다.

```hcl
variable "ingress_rules" {
  type = map(object({ port = number, cidr = string }))
  default = {
    http  = { port = 80,  cidr = "0.0.0.0/0" }
    https = { port = 443, cidr = "0.0.0.0/0" }
  }
}

resource "aws_security_group" "web" {
  name   = "${local.name_prefix}-web"
  vpc_id = aws_vpc.main.id

  dynamic "ingress" {
    for_each = var.ingress_rules
    content {
      description = ingress.key
      from_port   = ingress.value.port
      to_port     = ingress.value.port
      protocol    = "tcp"
      cidr_blocks = [ingress.value.cidr]
    }
  }
}
```

프로젝트에서 WAF 규칙을 만들 때 이 패턴을 크게 썼다. 규칙 정의를 여러 map으로 나눠 `locals`에서 `merge`로 합치고, WAF 웹 ACL 리소스 안의 `dynamic "rule"` 블록 하나가 그 map을 돌면서 규칙을 만드는 구조다. 규칙을 추가할 때 리소스 코드는 그대로 두고 map에 항목만 더하면 된다. 자세한 건 프로젝트 시리즈의 WAF 글에서 다룬다.

## 자주 쓰는 내장 함수

| 함수 | 예 | 결과 |
|---|---|---|
| `cidrsubnet(prefix, newbits, netnum)` | `cidrsubnet("10.0.0.0/16", 8, 2)` | `"10.0.2.0/24"` |
| `merge(map...)` | `merge(local.common_tags, { Name = "web" })` | 합친 map |
| `lookup(map, key, default)` | `lookup(var.sizes, var.env, "t3.micro")` | 키가 없으면 기본값 |
| `length(x)` | `length(var.azs)` | `2` |
| `contains(list, v)` | `contains(["dev","prod"], var.env)` | `true`/`false` |
| `join(sep, list)` / `split(sep, s)` | `join(",", ["a","b"])` | `"a,b"` |
| `format(fmt, ...)` | `format("%s-%02d", "web", 3)` | `"web-03"` |
| `toset(list)` | `toset(["a","a","b"])` | 중복 제거 집합 (for_each 입력에 자주 씀) |
| `file(path)` | `file("${path.module}/policy.json")` | 파일 내용 |
| `templatefile(path, vars)` | user-data 템플릿에 값 채우기 | 렌더링된 문자열 |
| `jsonencode(v)` | IAM 정책을 HCL로 쓰고 JSON으로 변환 | JSON 문자열 |

`cidrsubnet`은 Part 1에서 하던 CIDR 계산을 코드로 옮긴 함수다. `/16`에 8비트를 더하면 `/24`가 되고, 세 번째 인자가 몇 번째 `/24`인지 정한다.

함수 결과는 `terraform console`에서 바로 확인할 수 있다.

```bash
$ terraform console
> cidrsubnet("10.0.0.0/16", 8, 10)
"10.0.10.0/24"
> merge({a=1}, {b=2})
{ "a" = 1, "b" = 2 }
```

## 막히기 쉬운 곳

항목이 바뀌는 목록에 `count`를 쓰면 연쇄 교체가 난다. `sensitive = true`를 걸었다고 상태 파일에도 안 남는다고 생각하기 쉬운데 그렇지 않다. `.tfvars`에 비밀번호를 넣고 커밋하는 것도 흔하다.

`for_each`의 키로 apply 전에는 알 수 없는 값(다른 리소스의 ID 같은)을 쓰면 오류가 난다. 키는 이름이나 AZ처럼 미리 알 수 있는 값으로 만든다. `templatefile`에서는 템플릿의 `${}`와 쉘 스크립트의 `${}`가 충돌하는데, 쉘 변수는 `$${VAR}`로 이스케이프하면 된다.

## 문법을 익혔으니

입력은 `variable`과 `validation`으로 받고 tfvars나 `TF_VAR_`로 넣는다. 반복은 바뀔 수 있는 목록이면 `for_each`, 켜고 끄는 용도면 `count`를 쓴다. 중첩 블록은 `dynamic`, 데이터 변환은 for 표현식과 내장 함수로 처리한다. 이 문법으로 VPC, EC2, ALB, ASG, RDS를 실제로 구성해 보는 게 그다음 단계다.

## 참고 자료

- [Use input variables to add module arguments](https://developer.hashicorp.com/terraform/language/values/variables)
- [The for_each meta-argument](https://developer.hashicorp.com/terraform/language/meta-arguments/for_each)
- [Conditional Expressions](https://developer.hashicorp.com/terraform/language/expressions/conditionals)
- [Expressions](https://developer.hashicorp.com/terraform/language/expressions)
- [sensitive function](https://developer.hashicorp.com/terraform/language/functions/sensitive)
- 수업 자료: `테라폼_내장함수.pdf`
