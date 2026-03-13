# High Error Rate Runbook

## Severity
Critical

## What this alert means
More than 5% of HTTP requests to `orders-api` or `catalog-api` are returning 5xx errors. At this rate, COMET customers are actively failing to place orders or browse the catalog — revenue and trust are at risk every minute this persists.

## Immediate triage (do this first, takes < 2 minutes)
1. `kubectl get pods -n comet` — identify which pods are Running vs CrashLoopBackOff/Error
2. `kubectl logs -n comet -l app=orders-api --tail=50 --since=5m` — look for stack traces or repeated error messages
3. `kubectl top pods -n comet` — check if a pod is saturated on CPU/memory before diving deeper

## Common causes
- **Unhandled exception in application code:** A bad deploy introduced a code path that throws on common requests (e.g., missing env var, broken DB query).
- **Downstream dependency failure:** The service is healthy but PostgreSQL RDS or an upstream API is timing out, causing cascading 500s.
- **Pod in partial crash state:** Pod is Running but one worker process inside it has died; the pod hasn't restarted yet but is failing requests.

## Remediation

### If unhandled exception in application code:
```bash
# Pull full logs for the affected service
kubectl logs -n comet -l app=orders-api --tail=200 --since=15m

# Check recent deployments — did this start after a rollout?
kubectl rollout history deployment/orders-api -n comet

# Roll back to the last known good version
kubectl rollout undo deployment/orders-api -n comet

# Confirm rollback is complete
kubectl rollout status deployment/orders-api -n comet
```

### If downstream dependency failure (DB or external API):
```bash
# Exec into a running pod and test the DB connection
kubectl exec -it -n comet deployment/orders-api -- \
  node -e "const { Pool } = require('pg'); const p = new Pool(); p.query('SELECT 1').then(() => console.log('DB OK')).catch(e => console.error(e))"

# Check RDS instance status in AWS
aws rds describe-db-instances \
  --region us-east-1 \
  --query 'DBInstances[*].[DBInstanceIdentifier,DBInstanceStatus]' \
  --output table

# If RDS is the issue, check recent events
aws rds describe-events \
  --region us-east-1 \
  --duration 60 \
  --output table
```

### If pod is in a partial crash state:
```bash
# Force a rolling restart without changing the image
kubectl rollout restart deployment/orders-api -n comet
kubectl rollout restart deployment/catalog-api -n comet

# Watch pods come back up
kubectl get pods -n comet -w
```

## Escalate if
- Error rate stays above 5% for more than 10 minutes after a rollback — the issue may be in infrastructure, not code.
- Logs show authentication errors or unexpected data access patterns — this may be a security incident, not a bug.
- RDS is showing `storage-full` or `failed` status — risk of data loss, escalate to the data team immediately.

## Related alerts
- `DatabaseConnectionFailure` — often fires at the same time when the root cause is RDS
- `PodCrashLoop` — if pods are restarting, error rate will spike with them

## Prevention
- Add readiness probes that actually test DB connectivity, not just process health — a pod that can't reach the DB should be pulled from the load balancer automatically.
- Set up canary deployments so new code gets 5% of traffic first before a full rollout.
