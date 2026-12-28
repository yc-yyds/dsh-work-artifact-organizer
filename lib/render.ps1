param([string]$Folder, [ValidateSet('docx','xlsx','pptx')][string]$Format)
$ErrorActionPreference = 'Stop'
$app = $null
$doc = $null
$legacyWord = $Format -eq 'docx' -and $PSVersionTable.PSVersion.Major -lt 7
$noSave = 0
try {
  if ($Format -eq 'docx') {
    $app = New-Object -ComObject Word.Application
    $app.Visible = $false
    $app.DisplayAlerts = 0
  } elseif ($Format -eq 'xlsx') {
    $app = New-Object -ComObject Excel.Application
    $app.Visible = $false
    $app.DisplayAlerts = $false
    $app.EnableEvents = $false
    $app.AskToUpdateLinks = $false
  } else {
    if (Get-Process -Name POWERPNT -ErrorAction SilentlyContinue) { exit 12 }
    $app = New-Object -ComObject PowerPoint.Application
    $app.DisplayAlerts = 1
  }
  $app.AutomationSecurity = 3
  foreach ($name in 'a','b') {
    $src = Join-Path $Folder "$name.$Format"
    $out = Join-Path $Folder "$name.pdf"
    try {
      if ($Format -eq 'docx') {
        $doc = $app.Documents.Open($src,$false,$true,$false)
        if (!$doc) { throw 'Word could not open the temporary copy.' }
        $doc.ExportAsFixedFormat($out,17)
      } elseif ($Format -eq 'xlsx') {
        $doc = $app.Workbooks.Open($src,0,$true)
        $doc.ExportAsFixedFormat(0,$out)
      } else {
        $doc = $app.Presentations.Open($src,-1,0,0)
        $doc.SaveAs($out,32)
      }
    } finally {
      if ($doc) {
        if ($legacyWord) { $doc.Close([ref]$noSave) }
        elseif ($Format -eq 'pptx') { $doc.Close() }
        else { $doc.Close(0) }
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($doc)
        $doc=$null
      }
    }
  }
} finally {
  if ($app) {
    if ($legacyWord) { $app.Quit([ref]$noSave) }
    elseif ($Format -eq 'docx') { $app.Quit(0) }
    elseif ($Format -eq 'xlsx') { $app.Quit() }
    elseif ($app.Presentations.Count -eq 0) { $app.Quit() }
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app)
  }
}
