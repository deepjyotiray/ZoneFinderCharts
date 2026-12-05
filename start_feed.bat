@echo off
cd /d "%~dp0"
title MT5 gold feed
py mt5_gold_feed.py --utc-offset 2
pause
