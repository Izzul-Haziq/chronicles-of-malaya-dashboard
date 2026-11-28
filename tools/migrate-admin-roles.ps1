<#
.SYNOPSIS
    Migrates Chronicles of Malaya admin accounts from the legacy `Admin: true`
    flag to the Role values introduced in Phase F.

    Role values: 0 student, 1 teacher, 2 coordinator, 3 admin.

.DESCRIPTION
    Runs in two independent steps, because the live dashboard has to keep working
    in between:

      1. Add Role 3 to every account carrying `Admin: true`. The flag is KEPT, so
         the deployed dashboard (which still decides "am I admin?" from the flag)
         and the new rules (which accept either) both agree. Run this before or
         with the Phase F web release.

      2. Remove the `Admin` field. Only run this once the new dashboard is live
         and no client reads the flag any more (Phase 6).

    Dry run is the default. Nothing is written without -Apply.

.EXAMPLE
    ./tools/migrate-admin-roles.ps1

.EXAMPLE
    ./tools/migrate-admin-roles.ps1 -Apply

.EXAMPLE
    ./tools/migrate-admin-roles.ps1 -RemoveAdminFlag -Apply
#>

param(
    [string]$Project = "chronicles-of-malaya",
    [switch]$Apply,
    [switch]$RemoveAdminFlag
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Net.Http

$storePath = Join-Path $env:USERPROFILE ".config\configstore\firebase-tools.json"
$docsBase = "https://firestore.googleapis.com/v1/projects/$Project/databases/(default)/documents"

function Get-Token {
    $cfg = Get-Content -LiteralPath $storePath -Raw | ConvertFrom-Json
    $token = $cfg.tokens.access_token

    $probe = New-Object System.Net.Http.HttpClient
    $probe.DefaultRequestHeaders.Authorization =
        New-Object System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", $token)
    $resp = $probe.GetAsync("$docsBase/users?pageSize=1").Result
    $probe.Dispose()

    if ([int]$resp.StatusCode -eq 401) {
        Write-Host "Access token expired; asking the CLI to refresh it..."
        # firebase writes its progress banner to stderr, which PowerShell turns
        # into a terminating NativeCommandError while ErrorActionPreference is
        # "Stop"; relax it for this one call.
        $previous = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        firebase projects:list --json *> $null
        $ErrorActionPreference = $previous
        $cfg = Get-Content -LiteralPath $storePath -Raw | ConvertFrom-Json
        $token = $cfg.tokens.access_token
    }
    return $token
}

$http = New-Object System.Net.Http.HttpClient
$http.DefaultRequestHeaders.Authorization =
    New-Object System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", (Get-Token))

# --- find candidates --------------------------------------------------------
# Listing users is a plain paged read; the role filter happens client-side so the
# script needs no composite index.
$candidates = New-Object System.Collections.ArrayList
$pageToken = $null
do {
    $url = "$docsBase/users?pageSize=300"
    if ($pageToken) { $url += "&pageToken=$pageToken" }
    $resp = $http.GetAsync($url).Result
    if ([int]$resp.StatusCode -ne 200) {
        throw "listing users failed: $($resp.StatusCode) $($resp.Content.ReadAsStringAsync().Result)"
    }
    $page = $resp.Content.ReadAsStringAsync().Result | ConvertFrom-Json
    foreach ($doc in $page.documents) {
        $fields = $doc.fields
        $isAdmin = $fields.Admin -and $fields.Admin.booleanValue -eq $true
        $role = if ($fields.Role -and $null -ne $fields.Role.integerValue) { [int]$fields.Role.integerValue } else { $null }
        if ($isAdmin) {
            [void]$candidates.Add([pscustomobject]@{
                Id       = ($doc.name -split '/')[-1]
                Username = if ($fields.Username) { $fields.Username.stringValue } else { "" }
                Role     = $role
            })
        }
    }
    $pageToken = $page.nextPageToken
} while ($pageToken)

if ($candidates.Count -eq 0) {
    Write-Host "No account carries Admin: true. Nothing to do."
    $http.Dispose()
    exit 0
}

Write-Host ""
Write-Host "Accounts with the legacy Admin flag: $($candidates.Count)"
$candidates | ForEach-Object {
    Write-Host ("  {0}  {1,-24} Role={2}" -f $_.Id, $_.Username, $_.Role)
}
Write-Host ""

if ($RemoveAdminFlag) {
    Write-Host "Mode: REMOVE the Admin flag (Phase 6). Every listed account must already have Role 3."
    $missing = $candidates | Where-Object { $_.Role -ne 3 }
    if ($missing) {
        Write-Host "Refusing: these accounts do not have Role 3 yet. Run the default mode first:" -ForegroundColor Red
        $missing | ForEach-Object { Write-Host ("  {0} (Role={1})" -f $_.Id, $_.Role) }
        $http.Dispose()
        exit 1
    }
} else {
    Write-Host "Mode: ADD Role 3, keep the Admin flag (safe while the old dashboard is live)."
}

if (-not $Apply) {
    Write-Host ""
    Write-Host "DRY RUN - nothing written. Re-run with -Apply to commit these changes."
    $http.Dispose()
    exit 0
}

# --- apply ------------------------------------------------------------------
$failures = 0
foreach ($account in $candidates) {
    $updateMask = if ($RemoveAdminFlag) { "updateMask.fieldPaths=Admin" } else { "updateMask.fieldPaths=Role" }
    $body = if ($RemoveAdminFlag) {
        @{ fields = @{ Admin = @{ booleanValue = $false } } } | ConvertTo-Json -Depth 6
    } else {
        @{ fields = @{ Role = @{ integerValue = 3 } } } | ConvertTo-Json -Depth 6
    }
    $content = New-Object System.Net.Http.StringContent($body, [System.Text.Encoding]::UTF8, "application/json")
    # Windows PowerShell runs on .NET Framework, whose HttpClient has no
    # PatchAsync (added in .NET 5), so build the request by hand.
    $request = New-Object System.Net.Http.HttpRequestMessage
    $request.Method = New-Object System.Net.Http.HttpMethod("PATCH")
    $request.RequestUri = New-Object System.Uri("$docsBase/users/$($account.Id)?$updateMask")
    $request.Content = $content
    $resp = $http.SendAsync($request).Result
    $request.Dispose()
    if ([int]$resp.StatusCode -eq 200) {
        Write-Host ("  updated {0}" -f $account.Id)
    } else {
        $failures++
        Write-Host ("  FAILED  {0}: {1} {2}" -f $account.Id, [int]$resp.StatusCode, $resp.Content.ReadAsStringAsync().Result) -ForegroundColor Red
    }
}

$http.Dispose()
Write-Host ""
if ($failures -gt 0) {
    Write-Host "$failures update(s) failed." -ForegroundColor Red
    exit 1
}
Write-Host "Done. $($candidates.Count) account(s) updated."
