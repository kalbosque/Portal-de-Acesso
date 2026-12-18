$ErrorActionPreference = 'SilentlyContinue'

$Workspace = 'C:\sistema-impressao'
$LogFile = Join-Path $Workspace 'monitor_sistema.log'
$StateFile = Join-Path $Workspace 'monitor_sistema_estado.json'
$EnvFile = Join-Path $Workspace '.env'
$DockerDesktop = 'C:\Users\Servidor-XML\AppData\Local\Programs\DockerDesktop\Docker Desktop.exe'
$PublicUrl = 'https://portaldoacessos.taildbf5af.ts.net:8443/estudos/login'
$ExpectedServices = @('db', 'web', 'worker', 'caddy', 'cloudflared', 'evolution-api', 'backup')
$WhatsAppUrl = if ($env:MONITOR_WHATSAPP_URL) { $env:MONITOR_WHATSAPP_URL } else { 'http://127.0.0.1:8081' }
$WhatsAppInstance = if ($env:MONITOR_WHATSAPP_INSTANCE) { $env:MONITOR_WHATSAPP_INSTANCE } else { 'portaldoacessos' }
$WhatsAppNumber = $env:MONITOR_WHATSAPP_NUMBER
$EvolutionKey = $env:EVOLUTION_API_KEY

if (Test-Path -LiteralPath $EnvFile) {
    foreach ($line in (Get-Content -LiteralPath $EnvFile)) {
        if ($line -match '^\s*EVOLUTION_API_KEY\s*=\s*([^#\s]+)') { $EvolutionKey = $matches[1] }
        if (-not $WhatsAppNumber -and $line -match '^\s*WHATSAPP_NUMBER\s*=\s*([^#\s]+)') { $WhatsAppNumber = $matches[1] }
        if (-not $WhatsAppNumber -and $line -match '^\s*MONITOR_WHATSAPP_NUMBER\s*=\s*([^#\s]+)') { $WhatsAppNumber = $matches[1] }
        if ($env:MONITOR_WHATSAPP_INSTANCE -eq $null -and $line -match '^\s*MONITOR_WHATSAPP_INSTANCE\s*=\s*([^#\s]+)') { $WhatsAppInstance = $matches[1] }
    }
}

function Write-MonitorLog([string]$Message) {
    $line = "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $Message"
    Add-Content -LiteralPath $LogFile -Value $line -Encoding UTF8
}

function Send-WhatsAppAlert([string]$Message, [string]$Status) {
    if (-not $WhatsAppNumber -or -not $EvolutionKey) {
        Write-MonitorLog 'WhatsApp ainda nao configurado para o monitor (falta numero ou chave da Evolution API).'
        return
    }

    $previousStatus = ''
    if (Test-Path -LiteralPath $StateFile) {
        try { $previousStatus = (Get-Content -Raw -LiteralPath $StateFile | ConvertFrom-Json).status } catch { }
    }
    if ($previousStatus -eq $Status) { return }

    try {
        $payload = @{ number = $WhatsAppNumber; text = $Message } | ConvertTo-Json -Compress
        $headers = @{ apikey = $EvolutionKey; Authorization = "Bearer $EvolutionKey" }
        $uri = "$WhatsAppUrl/message/sendText/$WhatsAppInstance"
        Invoke-RestMethod -Method Post -Uri $uri -Headers $headers -ContentType 'application/json' -Body $payload -TimeoutSec 15 | Out-Null
        @{ status = $Status; updated_at = (Get-Date).ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $StateFile -Encoding UTF8
        Write-MonitorLog "WhatsApp enviado: $Status."
    } catch {
        Write-MonitorLog "ERRO: nao foi possivel enviar alerta pelo WhatsApp: $($_.Exception.Message)"
    }
}

function Test-DockerReady {
    docker info *> $null
    return ($LASTEXITCODE -eq 0)
}

function Start-DockerIfNeeded {
    if (Test-DockerReady) { return $true }
    Write-MonitorLog 'Docker nao respondeu; iniciando Docker Desktop.'
    if (Test-Path -LiteralPath $DockerDesktop) {
        Start-Process -FilePath $DockerDesktop | Out-Null
    }
    for ($i = 1; $i -le 18; $i++) {
        Start-Sleep -Seconds 5
        if (Test-DockerReady) {
            Write-MonitorLog 'Docker voltou a responder.'
            return $true
        }
    }
    Write-MonitorLog 'ERRO: Docker continua indisponivel apos a tentativa de recuperacao.'
    return $false
}

Set-Location -LiteralPath $Workspace
Write-MonitorLog 'Verificacao iniciada.'

if (-not (Start-DockerIfNeeded)) {
    $message = "ALERTA Estudo: Docker Desktop esta indisponivel em $(Get-Date -Format 'dd/MM/yyyy HH:mm'). O sistema pode estar fora do ar."
    Write-MonitorLog $message
    Send-WhatsAppAlert $message 'docker-indisponivel'
    exit 1
}

$running = @(docker compose ps --services --status running)
$missing = @($ExpectedServices | Where-Object { $_ -notin $running })
if ($missing.Count -gt 0) {
    Write-MonitorLog "Servicos ausentes: $($missing -join ', '). Executando docker compose up -d."
    docker compose up -d *> $null
    if ($LASTEXITCODE -eq 0) { Write-MonitorLog 'Servicos solicitados novamente com sucesso.' }
    else { Write-MonitorLog 'ERRO: falha ao solicitar os servicos.' }
}

$issues = @()
if ($missing.Count -gt 0) { $issues += "servicos ausentes: $($missing -join ', ')" }

try {
    $response = Invoke-WebRequest -UseBasicParsing -Uri $PublicUrl -TimeoutSec 15
    if ($response.StatusCode -ge 200 -and $response.StatusCode -lt 500) {
        Write-MonitorLog "Link publico OK (HTTP $($response.StatusCode))."
    } else {
        Write-MonitorLog "AVISO: link publico respondeu HTTP $($response.StatusCode)."
    }
} catch {
    Write-MonitorLog "AVISO: link publico indisponivel: $($_.Exception.Message)"
    $issues += 'link publico indisponivel'
}

if ($issues.Count -gt 0) {
    $message = "ALERTA Estudo: $($issues -join '; '). Verifique o sistema. $(Get-Date -Format 'dd/MM/yyyy HH:mm')"
    Send-WhatsAppAlert $message 'problema-detectado'
} else {
    Send-WhatsAppAlert "OK Estudo: sistema recuperado e link publico funcionando. $(Get-Date -Format 'dd/MM/yyyy HH:mm')" 'ok'
}

Write-MonitorLog 'Verificacao finalizada.'
