@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
set "COMPOSE_PROJECT_NAME="
set "COMPOSE_FILE=compose.yaml"
set "COMPOSE_ENV_FILES="
set "COMPOSE_DISABLE_ENV_FILE="
set "image=pcre-runtime:2.0.0-beta.6"
set "file=pcre-runtime-2.0.0-beta.6-linux-amd64.tar.gz"
powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; function Get-ArchiveDigest($path) { $f=[IO.File]::OpenRead($path); $h=[Security.Cryptography.SHA256]::Create(); try { [BitConverter]::ToString($h.ComputeHash($f)).Replace('-','') } finally { $h.Dispose(); $f.Dispose() } }; if ((Get-ArchiveDigest 'compose.policy.yaml') -ne '@POLICY_SHA256@' -or (Get-ArchiveDigest 'compose.yaml') -ne 'f3a9aaf9c9afc41e6b83429e5aabc564898f9cd4e60a961278c01251c8453ec4' -or (Get-ArchiveDigest $env:file) -ne '4bc4b4920ea0886d5f1e119625361cd76e9750295cfc1e473729ef78bb944b5b') { throw 'Checksum mismatch' }; if (![IO.File]::Exists('.env')) { $port=$env:PCRE_HOST_PORT; if (!$port) { $port='43872' }; if ($port -notmatch '^(0|[1-9][0-9]{0,4})$' -or [int]$port -gt 65535) { throw 'Invalid PCRE_HOST_PORT' }; $text='COMPOSE_PROJECT_NAME=pcre-b6-'+[guid]::NewGuid().ToString('N')+[char]10+'PCRE_HOST_PORT='+$port+[char]10; $bytes=[Text.Encoding]::ASCII.GetBytes($text); $out=[IO.File]::Open('.env',[IO.FileMode]::CreateNew); try { $out.Write($bytes,0,$bytes.Length) } finally { $out.Dispose() } }; $s=[IO.File]::ReadAllText('.env'); if ($s -cnotmatch '\ACOMPOSE_PROJECT_NAME=pcre-b6-[0-9a-f]{32}\r?\nPCRE_HOST_PORT=(0|[1-9][0-9]{0,4})\r?\n?\z' -or [int]$Matches[1] -gt 65535) { throw 'Unexpected .env. Use a clean installation directory.' }"
if errorlevel 1 exit /b 1
set "PCRE_HOST_PORT="
for /f "usebackq tokens=1,2 delims==" %%a in (".env") do set "%%a=%%b"
if not defined COMPOSE_PROJECT_NAME exit /b 1
if not defined PCRE_HOST_PORT exit /b 1
docker compose version || exit /b 1
set "platform="
for /f "delims=" %%a in ('docker info --format "{{.OSType}} {{.Architecture}}"') do set "platform=%%a"
if not "%platform%"=="linux x86_64" if not "%platform%"=="linux amd64" (
  echo Linux amd64 Docker required
  exit /b 1
)
docker image inspect "%image%" >nul 2>nul
if errorlevel 1 (
  docker load --input "%file%" || exit /b 1
)
set "loaded="
for /f "delims=" %%a in ('docker image inspect --format "{{.Id}}" "%image%"') do set "loaded=%%a"
if not "%loaded%"=="sha256:1929fa94b418da785b9ea415723b3c4c9c8c886693adeb22a73a13f726a8b0b5" if not "%loaded%"=="sha256:57c119e1f32ab10b9246da95c9cbd442712ba69e0b8d8551ae591a186317f034" (
  echo Unexpected Docker image. No containers started.
  exit /b 1
)
set "policy="
set "PCRE_POLICY_SHA256="
if exist policies.json (
  if not exist .policy-enabled (echo enabled>.policy-enabled) || exit /b 1
  for /f "delims=" %%a in ('powershell.exe -NoProfile -NonInteractive -Command "$ErrorActionPreference='Stop'; $file=Get-Item -LiteralPath policies.json -Force; if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { exit 1 }; function Get-ArchiveDigest($path) { $f=[IO.File]::OpenRead($path); $h=[Security.Cryptography.SHA256]::Create(); try { [BitConverter]::ToString($h.ComputeHash($f)).Replace('-','') } finally { $h.Dispose(); $f.Dispose() } }; (Get-ArchiveDigest 'policies.json').ToLowerInvariant()"') do set "PCRE_POLICY_SHA256=%%a"
  if not defined PCRE_POLICY_SHA256 (
    echo Failed to verify policies.json.
    exit /b 1
  )
  set "policy=-f compose.policy.yaml"
) else if exist .policy-enabled (
  echo Missing policies.json. Restore the policy before restarting.
  exit /b 1
)
docker compose -f compose.yaml %policy% up -d --no-build --wait --wait-timeout 180 || exit /b 1
docker compose -f compose.yaml port api 43872 || exit /b 1
echo PCRE is running. Open the address above using http.
echo Use docker compose stop in this directory to stop it.
exit /b 0
