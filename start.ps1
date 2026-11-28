$ErrorActionPreference = "Stop"
Set-Location -LiteralPath $PSScriptRoot

$chromeCommand = Get-Command "chrome.exe" -ErrorAction SilentlyContinue
$chromePath = if ($chromeCommand) { $chromeCommand.Source } else { $null }

if (-not $chromePath) {
  $programFilesX86 = [Environment]::GetFolderPath([Environment+SpecialFolder]::ProgramFilesX86)
  $candidates = @()
  foreach ($root in @($env:ProgramFiles, $programFilesX86, $env:LOCALAPPDATA)) {
    if ($root) {
      $candidates += Join-Path $root "Google\Chrome\Application\chrome.exe"
    }
  }
  $chromePath = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}

if (-not $chromePath) {
  throw "Не нашёл Chrome. Установи Chrome или запусти его вручную с --remote-debugging-port=9222."
}

$browserUrl = "https://www.clevertronic.de/kaufen/handy-kaufen/apple/iphone-16-pro-max"
Start-Process -FilePath $chromePath -ArgumentList @(
  "--remote-debugging-port=9222",
  "--user-data-dir=C:\chrome-clever",
  $browserUrl
)

Write-Host "Chrome открыт. Если сайт покажет проверку, пройди её."
Read-Host "Когда страница готова, нажми Enter"
npm run watch
