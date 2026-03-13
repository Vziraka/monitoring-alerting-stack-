# monitoring-alerting-stack

**Project 5 of 7 — COMET B2B Procurement Platform**

Full observability stack for the COMET microservices platform. Prometheus collects metrics, Grafana visualizes them, Alertmanager routes alerts to Slack, and an AI anomaly detector (Claude Haiku) scans for problems every 5 minutes.

---

## What It Does

| Component | Purpose |
|-----------|---------|
| **kube-prometheus-stack** | Prometheus + Grafana + Alertmanager, all in one Helm chart |
| **prom-client** | Adds `/metrics` endpoint to orders-api and catalog-api (RED method) |
| **ServiceMonitors** | Tells Prometheus which services to scrape |
| **PrometheusRules** | Alerting rules (error rate, latency, CPU, crash loops) |
| **Alertmanager → Slack** | Routes firing alerts to #comet-alerts Slack channel |
| **AI Anomaly Detector** | CronJob every 5 min: Prometheus → Claude Haiku → Slack if anomaly found |
| **Runbooks** | 10 incident response guides for common failure modes |
| **Grafana Dashboards** | RED (Rate/Errors/Duration) + USE (CPU/Memory/Restarts) |

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    K8s cluster (minikube)                        │
│                                                                  │
│  namespace: comet              namespace: monitoring             │
│  ┌──────────────┐              ┌──────────────────────────┐     │
│  │  orders-api  │◄─scrape──────│       Prometheus         │     │
│  │  /metrics    │              │  (kube-prometheus-stack)  │     │
│  └──────────────┘              └──────────┬───────────────┘     │
│  ┌──────────────┐                         │ metrics             │
│  │  catalog-api │◄─scrape──────────────   │                     │
│  │  /metrics    │              ┌──────────▼───────────────┐     │
│  └──────────────┘              │         Grafana           │     │
│                                │  RED dashboard            │     │
│  ┌──────────────────────┐      │  USE dashboard            │     │
│  │  anomaly-detector    │      └──────────────────────────┘     │
│  │  CronJob (every 5m)  │                                       │
│  │  Prometheus → Claude │      ┌──────────────────────────┐     │
│  │  → Slack if anomaly  │      │      Alertmanager         │     │
│  └──────────────────────┘      │  PrometheusRules → Slack  │     │
│                                └──────────────────────────┘     │
└─────────────────────────────────────────────────────────────────┘
                                          │
                                    Slack #comet-alerts
```

---

## Prerequisites

- minikube running: `minikube status`
- COMET services deployed: `kubectl get pods -n comet`
- Helm installed: `helm version`
- AWS credentials active (for ECR push in anomaly detector)
- Slack incoming webhook URL
- Anthropic API key

---

## Deploy — In Order

### Step 1: Install kube-prometheus-stack

```powershell
helm repo add prometheus-community https://prometheus-community.github.io/helm-charts
helm repo update
helm install kube-prometheus-stack prometheus-community/kube-prometheus-stack `
  --namespace monitoring `
  --create-namespace `
  --values helm/values/kube-prometheus-stack-values.yaml `
  --wait
```

Verify: `kubectl get pods -n monitoring` — all pods should be `Running`.

### Step 2: Create Alertmanager Slack secret

```powershell
$env:SLACK_WEBHOOK_URL="https://hooks.slack.com/services/YOUR/WEBHOOK"
kubectl create secret generic alertmanager-slack `
  --namespace monitoring `
  --from-literal=slack_webhook_url="$env:SLACK_WEBHOOK_URL"
```

### Step 3: Upgrade Helm to apply Alertmanager config

```powershell
helm upgrade kube-prometheus-stack prometheus-community/kube-prometheus-stack `
  --namespace monitoring `
  --values helm/values/kube-prometheus-stack-values.yaml `
  --set "alertmanager.alertmanagerSpec.secrets[0]=alertmanager-slack"
```

### Step 4: Apply ServiceMonitors and alerting rules

```powershell
kubectl apply -f k8s/service-monitors/
kubectl apply -f k8s/alerting-rules/comet-alerts.yaml
```

### Step 5: Rebuild and redeploy instrumented COMET services

From the `k8s-microservices/` repo, install prom-client and rebuild:

```powershell
# Build inside minikube's Docker daemon
minikube docker-env --shell powershell | Invoke-Expression

cd services/orders-api; npm install; cd ../..
cd services/catalog-api; npm install; cd ../..

docker build -t orders-api:metrics services/orders-api/
docker build -t catalog-api:metrics services/catalog-api/

kubectl rollout restart deployment/orders-api
kubectl rollout restart deployment/catalog-api
kubectl rollout status deployment/orders-api
```

### Step 6: Import Grafana dashboards

```bash
minikube service kube-prometheus-stack-grafana -n monitoring
```

Login: `admin` / `comet-grafana-admin`

Dashboards → Import → Upload JSON → select each file from `dashboards/`:
- `comet-red-dashboard.json`
- `comet-use-dashboard.json`

### Step 7: Deploy the AI anomaly detector

```powershell
# Create the K8s secret
$env:ANTHROPIC_API_KEY="your-key"
$env:SLACK_WEBHOOK_URL="your-webhook"
kubectl create secret generic anomaly-detector-secrets `
  --namespace default `
  --from-literal=ANTHROPIC_API_KEY="$env:ANTHROPIC_API_KEY" `
  --from-literal=SLACK_WEBHOOK_URL="$env:SLACK_WEBHOOK_URL"

# Build and push to ECR
$ACCOUNT_ID = aws sts get-caller-identity --query Account --output text
aws ecr create-repository --repository-name anomaly-detector --region us-east-1

minikube docker-env --shell powershell | Invoke-Expression
docker build -t anomaly-detector:latest anomaly-detector/

aws ecr get-login-password --region us-east-1 | `
  docker login --username AWS --password-stdin `
  "$ACCOUNT_ID.dkr.ecr.us-east-1.amazonaws.com"

docker tag anomaly-detector:latest `
  "$ACCOUNT_ID.dkr.ecr.us-east-1.amazonaws.com/anomaly-detector:latest"
docker push `
  "$ACCOUNT_ID.dkr.ecr.us-east-1.amazonaws.com/anomaly-detector:latest"

# Update CronJob with real account ID and deploy
(Get-Content k8s/anomaly-detector/cronjob.yaml) -replace 'ACCOUNT_ID', $ACCOUNT_ID | Set-Content k8s/anomaly-detector/cronjob.yaml
kubectl apply -f k8s/anomaly-detector/cronjob.yaml
```

---

## Access Dashboards

```bash
# Prometheus UI (explore metrics, check targets)
kubectl port-forward -n monitoring svc/kube-prometheus-stack-prometheus 9090:9090
# → http://localhost:9090

# Grafana (dashboards)
minikube service kube-prometheus-stack-grafana -n monitoring
# → opens in browser, login: admin / comet-grafana-admin

# Alertmanager (see active alerts, silences)
kubectl port-forward -n monitoring svc/kube-prometheus-stack-alertmanager 9093:9093
# → http://localhost:9093
```

---

## Test Alerts Manually

**Trigger high error rate** — send 400 responses:
```bash
kubectl port-forward -n comet svc/orders-api 3000:3000 &
# Hit a non-existent route repeatedly
for i in $(seq 1 100); do curl -s http://localhost:3000/nonexistent; done
```
Wait 2 minutes — `HighErrorRate` should fire in Prometheus → Alertmanager → Slack.

**Trigger crash loop** — kill the pod repeatedly:
```bash
kubectl delete pod -n comet -l app=orders-api
# K8s will restart it; if it keeps crashing, PodCrashLooping fires
```

**Manually run anomaly detector**:
```bash
kubectl create job --from=cronjob/anomaly-detector anomaly-detector-test -n comet
kubectl logs -n comet job/anomaly-detector-test -f
```

---

## How to Add a New Alert

1. Add a new rule block to [k8s/alerting-rules/comet-alerts.yaml](k8s/alerting-rules/comet-alerts.yaml)
2. `kubectl apply -f k8s/alerting-rules/comet-alerts.yaml`
3. Verify in Prometheus UI → Alerts
4. Write a runbook in `runbooks/` following the existing template

---

## AI Automation — Anomaly Detector

**How it works:**
1. CronJob fires every 5 minutes
2. Queries Prometheus for: error rate, p95 latency, CPU usage, pod restarts
3. Sends metrics to Claude Haiku with a structured prompt
4. Claude classifies as `CRITICAL`, `WARNING`, or `OK`
5. Posts to Slack only if CRITICAL or WARNING — avoids alert fatigue

**Code:** [anomaly-detector/src/index.js](anomaly-detector/src/index.js)

**Tests:**
```bash
cd anomaly-detector
npm install
npm test
```

---

## Metrics Explained

### RED Method (per service)
| Metric | PromQL | What it tells you |
|--------|--------|-------------------|
| Rate | `rate(http_requests_total[5m])` | How much traffic is hitting the service |
| Errors | `rate(http_errors_total[5m]) / rate(http_requests_total[5m])` | What % of requests are failing |
| Duration | `histogram_quantile(0.95, ...)` | How slow the slow requests are |

### USE Method (per pod)
| Metric | PromQL | What it tells you |
|--------|--------|-------------------|
| CPU Utilization | `rate(container_cpu_usage_seconds_total[5m])` | How hard the CPU is working |
| Memory Utilization | `container_memory_working_set_bytes` | How much RAM is in use |
| Saturation (restarts) | `increase(kube_pod_container_status_restarts_total[15m])` | Is anything crashing? |

---

## Runbooks

| Alert | Runbook |
|-------|---------|
| HighErrorRate | [runbooks/high-error-rate.md](runbooks/high-error-rate.md) |
| HighLatencyP95 | [runbooks/high-latency.md](runbooks/high-latency.md) |
| PodHighCPU | [runbooks/high-cpu.md](runbooks/high-cpu.md) |
| PodCrashLooping | [runbooks/pod-crash-loop.md](runbooks/pod-crash-loop.md) |
| PodStuckPending | [runbooks/pod-stuck-pending.md](runbooks/pod-stuck-pending.md) |
| (Prometheus down) | [runbooks/prometheus-down.md](runbooks/prometheus-down.md) |
| (DB connection) | [runbooks/database-connection-failure.md](runbooks/database-connection-failure.md) |
| PodHighMemory | [runbooks/memory-pressure.md](runbooks/memory-pressure.md) |
| (HPA at max) | [runbooks/hpa-max-replicas.md](runbooks/hpa-max-replicas.md) |
| (Deploy stuck) | [runbooks/deployment-rollout-stuck.md](runbooks/deployment-rollout-stuck.md) |

---

## Key Decisions

| Decision | Why |
|----------|-----|
| kube-prometheus-stack Helm chart | Single chart installs the entire stack + CRDs — no manual operator management |
| NodePort for Grafana on minikube | minikube doesn't have a cloud LoadBalancer; NodePort + `minikube service` is the local equivalent |
| `serviceMonitorSelector: {}` | Allows Prometheus to discover ServiceMonitors in any namespace — required because COMET runs in `comet` namespace, Prometheus in `monitoring` |
| Claude Haiku for anomaly detection | Fastest + cheapest model — this job runs every 5 min, Haiku's 2s response is fine |
| CronJob not Lambda | Everything is already on K8s; adding a Lambda for monitoring would split the operational model |
| Only alert on CRITICAL/WARNING | Sending OK messages to Slack creates alert fatigue — silence is the "all clear" signal |
