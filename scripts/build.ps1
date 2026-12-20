param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('web-mobile', 'bytedance-mini-game')]
    [string]$Platform,

    [string]$Creator = 'E:\CocosCreator\3.8.7\CocosCreator.exe'
)

$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Creator)) {
    throw "Cocos Creator 3.8.7 not found at $Creator"
}

$project = Split-Path -Parent $PSScriptRoot
$sceneMeta = Get-Content -Raw -LiteralPath (Join-Path $project 'assets/scenes/Shop.scene.meta') | ConvertFrom-Json
$buildPath = Join-Path $project 'build'
$out = Join-Path $buildPath $Platform
$startedAt = [DateTime]::UtcNow
$config = @{
    platform = $Platform
    taskName = $Platform
    name = 'SupermarketSort'
    startScene = $sceneMeta.uuid
    scenes = @(@{ uuid = $sceneMeta.uuid; url = 'db://assets/scenes/Shop.scene' })
    buildPath = $buildPath
    outputName = $Platform
    debug = $false
    md5Cache = $true
    packages = @{}
}
if ($Platform -eq 'bytedance-mini-game') {
    $config.packages[$Platform] = @{ orientation = 'portrait' }
}

$configPath = Join-Path ([IO.Path]::GetTempPath()) ('cocos-sort-' + [guid]::NewGuid() + '.json')
try {
    [IO.File]::WriteAllText($configPath, ($config | ConvertTo-Json -Depth 8))
    $parameters = '--project "{0}" --build "configPath={1}"' -f $project, $configPath
    $process = Start-Process -FilePath $Creator -ArgumentList $parameters -WindowStyle Hidden -Wait -PassThru
} finally {
    Remove-Item -LiteralPath $configPath -ErrorAction SilentlyContinue
}

$entryName = if ($Platform -eq 'web-mobile') { 'index.html' } else { 'game.js' }
$entry = Get-Item -LiteralPath (Join-Path $out $entryName) -ErrorAction SilentlyContinue
if ($process.ExitCode -notin @(0, 36) -or -not $entry -or $entry.LastWriteTimeUtc -lt $startedAt.AddSeconds(-2)) {
    throw "Build failed for $Platform (Cocos exit code $($process.ExitCode)). See the build logs in $project\temp."
}

$size = (Get-ChildItem -LiteralPath $out -Recurse -File | Measure-Object Length -Sum).Sum
if ($Platform -eq 'bytedance-mini-game' -and $size -gt 20000000) {
    throw "Douyin build exceeds the 20 MB budget: $size bytes."
}
Write-Host ('{0}: {1:N2} MB ({2})' -f $Platform, ($size / 1000000), $out)
