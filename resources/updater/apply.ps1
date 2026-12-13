# Auxiliar de actualización de OBS Companion (Windows). Lo lanza la app justo antes de cerrarse.
# Argumentos: PID APP NUEVA COPIA SALUD SEGUNDOS RESULTADO VERSION_NUEVA VERSION_ACTUAL EJECUTABLE [ARGS...]
# 1) espera a que la app se cierre; 2) mueve la carpeta actual a COPIA; 3) pone NUEVA en su sitio;
# 4) la arranca y espera el archivo SALUD; 5) si no llega, vuelve a la copia y la arranca.
# Los datos de usuario (%APPDATA%) no se tocan.
$ErrorActionPreference = 'Stop'
$procId = [int]$args[0]; $app = $args[1]; $new = $args[2]; $backup = $args[3]; $health = $args[4]
$timeout = [int]$args[5]; $result = $args[6]; $nv = $args[7]; $ov = $args[8]
$exe = $args[9]; $exeArgs = @(); if ($args.Count -gt 10) { $exeArgs = $args[10..($args.Count - 1)] }

function Say($ok, $detail) {
  $o = @{ ok = $ok; version = $nv; from = $ov; detail = $detail } | ConvertTo-Json -Compress
  [IO.File]::WriteAllText($result, $o)
}
function Launch() {
  if ($exeArgs.Count) { Start-Process -FilePath $exe -ArgumentList $exeArgs } else { Start-Process -FilePath $exe }
}
function MoveDir($from, $to) {
  try { Move-Item -LiteralPath $from -Destination $to }
  catch { Copy-Item -LiteralPath $from -Destination $to -Recurse; Remove-Item -LiteralPath $from -Recurse -Force }
}

try { Wait-Process -Id $procId -Timeout 60 -ErrorAction SilentlyContinue } catch {}
if (Get-Process -Id $procId -ErrorAction SilentlyContinue) { Say $false 'la app no se cerró'; exit 1 }

New-Item -ItemType Directory -Force -Path (Split-Path $backup) | Out-Null
try { MoveDir $app $backup } catch { Say $false 'no se pudo hacer la copia'; Launch; exit 1 }
try { MoveDir $new $app } catch {
  if (Test-Path -LiteralPath $app) { Remove-Item -LiteralPath $app -Recurse -Force }
  MoveDir $backup $app; Say $false 'no se pudo colocar la versión nueva'; Launch; exit 1
}

Remove-Item -LiteralPath $health -Force -ErrorAction SilentlyContinue
Launch
for ($i = 0; $i -lt $timeout * 4; $i++) {
  if (Test-Path -LiteralPath $health) { Say $true ''; exit 0 }
  Start-Sleep -Milliseconds 250
}

# No ha dado señales de vida: vuelta atrás.
Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($app + '\') } | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 1
Remove-Item -LiteralPath $app -Recurse -Force
MoveDir $backup $app
Say $false 'la versión nueva no arrancó'
Launch
exit 2
