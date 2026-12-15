# Release transfer: GitHub Actions artifact → private S3 → EC2

How a `backend-release` artifact reaches the EC2 instance. The instance has no SSH (port 22
closed, Session Manager only, decision AWS-5); a Session Manager shell cannot copy files, and a
GitHub artifact can only be downloaded by someone signed in to GitHub. So the operator moves the
release through a **private S3 bucket** and the instance downloads it with a **presigned URL
valid for 15 minutes**. The instance role gets **no** S3 permission.

```
GitHub Actions (backend-release run)          operator workstation              private S3 bucket                 EC2 (Session Manager shell)
fa-api-<sha>.tar.gz + .sha256  ──gh run download──▶  verify  ──aws s3 cp──▶  releases/<sha>/…  ──presigned URL (15 min), curl──▶  verify ──▶ deploy-release.sh
```

Status: **Proposed**. Nothing here exists yet; the bucket is created with the other AWS
resources at gate G1 (`GO_LIVE_PRODUCTION.md` phase B). Placeholders: `<sha>` the full
40-character commit SHA, `<run-id>` the backend-release run, `<bucket>` the bucket name,
`<region>` the AWS region (AWS-1), `<instance-id>` the EC2 instance.

## 1. Integrity: what is checked against what

* The workflow writes `fa-api-<sha>.tar.gz.sha256` and **prints the same line in its log**
  (job `package`, step *Build the release tarball*, last line). Record that line in the
  go-live evidence record (`GO_LIVE_PRODUCTION.md` section 12) when the run finishes.
* The `.sha256` file travels with the tarball, so on its own it only detects corruption. The
  checks in steps 2 and 6 also compare against the **recorded** value, which detects a
  substituted file anywhere on the way.
* Every build of the same commit has a different checksum (the archive carries the build
  time): always use the `.sha256` and the log line **of the same run**.
* `deploy-release.sh` checks `<tarball>.sha256` again before it installs anything. It needs
  both files in the same directory with their original names.

## 2. Prerequisites (created once, at gate G1)

### 2.1 Bucket

| Setting | Value | Why |
|---|---|---|
| Name | `fa-api-prod-releases-<account-id>` | bucket names are global; the account ID makes it unique |
| Region | `<region>`, the instance's region | presigned URLs are signed for that region |
| Block Public Access | all four settings **on** | nothing in it is ever public |
| Object Ownership | *Bucket owner enforced* (ACLs disabled) | access only through IAM and presigned URLs |
| Default encryption | SSE-S3 (`AES256`) | encryption at rest; a presigned GET needs no KMS permission. With SSE-KMS the operator would also need `kms:Decrypt` |
| Bucket policy | [`deploy/aws/s3/releases-bucket-policy.json`](../../deploy/aws/s3/releases-bucket-policy.json): deny any request without TLS | HTTPS only |
| Lifecycle | [`deploy/aws/s3/releases-lifecycle.json`](../../deploy/aws/s3/releases-lifecycle.json): delete objects under `releases/` after 7 days, abort unfinished uploads after 1 day | safety net if a clean-up (step 7) is forgotten |
| Versioning | off | a delete really deletes. If an organisation policy requires versioning, add a lifecycle rule that expires non-current versions after 1 day |

Commands for the AWS operator (they create a resource: approval G1). New buckets already have
Block Public Access, *Bucket owner enforced* and SSE-S3 by default; the commands set them
explicitly so the state does not depend on account defaults.

```bash
BUCKET=fa-api-prod-releases-<account-id>; REGION=<region>
# us-east-1 only: omit --create-bucket-configuration
aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" \
  --create-bucket-configuration LocationConstraint="$REGION"
aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3api put-bucket-ownership-controls --bucket "$BUCKET" \
  --ownership-controls 'Rules=[{ObjectOwnership=BucketOwnerEnforced}]'
aws s3api put-bucket-encryption --bucket "$BUCKET" --server-side-encryption-configuration \
  '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'
sed "s/<bucket>/$BUCKET/g" deploy/aws/s3/releases-bucket-policy.json > /tmp/fa-bucket-policy.json
aws s3api put-bucket-policy --bucket "$BUCKET" --policy file:///tmp/fa-bucket-policy.json
aws s3api put-bucket-lifecycle-configuration --bucket "$BUCKET" \
  --lifecycle-configuration file://deploy/aws/s3/releases-lifecycle.json
rm -f /tmp/fa-bucket-policy.json
```

Check: `aws s3api get-public-access-block --bucket "$BUCKET"` shows four `true`;
`aws s3api get-bucket-encryption --bucket "$BUCKET"` shows `AES256`.

### 2.2 Permissions

| Who | Permission | Notes |
|---|---|---|
| Operator (workstation) | [`deploy/aws/s3/release-operator-policy.json`](../../deploy/aws/s3/release-operator-policy.json) with `<bucket>` replaced: `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject` on `releases/*`; `s3:ListBucket` on that prefix | Attach to the operator's IAM Identity Center permission set or role, **not** to an IAM user with long-lived access keys. `s3:GetObject` is required because a presigned URL acts with its signer's permissions. |
| Operator | `ssm:StartSession` on the instance | already part of operator access (AWS-5) |
| Operator | GitHub: read access to the repository, signed in to the GitHub CLI (`gh auth login`) or the website | artifacts require a GitHub login even for a public repository |
| Instance role `fa-api-ec2` | **none** for S3 | the presigned URL carries the permission, for 15 minutes, for one object |
| Instance network | outbound TCP 443 to S3 in `<region>` | covered by the outbound 443 rule (`DEPLOYMENT_AWS.md` section 3.1); with a restricted egress, allow the S3 prefix list or add an S3 gateway endpoint |

A presigned URL never outlives the credentials that signed it: with short-lived SSO credentials
it stops working when the session ends, even if `--expires-in` is longer.

### 2.3 Tools

* Workstation: GitHub CLI `gh`, AWS CLI v2, `sha256sum` (macOS: `shasum -a 256`), `unzip` only
  for a browser download.
* Instance: `curl` and `sha256sum` (in Ubuntu 24.04; nothing else to install).

## 3. Procedure

### Step 1 — Download the artifact (workstation)

Run the workflow first (GitHub → Actions → **backend-release** → Run workflow, input: the full
40-character SHA). It refuses unless `backend-mysql-ci` and `secret-scan` passed for that
commit. Then:

```bash
SHA=<sha>; REPO=dnyanesh121/advisor-group-company
gh run list --repo "$REPO" --workflow backend-release.yml --limit 5    # note the run ID for $SHA
RUN_ID=<run-id>
umask 077
gh run download "$RUN_ID" --repo "$REPO" -n "fa-api-$SHA" -D "release-$SHA"
ls -l "release-$SHA"        # fa-api-<sha>.tar.gz  fa-api-<sha>.tar.gz.sha256
```

`gh run download` unpacks the artifact's ZIP itself. **Browser alternative:** open the run,
section *Artifacts*, download `fa-api-<sha>` (a file `fa-api-<sha>.zip`), then

```bash
unzip -o "fa-api-$SHA.zip" -d "release-$SHA" && rm -f "fa-api-$SHA.zip"
```

The ZIP contains exactly the two files, at its top level.

### Step 2 — Verify on the workstation

```bash
cd "release-$SHA"
sha256sum -c "fa-api-$SHA.tar.gz.sha256"                       # fa-api-<sha>.tar.gz: OK
# The line printed by the same run (record it in the evidence record):
gh run view "$RUN_ID" --repo "$REPO" --log | grep -oE "[0-9a-f]{64}  fa-api-$SHA\.tar\.gz$"
EXPECTED=<the 64-hex value from that line>
echo "$EXPECTED  fa-api-$SHA.tar.gz" | sha256sum -c -           # must print OK
```

Any mismatch: **stop**, delete the directory and download again from GitHub.

### Step 3 — Upload to the private bucket (workstation)

```bash
BUCKET=fa-api-prod-releases-<account-id>; REGION=<region>
aws s3 cp "fa-api-$SHA.tar.gz"        "s3://$BUCKET/releases/$SHA/" --region "$REGION" --only-show-errors
aws s3 cp "fa-api-$SHA.tar.gz.sha256" "s3://$BUCKET/releases/$SHA/" --region "$REGION" --only-show-errors
aws s3 ls "s3://$BUCKET/releases/$SHA/" --region "$REGION"     # the two files
```

No `--acl` option: ACLs are disabled and the default encryption applies.

### Step 4 — Create two presigned URLs, valid 15 minutes (workstation)

```bash
aws s3 presign "s3://$BUCKET/releases/$SHA/fa-api-$SHA.tar.gz"        --expires-in 900 --region "$REGION"
aws s3 presign "s3://$BUCKET/releases/$SHA/fa-api-$SHA.tar.gz.sha256" --expires-in 900 --region "$REGION"
```

Treat each URL as a password for its 15 minutes: paste it only into the Session Manager shell
in step 5, never into chat, a ticket or a document. If it expires, run step 4 again.

### Step 5 — Download on the instance (Session Manager)

Open a shell: AWS console → Systems Manager → Session Manager → Start session, or
`aws ssm start-session --target <instance-id> --region "$REGION"`. Then:

```bash
SHA=<sha>
install -d -m 0700 ~/release-$SHA && cd ~/release-$SHA
# read -s keeps the URL off the screen (session logs) and out of the shell history.
read -rs -p 'tarball URL: ' url; echo
curl -fsS --proto '=https' -o "fa-api-$SHA.tar.gz" "$url"; unset url
read -rs -p 'checksum URL: ' url; echo
curl -fsS --proto '=https' -o "fa-api-$SHA.tar.gz.sha256" "$url"; unset url
ls -l
```

`403 Forbidden` means the URL expired, was signed for another region, or was cut when pasted:
create a new one (step 4).

### Step 6 — Verify on the instance, then deploy

```bash
sha256sum -c "fa-api-$SHA.tar.gz.sha256"                        # fa-api-<sha>.tar.gz: OK
echo "<EXPECTED from step 2>  fa-api-$SHA.tar.gz" | sha256sum -c -   # OK
sudo ~/fa/deploy/aws/scripts/deploy-release.sh "$SHA" ~/release-$SHA/fa-api-$SHA.tar.gz
```

`deploy-release.sh` checks the `.sha256` once more (`checksum OK`). On the first deployment it
stops with exit 3 (migration gate) and is re-run later with `--migrations-applied`
(`GO_LIVE_PRODUCTION.md` phases E and F): keep `~/release-<sha>` until then.

### Step 7 — Clean up

After the **final** successful run of `deploy-release.sh` (exit 0, `DEPLOYED <sha>`):

```bash
# instance: the installed copy in /opt/fa-api/releases/<sha> stays (rollback uses it)
rm -rf ~/release-$SHA
# workstation: S3 objects (presigned URLs stop working at once) and the local copy
aws s3 rm "s3://$BUCKET/releases/$SHA/" --recursive --region "$REGION"
cd .. && rm -rf "release-$SHA"
```

The lifecycle rule deletes anything left under `releases/` after 7 days. The GitHub artifact
expires after 30 days (`retention-days: 30`); for an older release run the workflow again for
the same SHA (new checksum, new evidence line).

## 4. Troubleshooting

| Symptom | Cause | Action |
|---|---|---|
| `checksum mismatch` / `sha256sum: WARNING` | corrupted or different file, or `.sha256` of another run | stop; delete both files everywhere; start again at step 1 |
| `403` from S3 | URL expired, wrong region, or a truncated paste | step 4 again |
| `curl: (6)`/`(28)` on the instance | no outbound 443 to S3 | security group / network ACL egress (section 2.2) |
| `missing <tarball>.sha256` from `deploy-release.sh` | the files were renamed or are in different directories | keep the original names, same directory |
| `AccessDenied` on `aws s3 cp`/`presign` | operator lacks the policy of section 2.2 or the bucket name is wrong | fix the permission set; do not widen it beyond `releases/*` |
