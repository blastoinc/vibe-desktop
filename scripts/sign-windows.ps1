param([Parameter(Mandatory)][string] $Path)
$ErrorActionPreference = 'Stop'
# azure/artifact-signing-action installs the ArtifactSigning module. Keep these options equal to its workflow step.
$options = @{
    Endpoint = $env:AZURE_SIGNING_ENDPOINT
    CodeSigningAccountName = $env:AZURE_SIGNING_ACCOUNT
    CertificateProfileName = $env:AZURE_CERTIFICATE_PROFILE
    Files = $Path
    FileDigest = 'SHA256'
    TimestampRfc3161 = 'http://timestamp.acs.microsoft.com'
    TimestampDigest = 'SHA256'
}
# Use only the Azure CLI session that azure/login opened.
foreach ($name in 'Environment', 'WorkloadIdentity', 'ManagedIdentity', 'SharedTokenCache', 'VisualStudio',
    'VisualStudioCode', 'AzurePowerShell', 'AzureDeveloperCli', 'InteractiveBrowser') {
    $options["Exclude${name}Credential"] = $true
}
Invoke-ArtifactSigning @options
& "$PSScriptRoot/verify-windows.ps1" -Path $Path
