@echo off
cd /d "%~dp0"
where py >nul 2>nul && (set PY=py) || (set PY=python)
if not exist .env powershell -NoProfile -Command "$t=[guid]::NewGuid().ToString('N')+[guid]::NewGuid().ToString('N'); (Get-Content .env.example) -replace '^CHARTS_INGEST_TOKEN=.*',('CHARTS_INGEST_TOKEN='+$t) -replace '^CHARTS_SECURE_COOKIE=.*','CHARTS_SECURE_COOKIE=0' -replace '^CHARTS_ALLOW_ANONYMOUS=.*','CHARTS_ALLOW_ANONYMOUS=1' | Set-Content .env -Encoding ascii"
%PY% -m pip install -r requirements.txt MetaTrader5
start "Charts server" cmd /k %PY% -m charts_service
timeout /t 3 >nul
start "MT5 gold feed" cmd /k %PY% mt5_gold_feed.py
timeout /t 5 >nul
start http://127.0.0.1:8780
