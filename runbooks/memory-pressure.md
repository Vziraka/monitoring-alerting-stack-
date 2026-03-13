# Memory Pressure Runbook

## Severity
Warning

## What this alert means
One or more pods in the `comet` namespace are using more than 80% of their configured memory limit. When a pod hits 100%, the Linux kernel OOMKills the process (exit code 137) and Kubernetes restarts it. At 80%, you have a narrow window to act before the pod crashes and drops in-flight requests.

## Immediate triage (do this first, takes < 2 minutes)
1. `kubectl top pods -n comet` — identify which pods are near their memory limit and how close they are
2. `kubectl describe pod -n comet <high-memory-pod-name>` — check `Limits`, `Requests`, and `Last State` — if `Last State` shows `OOMKilled`, this has already happened once
3. `kubectl logs -n comet <high-memory-pod-name> --tail=50 --since=5m` — look for signs of a memory leak: large payloads being loaded, unclosed streams, or cache growing unbounded

## Common causes
- **Memory leak in application code:** Objects are being created but never garbage collected — common in Node.js with event listeners that aren't removed, or caches without size limits.
- **Limits set too low for actual workload:** The initial resource limits were guesses and the real workload requires more memory — especially common after adding new features.
- **Large request payloads being held in memory:** A bulk import endpoint or a large catalog query is loading thousands of rows into memory at once without streaming.

## Remediation

### If memory leak (usage grows steadily over time with normal traffic):
```bash
# Get a heap snapshot from the Node.js process to identify the leak
# First, make sure the app exposes a /heap-snapshot endpoint (add if not present)
kubectl port-forward -n comet deployment/orders-api 3000:3000

# From another terminal, trigger heap snapshot
curl http://localhost:3000/heap-snapshot -o heap-$(date +%s).heapsnapshot

# Immediate relief: restart the leaking pods to free memory
kubectl rollout restart deployment/orders-api -n comet

# Watch memory return to baseline after restart
kubectl top pods -n comet -w
```

### If limits set too low (usage is stable but always near the ceiling):
```bash
# Check current limits
kubectl describe deployment orders-api -n comet | grep -A5 "Limits:\|Requests:"

# Raise limits (do this in the YAML too — this is a temporary patch)
kubectl set resources deployment/orders-api -n comet \
  --limits=cpu=500m,memory=1Gi \
  --requests=cpu=250m,memory=512Mi

kubectl set resources deployment/catalog-api -n comet \
  --limits=cpu=500m,memory=1Gi \
  --requests=cpu=250m,memory=512Mi

# Confirm new limits applied
kubectl rollout status deployment/orders-api -n comet
```

### If large payload being held in memory (usage spikes during specific requests):
```bash
# Identify which endpoint causes the spike via Prometheus
# Query in Grafana or via Prometheus UI:
# process_resident_memory_bytes{namespace="comet"} — watch which pod spikes

# Temporarily add a replica to distribute load while the code fix is developed
kubectl scale deployment/orders-api -n comet --replicas=4

# If a specific bulk operation is the cause, rate-limit it at the nginx/ingress level
kubectl annotate ingress comet-ingress -n comet \
  nginx.ingress.kubernetes.io/limit-rps="5"
```

## Escalate if
- Memory is at 95%+ and rising — an OOMKill is imminent; wake up the on-call engineer before the crash, not after.
- Memory usage returns to near-limit within 5 minutes after a pod restart — the leak is severe and may be an active issue in production code that needs a hotfix deploy.
- Memory pressure is on the node level (not just pods) — all new pods will fail to schedule; escalate to add node capacity.

## Related alerts
- `PodCrashLoop` — is the next step after OOMKill; memory pressure is the warning before the crash
- `HPAMaxReplicas` — if you scale up replicas to reduce per-pod memory, you may hit the HPA ceiling

## Prevention
- Configure Node.js `--max-old-space-size` to match the container memory limit (e.g., if limit is 512Mi, set `--max-old-space-size=450`) so Node.js garbage-collects aggressively before the kernel OOMKills it.
- Add `/metrics` endpoint with `process_heap_used_bytes` and set a Prometheus alert at 70% of limit so you have time to react.
