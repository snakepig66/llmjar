#!/usr/bin/env bash
# Build a signed LLM Jar Android APK without Gradle.
# Toolchain is cached in ~/.android-build; change it with ANDROID_HOME.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SDK="${ANDROID_HOME:-$HOME/.android-build}"
BUILD_TOOLS_VERSION="35.0.0"
PLATFORM_VERSION="35"
BT="$SDK/build-tools/$BUILD_TOOLS_VERSION"
PLATFORM="$SDK/platforms/android-$PLATFORM_VERSION/android.jar"
OUT_DIR="${OUT_DIR:-$HOME/llmjar-release}"
VERSION_NAME="1.0.0"
VERSION_CODE="1"
APK_NAME="llmjar-$VERSION_NAME.apk"
KEYSTORE_DIR="${KEYSTORE_DIR:-$HOME/llmjar-release/android-keystore}"
KEYSTORE="$KEYSTORE_DIR/llmjar-release.jks"
KEY_PROPS="$KEYSTORE_DIR/keystore.properties"
WORK="$ROOT/build"

log() { printf '\n==> %s\n' "$1"; }

require_tool() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "missing tool: $1" >&2
    exit 1
  fi
}

ensure_sdk() {
  if [ -x "$BT/aapt2" ] && [ -f "$PLATFORM" ]; then
    return
  fi
  log "installing Android SDK $PLATFORM_VERSION / build-tools $BUILD_TOOLS_VERSION"
  mkdir -p "$SDK"
  if [ ! -x "$SDK/cmdline-tools/latest/bin/sdkmanager" ]; then
    local zip="$SDK/cmdline-tools.zip"
    curl -L --fail -o "$zip" \
      https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
    rm -rf "$SDK/cmdline-tools-tmp" "$SDK/cmdline-tools/latest"
    mkdir -p "$SDK/cmdline-tools-tmp" "$SDK/cmdline-tools/latest"
    unzip -q "$zip" -d "$SDK/cmdline-tools-tmp"
    mv "$SDK/cmdline-tools-tmp/cmdline-tools/"* "$SDK/cmdline-tools/latest/"
    rm -rf "$SDK/cmdline-tools-tmp" "$zip"
  fi
  yes | "$SDK/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$SDK" --licenses >/dev/null 2>&1 || true
  "$SDK/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$SDK" \
    "platforms;android-$PLATFORM_VERSION" "build-tools;$BUILD_TOOLS_VERSION"
}

ensure_keystore() {
  if [ -f "$KEYSTORE" ] && [ -f "$KEY_PROPS" ]; then
    return
  fi
  log "generating release keystore at $KEYSTORE_DIR"
  require_tool keytool
  require_tool openssl
  mkdir -p "$KEYSTORE_DIR"
  local password
  password="$(openssl rand -hex 24)"
  keytool -genkeypair -keystore "$KEYSTORE" -alias llmjar \
    -keyalg RSA -keysize 3072 -validity 10000 \
    -storepass "$password" -keypass "$password" \
    -dname "CN=LLM Jar, O=LLM Jar, C=CN" >/dev/null 2>&1
  {
    printf 'storePassword=%s\n' "$password"
    printf 'keyPassword=%s\n' "$password"
    printf 'keyAlias=llmjar\n'
  } > "$KEY_PROPS"
  chmod 600 "$KEYSTORE" "$KEY_PROPS"
}

require_tool javac
require_tool keytool
require_tool curl
require_tool unzip
require_tool python3
ensure_sdk
ensure_keystore

log "compiling resources"
rm -rf "$WORK"
mkdir -p "$WORK/gen" "$WORK/classes" "$WORK/dex"
"$BT/aapt2" compile --dir "$ROOT/res" -o "$WORK/resources.zip"
"$BT/aapt2" link \
  -o "$WORK/app-unsigned.apk" \
  -I "$PLATFORM" \
  --manifest "$ROOT/AndroidManifest.xml" \
  --java "$WORK/gen" \
  --min-sdk-version 26 \
  --target-sdk-version 34 \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  --auto-add-overlay \
  "$WORK/resources.zip"

log "compiling Java"
find "$ROOT/java" "$WORK/gen" -name '*.java' > "$WORK/sources.txt"
javac -encoding UTF-8 -source 8 -target 8 -bootclasspath "$PLATFORM" \
  -classpath "$PLATFORM" -d "$WORK/classes" @"$WORK/sources.txt"

log "dexing"
find "$WORK/classes" -name '*.class' -print0 \
  | xargs -0 "$BT/d8" --min-api 26 --lib "$PLATFORM" --output "$WORK/dex"

log "packaging"
cp "$WORK/app-unsigned.apk" "$WORK/app-with-dex.apk"
python3 - "$WORK/app-with-dex.apk" "$WORK/dex/classes.dex" <<'PY'
import shutil
import sys
import zipfile

apk, dex = sys.argv[1], sys.argv[2]
shutil.copyfile(apk, apk + ".tmp")
with zipfile.ZipFile(apk + ".tmp", "a", zipfile.ZIP_DEFLATED) as archive:
    archive.write(dex, "classes.dex")
shutil.move(apk + ".tmp", apk)
PY
"$BT/zipalign" -f 4 "$WORK/app-with-dex.apk" "$WORK/app-aligned.apk"

log "signing"
STORE_PASS="$(sed -n 's/^storePassword=//p' "$KEY_PROPS")"
KEY_PASS="$(sed -n 's/^keyPassword=//p' "$KEY_PROPS")"
KEY_ALIAS="$(sed -n 's/^keyAlias=//p' "$KEY_PROPS")"
mkdir -p "$OUT_DIR"
"$BT/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$STORE_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --v1-signing-enabled true \
  --v2-signing-enabled true \
  --v3-signing-enabled true \
  --out "$OUT_DIR/$APK_NAME" \
  "$WORK/app-aligned.apk"

log "verifying"
"$BT/apksigner" verify --verbose --print-certs "$OUT_DIR/$APK_NAME"
"$BT/zipalign" -c -v 4 "$OUT_DIR/$APK_NAME" >/dev/null
"$BT/aapt2" dump badging "$OUT_DIR/$APK_NAME" | sed -n '1,5p'
sha256sum "$OUT_DIR/$APK_NAME"
ls -lh "$OUT_DIR/$APK_NAME"
