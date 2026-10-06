#!/usr/bin/env bash
# Compila la app Android "Rutas Sebigus" (la app del chofer, con la web empaquetada).
#
#   bash scripts/android-build.sh            APK debug (para probar en un celular)
#   bash scripts/android-build.sh release    APK de release (firmado si está la keystore en C:\tms-keys)
#
# Hace: vite build (la web, con la API de producción) → cap sync (web + config + plugins) →
# tests del plugin nativo → gradlew assemble → deja dist-android/rutas-sebigus-<versión>[-debug].apk.
#
# Variables (opcionales):
#   JAVA_HOME           JDK 21           (C:/Program Files/Microsoft/jdk-21.0.12.101-hotspot)
#   ANDROID_HOME        SDK de Android   (C:/Android/Sdk)
#   VITE_API_CHOFER     API que usa la app (https://tms.sebigus.com.ar)
#   TMS_KEYSTORE_PROPS  firma de release (C:/tms-keys/rutas-sebigus.properties; la lee android/app/build.gradle)
#   GRADLE_ARGS         argumentos extra para Gradle (por defecto --no-daemon)
set -euo pipefail

cd "$(dirname "$0")/.."
RAIZ="$(pwd)"
TIPO="${1:-debug}"
case "$TIPO" in debug | release) ;; *) echo "Uso: bash scripts/android-build.sh [debug|release]" >&2; exit 2 ;; esac

aWindows() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
aPosix() { if command -v cygpath >/dev/null 2>&1; then cygpath -u "$1"; else printf '%s' "$1"; fi; }

export JAVA_HOME="$(aWindows "${JAVA_HOME:-C:/Program Files/Microsoft/jdk-21.0.12.101-hotspot}")"
export ANDROID_HOME="$(aWindows "${ANDROID_HOME:-C:/Android/Sdk}")"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
[ -d "/c/Program Files/nodejs" ] && export PATH="/c/Program Files/nodejs:$PATH"
export PATH="$(aPosix "$JAVA_HOME")/bin:$(aPosix "$ANDROID_HOME")/platform-tools:$PATH"

JAVA="$JAVA_HOME/bin/java"
[ -x "$JAVA" ] || [ -x "$JAVA.exe" ] || { echo "✖ No encuentro Java en JAVA_HOME=$JAVA_HOME (hace falta el JDK 21)." >&2; exit 1; }
[ -d "$ANDROID_HOME/platforms" ] || { echo "✖ No encuentro el SDK de Android en ANDROID_HOME=$ANDROID_HOME." >&2; exit 1; }
[ -f android/local.properties ] || printf 'sdk.dir=%s\n' "$ANDROID_HOME" > android/local.properties

echo "› Web (vite build) con la API ${VITE_API_CHOFER:-https://tms.sebigus.com.ar}…"
VITE_API_CHOFER="${VITE_API_CHOFER:-https://tms.sebigus.com.ar}" npx vite build --logLevel warn

echo "› Capacitor: copio la web y la configuración…"
# El APK debug puede hablar con un servidor de desarrollo por http (contenido mixto; ver capacitor.config.ts).
RUTAS_SEBIGUS_DEBUG="$([ "$TIPO" = debug ] && echo 1 || echo 0)" npx cap sync android

cd android
# En este Windows el JDK no logra crear sus sockets locales (AF_UNIX) en la carpeta temporal del usuario y
# Gradle muere con "Unable to establish loopback connection": le damos una carpeta propia (android/.gradle).
mkdir -p .gradle/jdk-sockets
export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:+$JAVA_TOOL_OPTIONS }-Djdk.net.unixdomain.tmpdir=$(aWindows "$PWD/.gradle/jdk-sockets")"
TAREA="assembleDebug"
[ "$TIPO" = release ] && TAREA="assembleRelease"
echo "› Gradle: tests del plugin nativo y $TAREA (la primera vez baja bastante: paciencia)…"
# shellcheck disable=SC2086
./gradlew testDebugUnitTest "$TAREA" ${GRADLE_ARGS:---no-daemon} --console=plain --warning-mode=summary
cd "$RAIZ"

APK="android/app/build/outputs/apk/$TIPO/app-$TIPO.apk"
[ -f "$APK" ] || { echo "✖ Gradle terminó pero no encuentro $APK." >&2; exit 1; }
VERSION="$(sed -n 's/^versionName=//p' android/version.properties | tr -d '\r')"
mkdir -p dist-android
SALIDA="dist-android/rutas-sebigus-$VERSION$([ "$TIPO" = debug ] && echo -debug).apk"
cp -f "$APK" "$SALIDA"
BYTES="$(wc -c < "$SALIDA" | tr -d ' ')"
echo
echo "✓ APK listo: $SALIDA ($(awk -v b="$BYTES" 'BEGIN { printf "%.1f MB", b / 1048576 }'))"
if [ "$TIPO" = release ] && [ ! -f "${TMS_KEYSTORE_PROPS:-C:/tms-keys/rutas-sebigus.properties}" ]; then
  echo "⚠ Sin keystore de release: salió firmado con la clave de DEBUG. No lo publiques."
fi
