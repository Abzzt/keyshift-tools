#!/bin/bash
# Builds TransposeBar.app (release, ad-hoc signed) into ./build
set -euo pipefail
cd "$(dirname "$0")/.."

swift build -c release --product TransposeBar
APP=build/TransposeBar.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp .build/release/TransposeBar "$APP/Contents/MacOS/"
cp Resources/Info.plist "$APP/Contents/"
# Ad-hoc signature: enough to run on this Mac and to get the audio-capture permission prompt.
codesign --force --sign - "$APP"
echo "Built $APP"
