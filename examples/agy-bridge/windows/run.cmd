@echo off
cd /d "%USERPROFILE%\weixin-agy-bridge"
set AGY_CWD=%USERPROFILE%
node index.mjs >> bridge.log 2>&1
