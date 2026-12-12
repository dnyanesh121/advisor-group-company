# CloudWatch metric filters and alarms (to create in the AWS console or with IaC)

All alarms notify one SNS topic, e.g. `fa-api-prod-alerts` (subscribers: decision AWS-10).
Log group names match `amazon-cloudwatch-agent.json`. The app logs pino JSON
(`level`: 30 info, 40 warn, 50 error, 60 fatal).

| Alarm | Metric filter (log group `/fa-api/prod/app`) | Threshold |
|---|---|---|
| Fatal error | `{ $.level >= 60 }` | ≥ 1 in 5 min |
| Unhandled errors | `{ $.msg = "unhandled error" }` | ≥ 5 in 5 min (tune after a week) |
| Database unavailable | `{ $.msg = "health check: database unavailable" }` | ≥ 3 in 5 min |
| Sweeper failures | `{ $.msg = "session sweeper failed" \|\| $.msg = "sms outbox sweeper failed" }` | ≥ 3 in 15 min |
| Rate-limit spike (may mean a wrong TRUST_PROXY) | `{ $.msg = "public enquiry rate limit exceeded" }` | ≥ 50 in 15 min |
| CSV export failures | `{ $.msg = "csv export failed mid-stream" }` | ≥ 1 in 15 min |
| nginx 5xx | log group `/fa-api/prod/nginx-access`, pattern `[ip, id, user, ts, request, status=5*, ...]` | ≥ 10 in 5 min |

Instance and endpoint alarms:

| Alarm | Source | Threshold |
|---|---|---|
| Instance status | EC2 `StatusCheckFailed_System` → EC2 auto-recovery action | ≥ 1 for 2 min |
| Instance status | EC2 `StatusCheckFailed_Instance` | ≥ 1 for 5 min |
| CPU | EC2 `CPUUtilization` | > 80 % for 15 min |
| Disk | `FaApi` `disk_used_percent` (agent) | > 80 % |
| Memory | `FaApi` `mem_used_percent` (agent) | > 85 % for 15 min |
| External health | Route 53 health check on `https://<api-domain>/health`, search string `"db":"ok"` | unhealthy for 3 checks |
| Certificate | Let's Encrypt expiry e-mails to the setup-server.sh contact; `certbot renew --dry-run` monthly | – |

Database metrics (connections, latency, storage) are in the TiDB Cloud console, not CloudWatch.
