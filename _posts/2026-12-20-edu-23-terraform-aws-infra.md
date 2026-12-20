---
title: "Terraform으로 AWS 3계층 구성하기: VPC, ALB, ASG, RDS"
description: 네트워크·컴퓨팅·로드 밸런서·오토스케일링 그룹·RDS MySQL을 코드로 만들고 서로 연결하는 과정
series: centum-edu
part: 6
order: 24
date: 2026-12-20 12:24:00 +0900
tags: [Terraform, AWS, VPC, ALB, AutoScaling, RDS]
---

9월 9일 하루에 `테라폼-S3버킷.pdf`, `테라폼-컴퓨팅.pdf`, `테라폼-로드밸런서.pdf`, `테라폼-오토스케일그룹.pdf`, `테라폼_네트워크.pdf`가 나왔고, 실습 코드는 `terraform-20260908.zip`과 `modules.zip`으로 받았다. 다음 날인 9월 10일에는 `테라폼_RDS_-_MySQL.pdf`가 이어졌다. Part 1~3에서 다룬 3계층 구성을 코드로 옮기는 흐름이다. 아래 코드는 이 흐름을 따라 정리한 예시이고, 변수와 일부 속성은 줄였다.

## 목표 구성

```mermaid
flowchart TB
  Internet((인터넷)) --> ALB
  subgraph VPC[VPC]
    subgraph Public[퍼블릭 서브넷 x2 AZ]
      ALB[ALB]
      NAT[NAT 게이트웨이]
    end
    subgraph App[앱 서브넷 x2 AZ]
      ASG[Auto Scaling Group<br/>EC2 + user-data]
    end
    subgraph DB[DB 서브넷 x2 AZ]
      RDS[(RDS MySQL)]
    end
  end
  ALB --> ASG
  ASG --> RDS
  ASG -.-> NAT
```

## 1. 네트워크

```hcl
resource "aws_vpc" "main" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true
  enable_dns_hostnames = true
  tags = { Name = "${local.name_prefix}-vpc" }
}

resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
}

locals {
  az_index = { for i, az in var.azs : az => i }
}

resource "aws_subnet" "public" {
  for_each                = local.az_index
  vpc_id                  = aws_vpc.main.id
  availability_zone       = each.key
  cidr_block              = cidrsubnet(var.vpc_cidr, 8, each.value)       # x.x.0.0/24, x.x.1.0/24
  map_public_ip_on_launch = true
}

resource "aws_subnet" "app" {
  for_each          = local.az_index
  vpc_id            = aws_vpc.main.id
  availability_zone = each.key
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, each.value + 10)       # x.x.10.0/24 ...
}

resource "aws_subnet" "db" {
  for_each          = local.az_index
  vpc_id            = aws_vpc.main.id
  availability_zone = each.key
  cidr_block        = cidrsubnet(var.vpc_cidr, 8, each.value + 20)       # x.x.20.0/24 ...
}

# NAT 게이트웨이 (비용 때문에 실습에서는 하나만)
resource "aws_eip" "nat" {
  domain = "vpc"
}

resource "aws_nat_gateway" "main" {
  allocation_id = aws_eip.nat.id
  subnet_id     = aws_subnet.public[var.azs[0]].id
  depends_on    = [aws_internet_gateway.main]
}

# 라우팅 테이블
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block = "0.0.0.0/0"
    gateway_id = aws_internet_gateway.main.id
  }
}

resource "aws_route_table" "app" {
  vpc_id = aws_vpc.main.id
  route {
    cidr_block     = "0.0.0.0/0"
    nat_gateway_id = aws_nat_gateway.main.id
  }
}

resource "aws_route_table_association" "public" {
  for_each       = aws_subnet.public
  subnet_id      = each.value.id
  route_table_id = aws_route_table.public.id
}

resource "aws_route_table_association" "app" {
  for_each       = aws_subnet.app
  subnet_id      = each.value.id
  route_table_id = aws_route_table.app.id
}
# DB 서브넷은 라우팅 테이블에 0.0.0.0/0 경로를 두지 않는다 (VPC 내부 local 경로만)
```

Part 1에서 정리한 규칙이 그대로 코드가 된다. 퍼블릭 서브넷은 IGW로, 앱 서브넷은 NAT로 나가고, DB 서브넷은 밖으로 나가는 경로를 아예 두지 않는다. 앞 글의 `for_each`와 `cidrsubnet` 덕분에 AZ 수만큼 서브넷이 알아서 생긴다. `for_each`를 리소스 map(`aws_subnet.public`)에 바로 걸어 두면 서브넷마다 연결 리소스도 하나씩 따라 생긴다.

## 2. 보안그룹 체인

```hcl
resource "aws_security_group" "alb" {
  name   = "${local.name_prefix}-alb"
  vpc_id = aws_vpc.main.id
  ingress {
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "app" {
  name   = "${local.name_prefix}-app"
  vpc_id = aws_vpc.main.id
  ingress {
    from_port       = 80
    to_port         = 80
    protocol        = "tcp"
    security_groups = [aws_security_group.alb.id]     # ALB에서 오는 것만
  }
  egress {
    from_port   = 0
    to_port     = 0
    protocol    = "-1"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_security_group" "db" {
  name   = "${local.name_prefix}-db"
  vpc_id = aws_vpc.main.id
  ingress {
    from_port       = 3306
    to_port         = 3306
    protocol        = "tcp"
    security_groups = [aws_security_group.app.id]     # 앱 서버에서 오는 것만
  }
}
```

보안그룹이 다른 보안그룹을 참조하는 Part 1의 그 체인이다. 인터넷에서 ALB, ALB에서 앱, 앱에서 DB로 가는 경로 말고는 열리는 곳이 없다.

## 3. 컴퓨팅: 시작 템플릿

```hcl
data "aws_ssm_parameter" "al2023" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
}

resource "aws_launch_template" "app" {
  name_prefix   = "${local.name_prefix}-app-"
  image_id      = data.aws_ssm_parameter.al2023.value
  instance_type = "t3.micro"
  vpc_security_group_ids = [aws_security_group.app.id]

  metadata_options {
    http_tokens                 = "required"   # IMDSv2 강제
    http_put_response_hop_limit = 1
  }

  user_data = base64encode(templatefile("${path.module}/user-data.sh.tftpl", {
    db_host = aws_db_instance.main.address
  }))
}
```

최신 AMI ID는 AWS가 공개하는 SSM 파라미터에서 읽는다. AMI ID를 하드코딩하면 리전마다 다르고 금방 낡는다. user-data는 `templatefile`로 DB 주소 같은 값을 채운 다음 `base64encode`로 넘긴다(시작 템플릿이 base64를 요구한다). `metadata_options`로는 IMDSv2를 강제하는데, EC2 글과 EKS 글에서 다룬 노드 자격 증명 보호가 이 한 줄이다.

## 4. ALB

```hcl
resource "aws_lb" "app" {
  name               = "${local.name_prefix}-alb"
  load_balancer_type = "application"
  internal           = false
  security_groups    = [aws_security_group.alb.id]
  subnets            = [for s in aws_subnet.public : s.id]
}

resource "aws_lb_target_group" "app" {
  name     = "${local.name_prefix}-tg"
  port     = 80
  protocol = "HTTP"
  vpc_id   = aws_vpc.main.id
  health_check {
    path                = "/health"
    healthy_threshold   = 2
    unhealthy_threshold = 3
    interval            = 15
  }
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.app.arn
  port              = 80
  protocol          = "HTTP"
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app.arn
  }
}
```

ALB는 리스너(포트), 규칙, 대상 그룹(인스턴스 묶음) 순서로 이어진다. 운영이라면 443 리스너에 ACM 인증서를 붙이고 80은 443으로 리다이렉트한다.

## 5. Auto Scaling Group

```hcl
resource "aws_autoscaling_group" "app" {
  name                = "${local.name_prefix}-asg"
  min_size            = 2
  max_size            = 6
  desired_capacity    = 2
  vpc_zone_identifier = [for s in aws_subnet.app : s.id]
  target_group_arns   = [aws_lb_target_group.app.arn]
  health_check_type   = "ELB"              # ALB 헬스 체크 실패도 교체 대상
  health_check_grace_period = 120

  launch_template {
    id      = aws_launch_template.app.id
    version = "$Latest"
  }

  instance_refresh {
    strategy = "Rolling"                   # 템플릿이 바뀌면 순차 교체
    preferences {
      min_healthy_percentage = 50
    }
  }
}

resource "aws_autoscaling_policy" "cpu" {
  name                   = "${local.name_prefix}-cpu-target"
  autoscaling_group_name = aws_autoscaling_group.app.name
  policy_type            = "TargetTrackingScaling"
  target_tracking_configuration {
    predefined_metric_specification {
      predefined_metric_type = "ASGAverageCPUUtilization"
    }
    target_value = 60
  }
}
```

`health_check_type = "ELB"`를 빼먹으면 ASG는 EC2 상태 검사만 본다. 인스턴스는 살아 있는데 앱이 죽은 경우를 못 잡는다는 얘기다. 대상 추적 정책은 "평균 CPU 60% 유지"를 목표로 인스턴스 수를 맞추는데, 쿠버네티스 HPA와 발상이 같다. 앱 서브넷이 두 AZ에 걸쳐 있으니 AZ 하나가 죽어도 남은 AZ에서 인스턴스가 다시 채워진다.

## 6. RDS MySQL

```hcl
resource "aws_db_subnet_group" "main" {
  name       = "${local.name_prefix}-db"
  subnet_ids = [for s in aws_subnet.db : s.id]
}

resource "aws_db_instance" "main" {
  identifier             = "${local.name_prefix}-mysql"
  engine                 = "mysql"
  engine_version         = "8.4"
  instance_class         = "db.t4g.micro"
  allocated_storage      = 20
  storage_encrypted      = true
  db_name                = "board"
  username               = "admin"
  manage_master_user_password = true       # 비밀번호를 Secrets Manager가 생성·보관
  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.db.id]
  multi_az               = false           # 실습 비용 절감. 운영은 true
  backup_retention_period = 7
  skip_final_snapshot    = true            # 실습용. 운영은 false + final_snapshot_identifier
  deletion_protection    = false           # 운영은 true
}
```

`manage_master_user_password = true`를 쓰면 비밀번호를 코드나 tfvars에 적지 않아도 된다. RDS가 Secrets Manager에 만들고 교체까지 관리해 준다. CENTUM 프로젝트 발표 자료에도 Aurora 마스터 비밀번호를 RDS가 Secrets Manager에서 관리한다고 적혀 있다.

`multi_az = true`는 다른 AZ에 대기 인스턴스를 두고 장애 때 자동 전환하는 기능이라, 읽기를 나누는 읽기 복제본과는 다르다. `skip_final_snapshot`과 `deletion_protection`은 실습과 운영에서 값이 정반대인데, 운영 DB를 `destroy`로 날리는 사고를 막는 마지막 장치이기 때문이다.

## 적용과 확인

```bash
terraform init
terraform plan -var-file=dev.tfvars -out=tfplan
terraform apply tfplan
terraform output alb_dns_name
curl http://$(terraform output -raw alb_dns_name)/health
```

`plan -out`으로 저장한 계획을 그대로 `apply`하면 검토한 내용과 실제로 적용되는 내용이 같다는 게 보장된다. CI/CD에서 plan과 apply를 나눌 때 이 방식을 쓰고, Part 7에서 다시 나온다.

## 실수하기 쉬운 곳

- DB 서브넷 그룹에 AZ 하나만 넣으면 생성이 실패한다. RDS는 2개 이상 AZ의 서브넷이 필요하다.
- ASG의 `health_check_type`을 기본값(EC2)으로 두면 앱 장애를 감지하지 못한다.
- 시작 템플릿을 바꿔도 기존 인스턴스는 그대로라 `instance_refresh`나 수동 교체가 필요하다.
- NAT를 AZ 하나에만 두면 그 AZ 장애를 견디지 못한다. 실습은 비용 때문에 타협하더라도 운영은 AZ별 NAT가 맞다.
- `destroy` 전에 RDS 최종 스냅샷 설정을 안 해 두면 데이터가 사라진다.

## 혼자 쓰는 코드에서 팀 코드로

의존 관계는 네트워크, 보안그룹 체인, 시작 템플릿, ALB, ASG, RDS 순으로 이어지고, 리소스 참조만으로 Terraform이 생성 순서를 계산한다. 비밀번호는 `manage_master_user_password`로 코드 밖에 두고, 운영 DB에는 삭제 보호와 최종 스냅샷을 켠다. 이 코드를 모듈로 나누고 상태를 팀이 함께 쓰는 방법은 이어지는 글의 몫이다.

## 참고 자료

- [The for_each meta-argument](https://developer.hashicorp.com/terraform/language/meta-arguments/for_each)
- [References to Values](https://developer.hashicorp.com/terraform/language/expressions/references)
- 수업 자료: `테라폼_네트워크.pdf`, `테라폼_컴퓨팅.pdf`, `테라폼-로드밸런서.pdf`, `테라폼-오토스케일그룹.pdf`, `테라폼_RDS_-_MySQL.pdf`, `terraform-20260908.zip`, `modules.zip`
