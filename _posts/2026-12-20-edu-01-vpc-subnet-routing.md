---
title: "VPC 서브넷이 퍼블릭인지는 라우팅 테이블이 정한다"
description: VPC와 CIDR 계산, 서브넷, 라우팅 테이블, 인터넷 게이트웨이까지 모든 실습의 바닥이 되는 네트워크 기초
series: centum-edu
part: 1
order: 2
date: 2026-12-20 12:02:00 +0900
tags: [AWS, VPC, 네트워크, 서브넷, 라우팅]
---

교육과정 첫 단원이 네트워크였다. 지금 보면 당연한 순서다. 뒤에 나오는 EC2, RDS, EKS, ALB가 전부 "어느 VPC의 어느 서브넷에 두느냐"에서 시작한다. 내 자료 폴더에도 VPC 구성도 PDF(`vpc-drawio.pdf`)와 네트워크를 스크립트로 만드는 실습 파일(`create_network.sh`)이 제일 먼저 들어 있다. 이 글은 그 내용을 개념 위주로 다시 묶은 것이다.

## VPC는 내 전용 가상 네트워크

VPC(Virtual Private Cloud)는 AWS 안에 만드는, 논리적으로 분리된 네트워크다. 만들 때 제일 먼저 IP 대역(CIDR)을 정한다.

- IPv4 VPC의 CIDR은 `/16`(IP 65,536개)부터 `/28`(16개) 사이에서 고른다.
- 보통은 사설 대역(`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) 안에서 잡는다.
- 나중에 다른 VPC나 온프레미스와 연결(피어링, VPN)할 계획이 있으면 대역이 겹치지 않게 처음부터 나눠 둬야 한다. 만든 VPC의 기본 CIDR은 못 바꾸고 보조 CIDR을 추가하는 정도만 가능해서, 여기서 잘못 잡으면 되돌리기가 번거롭다.

## CIDR 계산은 비트 수 세기

`10.0.0.0/16`은 앞 16비트가 네트워크 부분이라는 뜻이다. 남은 16비트가 호스트 자리라서 `2^16 = 65,536`개 주소가 나온다. 서브넷을 `/24`로 자르면 `2^8 = 256`개씩이다. 계산만 하면 `/16` 안에 `/24`가 256개 들어가지만, 실제로 만들 수 있는 서브넷 수는 계정 한도에 따라 더 적을 수 있다.

| CIDR | 전체 IP 수 | AWS 서브넷에서 사용 가능 |
|---|---|---|
| /16 | 65,536 | (VPC 용도) |
| /20 | 4,096 | 4,091 |
| /24 | 256 | 251 |
| /28 | 16 | 11 |

사용 가능한 수가 5개씩 적은 건 AWS가 서브넷마다 IP 5개를 예약하기 때문이다. 앞의 4개와 마지막 1개로 각각 네트워크 주소, VPC 라우터, DNS 서버, 향후 사용 예약, 브로드캐스트 주소다(AWS는 브로드캐스트를 지원하지 않지만 주소는 잡아 둔다). EKS처럼 Pod마다 IP를 쓰는 환경에서는 이 계산이 꽤 중요하다. 서브넷을 너무 작게 자르면 나중에 IP가 모자란다.

## 서브넷은 AZ 하나에 속한다

서브넷은 VPC를 잘게 나눈 구역이고, 가용 영역(AZ) 하나에만 속한다. 고가용성을 만들려면 같은 역할의 서브넷을 AZ마다 하나씩 두는 게 기본 패턴이다.

```mermaid
flowchart TB
  subgraph VPC[VPC 10.0.0.0/16]
    subgraph AZa[가용 영역 a]
      PubA[퍼블릭 서브넷 10.0.1.0/24]
      PriA[프라이빗 서브넷 10.0.11.0/24]
    end
    subgraph AZc[가용 영역 c]
      PubC[퍼블릭 서브넷 10.0.2.0/24]
      PriC[프라이빗 서브넷 10.0.12.0/24]
    end
    IGW[인터넷 게이트웨이]
  end
  Internet((인터넷)) <--> IGW
  IGW <--> PubA
  IGW <--> PubC
```

## 퍼블릭 서브넷은 라우팅의 결과다

VPC에서 오해하기 쉬운 부분이 여기다. 콘솔에 "퍼블릭으로 만들기" 같은 스위치는 없다. 서브넷이 퍼블릭인지 프라이빗인지는 그 서브넷에 연결된 라우팅 테이블에 인터넷 게이트웨이(IGW)로 가는 경로가 있느냐로 정해진다.

라우팅 테이블은 "목적지 CIDR → 보낼 곳(타깃)" 규칙을 모아 둔 표다.

| 목적지 | 타깃 | 의미 |
|---|---|---|
| 10.0.0.0/16 | local | VPC 내부끼리는 항상 직접 통신 (자동 생성, 삭제 불가) |
| 0.0.0.0/0 | igw-xxxx | 나머지는 전부 인터넷 게이트웨이로 |

규칙이 겹치면 가장 구체적인(prefix가 긴) 경로가 이긴다. `10.0.0.0/16 → local`이 `0.0.0.0/0 → igw`보다 구체적이라서 VPC 내부 통신은 인터넷으로 나가지 않는다.

프라이빗 서브넷은 `0.0.0.0/0` 경로가 아예 없거나, 있어도 IGW가 아니라 NAT(다음 글)를 가리키는 서브넷이다.

## 인터넷 게이트웨이가 하는 일

IGW는 VPC와 인터넷 사이의 출입구다. 수평 확장과 고가용성이 내장된 관리형 컴포넌트라 용량이나 장애는 따로 신경 쓰지 않아도 된다. 하는 일은 두 가지다. 라우팅 테이블에서 인터넷으로 가는 경로의 타깃이 되는 것, 그리고 퍼블릭 IPv4 주소가 있는 인스턴스에 대해 사설 IP와 퍼블릭 IP를 1:1로 바꿔 주는 것이다.

그래서 IGW 경로가 있어도 인스턴스에 퍼블릭 IP(또는 EIP)가 없으면 인터넷과 통신하지 못한다. 서브넷의 "자동 퍼블릭 IP 할당"을 켜거나, 인스턴스를 만들 때 퍼블릭 IP를 붙이거나, 탄력적 IP(EIP)를 연결해야 한다.

인터넷이 안 될 때는 이 순서로 본다.

1. 서브넷의 라우팅 테이블에 `0.0.0.0/0 → igw`가 있는가
2. 인스턴스에 퍼블릭 IPv4 또는 EIP가 있는가
3. 보안그룹 인바운드/아웃바운드가 열려 있는가
4. 서브넷 NACL이 막고 있지 않은가

## CLI로 네트워크 뼈대 만들기

네트워크를 콘솔 클릭 대신 스크립트(`create_network.sh` 같은 것)로 만들면 아래 순서를 코드로 옮기게 된다. 개념을 확인하려는 예시라서 리전과 대역은 환경에 맞게 바꿔 쓰면 된다.

```bash
REGION=ap-northeast-2

# 1) VPC
VPC_ID=$(aws ec2 create-vpc --cidr-block 10.0.0.0/16 \
  --query 'Vpc.VpcId' --output text --region $REGION)
aws ec2 modify-vpc-attribute --vpc-id $VPC_ID --enable-dns-hostnames --region $REGION

# 2) 퍼블릭 서브넷 (AZ a)
PUB=$(aws ec2 create-subnet --vpc-id $VPC_ID --cidr-block 10.0.1.0/24 \
  --availability-zone ${REGION}a --query 'Subnet.SubnetId' --output text --region $REGION)
aws ec2 modify-subnet-attribute --subnet-id $PUB --map-public-ip-on-launch --region $REGION

# 3) 인터넷 게이트웨이 생성 + VPC에 연결
IGW=$(aws ec2 create-internet-gateway --query 'InternetGateway.InternetGatewayId' \
  --output text --region $REGION)
aws ec2 attach-internet-gateway --internet-gateway-id $IGW --vpc-id $VPC_ID --region $REGION

# 4) 퍼블릭 라우팅 테이블: 0.0.0.0/0 -> IGW, 퍼블릭 서브넷에 연결
RT=$(aws ec2 create-route-table --vpc-id $VPC_ID \
  --query 'RouteTable.RouteTableId' --output text --region $REGION)
aws ec2 create-route --route-table-id $RT --destination-cidr-block 0.0.0.0/0 \
  --gateway-id $IGW --region $REGION
aws ec2 associate-route-table --route-table-id $RT --subnet-id $PUB --region $REGION
```

`modify-vpc-attribute --enable-dns-hostnames`는 인스턴스에 퍼블릭 DNS 이름을 주는 옵션이다. 나중에 VPC 엔드포인트나 EKS를 쓰면 DNS 설정이 필요해지니 처음부터 DNS 지원과 호스트네임을 둘 다 켜 두는 쪽이 편하다.

## 자주 걸리는 곳

가장 흔한 건 서브넷만 만들고 라우팅 테이블을 연결하지 않는 경우다. 명시적으로 연결하지 않은 서브넷은 VPC의 메인 라우팅 테이블을 쓴다. 거기에 IGW 경로를 넣어 두면 모든 서브넷이 의도치 않게 퍼블릭이 될 수 있어서, 메인은 비워 두고 용도별 테이블을 따로 연결하는 편이 안전하다.

기본 VPC(`172.31.0.0/16`)에서만 실습하는 것도 조심할 부분이다. 기본 VPC는 모든 서브넷이 퍼블릭이라 편하지만 실제 서비스 구조와 다르다. VPC를 직접 만들어 봐야 라우팅이 이해된다.

CIDR을 빠듯하게 자르는 것도 문제다. 앞에서 본 5개 예약 때문에 `/28` 서브넷은 11개밖에 못 쓴다. 컨테이너나 노드가 늘어날 서브넷은 넉넉하게 잡는다.

## 이어서 NAT로

정리하면 퍼블릭이냐 프라이빗이냐는 서브넷의 속성이 아니라 라우팅 테이블이 정하고, 인터넷 통신에는 라우팅, 퍼블릭 IP, 보안 규칙이 모두 맞아야 한다. 여기서 한 걸음 더 나가면 프라이빗 서브넷의 인스턴스가 밖으로 통신하는 방법, 곧 NAT가 나온다.

## 참고 자료

- [VPC CIDR blocks - Amazon VPC](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-cidr-blocks.html)
- [Subnet route tables - Amazon VPC](https://docs.aws.amazon.com/vpc/latest/userguide/subnet-route-tables.html)
- [Enable internet access for a VPC using an internet gateway](https://docs.aws.amazon.com/vpc/latest/userguide/VPC_Internet_Gateway.html)
- [Create a subnet - Amazon VPC](https://docs.aws.amazon.com/vpc/latest/userguide/create-subnets.html)
- 수업 자료: `vpc-drawio.pdf`, `create_network.sh.txt`
