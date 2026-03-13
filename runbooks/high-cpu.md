# High CPU Runbook

## Severity
Warning

## What this alert means
CPU usage on one or more pods in the `comet` namespace has exceeded 80% of the pod's configured CPU limit. At this level, Kubernetes will begin throttling the pod's CPU, which directly translates to slower response times. Left unchecked, it will trigger a `HighLatency` alert.

## Immediate triage (do this first, takes < 2 minutes)
1. `kubectl top pods -n comet` — identify exactly which pod(s) are hot and how far over limit they are
2. `kubectl top nodes` — check if this is a node-level problem (node itself is saturated) vs a single pod
3. `kubectl logs -n comet <hot-pod-name> --tail=30 --since=3m` — look for a CPU-intensive loop, large payload processing, or repeated retry storms

## Common causes
- **Traffic spike:** A legitimate surge in orders or catalog browsing is consuming more CPU than the current replica count can handle.
- **Infinite loop or runaway process:** A bug in application code (e.g., a recursive function, a stuck retry loop) is consuming CPU even when traffic is normal.
- **Missing index causing full table scans:** The Node.js service itself looks idle but is waiting on the DB — the DB CPU is the real problem.

## Remediation

### If traffic spike (legitimate load):
```bash
# Scale up manually while HPA catches up
kubectl scale deployment/orders-api -n comet --replicas=5
kubectl scale deployment/catalog-api -n comet --replicas=5

# Check if the HPA has room to scale or is already at max
kubectl get hpa -n comet

# If HPA is at max, temporarily increase the ceiling
kubectl patch hpa orders-api -n comet \
  --patch '{"spec":{"maxReplicas":10}}'
```

### If runaway process / infinite loop:
```bash
# Get the specific pod name that is hot
kubectl get pods -n comet -o wide

# Exec in and check what process is burning CPU
kubectl exec -it -n comet <hot-pod-name> -- top -bn1 | head -20

# If the pod is stuck, delete it — the deployment will restart a healthy one
kubectl delete pod -n comet <hot-pod-name>

# Check the logs just before it dies for the runaway pattern
kubectl logs -n comet <hot-pod-name> --previous --tail=100
```

### If the node itself is saturated:
```bash
# Check node resource pressure
kubectl describe node <node-name> | grep -A10 "Conditions:\|Allocated resources"

# On EKS, check if the node group needs to scale
aws autoscaling describe-auto-scaling-groups \
  --region us-east-1 \
  --query 'AutoScalingGroups[*].[AutoScalingGroupName,DesiredCapacity,MaxSize]' \
  --output table

# Cordon the saturated node so no new pods land on it while you investigate
kubectl cordon <node-name>
```

## Escalate if
- CPU is above 80% on all pods simultaneously and adding replicas doesn't help — the node is saturated and you need a new node.
- CPU spike is happening with no corresponding traffic increase in Prometheus — this could be a cryptomining attack or a runaway process that needs security review.
- Deleting and restarting pods doesn't reduce CPU — escalate to the dev team for a code-level investigation.

## Related alerts
- `HighLatency` — almost always fires together with HighCPU once throttling begins
- `HPAMaxReplicas` — fires when the auto-scaler can't add more pods to absorb the load

## Prevention
- Run a load test monthly and set CPU requests/limits based on the p95 CPU usage under that load — guessing at limits is how you end up here.
- Add CPU-based HPA scaling rules, not just memory — CPU is the leading indicator for this platform.
