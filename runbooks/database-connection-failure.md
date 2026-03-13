# Database Connection Failure Runbook

## Severity
Critical

## What this alert means
`orders-api` or `catalog-api` cannot establish a connection to the PostgreSQL RDS instance. When DB connections fail, every request that touches the database returns an error — in COMET's case, that means orders cannot be written and the catalog cannot be read. This is a full service outage.

## Immediate triage (do this first, takes < 2 minutes)
1. `kubectl logs -n comet -l app=orders-api --tail=50 --since=5m | grep -i "connect\|ECONNREFUSED\|timeout\|pg"` — confirm the error message and check if it's a timeout, refused connection, or auth failure
2. `aws rds describe-db-instances --region us-east-1 --query 'DBInstances[*].[DBInstanceIdentifier,DBInstanceStatus,Endpoint.Address]' --output table` — confirm the RDS instance is actually running
3. `kubectl get pods -n comet` — verify that the application pods themselves are healthy (a DB failure often causes CrashLoops, so both problems may exist simultaneously)

## Common causes
- **RDS instance is stopped or unavailable:** AWS may have stopped the instance due to a maintenance event, or it was manually stopped.
- **Security group rule blocking access:** The RDS security group doesn't allow inbound traffic from the EKS/application security group, or a recent Terraform apply accidentally changed a rule.
- **Wrong credentials / secret rotation:** The DB password was rotated in AWS Secrets Manager but the Kubernetes secret referencing the old password was not updated.

## Remediation

### If RDS instance is stopped or unavailable:
```bash
# Get the instance identifier from Terraform remote state outputs
# Then start the instance if it's stopped
aws rds start-db-instance \
  --db-instance-identifier <your-db-instance-id> \
  --region us-east-1

# Wait for it to come back up (takes 2-5 minutes)
aws rds wait db-instance-available \
  --db-instance-identifier <your-db-instance-id> \
  --region us-east-1

echo "RDS is available again"
```

### If security group is blocking access:
```bash
# Get the database security group ID from Terraform remote state
# (Reference: data.terraform_remote_state.dev.outputs.database_sg_id)
DB_SG_ID=$(aws ec2 describe-security-groups \
  --region us-east-1 \
  --filters "Name=group-name,Values=*database*" \
  --query 'SecurityGroups[0].GroupId' \
  --output text)

# Check current inbound rules on the DB security group
aws ec2 describe-security-groups \
  --region us-east-1 \
  --group-ids $DB_SG_ID \
  --query 'SecurityGroups[0].IpPermissions' \
  --output table

# If port 5432 is missing for the app security group, add it
APP_SG_ID=$(aws ec2 describe-security-groups \
  --region us-east-1 \
  --filters "Name=group-name,Values=*app*" \
  --query 'SecurityGroups[0].GroupId' \
  --output text)

aws ec2 authorize-security-group-ingress \
  --group-id $DB_SG_ID \
  --protocol tcp \
  --port 5432 \
  --source-group $APP_SG_ID \
  --region us-east-1
```

### If wrong credentials / secret rotation:
```bash
# Fetch the current password from AWS Secrets Manager
CURRENT_PASSWORD=$(aws secretsmanager get-secret-value \
  --secret-id comet/db/password \
  --region us-east-1 \
  --query SecretString \
  --output text | python3 -c "import sys,json; print(json.load(sys.stdin)['password'])")

# Update the Kubernetes secret with the current value
kubectl create secret generic db-credentials -n comet \
  --from-literal=password="$CURRENT_PASSWORD" \
  --dry-run=client -o yaml | kubectl apply -f -

# Force a rolling restart so pods pick up the new secret
kubectl rollout restart deployment/orders-api -n comet
kubectl rollout restart deployment/catalog-api -n comet
```

## Escalate if
- RDS status shows `failed` or `incompatible-restore` — this is a potential data loss event; escalate immediately and do not attempt any writes.
- Connection failures are intermittent rather than constant — this could be a connection pool exhaustion issue or a flapping network path; requires deeper investigation.
- RDS shows `storage-full` — stop all writes immediately and escalate; continuing to write to a full RDS will corrupt the database.

## Related alerts
- `HighErrorRate` — always fires together because every DB-dependent request will fail
- `PodCrashLoop` — pods often crash-loop when they can't connect to the DB at startup

## Prevention
- Use AWS RDS Multi-AZ so a standby takes over automatically during a primary failure — single-AZ RDS is a single point of failure.
- Implement connection pooling (e.g., PgBouncer) to prevent connection exhaustion during traffic spikes — RDS has a hard limit on concurrent connections.
