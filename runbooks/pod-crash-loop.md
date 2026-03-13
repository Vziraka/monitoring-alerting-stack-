# Pod CrashLoop Runbook

## Severity
Critical

## What this alert means
A pod in the `comet` namespace has restarted more than 3 times in the last 15 minutes. Kubernetes keeps restarting it automatically, but it keeps dying — this is a crash loop. Any pod in this state is not reliably serving traffic, and if multiple replicas are affected, the service is down.

## Immediate triage (do this first, takes < 2 minutes)
1. `kubectl get pods -n comet` — identify which pod(s) show `CrashLoopBackOff` or high restart count in the RESTARTS column
2. `kubectl logs -n comet <crashing-pod-name> --previous` — read the logs from the last crash (the `--previous` flag is critical — the current container is already dead)
3. `kubectl describe pod -n comet <crashing-pod-name>` — look at the `Last State`, `Exit Code`, and `Events` sections at the bottom

## Common causes
- **Missing or wrong environment variable:** The app starts, tries to read a required env var (DB connection string, API key), gets `undefined`, and throws on startup before it can accept traffic.
- **Bad deploy — code error on boot:** A recent deployment introduced a syntax error or a module that fails to import, so the process exits immediately on start.
- **OOMKilled (out of memory):** The pod's memory limit is too low; Node.js exceeds it, the kernel kills the process (exit code 137), and it restarts in a loop.

## Remediation

### If missing environment variable:
```bash
# Read the crash logs — look for "Cannot read property of undefined", "ECONNREFUSED", or "env var not set"
kubectl logs -n comet <crashing-pod-name> --previous

# Check what env vars the pod actually has
kubectl exec -n comet <running-pod-name> -- env | sort

# Compare to what the deployment spec defines
kubectl get deployment orders-api -n comet -o jsonpath='{.spec.template.spec.containers[0].env}' | python3 -m json.tool

# If a secret is missing, verify the secret exists in the namespace
kubectl get secrets -n comet

# Recreate the secret if needed (never hardcode — get value from AWS Secrets Manager)
aws secretsmanager get-secret-value \
  --secret-id comet/orders-api/db-password \
  --region us-east-1 \
  --query SecretString --output text
```

### If bad deploy (code crash on boot):
```bash
# Identify when the bad deploy happened
kubectl rollout history deployment/orders-api -n comet

# Roll back to the previous known-good image immediately
kubectl rollout undo deployment/orders-api -n comet

# Watch the rollback complete
kubectl rollout status deployment/orders-api -n comet --timeout=120s

# Verify restart count drops
kubectl get pods -n comet -w
```

### If OOMKilled (exit code 137):
```bash
# Confirm OOMKill is the cause
kubectl describe pod -n comet <pod-name> | grep -i "OOMKilled\|Exit Code\|Last State"

# Temporarily raise the memory limit to stop the loop
kubectl set resources deployment/orders-api -n comet \
  --limits=cpu=500m,memory=1Gi \
  --requests=cpu=250m,memory=512Mi

# Update the deployment YAML in source control to match — don't leave a drift
```

## Escalate if
- All replicas of a service are crash-looping simultaneously — the service is completely down, treat as a P1 outage.
- Exit code is something unusual (e.g., code 1 with no logs) and the previous logs are empty — the container may be failing before the logger initializes; pull the image locally and test manually.
- Crash loops started after a secret rotation — the app may be reading stale credentials; involve whoever rotated the secrets.

## Related alerts
- `HighErrorRate` — spikes whenever pods are restarting, because in-flight requests are dropped
- `DeploymentRolloutStuck` — may fire alongside this if the new pods never become healthy

## Prevention
- Add a startup probe (separate from liveness/readiness) that validates required env vars exist before Kubernetes marks the pod ready — fail fast and clearly rather than crashing silently.
- Set memory limits based on actual profiled usage with 50% headroom — not guesses.
