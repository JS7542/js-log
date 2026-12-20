---
title: "IAM 정책 JSON 읽고 쓰기: 평가 순서와 최소 권한"
description: 정책 JSON의 구조(Effect, Action, Resource, Condition), 정책의 종류, 평가 로직, 최소 권한 원칙, PassRole 같은 위험한 권한
series: centum-edu
part: 10
order: 37
date: 2026-12-20 12:37:00 +0900
tags: [IAM, 정책, 최소권한, PassRole, 보안]
---

AWS에서 "누가 무엇을 할 수 있는가"는 전부 IAM 정책이 결정한다. 11월 4일 수업 자료 `json_정책_기본_작성_.pdf`가 정책 JSON을 직접 작성하는 내용이었다. 지금까지 다른 글에서 IAM은 계속 나왔다. EC2 인스턴스 프로파일(Part 1), Terraform 실행 권한(Part 6), GitLab OIDC 역할과 EKS Pod Identity(Part 5, 7)가 그렇다. 이 글에서 정책의 구조와 평가 방식을 한 번에 정리한다.

## 정책 JSON의 구조

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "ReadBoardBucket",
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:ListBucket"],
      "Resource": [
        "arn:aws:s3:::<버킷 이름>",
        "arn:aws:s3:::<버킷 이름>/*"
      ],
      "Condition": {
        "StringEquals": { "aws:RequestedRegion": "ap-northeast-2" }
      }
    }
  ]
}
```

| 요소 | 의미 |
|---|---|
| `Version` | 정책 언어 버전. `2012-10-17`을 쓴다 |
| `Statement` | 규칙 목록. 문장 하나가 규칙 하나다 |
| `Sid` | 문장 식별자(선택) |
| `Effect` | `Allow` 또는 `Deny` |
| `Action` | 허용·거부할 API 동작. `서비스:동작` 형식, 와일드카드 가능 |
| `Resource` | 대상 리소스의 ARN |
| `Condition` | 조건(IP, 리전, 태그, MFA 여부 등) |
| `Principal` | **누가**. 리소스 기반 정책과 신뢰 정책에만 쓴다 |

- 버킷 자체(`ListBucket`)와 버킷 안의 객체(`GetObject`)는 **리소스 ARN이 다르다**. 버킷 ARN과 `버킷ARN/*` 둘 다 써야 하는 경우가 많다. 이걸 놓쳐서 "권한을 줬는데 안 된다"가 자주 생긴다.
- `Action`에 `*`를 쓰면 편하지만 권한이 넓어진다. `s3:*`, `*:*`는 정말 필요한 경우가 아니면 쓰지 않는다.
- `NotAction`, `NotResource`도 있지만 읽기 어렵다. 처음에는 쓰지 않는 편이 안전하다.

## 정책의 종류

| 종류 | 붙는 곳 | 역할 |
|---|---|---|
| 자격 증명 기반 정책 | 사용자, 그룹, 역할 | 이 주체가 할 수 있는 일. 가장 흔하다 |
| 리소스 기반 정책 | S3 버킷, SQS, KMS 키, Lambda 등 | 이 리소스에 누가 접근할 수 있는가. `Principal`이 있다 |
| **신뢰 정책** | 역할 | 이 역할을 **누가 맡을 수 있는가**(AssumeRole 대상) |
| Permissions Boundary | 사용자, 역할 | 이 주체가 가질 수 있는 **권한의 상한** |
| SCP (조직 정책) | 조직·OU·계정 | 계정이 가질 수 있는 권한의 상한 |
| 세션 정책 | 임시 자격 증명 발급 시 | 그 세션의 권한을 더 줄인다 |

역할에는 항상 정책이 **둘** 있다. "무엇을 할 수 있는가"(권한 정책)와 "누가 맡을 수 있는가"(신뢰 정책)다. GitLab OIDC 역할의 신뢰 정책에는 GitLab 토큰의 발급자와 프로젝트·브랜치 조건이 들어간다(Part 7).

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "ec2.amazonaws.com" },
    "Action": "sts:AssumeRole"
  }]
}
```

## 평가 로직

AWS 공식 문서의 평가 로직을 요약하면 다음과 같다.

1. 기본값은 **암묵적 거부(implicit deny)**다. 허용된 적이 없으면 막힌다.
2. 적용되는 모든 정책에서 `Deny`가 하나라도 일치하면 **명시적 거부**로 최종 거부다. `Allow`가 있어도 이긴다.
3. 거부가 없고 `Allow`가 있으면 허용한다. 단, 다음 상한이 있다면 그 안에 들어와야 한다.
   - 조직 SCP
   - Permissions Boundary
   - 세션 정책
4. 같은 계정 안에서는 자격 증명 기반 정책이나 리소스 기반 정책 중 하나가 허용하면 되는 경우가 있다. **다른 계정**의 주체가 접근할 때는 양쪽(상대 계정의 주체 정책과 내 리소스 정책)이 모두 허용해야 한다.

```mermaid
flowchart TD
  A[요청] --> B{명시적 Deny<br/>있는가}
  B -- 있음 --> X[거부]
  B -- 없음 --> C{SCP·Boundary·세션 정책<br/>상한 안인가}
  C -- 아니오 --> X
  C -- 예 --> D{Allow<br/>있는가}
  D -- 있음 --> Y[허용]
  D -- 없음 --> X
```

이 흐름은 이해를 위한 단순화다. 계정 안팎, 리소스 정책, 역할 체인에 따라 세부 규칙이 달라지므로 정확한 판정은 공식 문서의 평가 로직 페이지를 따른다.

**핵심 요약: 거부가 항상 이기고, 상한(SCP, Boundary)은 권한을 주는 것이 아니라 제한만 한다.** Boundary에 `s3:*`가 있어도 정책에 Allow가 없으면 아무 권한이 없다.

## 최소 권한 원칙

필요한 권한만, 필요한 리소스에만, 필요한 시간 동안 준다. 현실적인 접근 순서는 이렇다.

1. 처음에는 필요한 Action을 **추측해서 좁게** 시작한다.
2. 거부 오류(`AccessDenied`)에 나온 Action을 보고 하나씩 추가한다. 오류 메시지에 어떤 Action이 거부됐는지 나온다.
3. CloudTrail 기록(Part 9)으로 실제 호출된 API를 확인한다.
4. IAM Access Analyzer는 CloudTrail 기록을 기반으로 정책 초안을 생성하는 기능을 제공한다. 사용되지 않는 권한을 찾는 데도 쓴다.
5. 리소스는 ARN으로 좁히고, 가능하면 `Condition`(태그, 리전, 소스 IP 등)으로 더 줄인다.
6. 사용자별로 장기 액세스 키를 만들지 않는다. 사람은 MFA와 임시 자격 증명, 워크로드는 역할(인스턴스 프로파일, Pod Identity, OIDC)을 쓴다.

수업에서 실습 환경은 편의상 넓은 권한(AdministratorAccess)을 쓰는 경우가 많다. 이건 **학습 환경의 편의**일 뿐이고, 운영에서는 같은 방식을 쓰지 않는다. 이 차이를 의식하는 것이 보안 설계의 출발점이다.

## 조건(Condition) 예시

```json
{
  "Effect": "Deny",
  "Action": "*",
  "Resource": "*",
  "Condition": {
    "BoolIfExists": { "aws:MultiFactorAuthPresent": "false" }
  }
}
```

- MFA 없이 요청하면 거부하는 규칙의 예다. 실제로는 로그인과 MFA 등록에 필요한 Action을 예외로 두는 등 설계가 더 필요하다.
- 자주 쓰는 조건 키: `aws:SourceIp`, `aws:RequestedRegion`, `aws:PrincipalTag/…`, `aws:ResourceTag/…`, `aws:MultiFactorAuthPresent`, `aws:SecureTransport`.
- 조건 연산자는 `StringEquals`, `StringLike`, `IpAddress`, `Bool`, `ArnLike` 등이 있고, 뒤에 `IfExists`를 붙이면 키가 없을 때의 동작이 달라진다. 이 차이로 의도하지 않은 허용이 생기기도 하므로 테스트한다.

## 위험한 권한 몇 가지

| 권한 | 왜 위험한가 |
|---|---|
| `iam:PassRole` | 서비스(EC2, Lambda, ECS 등)에 **역할을 넘겨** 그 역할의 권한을 쓰게 만든다. `Resource: *`로 주면 더 강한 역할을 넘길 수 있어 권한 상승 경로가 된다. 넘길 수 있는 역할 ARN을 제한한다 |
| `iam:CreateRole`, `AttachRolePolicy`, `PutRolePolicy` | 자기 자신에게 더 큰 권한을 주는 경로가 된다 |
| `sts:AssumeRole` (넓은 범위) | 다른 역할을 맡아 권한을 확장한다. 신뢰 정책으로 대상을 제한한다 |
| `s3:*` / `Resource: *` | 계정의 모든 버킷에 영향 |
| `kms:*` | 암호화 키 삭제·정책 변경까지 가능 |

권한 상승이 가능한 조합을 막는 장치가 **Permissions Boundary**다. "이 역할이 만드는 역할은 이 상한을 넘을 수 없다"는 조건을 붙여 운영자에게 IAM 일부 권한을 위임하면서도 위험을 제한한다. 단일 계정 구성에서는 SCP를 쓸 수 없으므로 Boundary와 PassRole 제한이 더 중요해진다(Series 2의 보안 격차 정리에서 다시 다룬다).

## 실습에서 정책을 작성하는 순서

1. 무엇을 하려는가 정한다(예: 이 앱이 S3의 특정 접두사만 읽기).
2. 필요한 Action 목록을 서비스 문서의 "Actions, resources, and condition keys"에서 찾는다.
3. 리소스 ARN을 정확히 쓴다. 버킷 대 객체 ARN을 구분한다.
4. IAM 정책 시뮬레이터나 `aws iam simulate-principal-policy`로 허용·거부를 확인한다.
5. 최소한으로 시작해 오류를 보고 늘린다.
6. 완성된 정책은 Terraform(`aws_iam_policy_document`)으로 코드화해 리뷰한다(Part 6).

```hcl
data "aws_iam_policy_document" "board_read" {
  statement {
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.board.arn}/*"]
  }
}
```

## 자주 하는 실수

- 버킷 ARN만 쓰고 객체 ARN(`/*`)을 빼서 `GetObject`가 거부된다.
- `Resource: "*"`와 `Action: "*"`를 편의로 쓰고 그대로 운영까지 간다.
- 신뢰 정책과 권한 정책을 헷갈린다. 역할을 맡지 못하는 문제는 신뢰 정책, 맡은 뒤 동작이 막히는 문제는 권한 정책이다.
- `Deny`가 `Allow`보다 이긴다는 것을 잊고 Allow만 계속 추가한다.
- `PassRole`을 와일드카드로 준다.
- 정책에 계정 ID가 박힌 ARN을 써서 환경이 바뀌면 깨진다. 변수로 받는다.

## 정리

- 정책은 `Effect, Action, Resource, Condition`(리소스 정책은 `Principal`까지)으로 읽는다.
- 평가의 기본은 암묵적 거부이고, 명시적 거부가 가장 우선한다. SCP와 Boundary는 상한이다.
- 최소 권한은 좁게 시작해서 오류와 기록을 보고 늘리는 방식으로 접근한다.
- `PassRole`과 IAM 변경 권한은 권한 상승 경로가 되므로 가장 먼저 제한한다.
- 다음 글에서 S3, AWS CLI, SSM으로 이 정책이 실제로 어떻게 적용되는지 본다.

## 참고 자료

- [AWS IAM - Policy evaluation logic](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html)
- [AWS Well-Architected - Security pillar: Design principles](https://docs.aws.amazon.com/wellarchitected/latest/security-pillar/design-principles.html)
- 수업 자료: `json_정책_기본_작성_.pdf`
