[CmdletBinding()]
param([switch]$Restore)

$ErrorActionPreference = 'Stop'
$destination = Join-Path $HOME '.agents\skills\orchestration'
$entry = Join-Path $destination 'SKILL.md'
$backup = Join-Path $destination 'references\orca.md'
$source = Join-Path $PSScriptRoot 'orchestration\SKILL.md'
$originalDigest = '2BD7EBB2241027B4EC3C1FD94D6DD72E34CE7EE8740F60817D4554AE6A581758'
function Get-InstalledDigest([string]$File) {
    if (Test-Path -LiteralPath $File -PathType Leaf) {
        return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash
    }
    return ''
}
foreach ($item in @($destination, $entry, $backup, (Join-Path $destination 'scripts'), (Join-Path $destination 'references'))) {
    if ((Test-Path -LiteralPath $item) -and (Get-Item -LiteralPath $item -Force).LinkType) {
        throw "Unexpected link at $item. No changes made."
    }
}
$current = Get-InstalledDigest $entry
$desired = Get-InstalledDigest $source
if (!$desired) { throw 'Missing packaged skill.' }
if ($Restore) {
    if ($current -ne $desired -or (Get-InstalledDigest $backup) -ne $originalDigest) {
        throw 'Restore requires the matching installed skill and original Orca backup.'
    }
    Copy-Item -LiteralPath $backup -Destination $entry -Force
    Write-Output "Restored the original Orca entry at $entry"
    return
}
if ($current -and $current -ne $desired -and $current -ne $originalDigest) {
    throw 'Existing skill differs from the known Orca stub. Leaving it unchanged.'
}
if ($current -eq $originalDigest) {
    if ((Test-Path -LiteralPath $backup) -and (Get-InstalledDigest $backup) -ne $originalDigest) {
        throw 'Unexpected Orca backup. Leaving it unchanged.'
    }
    New-Item -ItemType Directory -Path (Split-Path -Parent $backup) -Force | Out-Null
    if (!(Test-Path -LiteralPath $backup)) { Copy-Item -LiteralPath $entry -Destination $backup }
    if ((Get-InstalledDigest $backup) -ne $originalDigest) { throw 'Backup verification failed.' }
}
$scripts = Join-Path $destination 'scripts'
New-Item -ItemType Directory -Path $scripts -Force | Out-Null
foreach ($file in 'policy.mjs','scheduler.mjs','dashboard.mjs','workers.mjs','lite.mjs') {
    $target = Join-Path $scripts $file
    if ((Test-Path -LiteralPath $target) -and (Get-Item -LiteralPath $target -Force).LinkType) {
        throw "Unexpected script link at $target."
    }
    $src = Join-Path $PSScriptRoot $file
    Copy-Item -LiteralPath $src -Destination $target -Force
    if ((Get-InstalledDigest $src) -ne (Get-InstalledDigest $target)) { throw "Failed to install $file." }
}
if ((Get-InstalledDigest $entry) -ne $current) { throw 'Skill changed during installation.' }
Copy-Item -LiteralPath $source -Destination $entry -Force
if ((Get-InstalledDigest $entry) -ne $desired) { throw 'Installed skill verification failed.' }
Write-Output "Installed $entry"
