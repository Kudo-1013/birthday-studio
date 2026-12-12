@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动 Birthday Studio 本地服务...
echo 宣传主页: http://localhost:3000/
echo 商家后台: http://localhost:3000/admin
start "" http://localhost:3000/
node server.js
pause
