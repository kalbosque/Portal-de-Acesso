param(
    [switch]$AllowRepublish
)

$ErrorActionPreference = 'Stop'

$desktopRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = Split-Path -Parent $desktopRoot
$configPath = Join-Path $desktopRoot 'src-tauri\tauri.conf.json'
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
$version = [string]$config.version

if ([string]::IsNullOrWhiteSpace($version) -or $version -notmatch '^\d+\.\d+\.\d+$') {
    throw "Versao invalida no tauri.conf.json: '$version'"
}

$cargoPath = Join-Path $desktopRoot 'src-tauri\Cargo.toml'
$cargoVersion = [regex]::Match((Get-Content -LiteralPath $cargoPath -Raw), '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
if ($cargoVersion -ne $version) {
    throw "As versoes do Tauri e do Cargo estao diferentes: tauri.conf=$version, Cargo.toml=$cargoVersion"
}

function ConvertFrom-SecureStringPlain {
    param([Parameter(Mandatory)][Security.SecureString]$SecureValue)
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureValue)
    try {
        return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    }
}

$defaultSigningKey = Join-Path $env:USERPROFILE '.tauri\central-atendimento-auto.key'
if ([string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY)) {
    $env:TAURI_SIGNING_PRIVATE_KEY = $defaultSigningKey
}

$usingPasswordlessDefaultKey = $env:TAURI_SIGNING_PRIVATE_KEY -eq $defaultSigningKey
$savedPasswordPath = if ($env:TAURI_SIGNING_PRIVATE_KEY -match '^[A-Za-z]:\\') {
    "$($env:TAURI_SIGNING_PRIVATE_KEY).pass.xml"
} else {
    $null
}
$pendingSaveSecurePassword = $null

if (-not $usingPasswordlessDefaultKey -and [string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD) -and $savedPasswordPath -and (Test-Path -LiteralPath $savedPasswordPath)) {
    try {
        $loadedSecure = Import-Clixml -LiteralPath $savedPasswordPath
        if ($loadedSecure -is [Security.SecureString]) {
            $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ConvertFrom-SecureStringPlain -SecureValue $loadedSecure
        }
    } catch {
        Write-Warning "Nao foi possivel ler a senha salva em ${savedPasswordPath}: $($_.Exception.Message)"
    }
}

if (-not $usingPasswordlessDefaultKey -and [string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD)) {
    $securePassword = Read-Host 'Digite a senha da chave de assinatura' -AsSecureString
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = ConvertFrom-SecureStringPlain -SecureValue $securePassword
    if ([string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD)) {
        throw 'A senha da chave de assinatura nao foi informada.'
    }
    if ($savedPasswordPath) {
        $saveAnswer = Read-Host 'Salvar senha criptografada neste Windows para nao pedir novamente? (S/n)'
        if ([string]::IsNullOrWhiteSpace($saveAnswer) -or $saveAnswer.Trim().ToLowerInvariant() -in @('s', 'sim', 'y', 'yes')) {
            $pendingSaveSecurePassword = $securePassword
        }
    }
}

if ($env:TAURI_SIGNING_PRIVATE_KEY -match '^[A-Za-z]:\\' -and -not (Test-Path -LiteralPath $env:TAURI_SIGNING_PRIVATE_KEY)) {
    throw "Chave privada de assinatura nao encontrada: $env:TAURI_SIGNING_PRIVATE_KEY"
}

if ($env:TAURI_SIGNING_PRIVATE_KEY -match '^[A-Za-z]:\\') {
    $publicKeyPath = "$($env:TAURI_SIGNING_PRIVATE_KEY).pub"
    if (-not (Test-Path -LiteralPath $publicKeyPath)) {
        throw "Chave publica correspondente nao encontrada: $publicKeyPath"
    }
    $configuredPublicKey = ([string]$config.plugins.updater.pubkey).Trim()
    $localPublicKey = (Get-Content -LiteralPath $publicKeyPath -Raw).Trim()
    if ([string]::IsNullOrWhiteSpace($configuredPublicKey) -or $localPublicKey -ne $configuredPublicKey) {
        throw 'A chave publica local nao corresponde a chave configurada no Tauri.'
    }
}

$updates = Join-Path $projectRoot 'backend\static\updates'
$existingLatestPath = Join-Path $updates 'latest.json'
if ((Test-Path -LiteralPath $existingLatestPath) -and -not $AllowRepublish) {
    $existingLatest = Get-Content -LiteralPath $existingLatestPath -Raw | ConvertFrom-Json
    if ($existingLatest.version -and ([version]$version -le [version]$existingLatest.version)) {
        throw "A versao $version nao e maior que a versao publicada $($existingLatest.version). Incremente a versao ou use -AllowRepublish."
    }
}

Push-Location $desktopRoot
try {
    if ($usingPasswordlessDefaultKey -and [string]::IsNullOrWhiteSpace($env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD)) {
        node -e "const { spawnSync } = require('child_process'); const r = spawnSync('node', ['node_modules/@tauri-apps/cli/tauri.js', 'build'], { stdio: 'inherit', env: { ...process.env, TAURI_SIGNING_PRIVATE_KEY_PASSWORD: '' } }); process.exit(r.status ?? 1);"
    } else {
        npm.cmd run build
    }
    if ($LASTEXITCODE -ne 0) {
        throw "Falha ao compilar o instalador Tauri. Codigo: $LASTEXITCODE"
    }
} finally {
    Pop-Location
}

if ($pendingSaveSecurePassword -and $savedPasswordPath) {
    $pendingSaveSecurePassword | Export-Clixml -LiteralPath $savedPasswordPath
    Write-Host "Senha salva criptografada para este usuario Windows em: $savedPasswordPath"
}

$source = Join-Path $desktopRoot "src-tauri\target\release\bundle\nsis\Central de Atendimento Operador_${version}_x64-setup.exe"
$signatureSource = "$source.sig"
$downloads = Join-Path $projectRoot 'backend\static\downloads'
$latest = Join-Path $downloads 'Central-de-Atendimento-Operador-latest.exe'
$updateName = "Central-de-Atendimento-Operador_${version}_x64-setup.exe"
$updateUrl = "https://portaldoacessos.taildbf5af.ts.net:8443/static/updates/$updateName"

if (-not (Test-Path -LiteralPath $source)) {
    throw "Instalador não encontrado: $source"
}
if ((Get-Item -LiteralPath $source).Length -lt 1000000) {
    throw "Instalador com tamanho inesperado: $source"
}
if (-not (Test-Path -LiteralPath $signatureSource)) {
    throw "Assinatura nao encontrada: $signatureSource"
}
$signature = (Get-Content -LiteralPath $signatureSource -Raw).Trim()
if ([string]::IsNullOrWhiteSpace($signature)) {
    throw "Arquivo de assinatura vazio: $signatureSource"
}

New-Item -ItemType Directory -Force -Path $downloads | Out-Null
New-Item -ItemType Directory -Force -Path $updates | Out-Null
Copy-Item -LiteralPath $source -Destination $latest -Force
Copy-Item -LiteralPath $source -Destination (Join-Path $updates $updateName) -Force
Copy-Item -LiteralPath $signatureSource -Destination (Join-Path $updates "$updateName.sig") -Force

$metadata = [ordered]@{
    version = $version
    notes = "Atualizacao da Central de Atendimento para a versao $version."
    pub_date = (Get-Date).ToUniversalTime().ToString('o')
    platforms = [ordered]@{
        'windows-x86_64' = [ordered]@{
            url = $updateUrl
    signature = $signature
        }
    }
}
[System.IO.File]::WriteAllText((Join-Path $updates 'latest.json'), ($metadata | ConvertTo-Json -Depth 6), [System.Text.UTF8Encoding]::new($false))
Write-Host "Instalador publicado na página: $latest"
