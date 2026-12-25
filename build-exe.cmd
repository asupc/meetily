@echo off
setlocal EnableExtensions DisableDelayedExpansion

set "ROOT_DIR=%~dp0"
set "NO_PAUSE=0"
set "GPU_BACKEND=%MEETILY_GPU_BACKEND%"
if not defined GPU_BACKEND set "GPU_BACKEND=auto"

:parse_args
if "%~1"=="" goto :args_done
if /i "%~1"=="--no-pause" (
    set "NO_PAUSE=1"
) else if /i "%~1"=="--cuda" (
    set "GPU_BACKEND=cuda"
) else if /i "%~1"=="--vulkan" (
    set "GPU_BACKEND=vulkan"
) else if /i "%~1"=="--cpu" (
    set "GPU_BACKEND=cpu"
) else (
    echo Unknown option: %~1 1>&2
    echo Usage: build-exe.cmd [--no-pause] [--cuda ^| --vulkan ^| --cpu] 1>&2
    exit /b 1
)
shift /1
goto :parse_args

:args_done
if not "%NO_PAUSE%"=="1" goto :build
if defined MEETILY_BUILD_EXE_FILTER goto :build
node "%ROOT_DIR%build-exe-filter.cjs" --%GPU_BACKEND%
exit /b %ERRORLEVEL%

:build
pushd "%ROOT_DIR%" || exit /b 1

rem TARGET is only used for the externalBin sidecar filename suffix; omitting --target shares target/ with tauri dev
set "TARGET=x86_64-pc-windows-msvc"
set "CARGO_TARGET_DIR=%CD%\target"
set "BIN_DIR=%CD%\frontend\src-tauri\binaries"
set "RELEASE_DIR=%CARGO_TARGET_DIR%\release"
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

set "STEP=GPU acceleration backend (%GPU_BACKEND%)"
set "LLAMA_FEATURE_ARGS="
set "TAURI_FEATURE_ARGS="
set "RESOLVED_BACKEND=cpu"

if /i "%GPU_BACKEND%"=="cpu" goto :backend_ready
if /i "%GPU_BACKEND%"=="vulkan" goto :setup_vulkan
if /i "%GPU_BACKEND%"=="cuda" goto :setup_cuda
if /i "%GPU_BACKEND%"=="auto" goto :detect_cuda
echo Unsupported MEETILY_GPU_BACKEND value: %GPU_BACKEND% (expected auto, cuda, vulkan, or cpu) 1>&2
goto :failed

:detect_cuda
call :find_cuda
if defined CUDA_PATH if exist "%CUDA_PATH%\bin\nvcc.exe" goto :enable_cuda
where.exe /q nvidia-smi.exe
if not errorlevel 1 (
    echo [WARN] NVIDIA GPU detected, but CUDA Toolkit ^(nvcc.exe / CUDA_PATH^) was not found.
    echo [WARN] Falling back to CPU-only build. Install CUDA Toolkit 12.8+ and re-run build-exe.cmd for CUDA GPU acceleration.
)
goto :backend_ready

:setup_cuda
call :find_cuda
if not defined CUDA_PATH goto :cuda_missing
if not exist "%CUDA_PATH%\bin\nvcc.exe" goto :cuda_missing
goto :enable_cuda

:cuda_missing
echo CUDA Toolkit not found ^(expected %%CUDA_PATH%%\bin\nvcc.exe^). 1>&2
echo Install NVIDIA CUDA Toolkit ^(12.8+ for RTX 50-series / Blackwell^) and ensure CUDA_PATH is set. 1>&2
goto :failed

:enable_cuda
set "PATH=%CUDA_PATH%\bin;%PATH%"
if not defined CMAKE_CUDA_ARCHITECTURES set "CMAKE_CUDA_ARCHITECTURES=native"
if not defined CUDAARCHS set "CUDAARCHS=%CMAKE_CUDA_ARCHITECTURES%"
set "LLAMA_FEATURE_ARGS=--features cuda"
set "TAURI_FEATURE_ARGS=--features cuda"
set "RESOLVED_BACKEND=cuda"
echo [GPU] CUDA acceleration enabled: CUDA_PATH="%CUDA_PATH%" ^(CMAKE_CUDA_ARCHITECTURES=%CMAKE_CUDA_ARCHITECTURES%^)
goto :backend_ready

:setup_vulkan
if not defined VULKAN_SDK (
    echo VULKAN_SDK environment variable is not set. Install LunarG Vulkan SDK first. 1>&2
    goto :failed
)
if not exist "%VULKAN_SDK%\Lib\vulkan-1.lib" (
    echo Missing "%VULKAN_SDK%\Lib\vulkan-1.lib". Check your VULKAN_SDK installation. 1>&2
    goto :failed
)
set "PATH=%VULKAN_SDK%\Bin;%PATH%"
set "LLAMA_FEATURE_ARGS=--features vulkan"
set "TAURI_FEATURE_ARGS=--features vulkan"
set "RESOLVED_BACKEND=vulkan"
echo [GPU] Vulkan acceleration enabled: VULKAN_SDK="%VULKAN_SDK%"
goto :backend_ready

:backend_ready
if /i "%RESOLVED_BACKEND%"=="cpu" echo [GPU] Building in CPU-only mode

set "STEP=frontend dependencies (pnpm 9.15.9)"
echo [1/3] %STEP%
cd /d "%ROOT_DIR%frontend" || goto :failed
call npx.cmd --yes pnpm@9.15.9 install --frozen-lockfile || goto :failed

set "STEP=llama-helper (release, %RESOLVED_BACKEND%)"
echo [2/3] %STEP%
cd /d "%ROOT_DIR%" || goto :failed
set "CMAKE_DISABLE_FIND_PACKAGE_OpenSSL=TRUE"
cargo build --locked -p llama-helper --release %LLAMA_FEATURE_ARGS% || goto :failed
if not exist "%BIN_DIR%\" mkdir "%BIN_DIR%" || goto :failed
copy /y "%RELEASE_DIR%\llama-helper.exe" "%BIN_DIR%\llama-helper-%TARGET%.exe" >nul || goto :failed

set "STEP=Tauri NSIS installer (release, %RESOLVED_BACKEND%)"
echo [3/3] %STEP%
cd /d "%ROOT_DIR%frontend" || goto :failed
call npx.cmd --yes pnpm@9.15.9 exec tauri build --ci --no-sign --bundles nsis -- --locked %TAURI_FEATURE_ARGS% || goto :failed

echo.
echo Installer directory: "%RELEASE_DIR%\bundle\nsis"
dir /b "%RELEASE_DIR%\bundle\nsis\*-setup.exe" || goto :failed
popd
if not "%NO_PAUSE%"=="1" pause
exit /b 0

:find_cuda
if defined CUDA_PATH if exist "%CUDA_PATH%\bin\nvcc.exe" exit /b 0
for /f "delims=" %%N in ('where.exe nvcc.exe 2^>nul') do (
    for %%D in ("%%~dpN..") do set "CUDA_PATH=%%~fD"
    goto :find_cuda_check
)
for /f "delims=" %%V in ('dir /b /ad /o-n "%ProgramFiles%\NVIDIA GPU Computing Toolkit\CUDA\v*" 2^>nul') do (
    if exist "%ProgramFiles%\NVIDIA GPU Computing Toolkit\CUDA\%%V\bin\nvcc.exe" (
        set "CUDA_PATH=%ProgramFiles%\NVIDIA GPU Computing Toolkit\CUDA\%%V"
        goto :find_cuda_check
    )
)
:find_cuda_check
exit /b 0

:failed
echo.
echo Build failed: %STEP% 1>&2
popd
if not "%NO_PAUSE%"=="1" pause
exit /b 1
