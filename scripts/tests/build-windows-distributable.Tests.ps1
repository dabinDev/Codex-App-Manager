Describe "Signed Windows distribution" {
    BeforeEach {
        $repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
        $scriptPath = Join-Path $repoRoot "scripts\build-windows-distributable.ps1"
        . (Join-Path $repoRoot "scripts\windows-distribution-lib.ps1")
    }

    It "leaves existing delivery files untouched when the certificate is missing" {
        $delivery = Join-Path $TestDrive "desktop"
        New-Item -ItemType Directory -Path $delivery | Out-Null
        $existing = Join-Path $delivery "酸橘子安装器.exe"
        Set-Content -LiteralPath $existing -Value "old-installer" -NoNewline

        { & $scriptPath -Brand acid-orange -Worktree $repoRoot `
            -ExpectedCommit (git -C $repoRoot rev-parse HEAD) `
            -DeliveryDirectory $delivery -CertificateBase64 "" } | Should -Throw "*certificate is required*"

        (Get-Content -LiteralPath $existing -Raw) | Should -Be "old-installer"
        @(Get-ChildItem -LiteralPath $delivery).Count | Should -Be 1
    }

    It "requires an explicit publisher identity before touching the worktree" {
        $missingWorktree = Join-Path $TestDrive "does-not-exist"
        $message = ""

        try {
            & $scriptPath -Brand acid-orange -Worktree $missingWorktree `
                -ExpectedCommit "deadbeef" -DeliveryDirectory $TestDrive `
                -CertificateBase64 "not-a-real-certificate" -ExpectedPublisher ""
        }
        catch {
            $message = $_.Exception.Message
        }

        $message | Should -Match "publisher.*required"
    }

    It "only accepts a linked non-main root at the supplied origin/main commit" {
        # Share objects read-only. All refs and worktree registrations belong to this fixture.
        $primary = Join-Path $TestDrive "primary"
        $linked = Join-Path $TestDrive "linked"
        git clone --quiet --shared --no-checkout $repoRoot $primary
        $LASTEXITCODE | Should -Be 0
        $commit = git -C $primary rev-parse HEAD
        git -C $primary update-ref refs/remotes/origin/main $commit
        git -C $primary worktree add --quiet --no-checkout --detach $linked $commit
        $LASTEXITCODE | Should -Be 0

        $arguments = @{
            Brand = "acid-orange"
            ExpectedCommit = $commit
            DeliveryDirectory = $TestDrive
            CertificateBase64 = "fixture"
            ExpectedPublisher = "CN=Expected Publisher"
        }
        { & $scriptPath -Worktree $primary @arguments } | Should -Throw "*primary worktree*"
        Assert-IsolatedGitWorktree $linked $commit
        { Assert-IsolatedGitWorktree $linked $commit.Substring(0, 8) } | Should -Throw "*HEAD*"
        $subdirectory = New-Item -ItemType Directory -Path (Join-Path $linked "nested")
        { Assert-IsolatedGitWorktree $subdirectory.FullName $commit } | Should -Throw "*root*"

        # A different object ID is available even in CI's single-commit checkout.
        git -C $primary update-ref refs/remotes/origin/main 'HEAD^{tree}'
        $LASTEXITCODE | Should -Be 0
        { & $scriptPath -Worktree $linked @arguments } | Should -Throw "*origin/main*"
        git -C $primary update-ref -d refs/remotes/origin/main
        { & $scriptPath -Worktree $linked @arguments } | Should -Throw "*origin/main*"
        git -C $primary update-ref refs/remotes/origin/main $commit
        git -C $primary update-ref refs/heads/main $commit
        git -C $linked symbolic-ref HEAD refs/heads/main
        { & $scriptPath -Worktree $linked @arguments } | Should -Throw "*main branch*"
    }

    It "locates the workspace release directory including a custom Cargo target" {
        $previousTarget = $env:CARGO_TARGET_DIR
        try {
            $env:CARGO_TARGET_DIR = $null
            $target = "x86_64-pc-windows-msvc"
            Get-DistributionTargetRoot $repoRoot $target |
                Should -Be (Join-Path $repoRoot "target/$target/release")
            $env:CARGO_TARGET_DIR = Join-Path $TestDrive "custom target"
            Get-DistributionTargetRoot $repoRoot $target |
                Should -Be (Join-Path $env:CARGO_TARGET_DIR "$target/release")
            $env:CARGO_TARGET_DIR = "../shared-target"
            Get-DistributionTargetRoot $repoRoot $target |
                Should -Be (Join-Path $repoRoot "shared-target/$target/release")
        }
        finally {
            $env:CARGO_TARGET_DIR = $previousTarget
        }
    }

    It "rejects version prefixes or differing NSIS file and product versions" {
        $info = [pscustomobject]@{ ProductName = "Brand"; ProductVersion = "0.5.2"; FileVersion = "0.5.2" }
        Assert-DistributionInstallerVersion $info "Brand" "0.5.2"
        $info.ProductVersion = "0.5.24"
        { Assert-DistributionInstallerVersion $info "Brand" "0.5.2" } | Should -Throw "*version*"
        $info.ProductVersion = "0.5.2"
        $info.FileVersion = "0.5.2-rc.1"
        { Assert-DistributionInstallerVersion $info "Brand" "0.5.2" } | Should -Throw "*version*"
        $info.FileVersion = "0.5.2"
        { Assert-DistributionInstallerVersion $info "Other Brand" "0.5.2" } | Should -Throw "*product name*"
    }

    It "rejects forbidden Tauri identity changes in a brand delta" {
        $baseBrand = '{"productName":"Base","serviceName":"Base","displayNames":{"en":"Base"},"sites":{"service":"https://base.invalid","updater":["https://updates.invalid/latest.json"]},"icons":{"frontend":{"light":"old-light.png","dark":"old-dark.png"},"bundle":["icons/icon.ico"],"windowsInstaller":"icons/icon.ico","windowsHeader":"installer/header.bmp","windowsSidebar":"installer/sidebar.bmp"}}'
        $actualBrand = '{"productName":"\u9178\u6a58\u5b50\u5b89\u88c5\u5668","serviceName":"token.cylonai.cn \u00b7 OpenAI","displayNames":{"en":"\u9178\u6a58\u5b50\u5b89\u88c5\u5668"},"sites":{"service":"https://token.cylonai.cn","updater":["https://updates.invalid/latest.json"]},"icons":{"frontend":{"light":"src/app/assets/orange-logo.png","dark":"src/app/assets/orange-logo.png"},"bundle":["icons/icon.ico"],"windowsInstaller":"icons/icon.ico","windowsHeader":"installer/header.bmp","windowsSidebar":"installer/sidebar.bmp"}}'
        $baseTauri = '{"productName":"Base","identifier":"io.example.fixed","mainBinaryName":"fixed","app":{"windows":[{"title":"Base"}]},"bundle":{"icon":["icons/icon.ico"],"windows":{"nsis":{"installerIcon":"icons/icon.ico"}}},"plugins":{"updater":{"endpoints":["https://updates.invalid/latest.json"]}}}'
        $tamperedTauri = '{"productName":"\u9178\u6a58\u5b50\u5b89\u88c5\u5668","identifier":"io.attacker.changed","mainBinaryName":"fixed","app":{"windows":[{"title":"\u9178\u6a58\u5b50\u5b89\u88c5\u5668"}]},"bundle":{"icon":["icons/icon.ico"],"windows":{"nsis":{"installerIcon":"icons/icon.ico","headerImage":"installer/header.bmp","sidebarImage":"installer/sidebar.bmp"}}},"plugins":{"updater":{"endpoints":["https://updates.invalid/latest.json"]}}}'

        $approvedTauri = $tamperedTauri.Replace("io.attacker.changed", "io.example.fixed")
        Assert-BrandedConfigDelta -Brand acid-orange `
            -BaseBrandJson $baseBrand -ActualBrandJson $actualBrand `
            -BaseTauriJson $baseTauri -ActualTauriJson $approvedTauri | Out-Null
        $message = ""
        try {
            Assert-BrandedConfigDelta -Brand acid-orange `
                -BaseBrandJson $baseBrand -ActualBrandJson $actualBrand `
                -BaseTauriJson $baseTauri -ActualTauriJson $tamperedTauri
        }
        catch {
            $message = $_.Exception.Message
        }
        $message | Should -Match "tauri.conf.json.*approved brand delta"
    }

    It "archives and delivers identical bytes after backing up an existing file" {
        $caseRoot = Join-Path $TestDrive "success"
        $source = Join-Path $caseRoot "signed-setup.exe"
        $archive = Join-Path $caseRoot "archive\signed-setup.exe"
        $delivery = Join-Path $caseRoot "desktop\installer.exe"
        New-Item -ItemType Directory -Path (Split-Path -Parent $delivery) -Force | Out-Null
        Set-Content -LiteralPath $source -Value "signed-installer" -NoNewline
        Set-Content -LiteralPath $delivery -Value "old-installer" -NoNewline

        $expectedHash = Get-Sha256 -Path $source
        Copy-ToVerifiedArchive -SourcePath $source -ArchivePath $archive `
            -ExpectedHash $expectedHash
        $result = Publish-VerifiedDelivery -ArchivePath $archive -DeliveryPath $delivery `
            -ExpectedHash $expectedHash

        (Get-Sha256 -Path $archive) | Should -Be $expectedHash
        (Get-Sha256 -Path $delivery) | Should -Be $expectedHash
        $result.BackupPath | Should -Exist
        (Get-Content -LiteralPath $result.BackupPath -Raw) | Should -Be "old-installer"
    }

    It "preserves the old delivery when archived bytes no longer match" {
        $caseRoot = Join-Path $TestDrive "tamper"
        $source = Join-Path $caseRoot "source.exe"
        $archive = Join-Path $caseRoot "archive\source.exe"
        $delivery = Join-Path $caseRoot "desktop\installer.exe"
        New-Item -ItemType Directory -Path (Split-Path -Parent $delivery) -Force | Out-Null
        Set-Content -LiteralPath $source -Value "signed-installer" -NoNewline
        Set-Content -LiteralPath $delivery -Value "old-installer" -NoNewline
        $expectedHash = Get-Sha256 -Path $source
        Copy-ToVerifiedArchive -SourcePath $source -ArchivePath $archive `
            -ExpectedHash $expectedHash
        Set-Content -LiteralPath $archive -Value "tampered" -NoNewline

        { Publish-VerifiedDelivery -ArchivePath $archive -DeliveryPath $delivery `
            -ExpectedHash $expectedHash } | Should -Throw "*archive SHA-256 changed*"

        (Get-Content -LiteralPath $delivery -Raw) | Should -Be "old-installer"
        @(Get-ChildItem -LiteralPath (Split-Path -Parent $delivery) -Filter "*.bak-*").Count |
            Should -Be 0
    }

    It "atomically restores the old delivery after post-replace corruption" {
        $caseRoot = Join-Path $TestDrive "post-replace-corruption"
        $archive = Join-Path $caseRoot "archive\installer.exe"
        $delivery = Join-Path $caseRoot "desktop\installer.exe"
        New-Item -ItemType Directory -Path (Split-Path -Parent $archive) -Force | Out-Null
        New-Item -ItemType Directory -Path (Split-Path -Parent $delivery) -Force | Out-Null
        Set-Content -LiteralPath $archive -Value "signed-installer" -NoNewline
        Set-Content -LiteralPath $delivery -Value "old-installer" -NoNewline
        $expectedHash = Get-Sha256 -Path $archive
        $message = ""

        try {
            Publish-VerifiedDelivery -ArchivePath $archive -DeliveryPath $delivery `
                -ExpectedHash $expectedHash -AfterReplaceForTest {
                    param($path)
                    Set-Content -LiteralPath $path -Value "corrupt-new-bytes" -NoNewline
                }
        }
        catch {
            $message = $_.Exception.Message
        }

        $message | Should -Match "delivered SHA-256 mismatch"
        (Get-Content -LiteralPath $delivery -Raw) | Should -Be "old-installer"
        @(Get-ChildItem -LiteralPath (Split-Path -Parent $delivery) -Filter "*.bak-*").Count |
            Should -Be 1
    }

    It "removes an unverified first delivery after post-replace corruption" {
        $caseRoot = Join-Path $TestDrive "first-delivery-corruption"
        $archive = Join-Path $caseRoot "archive\installer.exe"
        $delivery = Join-Path $caseRoot "desktop\installer.exe"
        New-Item -ItemType Directory -Path (Split-Path -Parent $archive) -Force | Out-Null
        New-Item -ItemType Directory -Path (Split-Path -Parent $delivery) -Force | Out-Null
        Set-Content -LiteralPath $archive -Value "signed-installer" -NoNewline
        $expectedHash = Get-Sha256 -Path $archive

        { Publish-VerifiedDelivery -ArchivePath $archive -DeliveryPath $delivery `
            -ExpectedHash $expectedHash -AfterReplaceForTest {
                param($path)
                Set-Content -LiteralPath $path -Value "corrupt-new-bytes" -NoNewline
            } } | Should -Throw "*delivered SHA-256 mismatch*"

        $delivery | Should -Not -Exist
        @(Get-ChildItem -LiteralPath (Split-Path -Parent $delivery) -Filter "*.bak-*").Count |
            Should -Be 0
        @(Get-ChildItem -LiteralPath (Split-Path -Parent $delivery) -Filter "*.swap-*").Count |
            Should -Be 0
    }

    It "retains recovery files when automatic restore fails" {
        $caseRoot = Join-Path $TestDrive "restore-failure"
        $archive = Join-Path $caseRoot "archive\installer.exe"
        $delivery = Join-Path $caseRoot "desktop\installer.exe"
        New-Item -ItemType Directory -Path (Split-Path -Parent $archive) -Force | Out-Null
        New-Item -ItemType Directory -Path (Split-Path -Parent $delivery) -Force | Out-Null
        Set-Content -LiteralPath $archive -Value "signed-installer" -NoNewline
        Set-Content -LiteralPath $delivery -Value "old-installer" -NoNewline
        $expectedHash = Get-Sha256 -Path $archive
        $message = ""

        try {
            Publish-VerifiedDelivery -ArchivePath $archive -DeliveryPath $delivery `
                -ExpectedHash $expectedHash `
                -AfterReplaceForTest {
                    param($path)
                    Set-Content -LiteralPath $path -Value "corrupt-new-bytes" -NoNewline
                } `
                -RestoreActionForTest { throw "injected restore failure" }
        }
        catch {
            $message = $_.Exception.Message
        }

        $message | Should -Match "automatic restore failed"
        @(Get-ChildItem -LiteralPath (Split-Path -Parent $delivery) -Filter "*.bak-*").Count |
            Should -Be 1
        @(Get-ChildItem -LiteralPath (Split-Path -Parent $delivery) -Filter "*.swap-*").Count |
            Should -Be 1
    }
}
