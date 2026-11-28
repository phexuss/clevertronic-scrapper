# Запускает отдельный Chrome с отладкой и мониторинг. Использование: .\start.ps1
Start-Process chrome -ArgumentList '--remote-debugging-port=9222','--user-data-dir=C:\chrome-clever','https://www.clevertronic.de/kaufen/handy-kaufen/apple/iphone-16-pro-max'
Write-Host "Chrome открыт. Пройди проверку Cloudflare (если есть), потом нажми Enter..."
Read-Host | Out-Null
node clevertronic-tg.mjs --cdp --watch=60
