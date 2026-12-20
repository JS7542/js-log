---
title: "IAM 정책 JSON 읽고 쓰기: 평가 순서와 최소 권한"
description: 정책 JSON의 구조(Effect, Action, Resource, Condition), 정책의 종류, 평가 로직, 최소 권한 원칙, PassRole 같은 위험한 권한
series: centum-edu
part: 10
order: 37
date: 2026-12-20 12:37:00 +0900
tags: [IAM, 정책, 최소권한, PassRole, 보안]
---

AWS에서 "누가 무엇을 할 수 있는가"는 전부 IAM 정책이 정한다. 11월 4일 수업 자료 `json_정책_기본_작성_.pdf`가 정책 JSON을 직접 작성하는 내용이었다. IAM은 앞 글들에서도 계속 나왔다. EC2 인스턴스 프로파일(Part 1), Terraform 실행 권한(Part 6), GitLab OIDC 역할과 EKS Pod Identity(Part 5, 7)가 그렇다. 여기서 정책의 구조와 평가 방식을 한 번에 정리해 둔다.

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

`Version`은 정책 언어 버전이고 `2012-10-17`을 쓴다. `Statement`가 규칙 목록이고 문장 하나가 규칙 하나다. 문장 안에서 `Sid`는 선택적인 식별자, `Effect`는 `Allow` 아니면 `Deny`, `Action`은 허용하거나 거부할 API 동작이다(`서비스:동작` 형식이고 와일드카드가 된다). `Resource`는 대상 리소스의 ARN, `Condition`은 IP, 리전, 태그, MFA 여부 같은 조건이다. `Principal`은 "누가"에 해당하는데 리소스 기반 정책과 신뢰 정책에만 쓴다.

버킷 자체(`ListBucket`)와 버킷 안의 객체(`GetObject`)는 리소스 ARN이 다르다. 버킷 ARN과 `버킷ARN/*`를 둘 다 써야 하는 경우가 많고, 이걸 놓쳐서 "권한을 줬는데 안 된다"가 자주 생긴다. `Action`에 `*`를 쓰면 편하지만 권한이 넓어진다. `s3:*`나 `*:*`는 정말 필요한 경우가 아니면 쓰지 않는다. `NotAction`과 `NotResource`도 있는데 읽기 어려워서 처음에는 안 쓰는 편이 안전하다.

## 정책의 종류

자격 증명 기반 정책은 사용자, 그룹, 역할에 붙고 "이 주체가 할 수 있는 일"을 정한다. 가장 흔하다. 리소스 기반 정책은 S3 버킷, SQS, KMS 키, Lambda 같은 리소스에 붙어서 "이 리소스에 누가 접근할 수 있는가"를 정하고 `Principal`이 있다. 신뢰 정책은 역할에 붙는 정책으로 "이 역할을 누가 맡을 수 있는가"(AssumeRole 대상)를 정한다.

나머지는 상한을 거는 정책이다. Permissions Boundary는 사용자나 역할이 가질 수 있는 권한의 상한이고, SCP(조직 정책)는 조직, OU, 계정이 가질 수 있는 권한의 상한이다. 세션 정책은 임시 자격 증명을 발급할 때 그 세션의 권한을 더 줄인다.

역할에는 항상 정책이 둘 있다. "무엇을 할 수 있는가"(권한 정책)와 "누가 맡을 수 있는가"(신뢰 정책)다. GitLab OIDC 역할의 신뢰 정책에는 GitLab 토큰의 발급자와 프로젝트·브랜치 조건이 들어간다(Part 7).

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

AWS 공식 문서의 평가 로직을 줄이면 이렇다. 기본값은 암묵적 거부(implicit deny)라서 허용된 적이 없으면 막힌다. 적용되는 모든 정책에서 `Deny`가 하나라도 일치하면 명시적 거부로 최종 거부이고, `Allow`가 있어도 이긴다. 거부가 없고 `Allow`가 있으면 허용하는데, 조직 SCP, Permissions Boundary, 세션 정책 같은 상한이 있다면 그 안에 들어와야 한다. 같은 계정 안에서는 자격 증명 기반 정책이나 리소스 기반 정책 중 하나가 허용하면 되는 경우가 있고, 다른 계정의 주체가 접근할 때는 양쪽(상대 계정의 주체 정책과 내 리소스 정책)이 모두 허용해야 한다.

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

이 흐름은 이해를 돕는 단순화다. 계정 안팎, 리소스 정책, 역할 체인에 따라 세부 규칙이 달라지니 정확한 판정은 공식 문서의 평가 로직 페이지를 따른다.

외워 둘 건 하나다. 거부가 항상 이기고, 상한(SCP, Boundary)은 권한을 주는 게 아니라 제한만 한다. Boundary에 `s3:*`가 있어도 정책에 Allow가 없으면 아무 권한이 없다.

## 최소 권한 원칙

필요한 권한만, 필요한 리소스에만, 필요한 시간 동안 준다는 원칙이다. 현실적으로는 이런 순서로 접근한다. 필요한 Action을 추측해서 좁게 시작하고, 거부 오류(`AccessDenied`)에 나온 Action을 보고 하나씩 추가한다. 오류 메시지에 어떤 Action이 거부됐는지 나온다. CloudTrail 기록(Part 9)으로 실제 호출된 API를 확인할 수도 있고, IAM Access Analyzer는 CloudTrail 기록을 기반으로 정책 초안을 생성하는 기능과 사용되지 않는 권한을 찾는 기능을 제공한다.

리소스는 ARN으로 좁히고, 가능하면 `Condition`(태그, 리전, 소스 IP 등)으로 더 줄인다. 사용자별 장기 액세스 키는 만들지 않는다. 사람은 MFA와 임시 자격 증명을, 워크로드는 역할(인스턴스 프로파일, Pod Identity, OIDC)을 쓴다.

수업 실습 환경은 편의상 넓은 권한(AdministratorAccess)을 쓰는 경우가 많다. 이건 학습 환경의 편의일 뿐이고 운영에서는 같은 방식을 쓰지 않는다. 이 차이를 의식하는 것이 보안 설계의 출발점이다.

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

위 예는 MFA 없이 요청하면 거부하는 규칙이다. 실제로는 로그인과 MFA 등록에 필요한 Action을 예외로 두는 등 설계가 더 필요하다. 자주 쓰는 조건 키는 `aws:SourceIp`, `aws:RequestedRegion`, `aws:PrincipalTag/…`, `aws:ResourceTag/…`, `aws:MultiFactorAuthPresent`, `aws:SecureTransport`다. 조건 연산자에는 `StringEquals`, `StringLike`, `IpAddress`, `Bool`, `ArnLike` 등이 있고, 뒤에 `IfExists`를 붙이면 키가 없을 때의 동작이 달라진다. 이 차이로 의도하지 않은 허용이 생기기도 하니 반드시 테스트한다.

## 위험한 권한

`iam:PassRole`은 서비스(EC2, Lambda, ECS 등)에 역할을 넘겨서 그 역할의 권한을 쓰게 만든다. `Resource: *`로 주면 더 강한 역할을 넘길 수 있어 권한 상승 경로가 되니, 넘길 수 있는 역할 ARN을 제한한다. `iam:CreateRole`, `AttachRolePolicy`, `PutRolePolicy`는 자기 자신에게 더 큰 권한을 주는 경로가 된다. 넓은 범위의 `sts:AssumeRole`은 다른 역할을 맡아 권한을 확장할 수 있으므로 신뢰 정책으로 대상을 제한한다. `s3:*`와 `Resource: *`는 계정의 모든 버킷에 영향을 주고, `kms:*`는 암호화 키 삭제와 정책 변경까지 가능하다.

권한 상승이 가능한 조합을 막는 장치가 Permissions Boundary다. "이 역할이 만드는 역할은 이 상한을 넘을 수 없다"는 조건을 붙여 운영자에게 IAM 일부 권한을 위임하면서도 위험을 제한한다. 단일 계정 구성에서는 SCP를 쓸 수 없으므로 Boundary와 PassRole 제한이 더 중요해진다.

## 정책을 작성하는 순서

먼저 무엇을 하려는지 정한다(예: 이 앱이 S3의 특정 접두사만 읽기). 필요한 Action 목록은 서비스 문서의 "Actions, resources, and condition keys"에서 찾고, 리소스 ARN은 버킷과 객체를 구분해서 정확히 쓴다. IAM 정책 시뮬레이터나 `aws iam simulate-principal-policy`로 허용과 거부를 확인한 뒤, 최소한으로 시작해 오류를 보면서 늘린다. 완성된 정책은 Terraform(`aws_iam_policy_document`)으로 코드화해서 리뷰한다(Part 6).

```hcl
data "aws_iam_policy_document" "board_read" {
  statement {
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.board.arn}/*"]
  }
}
```

## 자주 걸리는 곳

버킷 ARN만 쓰고 객체 ARN(`/*`)을 빼면 `GetObject`가 거부된다. `Resource: "*"`와 `Action: "*"`를 편의로 쓰고 그대로 운영까지 가는 경우도 많다. 신뢰 정책과 권한 정책을 헷갈릴 때는 증상으로 나눈다. 역할을 맡지 못하면 신뢰 정책, 맡은 뒤 동작이 막히면 권한 정책이다. `Deny`가 `Allow`보다 이긴다는 걸 잊고 Allow만 계속 추가하면 해결되지 않는다. `PassRole`을 와일드카드로 주는 것도 피하고, 정책에 계정 ID가 박힌 ARN을 쓰면 환경이 바뀔 때 깨지므로 변수로 받는다.

## 다음은 S3, CLI, SSM

정책은 `Effect, Action, Resource, Condition`(리소스 정책은 `Principal`까지)으로 읽는다. 평가의 기본은 암묵적 거부이고 명시적 거부가 가장 우선하며, SCP와 Boundary는 상한이다. 최소 권한은 좁게 시작해서 오류와 기록을 보며 늘리고, `PassRole`과 IAM 변경 권한은 권한 상승 경로가 되니 가장 먼저 제한한다. 다음 글에서는 S3, AWS CLI, SSM으로 이 정책이 실제로 어떻게 적용되는지 본다.

## 참고 자료

- [AWS IAM - Policy evaluation logic](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html)
- [AWS Well-Architected - Security pillar: Design principles](https://docs.aws.amazon.com/wellarchitected/latest/security-pillar/design-principles.html)
- 수업 자료: `json_정책_기본_작성_.pdf`
