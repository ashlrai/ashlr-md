# One-command Windows install. From PowerShell:
#   irm https://raw.githubusercontent.com/ashlrai/ashlr-md/main/scripts/install.ps1 | iex
# Downloads the latest GitHub release installer and, on Windows, runs it
# silently. On any other OS it only resolves the URL and checks that the
# download answers, so the command can be checked without a Windows machine.
$ErrorActionPreference = 'Stop'

# The command this script is run with, for errors that end on "run it again".
$script:AshlrInstallCommand = 'irm https://raw.githubusercontent.com/ashlrai/ashlr-md/main/scripts/install.ps1 | iex'

# The HTTP status a failed web request carried, or 0 when no answer came back
# (offline, DNS, proxy, TLS).
function Get-AshlrHttpStatus {
  param($ErrorRecord)
  try {
    $response = $ErrorRecord.Exception.Response
    if ($response) { return [int]$response.StatusCode }
  } catch {
    # An exception with no Response (strict mode throws on the missing property).
  }
  return 0
}

# Why the release lookup failed and what to do about it. PowerShell's own
# words ("The remote server returned an error: (403) Forbidden.") name no
# next step, and the common causes each have a different one.
function Get-AshlrLookupFailure {
  param(
    [int]$Status,
    [string]$Repo,
    [string]$Reason
  )
  $manual = "download the installer yourself: https://github.com/$Repo/releases/latest"
  $again = "run the install again ($script:AshlrInstallCommand)"
  if ($Status -eq 401) {
    return "GitHub rejected the token in GITHUB_TOKEN (HTTP 401). The lookup needs no token: run 'Remove-Item Env:GITHUB_TOKEN', then $again."
  }
  if ($Status -eq 403 -or $Status -eq 429) {
    return "GitHub refused the release lookup (HTTP $Status), most often because this network has used up its hourly limit of anonymous requests. Wait an hour and $again, or $manual"
  }
  if ($Status -eq 404) {
    return "$Repo has no published release (HTTP 404). If ASHLR_GITHUB_REPO is set, run 'Remove-Item Env:ASHLR_GITHUB_REPO' to use ashlrai/ashlr-md, then $again."
  }
  if ($Status -eq 0) {
    return "Could not reach api.github.com to look up the latest release ($Reason). Check your internet connection or proxy ('Test-NetConnection api.github.com -Port 443'), then $again, or $manual"
  }
  return "GitHub answered the release lookup with HTTP $Status ($Reason). Check https://www.githubstatus.com, then $again in a few minutes, or $manual"
}

# What a nonzero installer exit code means and what to do, or $null when the
# install worked. msiexec answers 3010 for "installed, restart needed", which
# used to be reported as a failure.
function Get-AshlrInstallerFailure {
  param(
    $ExitCode,
    [string]$Path
  )
  if ($ExitCode -eq 0 -or $ExitCode -eq 3010) { return $null }
  if ($ExitCode -eq 1618) {
    return "Another installation is already running (installer exit 1618). Wait for it to finish, or restart Windows, then run the install again ($script:AshlrInstallCommand)."
  }
  return "The installer exited $ExitCode. Run it by hand to see why it failed: $Path"
}

function Test-AshlrWindows {
  if ($PSVersionTable.PSEdition -eq 'Desktop') { return $true }
  return ($IsWindows -eq $true)
}

function Get-AshlrReleaseInstaller {
  param(
    [string]$Repo = 'ashlrai/ashlr-md'
  )
  if ($Repo -notmatch '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$') {
    throw "ASHLR_GITHUB_REPO ('$Repo') must look like owner/name. Set `$env:ASHLR_GITHUB_REPO = 'ashlrai/ashlr-md' (or run 'Remove-Item Env:ASHLR_GITHUB_REPO'), then re-run scripts/install.ps1."
  }
  $api = "https://api.github.com/repos/$Repo/releases/latest"
  $headers = @{
    Accept = 'application/vnd.github+json'
    'User-Agent' = 'ashlr-md-install'
  }
  if ($env:GITHUB_TOKEN) {
    $headers.Authorization = "Bearer $($env:GITHUB_TOKEN)"
  }
  try {
    $release = Invoke-RestMethod -Uri $api -Headers $headers
  } catch {
    throw (Get-AshlrLookupFailure -Status (Get-AshlrHttpStatus $_) -Repo $Repo -Reason $_.Exception.Message)
  }
  $assets = @($release.assets)
  $exe = @($assets | Where-Object { $_.name -like '*_x64-setup.exe' })
  $msi = @($assets | Where-Object { $_.name -like '*_x64_en-US.msi' })
  if ($exe.Count -eq 1) {
    $chosen = $exe[0]
  } elseif ($msi.Count -eq 1) {
    $chosen = $msi[0]
  } else {
    throw "The latest release has no single Windows installer (found $($exe.Count) setup.exe and $($msi.Count) msi assets). Download it yourself: https://github.com/$Repo/releases/latest"
  }
  $url = [string]$chosen.browser_download_url
  if ($url -notlike 'https://*') {
    throw "Refusing a non-HTTPS download URL for security. Download the release manually from https://github.com/$Repo/releases/latest"
  }
  [pscustomobject]@{
    Tag = [string]$release.tag_name
    Name = [string]$chosen.name
    Url = $url
  }
}

function Test-AshlrDownloadUrl {
  param([Parameter(Mandatory = $true)][string]$Url)
  if ($Url -notlike 'https://*') {
    throw "Refusing a non-HTTPS download URL for security. Pass an https:// release asset URL, or download from https://github.com/ashlrai/ashlr-md/releases/latest"
  }
  try {
    $head = Invoke-WebRequest -Uri $Url -Method Head -MaximumRedirection 5
    if ($head.StatusCode -eq 200) { return }
  } catch {
    # Some hosts reject HEAD. A one-byte GET still proves the URL resolves.
  }
  try {
    $probe = Invoke-WebRequest -Uri $Url -Headers @{ Range = 'bytes=0-0' } -MaximumRedirection 5
  } catch {
    throw "The download URL did not answer ($($_.Exception.Message)): $Url. Check your internet connection, and that the asset still exists under the repo's releases page."
  }
  if ($probe.StatusCode -ne 200 -and $probe.StatusCode -ne 206) {
    throw "Download URL returned HTTP $($probe.StatusCode): $Url. Check the asset still exists under the repo's releases page."
  }
}

function Install-AshlrRelease {
  param($Installer)
  $dest = Join-Path ([System.IO.Path]::GetTempPath()) $Installer.Name
  Write-Host "Downloading $($Installer.Name) from $($Installer.Tag)..."
  try {
    Invoke-WebRequest -Uri $Installer.Url -OutFile $dest
  } catch {
    throw "Could not download $($Installer.Name) to ${dest} ($($_.Exception.Message)). Check your internet connection and that the disk has room, then run the install again ($script:AshlrInstallCommand), or download it in a browser: $($Installer.Url)"
  }
  try {
    if ($Installer.Name -like '*.msi') {
      $proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', $dest, '/qn', '/norestart') -Wait -PassThru
    } else {
      $proc = Start-Process -FilePath $dest -ArgumentList '/S' -Wait -PassThru
    }
  } catch {
    throw "Windows would not start the installer ($($_.Exception.Message)). Security software or a damaged download is the usual cause: delete $dest and run the install again ($script:AshlrInstallCommand), or run the installer by hand."
  }
  $failure = Get-AshlrInstallerFailure -ExitCode $proc.ExitCode -Path $dest
  if ($failure) { throw $failure }
  if ($proc.ExitCode -eq 3010) {
    Write-Host "Installation complete. Restart Windows to finish it."
  } else {
    Write-Host "Installation complete."
  }
}

if ($MyInvocation.InvocationName -eq '.') { return }

$repo = if ($env:ASHLR_GITHUB_REPO) { $env:ASHLR_GITHUB_REPO } else { 'ashlrai/ashlr-md' }
$installer = Get-AshlrReleaseInstaller -Repo $repo
Write-Host "release $($installer.Tag) $($installer.Name)"
Write-Host $installer.Url
if (Test-AshlrWindows) {
  Install-AshlrRelease -Installer $installer
} else {
  Test-AshlrDownloadUrl -Url $installer.Url
  Write-Host "Download URL resolved. Silent install runs on Windows: the setup.exe uses /S, and the msi uses msiexec /qn."
}
