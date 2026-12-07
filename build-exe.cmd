@echo off
setlocal EnableExtensions DisableDelayedExpansion
if /i not "%~1"=="--no-pause" goto :build
if defined MEETILY_BUILD_EXE_FILTER goto :build
node "%~dp0build-exe-filter.cjs"
exit /b %ERRORLEVEL%

:build
pushd "%~dp0" || exit /b 1

set "TARGET=x86_64-pc-windows-msvc"
set "CARGO_TARGET_DIR=%CD%\target"
set "BIN_DIR=%CD%\frontend\src-tauri\binaries"
set "RELEASE_DIR=%CARGO_TARGET_DIR%\%TARGET%\release"
set "NEXT_TELEMETRY_DISABLED=1"

set "STEP=MSVC and build tools"
set "VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
if not exist "%VSWHERE%" goto :failed
for /f "usebackq delims=" %%I in (`"%VSWHERE%" -all -products * -find VC\Auxiliary\Build\vcvars64.bat`) do (
    call "%%I"
    if not errorlevel 1 goto :msvc_ready
)
goto :failed

:msvc_ready
set "PATH=%VSINSTALLDIR%Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja;%VSINSTALLDIR%Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin;%PATH%"
for %%T in (cl.exe link.exe cmake.exe ninja.exe cargo.exe npx.cmd) do (
    where.exe /q %%T || (
        echo Missing build tool: %%T
        goto :failed
    )
)

set "STEP=libclang (LLVM 18 recommended)"
if not defined LIBCLANG_PATH if exist "%~d0\tools\llvm18\bin\libclang.dll" set "LIBCLANG_PATH=%~d0\tools\llvm18\bin"
if not defined LIBCLANG_PATH set "LIBCLANG_PATH=%ProgramFiles%\LLVM\bin"
if not exist "%LIBCLANG_PATH%\libclang.dll" (
    echo Set LIBCLANG_PATH to the LLVM bin directory containing libclang.dll.
    goto :failed
)
set "CMAKE_GENERATOR=Ninja"
set "CMAKE_GENERATOR_INSTANCE="
set "CFLAGS=%CFLAGS% /utf-8"
set "CXXFLAGS=%CXXFLAGS% /utf-8"

set "STEP=frontend dependencies (pnpm 9.15.9)"
echo [1/3] %STEP%
cd /d "%~dp0frontend" || goto :failed
call npx.cmd --yes pnpm@9.15.9 install --frozen-lockfile || goto :failed

set "STEP=llama-helper (release)"
echo [2/3] %STEP%
cd /d "%~dp0" || goto :failed
cargo build --locked -p llama-helper --release --target %TARGET% || goto :failed
if not exist "%BIN_DIR%\" mkdir "%BIN_DIR%" || goto :failed
copy /y "%RELEASE_DIR%\llama-helper.exe" "%BIN_DIR%\llama-helper-%TARGET%.exe" >nul || goto :failed

set "STEP=Tauri NSIS installer (release)"
echo [3/3] %STEP%
cd /d "%~dp0frontend" || goto :failed
call npx.cmd --yes pnpm@9.15.9 exec tauri build --ci --no-sign --target %TARGET% --bundles nsis -- --locked || goto :failed

echo.
echo Installer directory: "%RELEASE_DIR%\bundle\nsis"
dir /b "%RELEASE_DIR%\bundle\nsis\*-setup.exe" || goto :failed
popd
if /i not "%~1"=="--no-pause" pause
exit /b 0

:failed
echo.
echo Build failed: %STEP% 1>&2
popd
if /i not "%~1"=="--no-pause" pause
exit /b 1
