<#
.SYNOPSIS
    Downloads website enquiries as a CSV file (staff export helper, no Admin Panel).

.DESCRIPTION
    Signs in to the First Advisor Group enquiry API with your staff account, changes a
    temporary password if the account still has one, downloads the CSV export, and signs
    out again. Staff guide: backend-mysql/docs/STAFF_CSV_EXPORT.md

    Safety:
    - Your password is typed into a hidden prompt. It is never shown, never accepted as a
      command-line parameter (so it cannot end up in PowerShell history) and never written
      to disk.
    - The sign-in session is kept in memory only: no cookie file is ever written. The
      script signs out at the end, also after an error, so the server ends the session.
    - The CSV is first downloaded to a ".partial" file and only renamed when it is
      complete. If anything fails, the partial file is deleted.
    - The script prints no password, session cookie, CSRF token or customer data. It
      prints the file name and the number of enquiries only.
    - HTTPS is required (only localhost may use plain HTTP, for local testing).

    The server still applies every rule: your role and businesses decide what you can
    export, at most 10 exports per hour per person, and every export is recorded in the
    audit log.

.PARAMETER ApiUrl
    The API address given to you by IT, for example https://api.example.com (no path).
    If omitted, the FA_API_URL environment variable is used, otherwise you are asked.

.PARAMETER From
    First day to include, as YYYY-MM-DD (India time). Optional.

.PARAMETER To
    Last day to include, as YYYY-MM-DD (India time). The whole day is included. Optional.

.PARAMETER Business
    Only one business: group-of-companies, insurance, mutual-funds, loans, real-estate,
    web-digital, or unassigned (Super Admin only). Optional: all businesses you can see.

.PARAMETER Status
    Only one status: new, in_progress, closed or spam. Optional.

.PARAMETER OutputFolder
    Where to save the CSV. Default: your Downloads folder.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\export-enquiries.ps1 -ApiUrl https://api.example.com -From 2026-12-01 -To 2026-12-31

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\export-enquiries.ps1 -ApiUrl https://api.example.com -Business loans -Status new
#>
[CmdletBinding()]
param(
    [string]$ApiUrl,
    [string]$From,
    [string]$To,
    [string]$Business,
    [ValidateSet('new', 'in_progress', 'closed', 'spam')]
    [string]$Status,
    [string]$OutputFolder
)

Set-StrictMode -Version 3.0
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue' # faster downloads in Windows PowerShell 5.1

$AdminPath = '/api/v1/admin'
$Businesses = @('group-of-companies', 'insurance', 'mutual-funds', 'loans', 'real-estate', 'web-digital', 'unassigned')

# ---------------------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------------------

function Write-Step([string]$Text) { Write-Host $Text }
function Write-Problem([string]$Text) { Write-Host $Text -ForegroundColor Red }

# A user-facing failure: the message is safe to show and the script stops. The marker in
# Data tells it apart from other errors (a WebException, for example, is never shown).
$ExportFailure = 'FaExportFailure'
function Stop-Export([string]$Text) {
    $ex = New-Object System.Exception($Text)
    $ex.Data[$ExportFailure] = $true
    throw $ex
}
function Test-ExportFailure($ErrorRecord) { return [bool]$ErrorRecord.Exception.Data.Contains($ExportFailure) }

function Get-PlainText([System.Security.SecureString]$Secure) {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

function Test-IsoDay([string]$Value) {
    if ($Value -notmatch '^\d{4}-\d{2}-\d{2}$') { return $false }
    $parsed = [datetime]::MinValue
    return [datetime]::TryParseExact($Value, 'yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$parsed)
}

# Normalises and checks the API address. Returns e.g. "https://api.example.com".
function Get-ApiBase([string]$Value) {
    $text = ''
    if ($Value) { $text = $Value.Trim().TrimEnd('/') }
    $uri = $null
    if (-not [Uri]::TryCreate($text, [UriKind]::Absolute, [ref]$uri)) {
        Stop-Export 'The API address is not valid. It should look like https://api.example.com'
    }
    $isLocal = @('localhost', '127.0.0.1', '[::1]', '::1') -contains $uri.Host.ToLowerInvariant()
    if ($uri.Scheme -ne 'https' -and -not ($uri.Scheme -eq 'http' -and $isLocal)) {
        Stop-Export 'The API address must start with https:// (plain http:// is only allowed for localhost testing).'
    }
    if ($uri.UserInfo -or $uri.Query -or $uri.Fragment -or ($uri.AbsolutePath -ne '/')) {
        Stop-Export 'Give only the API address (for example https://api.example.com), without a path or anything after it.'
    }
    return $uri.GetLeftPart([UriPartial]::Authority)
}

# HTTP status and the API's error code/message from a failed request, in both Windows
# PowerShell 5.1 and PowerShell 7. Only the server's own short, generic messages are read.
function Get-ApiError($ErrorRecord) {
    $result = [ordered]@{ Status = 0; Code = ''; Message = ''; Details = @() }
    $response = $null
    if ($ErrorRecord.Exception.PSObject.Properties['Response']) { $response = $ErrorRecord.Exception.Response }
    if ($null -ne $response) {
        try { $result.Status = [int]$response.StatusCode } catch { $result.Status = 0 }
    }
    $body = $null
    if ($ErrorRecord.ErrorDetails -and $ErrorRecord.ErrorDetails.Message) {
        $body = $ErrorRecord.ErrorDetails.Message
    } elseif ($null -ne $response -and $response.PSObject.Methods['GetResponseStream']) {
        try {
            $reader = New-Object System.IO.StreamReader($response.GetResponseStream())
            try { $body = $reader.ReadToEnd() } finally { $reader.Dispose() }
        } catch { $body = $null }
    }
    if ($body) {
        try {
            $json = $body | ConvertFrom-Json
            if ($json.PSObject.Properties['code']) { $result.Code = [string]$json.code }
            if ($json.PSObject.Properties['message']) { $result.Message = [string]$json.message }
            if ($json.PSObject.Properties['errors']) { $result.Details = @($json.errors | ForEach-Object { [string]$_.message }) }
        } catch { } # not JSON: keep the status only
    }
    return $result
}

# A short explanation for a failed request, never including request data.
function Get-FailureText($ApiError, [string]$Action) {
    switch ($ApiError.Status) {
        0 { return "Could not reach the enquiry API ($Action). Check the address and your internet connection." }
        401 {
            if ($ApiError.Code -eq 'INVALID_CREDENTIALS') { return 'Sign-in failed: wrong email or password. After 5 failed sign-ins the account is locked for 15 minutes.' }
            return 'Your session has ended. Please run the export again.'
        }
        403 {
            if ($ApiError.Code -eq 'FORBIDDEN') { return 'Your account is not allowed to export enquiries. Ask your administrator.' }
            if ($ApiError.Code -eq 'PASSWORD_CHANGE_REQUIRED') { return 'You must change your temporary password first. Run the export again.' }
            if ($ApiError.Code -eq 'ORIGIN_NOT_ALLOWED') { return 'The API refused this request (origin not allowed). Contact IT.' }
            return 'The API refused this request. Contact IT.'
        }
        423 { return 'Your account is temporarily locked after too many failed sign-ins. Try again in 15 minutes.' }
        429 {
            if ($Action -eq 'download') { return 'Export limit reached (10 exports per hour). Please try again later.' }
            return 'Too many attempts. Please wait a few minutes and try again.'
        }
        400 {
            $text = 'The API did not accept the request'
            if ($ApiError.Details.Count -gt 0) { return "${text}: $($ApiError.Details -join ' ')" }
            if ($ApiError.Message) { return "${text}: $($ApiError.Message)" }
            return "$text."
        }
        default { return "The enquiry API reported an error (HTTP $($ApiError.Status)) during $Action. Try again later or contact IT." }
    }
}

# POST a JSON body. The body is sent as UTF-8 bytes (Windows PowerShell 5.1 would
# otherwise not send non-ASCII text correctly).
function Invoke-ApiPost([string]$Path, $Body, [string]$CsrfToken) {
    $headers = @{ Accept = 'application/json' }
    if ($CsrfToken) { $headers['X-CSRF-Token'] = $CsrfToken }
    $params = @{
        Uri        = "$script:Base$AdminPath$Path"
        Method     = 'Post'
        WebSession = $script:Session
        Headers    = $headers
    }
    if ($null -ne $Body) {
        $params['ContentType'] = 'application/json; charset=utf-8'
        $params['Body'] = [Text.Encoding]::UTF8.GetBytes(($Body | ConvertTo-Json -Compress))
    }
    return Invoke-RestMethod @params
}

# ---------------------------------------------------------------------------------------
# Inputs (checked before anything is sent)
# ---------------------------------------------------------------------------------------

if (-not $ApiUrl) { $ApiUrl = $env:FA_API_URL }
if (-not $ApiUrl) { $ApiUrl = Read-Host 'Enquiry API address (from IT, e.g. https://api.example.com)' }

$exitCode = 0
$script:Session = $null
$script:Base = $null
$csrf = $null
$signedIn = $false
$partial = $null

try {
    $script:Base = Get-ApiBase $ApiUrl

    if ($From -and -not (Test-IsoDay $From)) { Stop-Export "-From must be a real date written as YYYY-MM-DD, for example 2026-12-01." }
    if ($To -and -not (Test-IsoDay $To)) { Stop-Export "-To must be a real date written as YYYY-MM-DD, for example 2026-12-31." }
    if ($From -and $To -and ([string]::CompareOrdinal($From, $To) -gt 0)) { Stop-Export '-From must be on or before -To.' }
    if ($Business) {
        $Business = $Business.Trim().ToLowerInvariant()
        if ($Businesses -notcontains $Business) { Stop-Export "-Business must be one of: $($Businesses -join ', ')." }
    }

    if (-not $OutputFolder) { $OutputFolder = Join-Path $HOME 'Downloads' }
    if (-not (Test-Path -LiteralPath $OutputFolder -PathType Container)) { Stop-Export 'The output folder does not exist. Use -OutputFolder with an existing folder.' }
    $OutputFolder = (Resolve-Path -LiteralPath $OutputFolder).ProviderPath

    # Windows PowerShell 5.1 may not offer TLS 1.2 by default; add it (keeps the others).
    if ($PSVersionTable.PSVersion.Major -lt 6) {
        [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    }

    # -----------------------------------------------------------------------------------
    # Sign in
    # -----------------------------------------------------------------------------------
    $email = (Read-Host 'Your work email').Trim()
    if (-not $email) { Stop-Export 'No email entered.' }
    $securePassword = Read-Host 'Your password (hidden)' -AsSecureString

    # In-memory session only: the cookie never touches the disk.
    $script:Session = New-Object Microsoft.PowerShell.Commands.WebRequestSession

    $plain = Get-PlainText $securePassword
    try {
        $login = Invoke-ApiPost '/auth/login' @{ email = $email; password = $plain } $null
    } catch {
        Stop-Export (Get-FailureText (Get-ApiError $_) 'sign-in')
    } finally {
        $plain = $null
        $securePassword.Dispose()
    }
    $signedIn = $true
    $csrf = [string]$login.data.csrfToken
    Write-Step 'Signed in.'

    # -----------------------------------------------------------------------------------
    # Temporary password: must be changed before anything else is allowed
    # -----------------------------------------------------------------------------------
    if ($login.data.user.mustChangePassword) {
        Write-Step ''
        Write-Step 'Your account has a temporary password. Please choose a new one now.'
        Write-Step 'At least 12 characters. Do not reuse the temporary password.'
        $changed = $false
        for ($attempt = 1; $attempt -le 3 -and -not $changed; $attempt++) {
            $current = Read-Host 'Temporary (current) password (hidden)' -AsSecureString
            $new1 = Read-Host 'New password (hidden)' -AsSecureString
            $new2 = Read-Host 'New password again (hidden)' -AsSecureString
            $pCurrent = Get-PlainText $current
            $p1 = Get-PlainText $new1
            $p2 = Get-PlainText $new2
            try {
                if (-not [string]::Equals($p1, $p2, [StringComparison]::Ordinal)) {
                    Write-Problem 'The two new passwords are different. Please try again.'
                    continue
                }
                try {
                    $null = Invoke-ApiPost '/auth/change-password' @{ currentPassword = $pCurrent; newPassword = $p1 } $csrf
                    $changed = $true
                    Write-Step 'Password changed.'
                } catch {
                    $err = Get-ApiError $_
                    if ($err.Status -eq 400) {
                        if ($err.Code -eq 'INVALID_CURRENT_PASSWORD') { Write-Problem 'The temporary (current) password is not correct.' }
                        else { Write-Problem (Get-FailureText $err 'password change') }
                    } else {
                        Stop-Export (Get-FailureText $err 'password change')
                    }
                }
            } finally {
                $pCurrent = $null; $p1 = $null; $p2 = $null
                $current.Dispose(); $new1.Dispose(); $new2.Dispose()
            }
        }
        if (-not $changed) { Stop-Export 'The password was not changed. Run the export again when you are ready.' }
    }

    # -----------------------------------------------------------------------------------
    # Permission and business checks (the server enforces them again)
    # -----------------------------------------------------------------------------------
    if (@($login.data.permissions) -notcontains 'enquiries.export') {
        Stop-Export 'Your account is not allowed to export enquiries. Ask your administrator.'
    }
    if ($Business -eq 'unassigned' -and $login.data.user.role -ne 'super_admin') {
        Stop-Export 'Only a Super Admin can export Unassigned enquiries.'
    }
    if ($Business -and $Business -ne 'unassigned') {
        $allowed = @($login.data.businesses | ForEach-Object { [string]$_.slug })
        if ($allowed -notcontains $Business) {
            Stop-Export "Your account has no access to '$Business'. Your businesses: $($allowed -join ', ')."
        }
    }

    # -----------------------------------------------------------------------------------
    # Download
    # -----------------------------------------------------------------------------------
    $query = @()
    if ($From) { $query += "from=$From" }
    if ($To) { $query += "to=$To" }
    if ($Business) { $query += "business=$Business" }
    if ($Status) { $query += "status=$Status" }
    $url = "$script:Base$AdminPath/enquiries/export"
    if ($query.Count -gt 0) { $url += '?' + ($query -join '&') }

    $label = 'all'
    if ($Business) { $label = $Business }
    $range = ''
    if ($From -or $To) {
        $startText = 'start'; if ($From) { $startText = $From }
        $endText = 'today'; if ($To) { $endText = $To }
        $range = "-$startText-to-$endText"
    }
    $fileName = "enquiries-$label$range-$((Get-Date).ToString('yyyyMMdd-HHmmss')).csv"
    $target = Join-Path $OutputFolder $fileName
    $partial = "$target.partial"

    Write-Step 'Downloading...'
    try {
        $null = Invoke-WebRequest -Uri $url -Method Get -WebSession $script:Session -OutFile $partial -UseBasicParsing -Headers @{ Accept = 'text/csv' }
    } catch {
        Stop-Export (Get-FailureText (Get-ApiError $_) 'download')
    }

    # The file must start with the UTF-8 BOM and the export header, or it is not ours.
    $head = New-Object byte[] 64
    $stream = [IO.File]::OpenRead($partial)
    try { $read = $stream.Read($head, 0, $head.Length) } finally { $stream.Dispose() }
    $expected = [Text.Encoding]::UTF8.GetBytes('"Enquiry ID","Created At (UTC)"')
    $valid = $read -ge (3 + $expected.Length) -and $head[0] -eq 0xEF -and $head[1] -eq 0xBB -and $head[2] -eq 0xBF
    for ($i = 0; $valid -and $i -lt $expected.Length; $i++) { $valid = $head[3 + $i] -eq $expected[$i] }
    if (-not $valid) { Stop-Export 'The download is not a valid export file. Nothing was saved. Contact IT.' }
    $rows = @(Import-Csv -LiteralPath $partial -Encoding UTF8).Count

    Move-Item -LiteralPath $partial -Destination $target
    $partial = $null
    Write-Step ''
    Write-Step "Saved $rows enquiries to:"
    Write-Step "  $target"
    Write-Step 'This file contains customer personal data. Keep it private and delete it when you no longer need it.'
} catch {
    $exitCode = 1
    if (Test-ExportFailure $_) {
        Write-Problem $_.Exception.Message
    } else {
        # Unexpected local error: show its type only, never details that could contain data.
        Write-Problem "Unexpected error ($($_.Exception.GetType().Name)). Nothing was saved."
    }
} finally {
    # Delete an incomplete download: it may contain customer data.
    if ($partial -and (Test-Path -LiteralPath $partial)) {
        Remove-Item -LiteralPath $partial -Force -ErrorAction SilentlyContinue
    }
    # Sign out so the server ends the session, then drop the in-memory session.
    if ($signedIn) {
        try {
            $null = Invoke-ApiPost '/auth/logout' $null $csrf
            Write-Step 'Signed out.'
        } catch {
            Write-Problem 'Could not sign out cleanly; the session expires on its own within 30 minutes.'
        }
    }
    $csrf = $null
    $login = $null
    $script:Session = $null
}

exit $exitCode
