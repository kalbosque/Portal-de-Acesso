@echo off
setlocal
cd /d "%~dp0"
echo ============================================
echo   PUBLICAR ATUALIZACAO - CENTRAL DESKTOP
echo ============================================
echo.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0publicar-atualizacao.ps1" %*
echo.
if errorlevel 1 (
    echo [ERRO] Falha ao publicar a atualizacao.
) else (
    echo [OK] Publicacao concluida com sucesso!
)
echo.
pause
