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
    if (![string]::IsNullOrWhiteSpace($env:WINDOWS_PUBLISHER_NAME) -and $name -cne $env:WINDOWS_PUBLISHER_NAME) {
        throw "The publisher of $file differs from WINDOWS_PUBLISHER_NAME."
    }
    Write-Output "Verified $file"
}
