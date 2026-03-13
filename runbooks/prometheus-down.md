# Prometheus Down Runbook

## Severity
Critical

## What this alert means
The Prometheus instance in the `monitoring` namespace is not responding to scrape requests or its pod is not running. When Prometheus is down, all other alerts stop firing — you are flying blind. Any ongoing incident will not generate alerts, and Grafana dashboards will show "No data."

## Immediate triage (do this first, takes < 2 minutes)
1. `kubectl get pods -n monitoring` — check if the Prometheus pod is Running, Pending, or CrashLoopBackOff
2. `kubectl logs -n monitoring -l app=prometheus --tail=50` — look for startup errors or configuration parse failures
3. `kubectl get pvc -n monitoring` — check if Prometheus's storage PVC is still Bound (if it lost its data volume, it can't start)

## Common causes
- **Pod OOMKilled:** Prometheus stores a lot of time-series data in memory; if the memory limit is too low, the kernel kills it.
- **Corrupt or full TSDB (time-series database):** The data directory on the PVC ran out of space or a WAL (write-ahead log) was corrupted during an unclean shutdown.
- **Config map parse error after a change:** Someone edited the Prometheus ConfigMap with a syntax error in the scrape config; Prometheus refuses to start.

## Remediation

### If OOMKilled:
```bash
# Confirm OOMKill
kubectl describe pod -n monitoring $(kubectl get pods -n monitoring -l app=prometheus -o name | head -1) \
  | grep -i "OOMKilled\|Exit Code\|Last State"

# Raise the memory limit in the Prometheus deployment/StatefulSet
kubectl set resources statefulset/prometheus -n monitoring \
  --limits=memory=2Gi \
  --requests=memory=1Gi

# If using Helm (kube-prometheus-stack), patch via values override instead
helm upgrade prometheus-stack prometheus-community/kube-prometheus-stack \
  -n monitoring \
  --reuse-values \
  --set prometheus.prometheusSpec.resources.limits.memory=2Gi
```

### If corrupt or full TSDB:
```bash
# Check PVC usage
kubectl exec -n monitoring \
  $(kubectl get pods -n monitoring -l app=prometheus -o jsonpath='{.items[0].metadata.name}') \
  -- df -h /prometheus

# If full, delete old data blocks (WAL only — not the entire directory)
kubectl exec -n monitoring \
  $(kubectl get pods -n monitoring -l app=prometheus -o jsonpath='{.items[0].metadata.name}') \
  -- sh -c "ls -lt /prometheus/ | head -20"

# As a last resort on minikube, delete the pod to trigger a fresh start
# WARNING: this loses recent metrics history
kubectl delete pod -n monitoring \
  $(kubectl get pods -n monitoring -l app=prometheus -o jsonpath='{.items[0].metadata.name}')
```

### If ConfigMap parse error:
```bash
# Check the exact error in the logs
kubectl logs -n monitoring -l app=prometheus --tail=100 | grep -i "error\|invalid\|failed"

# View the current scrape config
kubectl get configmap prometheus-config -n monitoring -o yaml

# Fix the YAML syntax error in the ConfigMap
kubectl edit configmap prometheus-config -n monitoring

# Force Prometheus to reload the config (send SIGHUP) without restarting
kubectl exec -n monitoring \
  $(kubectl get pods -n monitoring -l app=prometheus -o jsonpath='{.items[0].metadata.name}') \
  -- kill -HUP 1
```

## Escalate if
- Prometheus has been down for more than 15 minutes — any alerts that were firing before it went down are now silently ongoing with no notification.
- The PVC is corrupted and cannot be recovered — you need to decide whether to restore from a Thanos/backup snapshot or accept a gap in metrics history.
- Multiple monitoring-namespace pods are down simultaneously — this may be a node failure affecting the monitoring node, not just Prometheus.

## Related alerts
- This alert IS the monitoring system — when it fires, assume all other alerts are unreliable until Prometheus is back.
- Check Alertmanager independently: `kubectl get pods -n monitoring -l app=alertmanager`

## Prevention
- Set Prometheus memory limits with generous headroom (2x the observed steady-state usage) — running out of memory is the #1 cause of Prometheus going down.
- Set retention time (`--storage.tsdb.retention.time=15d`) and storage size limits (`--storage.tsdb.retention.size=10GB`) to prevent the disk from filling up silently.
