# HPA Max Replicas Runbook

## Severity
Warning

## What this alert means
The Horizontal Pod Autoscaler for `orders-api` or `catalog-api` has scaled to its configured maximum replica count and is still seeing high CPU or memory. This means the auto-scaler has hit its ceiling and cannot add more pods — the only way to absorb more load is manual intervention. Latency is likely degrading right now.

## Immediate triage (do this first, takes < 2 minutes)
1. `kubectl get hpa -n comet` — see current replicas vs max replicas and the metric that's driving the scale (CPU %, memory %)
2. `kubectl top pods -n comet` — confirm pods are actually saturated, not that the HPA is misfiring
3. `kubectl get pods -n comet` — check if any of the max-replica pods are Pending (can't schedule) vs Running (running but still under load)

## Common causes
- **Legitimate traffic surge:** More users than expected are hitting COMET; the HPA ceiling was set for normal load, not peak load.
- **Max replicas configured too conservatively:** The HPA `maxReplicas` was set low (e.g., 3) during initial setup and was never updated after load testing.
- **Nodes are full — new pods are Pending:** The HPA is trying to scale past max but can't because there are no nodes to schedule on; or the current max was set to match the cluster capacity at setup time.

## Remediation

### If legitimate traffic surge (raise the ceiling temporarily):
```bash
# Check current HPA configuration
kubectl describe hpa orders-api -n comet

# Temporarily increase max replicas to handle the surge
kubectl patch hpa orders-api -n comet \
  --patch '{"spec":{"maxReplicas":10}}'

kubectl patch hpa catalog-api -n comet \
  --patch '{"spec":{"maxReplicas":10}}'

# Watch the HPA scale up and metrics stabilize
kubectl get hpa -n comet -w

# After the incident, update maxReplicas in your HPA YAML in source control
```

### If max replicas was set too low (permanent fix needed):
```bash
# Get the current full HPA spec to understand the scaling policy
kubectl get hpa orders-api -n comet -o yaml

# Edit the HPA to raise the ceiling permanently
kubectl edit hpa orders-api -n comet
# Change spec.maxReplicas to a higher value, e.g., 10

# Apply the same change in the source-controlled YAML file before closing the incident
# File: k8s/orders-api/hpa.yaml or monitoring-alerting-stack/k8s/hpa.yaml
```

### If pods are Pending because nodes are full:
```bash
# Confirm pods are Pending, not Running
kubectl get pods -n comet | grep Pending

# On minikube — increase resource allocation (requires restart)
minikube stop
minikube start --cpus=6 --memory=12288

# On EKS — scale the node group up immediately
aws autoscaling set-desired-capacity \
  --auto-scaling-group-name <eks-node-group-asg-name> \
  --desired-capacity 4 \
  --region us-east-1

# Verify new nodes join the cluster
kubectl get nodes -w
```

## Escalate if
- HPA is at max and you've raised it, but CPU/memory still isn't dropping after 10 minutes — something other than replica count is the constraint (e.g., a single slow DB query is blocking all pods).
- Raising the node count in EKS is hitting an AWS EC2 quota limit — you need to request a quota increase through the AWS console or via support.
- All services are at max replicas simultaneously — this suggests a platform-wide traffic event or a cascading failure, not a single-service issue.

## Related alerts
- `HighCPU` — the metric that usually drives HPA to max in the first place
- `PodStuckPending` — fires when HPA creates new pods that can't be scheduled due to node capacity

## Prevention
- Run quarterly load tests and set `maxReplicas` to 2x the replica count needed to handle peak load in the load test — this gives you a safety buffer.
- On EKS, enable Cluster Autoscaler so node capacity scales with pod demand; don't let node count be a fixed ceiling.
