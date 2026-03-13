# Deployment Rollout Stuck Runbook

## Severity
Warning

## What this alert means
A Kubernetes deployment rollout for `orders-api` or `catalog-api` has been in progress for more than 10 minutes without completing. This typically means the new pods are being created but never becoming Ready — they keep failing their readiness or liveness probes. During a stuck rollout, Kubernetes keeps the old pods running, so the current version of the service is still live, but your deployment pipeline is blocked.

## Immediate triage (do this first, takes < 2 minutes)
1. `kubectl rollout status deployment/orders-api -n comet` — confirm the rollout is actually stuck (it will hang waiting)
2. `kubectl get pods -n comet` — identify new pods (they'll have a newer creation timestamp) and check their status
3. `kubectl describe pod -n comet <new-pod-name>` — read the `Events` section at the bottom for probe failure messages or image pull errors

## Common causes
- **Readiness probe failing:** The new version of the app starts but doesn't pass the `/health` readiness check — either it has a bug, it can't reach the DB, or the probe timeout is too aggressive.
- **Image pull failure:** The new Docker image tag doesn't exist in ECR, or the pod's IAM role doesn't have permission to pull from the ECR repo.
- **Insufficient cluster resources:** The new pods are stuck Pending because there's no CPU/memory available to schedule them alongside the old pods during the rolling update.

## Remediation

### If readiness probe is failing:
```bash
# See exactly which probe check is failing and what the error is
kubectl describe pod -n comet <new-pod-name> | grep -A10 "Liveness\|Readiness\|Events"

# Get logs from the new pod to see what the app is doing
kubectl logs -n comet <new-pod-name> --tail=100

# If it's a bug in the new version, abort the rollout immediately
# This leaves the old pods running and cancels the new deployment
kubectl rollout undo deployment/orders-api -n comet

# Verify the rollback completed and old pods are healthy
kubectl rollout status deployment/orders-api -n comet
kubectl get pods -n comet
```

### If image pull failure:
```bash
# Confirm the error is ImagePullBackOff or ErrImagePull
kubectl get pods -n comet | grep -E "ImagePull|ErrImage"

# Check what image tag is being requested
kubectl get deployment orders-api -n comet \
  -o jsonpath='{.spec.template.spec.containers[0].image}'

# Verify that tag exists in ECR
aws ecr describe-images \
  --repository-name orders-api \
  --region us-east-1 \
  --query 'imageDetails[*].[imageTags[0],imagePushedAt]' \
  --output table | sort -k2 | tail -10

# If the tag doesn't exist, the CI/CD pipeline failed to push — check GitHub Actions
# Fix: roll back to a known-good tag
kubectl set image deployment/orders-api -n comet \
  orders-api=<ecr-repo-url>/orders-api:<last-known-good-tag>
```

### If insufficient cluster resources (pods stuck Pending during rollout):
```bash
# Check how many pods the rollout is trying to create simultaneously
kubectl describe deployment orders-api -n comet | grep -A3 "RollingUpdateStrategy"

# Reduce maxSurge so the rollout doesn't need to run new + old pods at the same time
kubectl patch deployment orders-api -n comet \
  --patch '{"spec":{"strategy":{"rollingUpdate":{"maxSurge":1,"maxUnavailable":0}}}}'

# Check node capacity
kubectl describe nodes | grep -A5 "Allocated resources"

# If nodes are truly full, add capacity (see PodStuckPending runbook)
# Then resume the rollout
kubectl rollout resume deployment/orders-api -n comet
```

## Escalate if
- The rollout has been stuck for more than 30 minutes — the deployment pipeline is fully blocked, preventing any further releases including emergency hotfixes.
- The old pods are also starting to fail during the stuck rollout — this means you're heading toward a full outage, not just a blocked deploy.
- The image pull is failing because of an IAM/ECR permission error and you can't determine why — the CI/CD pipeline's IAM role may have been changed; escalate to the infra team.

## Related alerts
- `PodCrashLoop` — new pods that crash-loop will cause the rollout to stick, because Kubernetes won't proceed when new pods aren't healthy
- `PodStuckPending` — if new pods can't schedule, the rollout stalls at the scheduling step

## Prevention
- Set `progressDeadlineSeconds: 600` on all deployments — Kubernetes will automatically mark the rollout as failed if it doesn't complete in 10 minutes, giving you a clear failure signal rather than a silent stuck state.
- Test your Docker images locally before pushing to ECR — a failing health check that passes locally is a sign the readiness probe is checking the wrong endpoint or port.
