# High Latency Runbook

## Severity
Warning

## What this alert means
The 95th-percentile response time for `orders-api` or `catalog-api` has exceeded 400ms. This means 1 in 20 users is waiting more than 400ms for a response — slow enough to visibly hurt the COMET checkout and catalog-browsing experience and signal something is wrong under the hood.

## Immediate triage (do this first, takes < 2 minutes)
1. `kubectl top pods -n comet` — check if any pod is at or near CPU/memory limits (a throttled pod = slow pod)
2. `kubectl get hpa -n comet` — check if the HPA is scaled to max replicas and can't add more capacity
3. `kubectl logs -n comet -l app=orders-api --tail=50 --since=5m | grep -i "slow\|timeout\|query\|ms"` — scan logs for slow query warnings or timeout messages

## Common causes
- **CPU throttling on the pod:** The pod's CPU limit is too low; Kubernetes is throttling it, which slows every operation.
- **Slow database query:** A missing index, a N+1 query, or a table lock is causing individual DB calls to take hundreds of milliseconds.
- **Insufficient replicas under load:** Traffic has grown but the HPA hasn't scaled fast enough, so each pod is handling too many concurrent requests.

## Remediation

### If CPU throttling is the cause:
```bash
# See current resource limits
kubectl describe deployment orders-api -n comet | grep -A6 "Limits\|Requests"

# Patch the deployment to raise the CPU limit temporarily
kubectl set resources deployment/orders-api -n comet \
  --limits=cpu=500m,memory=512Mi \
  --requests=cpu=250m,memory=256Mi

# Confirm pods roll out with new limits
kubectl rollout status deployment/orders-api -n comet
```

### If slow database query is the cause:
```bash
# Connect to RDS via bastion and run pg_stat_statements to find slow queries
# First, SSH to bastion (get IP from Terraform remote state output)
ssh -i ~/.ssh/your-key.pem ec2-user@$(terraform output -raw bastion_public_ip 2>/dev/null || echo "<bastion-ip>")

# Then from bastion, connect to RDS
psql -h <db_endpoint_from_tf_state> -U comet_user -d comet_db \
  -c "SELECT query, mean_exec_time, calls FROM pg_stat_statements ORDER BY mean_exec_time DESC LIMIT 10;"
```

### If insufficient replicas under load:
```bash
# Manually scale up while the HPA catches up or you investigate
kubectl scale deployment/orders-api -n comet --replicas=5

# Check current HPA state and why it may not be scaling
kubectl describe hpa orders-api -n comet

# Review HPA config — raise max if needed (then update the YAML in source control)
kubectl get hpa orders-api -n comet -o yaml
```

## Escalate if
- p95 latency exceeds 2 seconds — users are abandoning requests and the platform is effectively degraded.
- Latency is high but CPU and DB look fine — a network issue or external API dependency may require infra-team involvement.
- HPA is stuck at max and adding replicas doesn't reduce latency — you may be hitting an RDS connection limit.

## Related alerts
- `HPAMaxReplicas` — fires when the HPA is capped and can't add more pods, which prevents latency from recovering
- `HighCPU` — often the root cause of latency; fires together when pods are throttled

## Prevention
- Set CPU requests accurately based on load-test data — under-requesting CPU is the most common cause of throttling.
- Add slow-query logging to the Node.js services (`pg` library supports `query` event listeners) so slow queries are visible in Prometheus before they become an alert.
