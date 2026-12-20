---
title: "Prometheus와 Grafana: kube-prometheus-stack으로 쿠버네티스 지표 수집"
description: 풀 방식 수집과 지표 타입, PromQL 기본, kube-prometheus-stack 구성과 설치, ServiceMonitor, 알림 규칙과 Alertmanager
series: centum-edu
part: 9
order: 35
date: 2026-12-20 12:35:00 +0900
tags: [Prometheus, Grafana, kube-prometheus-stack, PromQL, 알림]
---

10월 26일 수업 자료가 `1단계_Prometheus__Grafana_스택_설치_(kube-prometheus-stack).pdf`였다. EKS에서 CloudWatch만으로는 파드, 컨테이너, 서비스 단위의 지표를 세밀하게 보기 어렵다. 쿠버네티스 모니터링의 사실상 표준 조합이 Prometheus(수집·저장·알림 규칙)와 Grafana(시각화)다. 이어서 10월 27일 `통합_메트릭_대시보드_구축_실습.pdf`, 10월 28일 `cluster_vs_instance.pdf`, 10월 30일 `그라파나_모니터링_자동_생성하기.pdf`가 나왔다.

## Prometheus는 어떻게 동작하나

```mermaid
flowchart LR
  subgraph T[수집 대상]
    A[앱 /metrics]
    N[node-exporter<br/>노드 지표]
    K[kube-state-metrics<br/>오브젝트 상태]
  end
  P[Prometheus<br/>시계열 DB] -- "pull: 주기적으로 스크랩" --> T
  P --> AM[Alertmanager<br/>알림 라우팅]
  P --> G[Grafana<br/>대시보드]
  AM --> S[Slack · 이메일 등]
```

핵심은 풀(pull) 방식이다. Prometheus가 대상의 `/metrics` HTTP 엔드포인트를 주기적으로 가져온다(스크랩). 앱이 CloudWatch로 보내는 push 방식과 반대인데, 덕분에 수집 자체로 대상이 살아 있는지(`up` 지표)를 알 수 있다. 데이터는 시계열이고 `지표이름{라벨=값,...} 값 @시각` 형태다. 같은 지표라도 라벨 조합마다 별개의 시계열이 된다. 대상 앱은 `/metrics`에서 텍스트 형식으로 지표를 노출하면 되고, 언어별 클라이언트 라이브러리가 있다.

### 지표 타입

Counter는 계속 증가하는 누적 값이다. 재시작하면 0으로 돌아가고, 처리한 요청 수나 오류 수가 예다. Gauge는 올라가고 내려가는 현재 값으로 메모리 사용량이나 큐 길이가 해당한다. Histogram은 관측값을 구간(버킷)별로 세고 합계와 개수도 제공해서 요청 처리 시간 분포 같은 데 쓴다. Summary는 관측값의 분위수를 클라이언트에서 계산한다.

Counter의 절대값은 의미가 약해서 초당 증가율(`rate`)로 바꿔서 본다. 지연 시간 같은 분포는 Histogram에서 `histogram_quantile`로 p95, p99를 구한다.

## PromQL 기본

```text
# 지금 값 (instant vector)
up
node_memory_MemAvailable_bytes

# 라벨로 필터
http_requests_total{job="board-api", status=~"5.."}

# Counter 초당 증가율 (최근 5분 평균)
rate(http_requests_total{job="board-api"}[5m])

# 합계와 그룹화
sum(rate(http_requests_total[5m])) by (status)

# 오류율 (5xx / 전체)
sum(rate(http_requests_total{status=~"5.."}[5m]))
  /
sum(rate(http_requests_total[5m]))

# p95 응답 시간 (히스토그램)
histogram_quantile(0.95,
  sum(rate(http_request_duration_seconds_bucket[5m])) by (le))

# 쿠버네티스: 파드별 CPU 사용 (코어 단위)
sum(rate(container_cpu_usage_seconds_total{namespace="board", container!=""}[5m])) by (pod)

# 파드 메모리 사용량
sum(container_memory_working_set_bytes{namespace="board", container!=""}) by (pod)

# 재시작이 잦은 파드
increase(kube_pod_container_status_restarts_total[1h]) > 3
```

`[5m]`은 범위 벡터(최근 5분 구간)이고 `rate`나 `increase` 같은 함수에 넣는다. `=~`는 정규식 일치, `!=`는 불일치다. `rate`의 범위는 스크랩 간격의 4배 이상으로 잡는 것이 일반적이고, 너무 짧으면 값이 비어 보인다.

## kube-prometheus-stack

Prometheus, Alertmanager, Grafana와 쿠버네티스용 exporter, 대시보드, 기본 알림 규칙을 Helm 차트 하나로 설치하는 패키지다. 구성 요소는 이렇다.

- Prometheus Operator: Prometheus와 Alertmanager를 쿠버네티스 CRD로 관리한다.
- Prometheus: 지표를 수집하고 저장한다.
- Alertmanager: 알림을 그룹화하고 중복을 제거하고 라우팅한다.
- Grafana: 대시보드. 기본 대시보드도 들어 있다.
- node-exporter: 노드(OS) 지표를 내보내는 DaemonSet.
- kube-state-metrics: Deployment, Pod 같은 오브젝트의 상태를 지표로 바꾼다.

```bash
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update
kubectl create namespace monitoring
helm install kps prometheus-community/kube-prometheus-stack -n monitoring \
  -f values.yaml
kubectl get pods -n monitoring
```

```yaml
# values.yaml (핵심 항목만)
prometheus:
  prometheusSpec:
    retention: 15d                       # 보관 기간
    storageSpec:
      volumeClaimTemplate:
        spec:
          storageClassName: gp3
          resources:
            requests:
              storage: 50Gi              # PVC 없으면 파드 재시작 때 지표가 사라진다
    serviceMonitorSelectorNilUsesHelmValues: false   # 차트가 만들지 않은 ServiceMonitor도 수집
grafana:
  adminPassword: "<설치 후 바꿀 임시 값>"       # 실제 값은 Secret으로 관리
  persistence:
    enabled: true
alertmanager:
  config:
    route:
      receiver: "slack"
    receivers:
      - name: "slack"
        slack_configs:
          - channel: "#alerts"
            api_url_file: /etc/alertmanager/secrets/slack-url   # URL은 Secret으로 마운트
```

저장소(PVC)는 꼭 지정한다. 지정하지 않으면 Prometheus 파드가 재시작될 때 지표가 사라진다. 보관 기간(`retention`)과 디스크 크기는 같이 계산한다. Grafana 관리자 비밀번호와 Slack 웹훅 URL은 values에 평문으로 쓰지 말고 Secret으로 주입한다. values 파일이 Git에 올라가기 때문이다. 차트 설정 이름은 버전에 따라 바뀔 수 있으니 설치하는 차트 버전의 values 문서를 확인한다.

Grafana 접속은 `kubectl port-forward -n monitoring svc/kps-grafana 3000:80`으로 먼저 확인하고, 외부에 공개할 때는 Ingress와 인증을 붙인다(Part 5).

## ServiceMonitor: 내 앱을 수집 대상으로 등록

내 앱의 `/metrics`를 수집하려면 ServiceMonitor를 만든다. Service의 라벨로 대상을 고르고, 어느 포트와 경로를 스크랩할지 선언한다. Prometheus 설정 파일을 직접 고치지 않아도 된다.

```yaml
apiVersion: monitoring.coreos.com/v1
kind: ServiceMonitor
metadata:
  name: board-api
  namespace: board
  labels:
    release: kps                  # Prometheus가 이 라벨로 ServiceMonitor를 고르는 경우
spec:
  selector:
    matchLabels:
      app: board-api              # 대상 Service의 라벨
  endpoints:
    - port: http                  # Service의 포트 이름
      path: /metrics
      interval: 30s
```

수집이 안 될 때는 순서대로 확인한다. 먼저 Service에 포트 이름이 있는지 본다(ServiceMonitor는 포트 이름으로 지정한다). 다음으로 ServiceMonitor의 `selector`가 Service 라벨과 맞는지 본다. 그다음은 Prometheus가 이 ServiceMonitor를 선택하는지인데, 차트 기본값은 릴리스 라벨이 붙은 것만 고르므로 위의 `release` 라벨이나 `serviceMonitorSelectorNilUsesHelmValues: false`가 필요하다. Prometheus UI의 Status → Targets에서 대상이 `UP`인지 확인하고, 마지막으로 네트워크 정책이나 보안그룹이 스크랩을 막고 있지 않은지 본다.

## 알림 규칙

```yaml
apiVersion: monitoring.coreos.com/v1
kind: PrometheusRule
metadata:
  name: board-api-alerts
  namespace: board
  labels:
    release: kps
spec:
  groups:
    - name: board-api
      rules:
        - alert: HighErrorRate
          expr: |
            sum(rate(http_requests_total{job="board-api",status=~"5.."}[5m]))
            / sum(rate(http_requests_total{job="board-api"}[5m])) > 0.05
          for: 10m
          labels:
            severity: critical
          annotations:
            summary: "board-api 5xx 비율 5% 초과"
            description: "최근 5분 오류율 {% raw %}{{ $value | humanizePercentage }}{% endraw %}"
        - alert: PodCrashLooping
          expr: increase(kube_pod_container_status_restarts_total{namespace="board"}[30m]) > 3
          for: 5m
          labels:
            severity: warning
```

`for: 10m`은 조건이 10분 동안 계속될 때만 알림을 보낸다는 뜻이라 순간적인 튐으로 울리는 걸 막는다. `labels.severity`는 Alertmanager가 알림을 라우팅하는 기준이 된다(critical은 호출, warning은 Slack 채널 같은 식). Alertmanager는 비슷한 알림을 묶고, 같은 알림의 반복 전송을 줄이고, 점검 시간에는 침묵(silence)을 걸 수 있다. 알림은 사람이 조치할 수 있는 것만 만든다. CloudWatch 알람 설계 원칙과 같다.

## CloudWatch와 무엇이 다른가

CloudWatch는 AWS 서비스가 자동으로 보내고 에이전트가 push한다. 서버 관리가 필요 없고 AWS 관리형 서비스(RDS, ALB 등)와 알람에 강하지만, 쿠버네티스 내부 지표는 별도 설정과 비용이 든다. Prometheus 스택은 대상에서 pull하고, 파드와 컨테이너 단위, 라벨 기반 쿼리, 풍부한 생태계가 강점이다. 대신 저장소, 확장, 업그레이드를 직접 운영해야 한다.

그래서 둘 중 하나만 고르기보다 용도로 나눠 같이 쓰는 경우가 많다. AWS 리소스 지표와 로그, 알람은 CloudWatch가, 쿠버네티스 워크로드 지표는 Prometheus가 맡는 식이다. Grafana에는 CloudWatch 데이터 소스를 붙여 한 화면에서 볼 수 있다(다음 글).

## 걸리기 쉬운 곳

저장소 없이 설치하면 파드 재시작 때 지표가 사라진다. ServiceMonitor 라벨이 Prometheus 선택 조건과 안 맞으면 Targets에 아예 안 보인다. 라벨에 사용자 ID나 요청 ID처럼 값의 종류가 무한한 것을 넣으면 시계열이 폭증한다(카디널리티 문제). Counter의 절대값을 그대로 그래프로 그리면 의미를 읽기 어렵고, 그럴 때는 `rate`를 쓴다. 기본 비밀번호 그대로 Grafana를 외부에 공개하거나 모든 지표에 알림을 거는 것도 피한다.

## 다음은 Loki와 대시보드

Prometheus는 `/metrics`를 pull로 가져와 저장하고 PromQL로 조회한다. kube-prometheus-stack은 Operator, Prometheus, Alertmanager, Grafana, exporter를 한 번에 설치하니 PVC와 비밀 값 관리를 챙긴다. 앱은 ServiceMonitor로 등록하고 알림은 PrometheusRule과 Alertmanager로 보낸다. 다음 글에서는 로그를 수집하는 Loki와 대시보드 구성을 다룬다.

## 참고 자료

- [Prometheus overview](https://prometheus.io/docs/introduction/overview/) / [Data model](https://prometheus.io/docs/concepts/data_model/) / [Metric types](https://prometheus.io/docs/concepts/metric_types/)
- [Alerting rules](https://prometheus.io/docs/prometheus/latest/configuration/alerting_rules/)
- [Prometheus Operator - Introduction](https://prometheus-operator.dev/docs/getting-started/introduction/)
- [kube-prometheus-stack chart (prometheus-community/helm-charts)](https://github.com/prometheus-community/helm-charts/tree/main/charts/kube-prometheus-stack)
- 수업 자료: `1단계_Prometheus__Grafana_스택_설치_(kube-prometheus-stack).pdf`, `통합_메트릭_대시보드_구축_실습.pdf`, `cluster_vs_instance.pdf`, `그라파나_모니터링_자동_생성하기.pdf`, `terraform-moniroting-alb-eks-main.zip`
