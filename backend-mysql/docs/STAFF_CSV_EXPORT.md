# Downloading website enquiries (staff guide)

Website enquiries are not shown in a web page. Instead, you download them as a
spreadsheet file (CSV) with a small Windows program, `export-enquiries.ps1`, and open
the file in Excel.

You only see the enquiries your account is allowed to see. Every download is recorded.

---

## 1. What you need (once)

| You need | Where it comes from |
|---|---|
| A Windows 10 or 11 computer | Your work computer |
| Your staff account (work email + password) | Your administrator. A new account starts with a **temporary password**. |
| The **API address**, for example `https://api.example.com` | IT |
| The file `export-enquiries.ps1` | IT (it is in the project folder `backend-mysql/scripts/`) |

**First-time setup**

1. Create a folder, for example `C:\Enquiries`, and save `export-enquiries.ps1` in it.
2. Right-click the file → **Properties**. If you see **Unblock** at the bottom, tick it and
   click **OK**. (Windows marks downloaded files as "blocked".)

## 2. Download enquiries

1. Open the **Start** menu, type **PowerShell** and open **Windows PowerShell**.
2. Go to the folder:

   ```powershell
   cd C:\Enquiries
   ```

3. Run one of the commands below. Replace `https://api.example.com` with the address
   from IT.

   **All enquiries you can see:**

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\export-enquiries.ps1 -ApiUrl https://api.example.com
   ```

   **One month (1 to 31 December 2026):**

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\export-enquiries.ps1 -ApiUrl https://api.example.com -From 2026-12-01 -To 2026-12-31
   ```

   **One day (9 December 2026):**

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\export-enquiries.ps1 -ApiUrl https://api.example.com -From 2026-12-09 -To 2026-12-09
   ```

   **Only new Loans enquiries:**

   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\export-enquiries.ps1 -ApiUrl https://api.example.com -Business loans -Status new
   ```

4. Type your **work email** and press Enter.
5. Type your **password** and press Enter. **Nothing appears while you type: this is
   normal.**
6. When it finishes you see, for example:

   ```text
   Signed in.
   Downloading...

   Saved 42 enquiries to:
     C:\Users\you\Downloads\enquiries-all-2026-12-01-to-2026-12-31-20261231-174500.csv
   This file contains customer personal data. Keep it private and delete it when you no longer need it.
   Signed out.
   ```

7. Open the file from your **Downloads** folder. It opens in Excel.

### Options

All options are optional. Combine them as you like.

| Option | Meaning | Example |
|---|---|---|
| `-From` | First day to include (India time), written `YYYY-MM-DD` | `-From 2026-12-01` |
| `-To` | Last day to include (India time). **The whole day is included**, up to 23:59:59. | `-To 2026-12-31` |
| `-Business` | One business: `group-of-companies`, `insurance`, `mutual-funds`, `loans`, `real-estate`, `web-digital`, or `unassigned` (Super Admin only) | `-Business insurance` |
| `-Status` | One status: `new`, `in_progress`, `closed`, `spam` | `-Status new` |
| `-OutputFolder` | Save somewhere other than Downloads (the folder must exist) | `-OutputFolder C:\Enquiries` |

Days are **India time (IST)**: `-From 2026-12-09 -To 2026-12-09` means from 00:00 to
23:59:59 on 9 December in India.

## 3. First sign-in: change your temporary password

If your account still has a temporary password, the program asks you to choose a new
one before it downloads anything:

1. Type the **temporary password** you were given.
2. Type a **new password** (at least 12 characters, not the temporary one).
3. Type the new password **again**.

You have three tries. After the change, the download continues. Next time, sign in with
your new password.

## 4. What is in the file

| Column | Meaning |
|---|---|
| Enquiry ID | A unique number for the enquiry. Quote it when talking to IT. |
| Created At (UTC) | When the enquiry was sent, in **UTC** time. **India time is 5 hours 30 minutes later.** |
| Business | Which business the enquiry is for, or `Unassigned` |
| Status | `new`, `in_progress`, `closed` or `spam` |
| Name, Mobile, Email, Subject, Message | What the visitor typed |
| Assignee | The staff member handling it, if any |
| Latest SMS Status | Whether the confirmation SMS was sent |

Notes:

- Hindi, Marathi and other languages, and emoji, show correctly in Excel.
- A cell that starts with `'` (for example `'-urgent`) holds text the visitor typed that
  starts with `=`, `+`, `-` or `@` (also after leading spaces or line breaks, or as the
  full-width `＝ ＋ － ＠`). The `'` was added by the export and stops Excel from treating it
  as a formula. This is a safety measure; it is not an error.
- **India time in Excel:** if `Created At (UTC)` is in column B, this formula in a new
  column gives the India date and time (format the cell as date and time):

  ```text
  =DATE(LEFT(B2,4),MID(B2,6,2),MID(B2,9,2))+TIME(MID(B2,12,2),MID(B2,15,2),MID(B2,18,2))+TIME(5,30,0)
  ```

  If Excel rejects it, your Excel may use `;` instead of `,` between values.

## 5. Keep customer data safe

The file contains customers' names, phone numbers, emails and messages.

- Save it only on your work computer. Do not email it, upload it or copy it to a USB
  stick unless your manager has approved it.
- Delete it (and empty the Recycle Bin) when you no longer need it.
- Never share your password. IT will never ask for it.
- The program never shows or saves your password, and signs you out at the end.

## 6. If something goes wrong

| Message | What to do |
|---|---|
| `Sign-in failed: wrong email or password...` | Check both and try again. After 5 failed sign-ins from your network the account is locked **for your network** for 15 minutes (after 20 failed sign-ins from anywhere, for everyone), and this same message is shown, even for the right password: wait 15 minutes, then try again. |
| `Your account is not allowed to export enquiries.` | Ask your administrator for export access. |
| `Your account has no access to '...'` | You asked for a business you cannot see. The message lists your businesses. |
| `Only a Super Admin can export Unassigned enquiries.` | Ask a Super Admin. |
| `Export limit reached (10 exports per hour).` | Wait up to an hour. |
| `Could not reach the enquiry API...` | Check your internet connection and the address from IT. |
| `The API address must start with https://` | Use the exact address from IT, starting with `https://`. |
| `-From must be a real date written as YYYY-MM-DD` | Write dates like `2026-12-01`. |
| `Saved 0 enquiries` | Nothing matches your options. Check the dates and business. |
| A red message about "running scripts is disabled" | Use the full command from step 3, starting with `powershell -NoProfile -ExecutionPolicy Bypass -File`. If it still fails, ask IT. |

If you still need help, tell IT the message you saw and the time. **Do not send them the
CSV file or your password.**

---

## For IT

- The program calls `POST /api/v1/admin/auth/login`, `POST /auth/change-password` (when the
  password is temporary), `GET /enquiries/export` and `POST /auth/logout`. It uses only the
  existing API. Every server check still applies: roles and business access, CSRF, the
  temporary-password gate, 10 exports per hour per user, and the `enquiry.exported` audit
  row.
- The password is read with `Read-Host -AsSecureString`, is never a command-line parameter
  and is never written to disk. The session cookie is kept in memory only
  (`WebRequestSession`); no cookie file is created. The script signs out in a `finally`
  block, so also after an error or Ctrl+C. An incomplete download (`*.partial`) is deleted.
- It prints no password, cookie, CSRF token or customer data. Search text (`q`) is
  deliberately not offered, so no customer data appears in the request URL or the
  PowerShell history.
- HTTPS is required. `http://` is accepted for `localhost` only, for local testing.
- Works in Windows PowerShell 5.1 (built into Windows 10/11) and PowerShell 7.
- `-ApiUrl` can be set once per user instead: `setx FA_API_URL https://api.example.com`.
- Accounts: roles `super_admin` (everything, including Unassigned), `admin` (the businesses
  granted to it; can export) and `viewer` (cannot export). Create the first Super Admin with
  `npm run admin:create` on the server (`docs/DEPLOYMENT_AWS.md`, section 8 step 10) and other
  accounts with `POST /api/v1/admin/users`. New accounts get a temporary password that the
  program asks them to change.
- Date options: a date only (`YYYY-MM-DD`) is a whole day in India Standard Time
  (Asia/Kolkata). The API also accepts full timestamps with an offset
  (`2026-12-09T09:30:00+05:30`), used exactly (`docs/openapi.json`).
