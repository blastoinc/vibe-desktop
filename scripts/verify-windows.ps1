param([Parameter(Mandatory)][string[]] $Path)
$ErrorActionPreference = 'Stop'
foreach ($file in $Path) {
    $signature = Get-AuthenticodeSignature -LiteralPath $file
    if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate) {
        throw "Expected a trusted, timestamped Authenticode signature on $file."
    }
    $name = $signature.SignerCertificate.GetNameInfo(
        [System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)
    if ([string]::IsNullOrWhiteSpace($name)) {
        throw "The publisher of $file is missing."
    }
    $expected = $env:AZURE_SIGNER_NAME
    if ([string]::IsNullOrWhiteSpace($expected)) { $expected = $env:WINDOWS_PUBLISHER_NAME }
    if (![string]::IsNullOrWhiteSpace($expected) -and $name -cne $expected.Trim()) {
        throw "The publisher of $file differs from the expected publisher."
    }
    Write-Output "Verified $file"
}
