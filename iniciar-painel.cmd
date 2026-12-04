@echo off
rem Abre o painel do Gerente Virtual e mantem a rotina automatica rodando enquanto esta janela estiver aberta.
cd /d "%~dp0"
if not exist dist\cli\index.js call npm run build
start "" http://127.0.0.1:4321
node dist\cli\index.js painel --dados .dados --porta 4321
pause
