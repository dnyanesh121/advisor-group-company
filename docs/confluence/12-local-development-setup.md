# 12. Local Development Setup (Windows PowerShell)

| | |
|---|---|
| Documented commit | `3353a37` |
| Detailed repository guide | `backend-mysql/docs/LOCAL_DEVELOPMENT.md` (bash-oriented; partly stale, see note V7 in the README) |
| Rule | Use only local, disposable databases. Never point a local `.env` or `.env.test` at production |

## 12.1 Requirements

| Tool | Version | Check |
|---|---|---|
| Node.js | 22.x (`backend-mysql/.nvmrc`) | `node --version` |
| npm | bundled with Node 22 | `npm --version` |
| MySQL | 8.0 (installed locally, or in Docker) | `mysql --version` / `docker --version` |
| Git | any recent | `git --version` |

`argon2` is a native module. Prebuilt binaries normally install with `npm ci`; if they do not, install the Visual Studio C++ Build Tools.

## 12.2 Get the code

```powershell
git clone https://github.com/dnyanesh121/advisor-group-company.git
cd advisor-group-company
git switch fix/app-level-blockers   # or main once merged
```

## 12.3 Local MySQL databases and users

Create a development database, a test database and least-privilege users (run as MySQL root in a local client). Choose your own local passwords; never reuse production passwords.

```sql
CREATE DATABASE fa_dev  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
CREATE DATABASE fa_test CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;

CREATE USER 'fa_app'@'127.0.0.1'      IDENTIFIED BY '<choose-a-local-password>';
CREATE USER 'fa_migrator'@'127.0.0.1' IDENTIFIED BY '<choose-a-local-password>';
CREATE USER 'fa_test'@'127.0.0.1'     IDENTIFIED BY '<choose-a-local-password>';

GRANT SELECT, INSERT, UPDATE, DELETE ON fa_dev.* TO 'fa_app'@'127.0.0.1';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES ON fa_dev.* TO 'fa_migrator'@'127.0.0.1';
GRANT ALL PRIVILEGES ON fa_test.* TO 'fa_test'@'127.0.0.1';
```

The test database name **must end in `_test`** (for example `fa_test` or `fa_integration_test`). The integration tests refuse any other name.

Optional: MySQL in Docker (PowerShell). The root password is read at a hidden prompt and passed by variable name only:

```powershell
$sec = Read-Host "Local MySQL root password" -AsSecureString
$env:MYSQL_ROOT_PASSWORD = [System.Net.NetworkCredential]::new('', $sec).Password
docker run --detach --name fa-mysql-local --env MYSQL_ROOT_PASSWORD `
  --publish 127.0.0.1:3306:3306 --volume fa-mysql-local-data:/var/lib/mysql mysql:8.0
Remove-Item Env:MYSQL_ROOT_PASSWORD
docker exec -it fa-mysql-local mysql -u root -p
```

## 12.4 Backend

```powershell
cd backend-mysql
npm ci
Copy-Item .env.example .env
notepad .env
```

Local `.env` values (no passwords shown; enter your own local `DB_PASSWORD` in the file):

| Variable | Local value |
|---|---|
| `NODE_ENV` | `development` |
| `PORT` | `5000` |
| `DB_HOST` / `DB_PORT` | `127.0.0.1` / `3306` |
| `DB_USER` / `DB_NAME` | `fa_app` / `fa_dev` |
| `DB_SSL` | `false` |
| `DB_ALLOW_PUBLIC_KEY_RETRIEVAL` | `true` (local only; refused in production) |
| `SESSION_COOKIE_NAME` | `fa_admin_sid` (the `__Host-` default needs HTTPS) |
| `CORS_PUBLIC_ORIGINS` | `http://localhost:5173` |
| `CORS_ADMIN_ORIGINS` | empty |
| `TRUST_PROXY` | `0` |
| `FAST2SMS_API_KEY` | **empty** |

`.env` and `.env.*` are git-ignored. Never commit them.

### Run migrations with the migration account

The migration password is entered at a hidden prompt and exists only for the command:

```powershell
$env:NODE_ENV = "development"
$env:DB_MIGRATION_USER = "fa_migrator"
$sec = Read-Host "fa_migrator password" -AsSecureString
$env:DB_MIGRATION_PASSWORD = [System.Net.NetworkCredential]::new('', $sec).Password
npm run migrate
npm run migrate:status
Remove-Item Env:DB_MIGRATION_PASSWORD, Env:DB_MIGRATION_USER
```

Expected: four migrations applied (`20261205000001`, `20261205000002`, `20261206000001`, `20261207000001`).

### Create the first super_admin (local database only)

```powershell
npm run admin:create
```

The script prompts for email, full name and a password (12–128 characters, hidden). It uses the application account. **Never run it against production without an approved plan.**

### Start the API

```powershell
npm run dev        # restarts on file changes
# or
npm start
```

Check it:

```powershell
Invoke-RestMethod http://localhost:5000/health    # status ok, db ok
```

Stop it with `Ctrl+C`. This is a graceful shutdown that ends within 10 s.

## 12.5 Frontend

```powershell
cd ..\frontend
npm ci
Set-Content -Path .env.local -Value "VITE_API_URL=http://localhost:5000"
npm run dev
```

Open `http://localhost:5173`. `VITE_API_URL` is read when Vite starts; restart `npm run dev` after changing it. There is no fallback URL: without it, the forms show a configuration error.

Production-style build:

```powershell
$env:VITE_API_URL = "http://localhost:5000"
npm run build
npm run preview
Remove-Item Env:VITE_API_URL
```

## 12.6 Try an enquiry

```powershell
$body = @{ name = "Test Visitor"; mobile = "9876543210"; email = "visitor@example.com";
           interest = "Insurance"; message = "Local test" } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri http://localhost:5000/api/contact -ContentType application/json -Body $body
```

For admin API calls from PowerShell, see page 5 §5.5.

## 12.7 Tests

```powershell
cd ..\backend-mysql
npm test                      # unit + API, no database
Copy-Item .env.example .env.test
notepad .env.test             # NODE_ENV=test, DB_USER=fa_test, DB_NAME=fa_test (must end in _test)
npm run test:integration      # uses .env.test
npm run test:ci               # all suites with coverage gate

cd ..\frontend
npm run lint
npm test
```

On Windows, three signal tests in `process.test.js` are skipped (expected).

## 12.8 Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `Invalid environment configuration: DB_NAME, …` | Listed variables are missing or invalid in `.env` (only names are printed) |
| `Migration commands require NODE_ENV to be set explicitly…` | Set `NODE_ENV` in `.env` or `$env:NODE_ENV` |
| `CREATE command denied to user 'fa_app'` | Migrations ran as the application account; set `DB_MIGRATION_USER`/`DB_MIGRATION_PASSWORD` |
| Login works but the next call is 401 | Cookie not sent: use `SESSION_COOKIE_NAME=fa_admin_sid` locally and `-WebSession` in PowerShell |
| 403 `ORIGIN_NOT_ALLOWED` from the website | `CORS_PUBLIC_ORIGINS` must contain exactly `http://localhost:5173` |
| MySQL authentication error mentioning the public key or a secure connection | Local MySQL 8 (`caching_sha2_password`) with `DB_SSL=false` needs `DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true` (local only) |
| Website shows "not configured" | Create `frontend/.env.local` with `VITE_API_URL` and restart Vite |
