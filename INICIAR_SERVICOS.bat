@echo off
setlocal

cd /d C:\sistema-impressao

echo Iniciando os servicos do Sistema de Impressao...

docker info >nul 2>&1
if errorlevel 1 (
    echo Docker Desktop ainda nao esta pronto. Aguarde alguns segundos e tente novamente.
    exit /b 1
)

docker compose up -d
if errorlevel 1 (
    echo Falha ao iniciar os servicos.
    exit /b 1
)

echo.
echo Servicos iniciados. Verificando status:
docker compose ps

echo.
echo Aguardando o servidor web ficar disponivel...
ping 127.0.0.1 -n 6 >nul
goto servidor_pronto

:servidor_pronto
echo Servidor web pronto.

set "TAURI_EXE="
if exist "%ProgramFiles%\Central de Atendimento\central-atendimento-operador.exe" set "TAURI_EXE=%ProgramFiles%\Central de Atendimento\central-atendimento-operador.exe"
if not defined TAURI_EXE if exist "%LOCALAPPDATA%\Programs\Central de Atendimento\central-atendimento-operador.exe" set "TAURI_EXE=%LOCALAPPDATA%\Programs\Central de Atendimento\central-atendimento-operador.exe"
if not defined TAURI_EXE if exist "%~dp0central-atendimento-desktop\src-tauri\target\release\central-atendimento-operador.exe" set "TAURI_EXE=%~dp0central-atendimento-desktop\src-tauri\target\release\central-atendimento-operador.exe"
if not defined TAURI_EXE if exist "%~dp0central-atendimento-desktop\src-tauri\target\debug\central-atendimento-operador.exe" set "TAURI_EXE=%~dp0central-atendimento-desktop\src-tauri\target\debug\central-atendimento-operador.exe"

if not defined TAURI_EXE (
    echo [AVISO] Executavel do Tauri nao encontrado.
    goto fim
)

tasklist /FI "IMAGENAME eq central-atendimento-operador.exe" | find /I "central-atendimento-operador.exe" >nul
if not errorlevel 1 (
    echo Tauri ja esta em execucao.
    goto fim
)

echo Iniciando Central de Atendimento...
start "Central de Atendimento" "%TAURI_EXE%"

:fim

endlocal
