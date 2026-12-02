#!/usr/bin/env bash
set -euo pipefail

# Run on Linux with GNU make, curl, NASM, pkg-config and x86_64-w64-mingw32-gcc.
script_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
mkdir -p "${1:?Usage: bash build-ffmpeg-windows.sh <output-dir> [source-dir]}"
output_dir=$(cd "$1" && pwd)
source_dir=$(cd "${2:-$script_dir}" && pwd)
work_dir=$(mktemp -d)
trap 'rm -rf -- "$work_dir"' EXIT
cd "$work_dir"

ffmpeg_version=8.1.2
x264_commit=b35605ace3ddf7c1a5d67a2eb553f034aef41d55
ffmpeg_archive="ffmpeg-$ffmpeg_version.tar.xz"
x264_archive="x264-$x264_commit.tar.gz"
toolchain=x86_64-w64-mingw32
jobs=$(nproc)

prepare_source() {
  local name=$1 url=$2 sha=$3
  if [[ -f "$source_dir/$name" ]]; then
    cp "$source_dir/$name" "$name"
  else
    curl -fsSL --retry 3 "$url" -o "$name"
  fi
  printf '%s  %s\n' "$sha" "$name" | sha256sum --check
  tar -xf "$name"
}

prepare_source "$ffmpeg_archive" "https://ffmpeg.org/releases/$ffmpeg_archive" \
  464beb5e7bf0c311e68b45ae2f04e9cc2af88851abb4082231742a74d97b524c
prepare_source "$x264_archive" "https://codeload.github.com/mirror/x264/tar.gz/$x264_commit" \
  cd71a7515b0e9a012e1ac9b1f8415bebcaf6fc97d4db32286642ac4c0fbe24f9

prefix="$work_dir/x264-install"
(
  cd "x264-$x264_commit"
  ./configure --prefix="$prefix" --host="$toolchain" --cross-prefix="$toolchain-" \
    --enable-static --disable-cli --disable-opencl
  make -j"$jobs"
  make install
)

(
  cd "ffmpeg-$ffmpeg_version"
  PKG_CONFIG_PATH= PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig" ./configure \
    --target-os=mingw32 --arch=x86_64 --enable-cross-compile --cross-prefix="$toolchain-" \
    --disable-autodetect --disable-doc --disable-ffplay --disable-shared --enable-static \
    --enable-gpl --enable-version3 --enable-libx264 --enable-d3d11va --pkg-config=pkg-config \
    --pkg-config-flags=--static --extra-ldflags=-static || {
      tail -n 80 ffbuild/config.log
      exit 1
    }
  make -j"$jobs" ffmpeg.exe ffprobe.exe
)

mkdir -p "$output_dir/ffmpeg"
install -m 755 "ffmpeg-$ffmpeg_version/ffmpeg.exe" "ffmpeg-$ffmpeg_version/ffprobe.exe" "$output_dir/ffmpeg/"
install -m 644 "ffmpeg-$ffmpeg_version/COPYING.GPLv3" "$output_dir/ffmpeg/LICENSE-FFmpeg.txt"
install -m 644 "x264-$x264_commit/COPYING" "$output_dir/ffmpeg/LICENSE-x264.txt"

# 源码附件可以直接解压、离线校验源码归档并重新构建。
cp "$script_dir/build-ffmpeg-windows.sh" .
tar -czf "$output_dir/ffmpeg-windows-x64-source.tar.gz" \
  build-ffmpeg-windows.sh "$ffmpeg_archive" "$x264_archive"

(
  cd "$output_dir/ffmpeg"
  sha256sum ffmpeg.exe ffprobe.exe LICENSE-FFmpeg.txt LICENSE-x264.txt > SHA256SUMS
)
