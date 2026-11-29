$ErrorActionPreference = "Stop"
$authBase = "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1"
$fsBase = "http://127.0.0.1:8080/v1/projects/chronicles-of-malaya/databases/(default)/documents"
$fnUrl = "http://127.0.0.1:5001/chronicles-of-malaya/asia-southeast1/adminAccounts"
$key = "fake"
try { Invoke-RestMethod -Uri "http://127.0.0.1:9099/emulator/v1/projects/chronicles-of-malaya/accounts" -Method Delete | Out-Null } catch {}
try { Invoke-RestMethod -Uri "http://127.0.0.1:8080/emulator/v1/projects/chronicles-of-malaya/databases/(default)/documents" -Method Delete | Out-Null } catch {}

function New-TestUser($email, $password) {
    $body = @{ email = $email; password = $password; returnSecureToken = $true } | ConvertTo-Json
    Invoke-RestMethod -Uri "$authBase/accounts:signUp?key=$key" -Method Post -ContentType "application/json" -Body $body
}

function Set-Profile($uid, $role, $username) {
    $body = @{ fields = @{ Role = @{ integerValue = "$role" }; Username = @{ stringValue = $username } } } | ConvertTo-Json -Depth 5
    Invoke-RestMethod -Uri "$fsBase/users/$uid" -Method Patch -ContentType "application/json" -Body $body -Headers @{ Authorization = "Bearer owner" } | Out-Null
}

function Invoke-Admin($token, $payload) {
    $body = @{ data = $payload } | ConvertTo-Json -Depth 6
    Invoke-RestMethod -Uri $fnUrl -Method Post -Headers @{ Authorization = "Bearer $token" } -ContentType "application/json" -Body $body
}

function Get-Failure($token, $payload) {
    try {
        Invoke-Admin $token $payload | Out-Null
        return "NO-ERROR (unexpected)"
    } catch {
        $detail = $_.ErrorDetails.Message
        if (-not $detail) { $detail = $_.Exception.Message }
        return $detail
    }
}

"--- setup ---"
$admin = New-TestUser "admin@test.local" "Passw0rd!"
$teacher = New-TestUser "teacher@test.local" "Passw0rd!"
$student = New-TestUser "student@test.local" "Passw0rd!"
Set-Profile $admin.localId 3 "Admin"
Set-Profile $teacher.localId 1 "Cikgu Aminah"
"admin uid:   $($admin.localId)"
"teacher uid: $($teacher.localId)"

"`n--- 1. list (as admin) ---"
$list = Invoke-Admin $admin.idToken @{ action = "list" }
"users: $($list.result.users.Count)  scanned: $($list.result.scanned)  truncated: $($list.result.truncated)"
$list.result.users | ForEach-Object { "  $($_.profile.Username) | $($_.email) | Role=$($_.profile.Role) | disabled=$($_.disabled)" }

"`n--- 2. list (as non-admin, must be denied) ---"
Get-Failure $teacher.idToken @{ action = "list" }

"`n--- 3. list (signed out, must be denied) ---"
Get-Failure "" @{ action = "list" }

"`n--- 4. setDisabled true ---"
$r = Invoke-Admin $admin.idToken @{ action = "setDisabled"; uid = $teacher.localId; disabled = $true }
"disabled = $($r.result.disabled)"
$again = Invoke-Admin $admin.idToken @{ action = "list" }
($again.result.users | Where-Object { $_.uid -eq $teacher.localId }).disabled

"`n--- 5. setDisabled false ---"
$r = Invoke-Admin $admin.idToken @{ action = "setDisabled"; uid = $teacher.localId; disabled = $false }
"disabled = $($r.result.disabled)"

"`n--- 6. resetLink ---"
$r = Invoke-Admin $admin.idToken @{ action = "resetLink"; uid = $teacher.localId; continueUrl = "https://chronicles-of-malaya.web.app/admin" }
"email: $($r.result.email)"
"link:  $($r.result.link)"

"`n--- 7. resetLink with a hostile continueUrl (must fall back to prod origin) ---"
$r = Invoke-Admin $admin.idToken @{ action = "resetLink"; uid = $teacher.localId; continueUrl = "https://evil.example/x" }
"link:  $($r.result.link)"

"`n--- 8. updateEmail ---"
$r = Invoke-Admin $admin.idToken @{ action = "updateEmail"; uid = $teacher.localId; email = "  Cikgu.Aminah@School.EDU " }
"email now: $($r.result.email) (was $($r.result.previous))"
$doc = Invoke-RestMethod -Uri "$fsBase/users/$($teacher.localId)" -Method Get -Headers @{ Authorization = "Bearer owner" }
"profile mirror: $($doc.fields.Email.stringValue)"

"`n--- 9. updateEmail to an address already in use (must fail) ---"
Get-Failure $admin.idToken @{ action = "updateEmail"; uid = $teacher.localId; email = "student@test.local" }

"`n--- 10. invalid input (must fail) ---"
Get-Failure $admin.idToken @{ action = "setDisabled"; uid = $teacher.localId; disabled = "yes" }
Get-Failure $admin.idToken @{ action = "delete" }

"`n--- 11. disable self (must fail) ---"
Get-Failure $admin.idToken @{ action = "setDisabled"; uid = $admin.localId; disabled = $true }

"`n--- 12. delete self (must fail) ---"
Get-Failure $admin.idToken @{ action = "delete"; uid = $admin.localId }

"`n--- 13. revokeSessions ---"
$r = Invoke-Admin $admin.idToken @{ action = "revokeSessions"; uid = $teacher.localId }
"revoked: $($r.result.uid)"

"`n--- 14. delete the teacher login ---"
$r = Invoke-Admin $admin.idToken @{ action = "delete"; uid = $teacher.localId }
"deleted: $($r.result.email)"
$after = Invoke-Admin $admin.idToken @{ action = "list" }
"users left: $($after.result.users.Count)"
$profileGone = "unknown"
try { Invoke-RestMethod -Uri "$fsBase/users/$($teacher.localId)" -Method Get -Headers @{ Authorization = "Bearer owner" } | Out-Null; $profileGone = "still there" } catch { $profileGone = "removed" }
"profile doc: $profileGone"

"`n--- 15. delete a login that no longer exists (must fail) ---"
Get-Failure $admin.idToken @{ action = "delete"; uid = $teacher.localId }

"`n--- 16. unknown action (must fail) ---"
Get-Failure $admin.idToken @{ action = "promote" }

"`nDONE"

