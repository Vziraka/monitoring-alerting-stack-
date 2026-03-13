# Pod Stuck Pending Runbook

## Severity
Warning

## What this alert means
One or more pods in the `comet` namespace have been in `Pending` state for more than 5 minutes. A Pending pod is not running — it hasn't been scheduled to a node yet. This means capacity is short and the platform may be under-resourced to handle current load.

## Immediate triage (do this first, takes < 2 minutes)
1. `kubectl get pods -n comet` — confirm which pods are Pending and how long they've been waiting
2. `kubectl describe pod -n comet <pending-pod-name>` — scroll to the `Events` section at the bottom; the scheduler error message is there
3. `kubectl describe nodes` — check `Allocatable` vs `Requests` for CPU and memory to see if nodes are full

## Common causes
- **Insufficient CPU or memory on all nodes:** Every pod on every node is using enough resources that the scheduler cannot fit the new pod. This is the most common cause.
- **Node selector or affinity mismatch:** The deployment has a `nodeSelector` or affinity rule that no current node satisfies (e.g., a label that doesn't exist on any node).
- **PersistentVolumeClaim not bound:** If the pod needs a PVC and none is available or the storage class can't provision one, the pod waits forever.

## Remediation

### If insufficient CPU/memory on nodes:
```bash
# See total allocatable resources per node vs what's requested
kubectl describe nodes | grep -A5 "Allocatable:\|Allocated resources"

# On minikube, add more memory/CPU (requires a restart)
minikube stop
minikube start --cpus=4 --memory=8192

# On EKS, scale up the node group
aws autoscaling set-desired-capacity \
  --auto-scaling-group-name <node-group-asg-name> \
  --desired-capacity 3 \
  --region us-east-1

# Alternatively, remove a non-critical deployment to free space
kubectl scale deployment/some-non-critical-app -n comet --replicas=0
```

### If node selector or affinity mismatch:
```bash
# Check what the pod is requesting
kubectl get pod -n comet <pending-pod-name> -o jsonpath='{.spec.nodeSelector}'
kubectl get pod -n comet <pending-pod-name> -o jsonpath='{.spec.affinity}' | python3 -m json.tool

# List node labels to compare
kubectl get nodes --show-labels

# If a label is wrong, patch the node to add it (minikube scenario)
kubectl label node minikube <expected-label-key>=<expected-label-value>

# Or fix the deployment spec to remove/correct the nodeSelector
kubectl edit deployment orders-api -n comet
```

### If PersistentVolumeClaim not bound:
```bash
# Check PVC status
kubectl get pvc -n comet

# Describe the stuck PVC for error details
kubectl describe pvc -n comet <pvc-name>

# On minikube, the standard storage class should auto-provision; verify it exists
kubectl get storageclass

# If the storage class is missing, re-apply the default
kubectl apply -f https://raw.githubusercontent.com/rancher/local-path-provisioner/master/deploy/local-path-storage.yaml
```

## Escalate if
- Pods have been Pending for more than 30 minutes and adding node capacity does not resolve it — there may be a quota, IAM, or networking issue that requires infra-team involvement.
- All pods across all services are Pending simultaneously — the cluster control plane may be degraded.
- On EKS, the node group won't scale — check AWS Service Quotas and escalate if you're hitting an EC2 limit.

## Related alerts
- `HPAMaxReplicas` — often triggers Pending pods because the HPA is creating new pods that can't be scheduled
- `HighCPU` — the load pressure that often causes the HPA to request more pods in the first place

## Prevention
- Set resource requests accurately — over-requesting CPU/memory on every pod is the main reason nodes fill up faster than expected.
- Configure Cluster Autoscaler on EKS so nodes scale automatically before Pending pods accumulate.
