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
WORK="$ROOT/build"

# Pinned toolchain download. The SHA-256 was taken from the published
# commandlinetools-linux-11076708_latest.zip (cmdline-tools 12.0, 153607504 bytes,
# Google's published SHA-1 d313adb7aedccf6cf0cfca51ec180f0059f5f8f8) and is verified
# before the archive is unzipped or executed. Update both values together.
CMDLINE_TOOLS_URL="https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip"
CMDLINE_TOOLS_SHA256="2d2d50857e4eb553af5a6dc3ad507a17adf43d115264b1afc116f95c92e5e258"

ACCEPT_SDK_LICENSES="${ACCEPT_SDK_LICENSES:-0}"
for arg in "$@"; do
  case "$arg" in
    --accept-sdk-licenses) ACCEPT_SDK_LICENSES=1 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

log() { printf '\n==> %s\n' "$1"; }

require_tool() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "missing tool: $1" >&2
    exit 1
  fi
}

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

# AndroidManifest.xml is the single source of truth for the app version.
read_manifest_attr() {
  sed -n 's/.*android:'"$1"'="\([^"]*\)".*/\1/p' "$ROOT/AndroidManifest.xml" | head -n 1
}

VERSION_CODE="$(read_manifest_attr versionCode)"
VERSION_NAME="$(read_manifest_attr versionName)"
case "$VERSION_CODE" in
  ''|*[!0-9]*) fail "AndroidManifest.xml: android:versionCode must be a positive integer" ;;
esac
[ -n "$VERSION_NAME" ] || fail "AndroidManifest.xml: android:versionName is missing"
APK_NAME="llmjar-$VERSION_NAME.apk"

ensure_sdk() {
  if [ -x "$BT/aapt2" ] && [ -f "$PLATFORM" ]; then
    return
  fi
  log "installing Android SDK $PLATFORM_VERSION / build-tools $BUILD_TOOLS_VERSION"
  mkdir -p "$SDK"
  if [ ! -x "$SDK/cmdline-tools/latest/bin/sdkmanager" ]; then
    local zip="$SDK/cmdline-tools.zip"
    rm -f "$zip" "$zip.part"
    # --proto/--proto-redir refuse a redirect that would downgrade to plaintext.
    curl -fsSL --proto '=https' --proto-redir '=https' -o "$zip.part" "$CMDLINE_TOOLS_URL"
    printf '%s  %s\n' "$CMDLINE_TOOLS_SHA256" "$zip.part" | sha256sum -c - \
      || fail "checksum mismatch for $CMDLINE_TOOLS_URL; refusing to unpack it"
    mv "$zip.part" "$zip"
    rm -rf "$SDK/cmdline-tools-tmp" "$SDK/cmdline-tools/latest"
    mkdir -p "$SDK/cmdline-tools-tmp" "$SDK/cmdline-tools/latest"
    unzip -q "$zip" -d "$SDK/cmdline-tools-tmp"
    mv "$SDK/cmdline-tools-tmp/cmdline-tools/"* "$SDK/cmdline-tools/latest/"
    rm -rf "$SDK/cmdline-tools-tmp" "$zip"
  fi
  if [ ! -f "$SDK/licenses/android-sdk-license" ]; then
    if [ "$ACCEPT_SDK_LICENSES" != "1" ]; then
      cat >&2 <<EOF
Android SDK licences are not accepted, and this script never accepts them silently.
Accept them once interactively:
  $SDK/cmdline-tools/latest/bin/sdkmanager --sdk_root="$SDK" --licenses
or re-run with --accept-sdk-licenses (or ACCEPT_SDK_LICENSES=1).
EOF
      exit 1
    fi
    log "accepting Android SDK licences (--accept-sdk-licenses)"
    # pipefail is off for this pipeline only: `yes` exits 141 when sdkmanager closes the pipe.
    ( set +o pipefail
      yes | "$SDK/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$SDK" --licenses >/dev/null )
  fi
  "$SDK/cmdline-tools/latest/bin/sdkmanager" --sdk_root="$SDK" \
    "platforms;android-$PLATFORM_VERSION" "build-tools;$BUILD_TOOLS_VERSION"
}

# Release signing material must already exist outside the release output tree.
# Configuration order: android/keystore.properties (if present), then environment
# variables LLMJAR_KEYSTORE / LLMJAR_KEYSTORE_PASSWORD / LLMJAR_KEY_ALIAS / LLMJAR_KEY_PASSWORD,
# which override the file.
prop_value() {
  sed -n 's/^[[:space:]]*'"$1"'[[:space:]]*=[[:space:]]*//p' "$2" | tail -n 1 | tr -d '\r'
}

load_keystore_config() {
  KEY_PROPS="${LLMJAR_KEYSTORE_PROPERTIES:-$ROOT/keystore.properties}"
  KEYSTORE=""
  STORE_PASS=""
  KEY_PASS=""
  KEY_ALIAS=""
  if [ -f "$KEY_PROPS" ]; then
    KEYSTORE="$(prop_value storeFile "$KEY_PROPS")"
    STORE_PASS="$(prop_value storePassword "$KEY_PROPS")"
    KEY_PASS="$(prop_value keyPassword "$KEY_PROPS")"
    KEY_ALIAS="$(prop_value keyAlias "$KEY_PROPS")"
    if [ -n "$KEYSTORE" ] && [ "${KEYSTORE#/}" = "$KEYSTORE" ]; then
      KEYSTORE="$(dirname "$KEY_PROPS")/$KEYSTORE"
    fi
  fi
  KEYSTORE="${LLMJAR_KEYSTORE:-$KEYSTORE}"
  STORE_PASS="${LLMJAR_KEYSTORE_PASSWORD:-$STORE_PASS}"
  KEY_ALIAS="${LLMJAR_KEY_ALIAS:-$KEY_ALIAS}"
  KEY_PASS="${LLMJAR_KEY_PASSWORD:-${KEY_PASS:-$STORE_PASS}}"
}

validate_keystore() {
  local missing=()
  [ -n "$KEYSTORE" ] || missing+=("keystore path (LLMJAR_KEYSTORE or storeFile= in $KEY_PROPS)")
  [ -n "$STORE_PASS" ] || missing+=("store password (LLMJAR_KEYSTORE_PASSWORD or storePassword= in $KEY_PROPS)")
  [ -n "$KEY_ALIAS" ] || missing+=("key alias (LLMJAR_KEY_ALIAS or keyAlias= in $KEY_PROPS)")
  if [ "${#missing[@]}" -gt 0 ]; then
    echo "no release keystore is configured; refusing to generate a throwaway key." >&2
    for item in "${missing[@]}"; do
      echo "  missing: $item" >&2
    done
    cat >&2 <<'EOF'
Create the release key once, somewhere outside $OUT_DIR, for example:
  keytool -genkeypair -v -keystore "$HOME/.llmjar/llmjar-release.jks" \
    -alias llmjar -keyalg RSA -keysize 3072 -validity 10000
then point this script at it:
  export LLMJAR_KEYSTORE="$HOME/.llmjar/llmjar-release.jks"
  export LLMJAR_KEYSTORE_PASSWORD=... LLMJAR_KEY_ALIAS=llmjar
or write storeFile=/storePassword=/keyPassword=/keyAlias= into android/keystore.properties.
No keystore was created or modified; rerun once the missing values are supplied.
EOF
    exit 1
  fi

  [ -f "$KEYSTORE" ] || fail "configured keystore $KEYSTORE does not exist; nothing was generated. Provision it and rerun."
  local out_real ks_real
  out_real="$(realpath -m "$OUT_DIR")"
  ks_real="$(realpath -m "$KEYSTORE")"
  case "$ks_real" in
    "$out_real"/*) fail "keystore $ks_real is inside the release output dir $out_real; move it out and set LLMJAR_KEYSTORE" ;;
  esac
  case "$(realpath -m "$KEY_PROPS")" in
    "$out_real"/*) fail "keystore properties $KEY_PROPS is inside the release output dir $out_real; move it out" ;;
  esac

  # Fail fast, and keep keytool's own diagnostics (it prints them on stdout on some JDKs).
  export APKSIGNER_STORE_PASS="$STORE_PASS" APKSIGNER_KEY_PASS="$KEY_PASS"
  local keytool_output
  if ! keytool_output="$(keytool -list -keystore "$KEYSTORE" -storepass:env APKSIGNER_STORE_PASS \
      -alias "$KEY_ALIAS" 2>&1)"; then
    printf '%s\n' "$keytool_output" >&2
    fail "keystore $KEYSTORE has no usable entry for alias '$KEY_ALIAS' with the configured password. The keystore was left untouched; fix the credentials or point LLMJAR_KEYSTORE at a valid key and rerun."
  fi
}

require_tool javac
require_tool keytool
require_tool curl
require_tool unzip
require_tool python3
require_tool sha256sum
require_tool realpath
load_keystore_config
validate_keystore
ensure_sdk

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
find "$ROOT/java" "$WORK/gen" -name '*.java' | LC_ALL=C sort > "$WORK/sources.txt"
javac -g:none -encoding UTF-8 -source 8 -target 8 -bootclasspath "$PLATFORM" \
  -classpath "$PLATFORM" -d "$WORK/classes" @"$WORK/sources.txt"

log "dexing"
find "$WORK/classes" -name '*.class' -print0 | LC_ALL=C sort -z \
  | xargs -0 "$BT/d8" --release --min-api 26 --lib "$PLATFORM" --output "$WORK/dex"

log "packaging"
# Rebuild the archive with a fixed entry order and fixed timestamps so the same inputs
# produce the same APK bytes; appending classes.dex directly would stamp its mtime.
python3 - "$WORK/app-unsigned.apk" "$WORK/dex/classes.dex" "$WORK/app-with-dex.apk" <<'PY'
import sys
import zipfile

source_path, dex_path, target_path = sys.argv[1], sys.argv[2], sys.argv[3]
FIXED_TIME = (1980, 1, 1, 0, 0, 0)

with zipfile.ZipFile(source_path) as source, \
        zipfile.ZipFile(target_path, "w", zipfile.ZIP_DEFLATED) as target:
    for info in sorted(source.infolist(), key=lambda item: item.filename):
        if info.filename == "classes.dex":
            continue
        entry = zipfile.ZipInfo(info.filename, date_time=FIXED_TIME)
        entry.compress_type = info.compress_type
        entry.external_attr = info.external_attr
        entry.internal_attr = info.internal_attr
        entry.create_system = info.create_system
        target.writestr(entry, source.read(info.filename))
    dex_entry = zipfile.ZipInfo("classes.dex", date_time=FIXED_TIME)
    dex_entry.compress_type = zipfile.ZIP_DEFLATED
    dex_entry.external_attr = 0o644 << 16
    dex_entry.create_system = 3
    with open(dex_path, "rb") as handle:
        target.writestr(dex_entry, handle.read())
PY
"$BT/zipalign" -f 4 "$WORK/app-with-dex.apk" "$WORK/app-aligned.apk"

log "signing"
mkdir -p "$OUT_DIR"
"$BT/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass env:APKSIGNER_STORE_PASS \
  --key-pass env:APKSIGNER_KEY_PASS \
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
