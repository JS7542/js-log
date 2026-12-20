---
title: "EKS에서 외부 트래픽 받기: AWS Load Balancer Controller와 ALB Ingress"
description: Ingress와 컨트롤러, LBC 설치와 서브넷 태그, 주요 어노테이션, target-type, 경로 재작성(정규식) 방법과 최근 변화
series: centum-edu
part: 5
order: 20
date: 2026-12-20 12:20:00 +0900
tags: [EKS, Ingress, ALB, AWSLoadBalancerController, 쿠버네티스]
---

8월 26일 수업 자료가 `AWS-LBC-install.txt`(AWS Load Balancer Controller 설치)와 `경로변환-정규표현식.txt`였다. 앞 글까지는 클러스터 안의 이야기였고, 이번에는 인터넷이나 다른 AWS 서비스에서 들어오는 HTTP 트래픽을 EKS의 Pod까지 연결하는 방법이다.

## Service LoadBalancer와 Ingress

Service를 `type: LoadBalancer`로 만들면 로드 밸런서가 서비스마다 하나씩 생긴다. 서비스가 10개면 로드 밸런서도 10개다. **Ingress**는 HTTP/HTTPS 경로·호스트 규칙을 모아 로드 밸런서 하나에서 여러 Service로 나눠 보낸다.

```mermaid
flowchart LR
  C((클라이언트)) --> ALB[ALB 하나]
  ALB -- "/api/*" --> S1[board-api Service] --> P1[Pod들]
  ALB -- "/admin/*" --> S2[admin Service] --> P2[Pod들]
  ALB -- "/" --> S3[web Service] --> P3[Pod들]
```

Ingress 오브젝트는 규칙일 뿐이고, 이를 보고 실제 로드 밸런서를 만드는 **Ingress 컨트롤러**가 따로 있어야 한다. EKS에서 많이 쓰는 게 **AWS Load Balancer Controller(LBC)**다.

| 쿠버네티스 리소스 | LBC가 만드는 것 |
|---|---|
| `Ingress` | Application Load Balancer (L7) |
| `Service` `type: LoadBalancer` | Network Load Balancer (L4) |

## LBC 설치 흐름

LBC는 클러스터 안에서 Pod로 돌면서 AWS API를 호출해 ALB, 대상 그룹, 리스너 규칙을 만든다. 그래서 **AWS 권한**이 필요하다.

1. LBC용 IAM 정책을 만든다(공식 문서의 정책 JSON 사용).
2. 그 정책을 가진 IAM 역할을 LBC의 서비스 어카운트에 연결한다. 방법은 IRSA나 EKS Pod Identity다(다음 글에서 비교).
3. Helm으로 설치한다.

```bash
helm repo add eks https://aws.github.io/eks-charts
helm repo update
helm install aws-load-balancer-controller eks/aws-load-balancer-controller \
  -n kube-system \
  --set clusterName=<클러스터 이름> \
  --set serviceAccount.create=false \
  --set serviceAccount.name=aws-load-balancer-controller

kubectl get deploy -n kube-system aws-load-balancer-controller
kubectl logs -n kube-system deploy/aws-load-balancer-controller
```

4. **서브넷 태그**를 확인한다. LBC는 태그로 ALB를 둘 서브넷을 찾는다.

| 태그 | 대상 서브넷 | 용도 |
|---|---|---|
| `kubernetes.io/role/elb = 1` | 퍼블릭 서브넷 | 인터넷용(internet-facing) LB |
| `kubernetes.io/role/internal-elb = 1` | 프라이빗 서브넷 | 내부용(internal) LB |

태그가 없으면 Ingress를 만들어도 ALB가 안 생기고, 컨트롤러 로그에 서브넷을 찾지 못했다는 오류가 남는다.

## Ingress 작성

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: board
  namespace: board
  annotations:
    alb.ingress.kubernetes.io/scheme: internet-facing      # 또는 internal
    alb.ingress.kubernetes.io/target-type: ip              # Pod IP로 직접 전달
    alb.ingress.kubernetes.io/listen-ports: '[{"HTTP":80},{"HTTPS":443}]'
    alb.ingress.kubernetes.io/certificate-arn: <ACM 인증서 ARN>
    alb.ingress.kubernetes.io/ssl-redirect: "443"
    alb.ingress.kubernetes.io/healthcheck-path: /health
    alb.ingress.kubernetes.io/group.name: board            # 여러 Ingress가 ALB 하나 공유
spec:
  ingressClassName: alb
  rules:
    - http:
        paths:
          - path: /api
            pathType: Prefix
            backend:
              service:
                name: board-api
                port:
                  number: 80
          - path: /
            pathType: Prefix
            backend:
              service:
                name: board-web
                port:
                  number: 80
```

```bash
kubectl apply -f ingress.yaml
kubectl get ingress -n board      # ADDRESS 칸에 ALB DNS 이름이 나오면 생성 완료
```

### target-type: ip와 instance

| 값 | 트래픽 경로 | 조건 |
|---|---|---|
| `instance` | ALB → 노드의 NodePort → kube-proxy → Pod | Service가 NodePort여야 함 |
| `ip` | ALB → Pod IP로 직접 | VPC CNI로 Pod가 VPC IP를 받는 EKS에서 가능 |

`ip`는 한 단계를 덜 거쳐 지연이 적고, ALB 헬스 체크가 Pod 단위로 정확하다. Fargate에서는 `ip`만 된다. Part 1에서 EKS는 Pod마다 VPC IP를 쓰니 서브넷을 넉넉하게 잡으라고 한 이유가 여기서 이어진다.

## 경로 재작성: /api/users를 /users로

ALB가 `/api`로 시작하는 요청을 백엔드에 넘길 때, 백엔드가 `/api` 없는 경로(`/users`)를 기대하는 경우가 있다. Nginx 글의 `proxy_pass` 끝 슬래시 문제와 같은 상황이다.

방법은 세 가지다.

1. **앱이 접두사를 처리한다.** FastAPI라면 라우터에 `prefix="/api"`를 두거나 `root_path`를 설정한다. 가장 단순하고 로드 밸런서에 의존하지 않는다.
2. **NGINX Ingress Controller의 정규식 재작성.** 정규식 캡처 그룹으로 경로를 바꿔 전달한다. 수업 자료 `경로변환-정규표현식.txt`가 이런 정규식 경로 변환을 다뤘다.

   ```yaml
   metadata:
     annotations:
       nginx.ingress.kubernetes.io/use-regex: "true"
       nginx.ingress.kubernetes.io/rewrite-target: /$2
   spec:
     ingressClassName: nginx
     rules:
       - http:
           paths:
             - path: /api(/|$)(.*)          # 두 번째 캡처 그룹 (.*) 이 $2
               pathType: ImplementationSpecific
               backend:
                 service:
                   name: board-api
                   port:
                     number: 80
   # /api/users → /users,  /api → /
   ```

3. **ALB 자체의 URL 재작성.** ALB는 원래 경로를 바꿔 전달하는 기능이 없었는데, 2025년 10월에 리스너 규칙의 정규식 조건과 URL·호스트 헤더 재작성(transform)이 추가됐다. AWS 블로그(2026년 3월)는 LBC의 `alb.ingress.kubernetes.io/transforms.<서비스 이름>` 어노테이션으로 NGINX의 `rewrite-target`을 옮기는 예를 보여 준다. 쓰려면 사용 중인 LBC 버전의 문서를 확인한다.

참고로 커뮤니티의 **Ingress NGINX 컨트롤러는 2026년 3월로 유지보수가 끝났다.** 이후에는 보안 패치도 나오지 않는다. 쿠버네티스 프로젝트는 Ingress의 후속인 **Gateway API**나 다른 Ingress 컨트롤러로 옮기기를 권한다. 수업 시점과 지금 사이에 바뀐 부분이라 같이 적어 둔다.

## 프로젝트와의 연결: 내부 ALB

CENTUM 프로젝트에서는 **인터넷에 직접 열린 ALB를 두지 않았다.** 사용자의 요청은 CloudFront(+WAF)로 들어오고, CloudFront의 VPC Origin 기능으로 VPC 안의 **internal ALB**에 연결한 뒤 EKS로 보냈다. 위 Ingress에서 `scheme: internal`을 쓰고 ALB를 프라이빗 서브넷(`internal-elb` 태그)에 두는 구성이다. 외부 공격면을 CloudFront 한 곳으로 모으려는 설계였고, 자세한 내용은 프로젝트 시리즈에서 다룬다.

## 자주 하는 실수

- 서브넷 태그가 없어 ALB가 생성되지 않음.
- LBC에 IAM 권한을 연결하지 않아 `AccessDenied`.
- `ingressClassName: alb`를 빠뜨려 아무 컨트롤러도 Ingress를 처리하지 않음.
- `target-type: instance`인데 Service가 ClusterIP라 연결 실패.
- 헬스 체크 경로가 404를 반환해 모든 대상이 unhealthy → `healthcheck-path`를 앱의 실제 헬스 경로로 맞춘다.
- Pod 보안그룹이나 노드 보안그룹이 ALB에서 오는 트래픽을 막고 있음.

## 정리

- Ingress는 L7 규칙이고, LBC가 이를 보고 ALB를 만든다. Service LoadBalancer는 NLB가 된다.
- LBC 설치에는 IAM 권한 연결과 서브넷 태그가 필수다.
- EKS에서는 `target-type: ip`로 Pod에 직접 보내는 구성이 일반적이다.
- 경로 재작성은 앱 처리, NGINX 정규식 재작성, ALB transform 중에서 고른다. Ingress NGINX는 유지보수가 끝났다.
- 다음 글은 Pod에 AWS 권한을 주는 방법(IRSA, Pod Identity)과 노드 자동 확장(Karpenter)이다.

## 참고 자료

- [Ingress - Kubernetes](https://kubernetes.io/docs/concepts/services-networking/ingress/)
- [Route application and HTTP traffic with Application Load Balancers - Amazon EKS](https://docs.aws.amazon.com/eks/latest/userguide/alb-ingress.html)
- [AWS Load Balancer Controller - Ingress annotations](https://kubernetes-sigs.github.io/aws-load-balancer-controller/v2.8/guide/ingress/annotations/)
- [ingress-nginx Rewrite example](https://kubernetes.github.io/ingress-nginx/examples/rewrite)
- [Introducing URL and host header rewrite with AWS Application Load Balancers (2025-10)](https://aws.amazon.com/blogs/networking-and-content-delivery/introducing-url-and-host-header-rewrite-with-aws-application-load-balancers)
- [Navigating the NGINX Ingress retirement on AWS (2026-03)](https://aws.amazon.com/blogs/networking-and-content-delivery/navigating-the-nginx-ingress-retirement-a-practical-guide-to-migration-on-aws)
- [Ingress NGINX Retirement: What You Need to Know - Kubernetes Blog](https://kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/)
- [Restrict access to VPC origins - Amazon CloudFront](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-vpc-origins.html)
- 수업 자료: `AWS-LBC-install.txt`, `경로변환-정규표현식.txt`, `쿠버네티스_EKS.pdf`
