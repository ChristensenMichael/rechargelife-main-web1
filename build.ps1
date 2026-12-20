<#
.SYNOPSIS
    Opdaterer partials / skabelonblokke i HTML-filer og springer sider over,
    som allerede er markeret eller registreret som opdaterede.
    Kompatibel med Windows PowerShell 5.1 (.NET Framework) og PowerShell 7+.
    powershell -ExecutionPolicy Bypass -File .\build.ps1
#>

param(
    [string]$Path = ".",
    [string]$PartialsDir = "_partials",
    [string[]]$Include = @("*.html"),
    [string[]]$Exclude = @("node_modules", ".git", "_partials"),
    [string]$UpdatedMarker = "UPDATED",
    [string]$StateFile = ".build-state.json",
    [switch]$Force,
    [switch]$DryRun
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

$rootPath = (Resolve-Path -Path $Path).Path
$partialsPath = Join-Path -Path $rootPath -ChildPath $PartialsDir
$statePath = Join-Path -Path $rootPath -ChildPath $StateFile

if (-not (Test-Path -Path $partialsPath)) {
    throw "Partials-mappe ikke fundet: $partialsPath"
}

function Get-FileSha256([string]$FilePath) {
    return (Get-FileHash -Path $FilePath -Algorithm SHA256).Hash
}

function Get-RelativeFilePath([string]$BasePath, [string]$TargetPath) {
    $sep = [System.IO.Path]::DirectorySeparatorChar
    $altSep = [System.IO.Path]::AltDirectorySeparatorChar
    $baseNormalized = $BasePath.TrimEnd($sep, $altSep) + $sep
    if ($TargetPath.StartsWith($baseNormalized, [System.StringComparison]::OrdinalIgnoreCase)) {
        return $TargetPath.Substring($baseNormalized.Length).Replace($sep, '/').Replace($altSep, '/')
    }
    return [System.IO.Path]::GetFileName($TargetPath)
}

function Import-BuildState([string]$FilePath) {
    if (-not (Test-Path -Path $FilePath)) {
        return @{}
    }

    try {
        $raw = Get-Content -Path $FilePath -Raw -Encoding UTF8
        if ([string]::IsNullOrWhiteSpace($raw)) {
            return @{}
        }

        $parsed = $raw | ConvertFrom-Json
        if ($null -eq $parsed) {
            return @{}
        }

        $result = @{}
        if ($parsed.PSObject.Properties.Match("pages").Count -gt 0 -and $null -ne $parsed.pages) {
            $pagesHash = @{}
            foreach ($pageProp in $parsed.pages.PSObject.Properties) {
                $pObj = $pageProp.Value
                $partHash = @{}
                if ($null -ne $pObj -and $pObj.PSObject.Properties.Match("partials").Count -gt 0 -and $null -ne $pObj.partials) {
                    foreach ($partProp in $pObj.partials.PSObject.Properties) {
                        $partHash[$partProp.Name] = [string]$partProp.Value
                    }
                }
                $pagesHash[$pageProp.Name] = @{
                    status    = [string]$pObj.status
                    updatedAt = [string]$pObj.updatedAt
                    partials  = $partHash
                }
            }
            $result["pages"] = $pagesHash
        }
        return $result
    }
    catch {
        Write-Warning "Kunne ikke laese $FilePath - starter med tom tilstand."
        return @{}
    }
}

function Save-BuildState([string]$FilePath, [hashtable]$State) {
    if ($DryRun) {
        return
    }
    $json = $State | ConvertTo-Json -Depth 6
    Set-Content -Path $FilePath -Value $json -Encoding UTF8
}

function Test-IsAlreadyMarkedUpdated([string]$HtmlContent, [string]$Marker) {
    if ([string]::IsNullOrWhiteSpace($Marker)) {
        return $false
    }
    $escaped = [regex]::Escape($Marker)
    $pattern = "<!--\s*" + $escaped + "(\b|:|[^-])*-->"
    return [regex]::IsMatch($HtmlContent, $pattern, [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
}

$partials = @{}
Get-ChildItem -Path $partialsPath -Filter "*.html" -File | ForEach-Object {
    $name = [System.IO.Path]::GetFileNameWithoutExtension($_.Name)
    $partials[$name] = @{
        Name    = $name
        Path    = $_.FullName
        Content = (Get-Content -Path $_.FullName -Raw -Encoding UTF8).Trim()
        Hash    = (Get-FileSha256 -FilePath $_.FullName)
    }
}

$state = Import-BuildState -FilePath $statePath
if (-not $state.ContainsKey("pages")) {
    $state["pages"] = @{}
}

$sepChar = [System.IO.Path]::DirectorySeparatorChar
$htmlFiles = Get-ChildItem -Path $rootPath -File | Where-Object {
    $file = $_
    $matchesInclude = $false
    foreach ($pattern in $Include) {
        if ($file.Name -like $pattern) {
            $matchesInclude = $true
            break
        }
    }
    if (-not $matchesInclude) {
        return $false
    }

    foreach ($ex in $Exclude) {
        if ($file.Name -eq $ex -or $file.FullName -like ("*" + $sepChar + $ex + $sepChar + "*")) {
            return $false
        }
    }
    return $true
}

$skippedCount = 0
$updatedCount = 0
$unchangedCount = 0

foreach ($file in $htmlFiles) {
    $relPath = Get-RelativeFilePath -BasePath $rootPath -TargetPath $file.FullName
    $content = Get-Content -Path $file.FullName -Raw -Encoding UTF8
    
    $partialPattern = [regex]::new("<!--\s*PARTIAL:([a-zA-Z0-9_-]+)\s*-->[\s\S]*?<!--\s*/PARTIAL:\1\s*-->", [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
    $partialMatches = $partialPattern.Matches($content)

    if ($partialMatches.Count -eq 0) {
        $unchangedCount++
        continue
    }

    $currentPartialHashes = @{}
    $missingPartial = $false
    foreach ($m in $partialMatches) {
        $pName = $m.Groups[1].Value
        if (-not $partials.ContainsKey($pName)) {
            Write-Warning "Mangler partial '$pName' refereret i $relPath - springer filen over."
            $missingPartial = $true
            break
        }
        $currentPartialHashes[$pName] = $partials[$pName].Hash
    }
    if ($missingPartial) {
        continue
    }

    $markedInHtml = Test-IsAlreadyMarkedUpdated -HtmlContent $content -Marker $UpdatedMarker
    $previousRecord = $null
    if ($state["pages"].ContainsKey($relPath)) {
        $previousRecord = $state["pages"][$relPath]
    }

    $partialsChanged = $false
    if ($null -eq $previousRecord -or $null -eq $previousRecord["partials"]) {
        $partialsChanged = $true
    }
    else {
        foreach ($pName in $currentPartialHashes.Keys) {
            $oldHash = $previousRecord["partials"][$pName]
            if ($oldHash -ne $currentPartialHashes[$pName]) {
                $partialsChanged = $true
                break
            }
        }
    }

    if (-not $Force -and (-not $partialsChanged) -and ($markedInHtml -or ($null -ne $previousRecord -and $previousRecord["status"] -eq "updated"))) {
        Write-Host "[SKIP] $relPath (allerede opdateret; brug -Force for at gennemtvinge)" -ForegroundColor DarkGray
        $skippedCount++
        continue
    }

    $newContent = $partialPattern.Replace($content, {
        param($match)
        $pName = $match.Groups[1].Value
        $pContent = $partials[$pName].Content
        return "<!-- PARTIAL:$pName -->`n$pContent`n<!-- /PARTIAL:$pName -->"
    })

    if ($newContent -ne $content) {
        if (-not $DryRun) {
            Set-Content -Path $file.FullName -Value $newContent -Encoding UTF8
        }
        $actionLabel = if ($DryRun) { "[DRY-RUN UPDATE]" } else { "[UPDATE]" }
        Write-Host "$actionLabel $relPath" -ForegroundColor Green
        $updatedCount++
    }
    else {
        Write-Host "[NO-DIFF] $relPath" -ForegroundColor Yellow
        $unchangedCount++
    }

    $state["pages"][$relPath] = @{
        status    = "updated"
        updatedAt = (Get-Date).ToString("o")
        partials  = $currentPartialHashes
    }
}

Save-BuildState -FilePath $statePath -State $state

Write-Host ""
Write-Host "Faerdig: $updatedCount opdateret, $skippedCount sprunget over, $unchangedCount uaendret." -ForegroundColor Cyan
