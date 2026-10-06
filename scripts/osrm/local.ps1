<#
.SYNOPSIS
  OSRM propio para desarrollar el TMS en Windows: sin compilar, sin Docker, sin instalar nada.

.DESCRIPTION
  Baja los binarios de OSRM para Windows (release v26.10.0 de Project-OSRM), los perfiles (paquete npm
  @project-osrm/osrm 26.10.0) y Argentina de Geofabrik (~430 MB, verifica el MD5). Recorta el AMBA con margen
  usando el perfil scripts/osrm/tms.lua (sin osmium: OSRM descarta las calles de afuera al extraer), lo procesa con
  MLD (extract + partition + customize, como en el servidor) y lo sirve en 127.0.0.1:5000 con --max-table-size 1000.
  Si Windows no deja correr osrm-customize.exe (el control de aplicaciones inteligente lo bloquea en algunas PC), lo
  arma con CH (osrm-contract): mismas rutas y tiempos, otra forma de indexarlos. Todo queda en data/osrm (fuera de git). Repetirlo no rehace nada que ya esté.

  Desde la raíz del repo (PowerShell o Git Bash):

    powershell -ExecutionPolicy Bypass -File scripts\osrm\local.ps1                    # prepara si hace falta y sirve (Ctrl+C para cortar)
    powershell -ExecutionPolicy Bypass -File scripts\osrm\local.ps1 -Fondo             # igual, pero queda andando en segundo plano
    powershell -ExecutionPolicy Bypass -File scripts\osrm\local.ps1 -Accion parar      # para el de segundo plano
    powershell -ExecutionPolicy Bypass -File scripts\osrm\local.ps1 -Accion medir      # ruta y tabla de 150x150 puntos del AMBA
    powershell -ExecutionPolicy Bypass -File scripts\osrm\local.ps1 -Accion preparar -Actualizar   # OpenStreetMap más nuevo

  Después, el TMS lo usa con OSRM_URL=http://127.0.0.1:5000 (y OSRM_DEMO=0) al arrancar el servidor.

.PARAMETER Accion
  todo (por defecto: preparar + servir), preparar, servir, medir o parar.
.PARAMETER Recorte
  oeste,sur,este,norte del recorte (por defecto el AMBA con margen: Campana y Luján a Brandsen y La Plata).
  Vacío = toda la Argentina (bastante más memoria y tiempo).
.PARAMETER Algoritmo
  auto (por defecto: MLD si osrm-customize.exe puede correr, si no CH), mld o ch.
.PARAMETER Actualizar
  Vuelve a bajar Argentina si Geofabrik tiene uno más nuevo (y reprocesa si cambió).
.PARAMETER Forzar
  Reprocesa aunque el mapa ya esté armado con el mismo archivo y el mismo recorte.
#>
param(
  [ValidateSet('todo', 'preparar', 'servir', 'medir', 'parar')]
  [string]$Accion = 'todo',
  [string]$Datos = '',
  [int]$Puerto = 5000,
  [string]$Recorte = '-59.80,-35.60,-57.60,-33.90',
  [int]$Hilos = 0,
  [ValidateSet('auto', 'mld', 'ch')]
  [string]$Algoritmo = 'auto',
  [switch]$Fondo,
  [switch]$Actualizar,
  [switch]$Forzar
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$Version = 'v26.10.0'
$UrlBinarios = "https://github.com/Project-OSRM/osrm-backend/releases/download/$Version/node_osrm-v26.10.0-8-win32-x64-Release.tar.gz"
$UrlPerfiles = 'https://registry.npmjs.org/@project-osrm/osrm/-/osrm-26.10.0.tgz'
$UrlPbf = 'https://download.geofabrik.de/south-america/argentina-latest.osm.pbf'

$Repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if (-not $Datos) { $Datos = Join-Path $Repo 'data\osrm' }
New-Item -ItemType Directory -Force $Datos | Out-Null
$Datos = (Resolve-Path $Datos).Path
$Bin = Join-Path $Datos 'bin'
$Perfiles = Join-Path $Datos 'perfiles'
$Descargas = Join-Path $Datos 'descargas'
$Pbf = Join-Path $Datos 'pbf\argentina-latest.osm.pbf'
$Mapa = Join-Path $Datos 'mapa'
$Nuevo = Join-Path $Datos 'mapa.nuevo'
$PidArchivo = Join-Path $Datos 'routed.pid'
if ($Hilos -le 0) { $Hilos = [Math]::Max(1, [Environment]::ProcessorCount - 2) }

function Paso([string]$t) { Write-Host "[$(Get-Date -Format 'HH:mm:ss')] $t" -ForegroundColor Cyan }
function Bien([string]$t) { Write-Host "OK  $t" -ForegroundColor Green }
function Falla([string]$t) { Write-Host "ERROR  $t" -ForegroundColor Red; exit 1 }

function Bajar([string]$url, [string]$destino) {
  New-Item -ItemType Directory -Force (Split-Path $destino) | Out-Null
  & curl.exe -fsSL --retry 3 --retry-delay 10 -o "$destino.parcial" $url
  if ($LASTEXITCODE -ne 0) { Falla "No pude bajar $url" }
  Move-Item -Force "$destino.parcial" $destino
}

function Md5([string]$archivo) { (Get-FileHash -Algorithm MD5 $archivo).Hash.ToLower() }

# Corre un programa de OSRM con prioridad baja; devuelve los segundos y el pico de memoria (MB).
function Correr([string]$exe, [string[]]$argumentos, [string]$log) {
  $lista = ($argumentos | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -join ' '
  $reloj = [Diagnostics.Stopwatch]::StartNew()
  $p = Start-Process -FilePath $exe -ArgumentList $lista -NoNewWindow -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err"
  $null = $p.Handle # sin esto, PowerShell 5.1 pierde el código de salida
  try { $p.PriorityClass = 'BelowNormal' } catch { }
  $pico = 0
  while (-not $p.HasExited) {
    try { $p.Refresh(); if ($p.PeakWorkingSet64 -gt $pico) { $pico = $p.PeakWorkingSet64 } } catch { }
    Start-Sleep -Milliseconds 250
  }
  $p.WaitForExit()
  $reloj.Stop()
  if ($p.ExitCode -ne 0) {
    Get-Content $log, "$log.err" -Tail 25 -ErrorAction SilentlyContinue | Write-Host
    Falla "$(Split-Path -Leaf $exe) terminó con error ($($p.ExitCode)). Log: $log"
  }
  return [pscustomobject]@{ segundos = [Math]::Round($reloj.Elapsed.TotalSeconds, 1); picoMB = [Math]::Round($pico / 1MB) }
}

function RutaOk([int]$puerto) {
  try {
    $r = Invoke-RestMethod -TimeoutSec 20 "http://127.0.0.1:$puerto/route/v1/driving/-58.38160,-34.60370;-58.41830,-34.64660?overview=false"
    return ($r.code -eq 'Ok' -and $r.routes[0].duration -ge 300 -and $r.routes[0].duration -le 3600)
  } catch { return $false }
}

function TablaOk([int]$puerto) {
  # Obelisco, Pompeya, Morón y La Plata: matriz 4x4 sin huecos.
  try {
    $r = Invoke-RestMethod -TimeoutSec 20 "http://127.0.0.1:$puerto/table/v1/driving/-58.38160,-34.60370;-58.41830,-34.64660;-58.61980,-34.65340;-57.95450,-34.92140"
    if ($r.code -ne 'Ok' -or $r.durations.Count -ne 4) { return $false }
    foreach ($fila in $r.durations) { foreach ($x in $fila) { if ($null -eq $x) { return $false } } }
    return $true
  } catch { return $false }
}

# El algoritmo con el que se armó un mapa (lo anota Preparar al lado de los datos).
function AlgoritmoDe([string]$carpeta) {
  $a = Join-Path $carpeta 'ALGORITMO'
  if (Test-Path $a) { return (Get-Content $a).Trim() }
  return 'mld'
}

function ArrancarRouted([string]$base, [int]$puerto, [bool]$oculto) {
  $exe = Join-Path $Bin 'osrm-routed.exe'
  $argumentos = "--algorithm $(AlgoritmoDe (Split-Path $base)) --ip 127.0.0.1 --port $puerto --threads 4 --max-table-size 1000 --max-viaroute-size 500 --max-trip-size 200 `"$base`""
  $log = Join-Path $Datos "routed-$puerto.log"
  if ($oculto) {
    return Start-Process -FilePath $exe -ArgumentList $argumentos -WindowStyle Hidden -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err"
  }
  return Start-Process -FilePath $exe -ArgumentList $argumentos -NoNewWindow -PassThru -RedirectStandardOutput $log -RedirectStandardError "$log.err"
}

# Para servir en segundo plano: un proceso suelto (WMI), que no hereda la consola ni las tuberías de quien corre el
# script (con Start-Process, un "npm run" o Git Bash se quedarían esperando a que termine). Devuelve el PID.
function ArrancarSuelto([string]$base, [int]$puerto) {
  $exe = Join-Path $Bin 'osrm-routed.exe'
  $log = Join-Path $Datos "routed-$puerto.log"
  $linea = "cmd.exe /d /c `"`"$exe`" --algorithm $(AlgoritmoDe (Split-Path $base)) --ip 127.0.0.1 --port $puerto --threads 4 --max-table-size 1000 --max-viaroute-size 500 --max-trip-size 200 `"$base`" > `"$log`" 2>&1`""
  $oculto = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }
  $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $linea; CurrentDirectory = $Datos; ProcessStartupInformation = $oculto }
  if ($r.ReturnValue -ne 0) { Falla "No pude arrancar osrm-routed (Win32_Process.Create = $($r.ReturnValue))." }
  for ($i = 0; $i -lt 50; $i++) {
    $hijo = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($r.ProcessId) AND Name='osrm-routed.exe'"
    if ($hijo) { return [int]$hijo.ProcessId }
    Start-Sleep -Milliseconds 200
  }
  Falla "osrm-routed no arrancó. Log: $log"
}

function Parar() {
  if (Test-Path $PidArchivo) {
    $id = [int](Get-Content $PidArchivo)
    $p = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($p -and $p.ProcessName -eq 'osrm-routed') { Stop-Process -Id $id -Force; Bien "OSRM parado (PID $id)." }
    Remove-Item -Force $PidArchivo
  }
}

function Preparar() {
  # 1. Binarios
  $versionBin = if (Test-Path (Join-Path $Bin 'VERSION')) { (Get-Content (Join-Path $Bin 'VERSION')).Trim() } else { '' }
  if ($versionBin -ne $Version -or -not (Test-Path (Join-Path $Bin 'osrm-routed.exe'))) {
    Paso "Bajando OSRM $Version para Windows…"
    $tgz = Join-Path $Descargas 'osrm-win.tar.gz'
    Bajar $UrlBinarios $tgz
    $tmp = Join-Path $Descargas 'osrm-win'
    if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
    New-Item -ItemType Directory -Force $tmp | Out-Null
    & tar.exe -xzf $tgz -C $tmp
    if ($LASTEXITCODE -ne 0) { Falla 'No pude abrir el paquete de OSRM.' }
    if (Test-Path $Bin) { Remove-Item -Recurse -Force $Bin }
    Move-Item (Join-Path $tmp 'binding_napi_v8') $Bin
    Set-Content -Encoding ascii (Join-Path $Bin 'VERSION') $Version
    Remove-Item -Recurse -Force $tmp
  }
  $v = & (Join-Path $Bin 'osrm-routed.exe') --version
  if ($LASTEXITCODE -ne 0) { Falla 'osrm-routed.exe no arranca en esta PC.' }
  Bien "OSRM $v"

  # 2. Perfiles (car.lua y lib/) + el del TMS
  if (-not (Test-Path (Join-Path $Perfiles 'car.lua')) -or ((Get-Content (Join-Path $Perfiles 'VERSION') -ErrorAction SilentlyContinue) -ne $Version)) {
    Paso 'Bajando los perfiles de OSRM…'
    $tgz = Join-Path $Descargas 'osrm-npm.tgz'
    Bajar $UrlPerfiles $tgz
    $tmp = Join-Path $Descargas 'osrm-npm'
    if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
    New-Item -ItemType Directory -Force $tmp | Out-Null
    & tar.exe -xzf $tgz -C $tmp
    if ($LASTEXITCODE -ne 0) { Falla 'No pude abrir el paquete de perfiles.' }
    if (Test-Path $Perfiles) { Remove-Item -Recurse -Force $Perfiles }
    Move-Item (Join-Path $tmp 'package\profiles') $Perfiles
    Set-Content -Encoding ascii (Join-Path $Perfiles 'VERSION') $Version
    Remove-Item -Recurse -Force $tmp
  }
  Copy-Item -Force (Join-Path $PSScriptRoot 'tms.lua') (Join-Path $Perfiles 'tms.lua')

  # 3. Argentina de Geofabrik
  if (-not (Test-Path $Pbf) -or $Actualizar) {
    Paso 'Bajando Argentina de Geofabrik (~430 MB)…'
    $reloj = [Diagnostics.Stopwatch]::StartNew()
    New-Item -ItemType Directory -Force (Split-Path $Pbf) | Out-Null
    if (Test-Path $Pbf) {
      & curl.exe -fsSL --retry 3 -z $Pbf -o "$Pbf.nuevo" $UrlPbf
    } else {
      & curl.exe -fsSL --retry 3 -o "$Pbf.nuevo" $UrlPbf
    }
    if ($LASTEXITCODE -ne 0) { Falla 'No pude bajar Argentina de Geofabrik.' }
    if ((Test-Path "$Pbf.nuevo") -and (Get-Item "$Pbf.nuevo").Length -gt 0) {
      $esperado = ((& curl.exe -fsSL "$UrlPbf.md5") -split '\s+')[0].ToLower()
      $obtenido = Md5 "$Pbf.nuevo"
      if ($esperado -ne $obtenido) { Remove-Item -Force "$Pbf.nuevo"; Falla "El MD5 no coincide con el de Geofabrik ($obtenido / $esperado)." }
      Move-Item -Force "$Pbf.nuevo" $Pbf
      Bien "Bajado en $([Math]::Round($reloj.Elapsed.TotalSeconds)) s ($([Math]::Round((Get-Item $Pbf).Length / 1MB)) MB)."
    } else {
      Remove-Item -Force "$Pbf.nuevo" -ErrorAction SilentlyContinue
      Bien 'Geofabrik no tiene uno más nuevo.'
    }
  }

  # MLD como en el servidor, salvo que Windows no deje correr osrm-customize.exe.
  $alg = $Algoritmo
  if ($alg -eq 'auto') {
    $alg = 'mld'
    try { & (Join-Path $Bin 'osrm-customize.exe') --version *> $null; if ($LASTEXITCODE -ne 0) { $alg = 'ch' } } catch { $alg = 'ch' }
    if ($alg -eq 'ch') { Write-Host 'Windows no deja correr osrm-customize.exe en esta PC (control de aplicaciones): lo armo con CH (osrm-contract).' -ForegroundColor Yellow }
  }

  # 4. ¿Ya está armado con este archivo, este recorte y estos perfiles?
  $huella = "pbf=$(Md5 $Pbf) recorte=$Recorte algoritmo=$alg tms=$(Md5 (Join-Path $Perfiles 'tms.lua')) car=$(Md5 (Join-Path $Perfiles 'car.lua')) osrm=$Version"
  $huellaArchivo = Join-Path $Mapa 'HUELLA'
  if (-not $Forzar -and (Test-Path $huellaArchivo) -and ((Get-Content $huellaArchivo -Raw).Trim() -eq $huella)) {
    Bien 'El mapa vial ya está armado con este archivo y este recorte (-Forzar para rearmarlo).'
    return
  }

  # 5. Procesar en una carpeta aparte (el mapa en uso no se toca hasta que el nuevo ande).
  if (Test-Path $Nuevo) { Remove-Item -Recurse -Force $Nuevo }
  New-Item -ItemType Directory -Force $Nuevo | Out-Null
  $entrada = Join-Path $Nuevo 'mapa.osm.pbf'
  # Enlace duro: osrm-extract deja sus archivos al lado de la entrada y así no se copian 430 MB.
  New-Item -ItemType HardLink -Path $entrada -Target $Pbf | Out-Null
  $argsExtract = @('-t', "$Hilos")
  if ($Recorte) {
    $c = $Recorte.Split(',') | ForEach-Object { [double]::Parse($_, [Globalization.CultureInfo]::InvariantCulture) }
    if ($c.Count -ne 4 -or $c[0] -ge $c[2] -or $c[1] -ge $c[3]) { Falla "Recorte inválido: $Recorte (oeste,sur,este,norte)" }
    $o = $c[0].ToString([Globalization.CultureInfo]::InvariantCulture); $s = $c[1].ToString([Globalization.CultureInfo]::InvariantCulture)
    $e = $c[2].ToString([Globalization.CultureInfo]::InvariantCulture); $n = $c[3].ToString([Globalization.CultureInfo]::InvariantCulture)
    $geo = "{`"type`":`"FeatureCollection`",`"features`":[{`"type`":`"Feature`",`"properties`":{`"tms_recorte`":true},`"geometry`":{`"type`":`"Polygon`",`"coordinates`":[[[$o,$s],[$e,$s],[$e,$n],[$o,$n],[$o,$s]]]}}]}"
    $recorteArchivo = Join-Path $Nuevo 'recorte.geojson'
    [IO.File]::WriteAllText($recorteArchivo, $geo)
    $argsExtract += @('-p', (Join-Path $Perfiles 'tms.lua'), '--location-dependent-data', $recorteArchivo)
  } else {
    $argsExtract += @('-p', (Join-Path $Perfiles 'car.lua'))
  }
  $argsExtract += $entrada
  $base = Join-Path $Nuevo 'mapa.osrm'

  Paso "osrm-extract ($(if ($Recorte) { "recorte $Recorte" } else { 'toda la Argentina' }), $Hilos hilos)…"
  $m1 = Correr (Join-Path $Bin 'osrm-extract.exe') $argsExtract (Join-Path $Nuevo 'extract.log')
  Bien "extract: $($m1.segundos) s, pico $($m1.picoMB) MB"
  Remove-Item -Force $entrada
  if ($alg -eq 'mld') {
    Paso 'osrm-partition…'
    $m2 = Correr (Join-Path $Bin 'osrm-partition.exe') @('-t', "$Hilos", $base) (Join-Path $Nuevo 'partition.log')
    Bien "partition: $($m2.segundos) s, pico $($m2.picoMB) MB"
    Paso 'osrm-customize…'
    $m3 = Correr (Join-Path $Bin 'osrm-customize.exe') @('-t', "$Hilos", $base) (Join-Path $Nuevo 'customize.log')
    Bien "customize: $($m3.segundos) s, pico $($m3.picoMB) MB"
    $pasos = [ordered]@{ extract = $m1; partition = $m2; customize = $m3 }
  } else {
    Paso 'osrm-contract…'
    $m2 = Correr (Join-Path $Bin 'osrm-contract.exe') @('-t', "$Hilos", $base) (Join-Path $Nuevo 'contract.log')
    Bien "contract: $($m2.segundos) s, pico $($m2.picoMB) MB"
    $pasos = [ordered]@{ extract = $m1; contract = $m2 }
  }
  Set-Content -Encoding ascii (Join-Path $Nuevo 'ALGORITMO') $alg

  # 6. Probarlo en otro puerto antes de ponerlo en uso.
  Paso 'Probando el mapa nuevo en el puerto 5099…'
  $prueba = ArrancarRouted $base 5099 $true
  try {
    $ok = $false
    for ($i = 0; $i -lt 120 -and -not $ok; $i++) { Start-Sleep -Seconds 1; $ok = RutaOk 5099 }
    if (-not $ok -or -not (TablaOk 5099)) { Falla 'El mapa nuevo no da rutas razonables (Obelisco -> Pompeya, matriz con Morón y La Plata). Queda el anterior.' }
    $prueba.Refresh()
    $ramServir = [Math]::Round($prueba.WorkingSet64 / 1MB)
  } finally {
    Stop-Process -Id $prueba.Id -Force -ErrorAction SilentlyContinue
  }
  $tamano = [Math]::Round(((Get-ChildItem $Nuevo -File | Measure-Object -Property Length -Sum).Sum) / 1MB)
  $medidas = [pscustomobject]@{
    fecha = (Get-Date).ToString('s'); osrm = $Version; algoritmo = $alg; recorte = $Recorte; hilos = $Hilos
    pasos = $pasos
    totalSegundos = [Math]::Round(($pasos.Values | Measure-Object -Property segundos -Sum).Sum, 1)
    picoMB = ($pasos.Values | Measure-Object -Property picoMB -Maximum).Maximum
    servirMB = $ramServir; mapaMB = $tamano
  }
  $medidas | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 (Join-Path $Nuevo 'medidas.json')
  [IO.File]::WriteAllText((Join-Path $Nuevo 'HUELLA'), $huella)

  # 7. Ponerlo en uso (si había uno sirviendo en segundo plano, se reinicia con el nuevo).
  $estabaAndando = Test-Path $PidArchivo
  Parar
  if (Test-Path $Mapa) { Remove-Item -Recurse -Force $Mapa }
  Move-Item $Nuevo $Mapa
  Bien "Mapa vial listo: $($medidas.totalSegundos) s de proceso, $tamano MB en disco, ~$ramServir MB para servir."
  if ($estabaAndando -and $Accion -eq 'preparar') { Servir $true }
}

function Servir([bool]$enFondo) {
  $base = Join-Path $Mapa 'mapa.osrm'
  if (-not (Test-Path (Join-Path $Mapa 'HUELLA'))) { Falla 'No hay mapa vial armado: corré con -Accion preparar.' }
  Parar
  if (-not $enFondo) {
    Paso "OSRM en http://127.0.0.1:$Puerto (Ctrl+C para cortar)…"
    & (Join-Path $Bin 'osrm-routed.exe') --algorithm (AlgoritmoDe $Mapa) --ip 127.0.0.1 --port $Puerto --threads 4 --max-table-size 1000 --max-viaroute-size 500 --max-trip-size 200 $base
    return
  }
  $id = ArrancarSuelto $base $Puerto
  Set-Content -Encoding ascii $PidArchivo $id
  $ok = $false
  for ($i = 0; $i -lt 120 -and -not $ok; $i++) { Start-Sleep -Seconds 1; $ok = RutaOk $Puerto }
  if (-not $ok) { Falla "OSRM no responde en 127.0.0.1:$Puerto. Log: $(Join-Path $Datos "routed-$Puerto.log")" }
  Bien "OSRM andando en segundo plano en http://127.0.0.1:$Puerto (PID $id). Para pararlo: -Accion parar"
}

function Medir() {
  if (-not (RutaOk $Puerto)) { Falla "No hay OSRM respondiendo en 127.0.0.1:$Puerto." }
  $r = Invoke-RestMethod "http://127.0.0.1:$Puerto/route/v1/driving/-58.38160,-34.60370;-58.41830,-34.64660?overview=false"
  Bien ("Obelisco -> Pompeya: {0:N1} km, {1:N0} min (sin tráfico)" -f ($r.routes[0].distance / 1000), ($r.routes[0].duration / 60))
  # 150 puntos al azar (siempre los mismos) en CABA y el conurbano.
  $azar = New-Object System.Random 20261005
  $inv = [Globalization.CultureInfo]::InvariantCulture
  $puntos = 1..150 | ForEach-Object {
    $lng = -58.80 + $azar.NextDouble() * 0.60
    $lat = -34.90 + $azar.NextDouble() * 0.45
    $lng.ToString('F5', $inv) + ',' + $lat.ToString('F5', $inv)
  }
  $url = "http://127.0.0.1:$Puerto/table/v1/driving/$($puntos -join ';')?annotations=duration,distance"
  $tiempos = @()
  for ($i = 0; $i -lt 5; $i++) {
    $reloj = [Diagnostics.Stopwatch]::StartNew()
    $t = Invoke-RestMethod -TimeoutSec 120 $url
    $reloj.Stop()
    $tiempos += $reloj.Elapsed.TotalMilliseconds
  }
  $huecos = 0
  foreach ($fila in $t.durations) { foreach ($x in $fila) { if ($null -eq $x) { $huecos++ } } }
  $orden = $tiempos | Sort-Object
  Bien ("Tabla 150x150 (duración y distancia): mediana {0:N0} ms (primera {1:N0} ms), {2} huecos" -f $orden[2], $tiempos[0], $huecos)
  $p = Get-Process -Name 'osrm-routed' -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($p) { Bien ("osrm-routed usa {0:N0} MB de memoria" -f ($p.WorkingSet64 / 1MB)) }
  $med = Join-Path $Mapa 'medidas.json'
  if (Test-Path $med) { Write-Host "Proceso del mapa (data/osrm/mapa/medidas.json):"; Get-Content $med | Write-Host }
}

switch ($Accion) {
  'parar' { Parar }
  'preparar' { Preparar }
  'servir' { Servir $Fondo.IsPresent }
  'medir' { Medir }
  'todo' { Preparar; Servir $Fondo.IsPresent }
}
