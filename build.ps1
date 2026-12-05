# Kør scriptet med:
# powershell -ExecutionPolicy Bypass -File .\build.ps1

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$partialsDir = Join-Path $PSScriptRoot "_partials"

$targetFiles = @(
    "index.html",
    "404.html",
    "behandlinger.html",
    "hvad-er-hbot.html",
    "om-os.html",
    "priser.html",
    "faq.html",
    "hbot-tjek.html",
    "hbot-forloebsguide.html"
)

$pattern = '(?si)<!--\s*PARTIAL:([a-z0-9_-]+)\s*-->.*?<!--\s*/PARTIAL:\1\s*-->'

foreach ($relPath in $targetFiles) {
    $fullPath = Join-Path $PSScriptRoot $relPath
    if (-not (Test-Path $fullPath)) { continue }

    $html = [System.IO.File]::ReadAllText($fullPath, $utf8NoBom)
    $count = 0

    $updated = [regex]::Replace($html, $pattern, {
        param($match)
        $name = $match.Groups[1].Value
        $partialPath = Join-Path $partialsDir "$name.html"
        if (-not (Test-Path $partialPath)) {
            throw "Mangler partial: $partialPath"
        }
        $script:count++
        $content = [System.IO.File]::ReadAllText($partialPath, $utf8NoBom).Trim()
        return "<!-- PARTIAL:$name -->`r`n$content`r`n<!-- /PARTIAL:$name -->"
    })

    if ($count -gt 0) {
        [System.IO.File]::WriteAllText($fullPath, $updated, $utf8NoBom)
        Write-Host "Opdateret $relPath ($count partial(s))"
    }
}