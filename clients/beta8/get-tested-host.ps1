# Resolve the tested Windows host for one caller. No PATH or profile changes.
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$package = @(Get-AppxPackage -Name OpenAI.Codex)
if ($package.Count -ne 1 -or $package[0].PublisherId -ne '2p2nqsd0c76g0') {
    throw 'Expected one registered OpenAI Codex desktop package for the current user.'
}
$exe = Join-Path $package[0].InstallLocation 'app/resources/codex.exe'
$expected = 'fec77e622ad6f7f56da64dfc0cfc52adc0b5e2d86fe05c70460c2ec1c3d2c330'
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $exe).Hash -ne $expected) {
    throw 'This build was not measured with beta.8. Check its performance separately.'
}
$exe
