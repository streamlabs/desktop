param([string]$ModulesDirectory)

$ErrorActionPreference = 'Stop'
# A build started from pwsh can pass its incompatible module path to Windows PowerShell.
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1"
if (!$ModulesDirectory -or !$args.Count) { throw 'Expected a modules directory and native files' }
# These two CEF dependencies can retain their original vendor signatures.
# The caller already verified the complete pinned hash of every file in this batch.
$microsoftFiles = @(
  "$ModulesDirectory\obs-studio-node\obs-plugins\64bit\d3dcompiler_47.dll"
  "$ModulesDirectory\obs-studio-node\obs-plugins\64bit\dxil.dll"
)
foreach ($file in $args) {
  $signature = Get-AuthenticodeSignature -LiteralPath $file
  if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode') {
    throw "Expected a valid embedded signature on $file (status $($signature.Status))"
  }
  $publisher = $signature.SignerCertificate.GetNameInfo('SimpleName', $false)
  if ($publisher -cne 'Logitech Inc' -and
      !($publisher -ceq 'Microsoft Corporation' -and $file -cin $microsoftFiles)) {
    throw "Unexpected publisher '$publisher' on $file"
  }
}
