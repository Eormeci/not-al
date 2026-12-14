#!/usr/bin/env bash
# Not Al'ı kullanıcının ekranına dokunmadan, arkadaki sanal bir X ekranında (Xvfb) çalıştırır.
#
#   tests/ui/run.sh start     derle, Xvfb + uygulamayı başlat (geçici kasa ve profil), bilgileri yaz
#   tests/ui/run.sh shot [f]  ekran görüntüsü al (varsayılan: $STATE/shot.png)
#   tests/ui/run.sh x <args>  sanal ekranda xdotool çalıştır:  run.sh x key ctrl+n
#   tests/ui/run.sh stop      yalnız bu betiğin başlattığı süreçleri durdur
#   tests/ui/run.sh smoke     start → pencere açıldı mı, bir şey çizildi mi → stop
#
# Ortam: NOT_AL_BIN (varsayılan: debug derlemesi), NOT_AL_UI_DIR (durum klasörü),
#        NOT_AL_SCREEN (varsayılan 1400x900).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
STATE=${NOT_AL_UI_DIR:-${TMPDIR:-/tmp}/not-al-ui-$(id -u)}
SCREEN=${NOT_AL_SCREEN:-1400x900}
BIN=${NOT_AL_BIN:-$ROOT/src-tauri/target/debug/not-al}

die() { echo "HATA: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null || die "$1 yok (sudo apt install $2)"; }
alive() { [[ -f $STATE/$1.pid ]] && kill -0 "$(cat "$STATE/$1.pid")" 2>/dev/null; }
disp() { cat "$STATE/display" 2>/dev/null || die "çalışmıyor; önce: $0 start"; }

build() {
  [[ -n ${NOT_AL_BIN:-} ]] && return
  [[ -f ~/.cargo/env ]] && source ~/.cargo/env
  (cd "$ROOT/src-tauri" && cargo build --quiet) || die "derleme başarısız"
}

seed() {
  local v=$STATE/kasa
  rm -rf "$v"
  mkdir -p "$v/Klasör"
  printf '# Test notu\n\n**kalın** _italik_ [[İkinci]]\n\n- [ ] görev\n\n```js\nlet x = 1;\n```\n' >"$v/Test notu.md"
  printf 'İkinci not\n' >"$v/İkinci.md"
  printf 'düz metin\nikinci satır\n' >"$v/Klasör/düz.txt"
  printf 'ad;tutar\nelma;"1,5"\narmut;2\n' >"$v/Klasör/tablo.csv"
}

start() {
  need Xvfb xvfb; need xdotool xdotool; need ffmpeg ffmpeg
  alive app && die "zaten çalışıyor (DISPLAY=$(disp)); önce: $0 stop"
  build
  [[ -x $BIN ]] || die "uygulama bulunamadı: $BIN"
  mkdir -p "$STATE"
  rm -rf "$STATE/profile"
  seed
  # boş bir ekran numarası bul (99'dan başlayarak); kullanıcının :0/:1 ekranına asla dokunma
  local n=99
  while [[ -e /tmp/.X$n-lock || -e /tmp/.X11-unix/X$n ]]; do n=$((n + 1)); done
  Xvfb ":$n" -screen 0 "${SCREEN}x24" -nolisten tcp >"$STATE/xvfb.log" 2>&1 &
  echo $! >"$STATE/xvfb.pid"
  echo ":$n" >"$STATE/display"
  for _ in $(seq 50); do [[ -e /tmp/.X11-unix/X$n ]] && break; sleep 0.1; done
  [[ -e /tmp/.X11-unix/X$n ]] || die "Xvfb başlamadı: $(cat "$STATE/xvfb.log")"

  env -u WAYLAND_DISPLAY DISPLAY=":$n" GDK_BACKEND=x11 \
    XDG_DATA_HOME="$STATE/profile/data" XDG_CACHE_HOME="$STATE/profile/cache" \
    XDG_CONFIG_HOME="$STATE/profile/config" NOT_AL_VAULT="$STATE/kasa" \
    setsid "$BIN" >"$STATE/app.log" 2>&1 &
  echo $! >"$STATE/app.pid"

  local w=""
  for _ in $(seq 100); do
    w=$(DISPLAY=":$n" xdotool search --pid "$(cat "$STATE/app.pid")" --name '^Not Al' 2>/dev/null | head -1) && [[ -n $w ]] && break
    alive app || die "uygulama kapandı: $(tail -5 "$STATE/app.log")"
    sleep 0.2
  done
  [[ -n $w ]] || die "pencere açılmadı"
  echo "$w" >"$STATE/window"
  sleep 1.5   # ilk çizim + ağaç yüklemesi
  cat <<EOF
DISPLAY=:$n   pencere=$w   pid=$(cat "$STATE/app.pid")
kasa=$STATE/kasa   günlük=$STATE/app.log
Klavye/fare:  $0 x key ctrl+n   |   $0 x mousemove 120 80 click 1
Görüntü:      $0 shot  →  $STATE/shot.png
EOF
}

shot() {
  local out=${1:-$STATE/shot.png}
  ffmpeg -loglevel error -y -f x11grab -video_size "$SCREEN" -i "$(disp)+0,0" -frames:v 1 "$out"
  echo "$out"
}

x() {
  local w; w=$(cat "$STATE/window")
  DISPLAY=$(disp) xdotool windowfocus --sync "$w" 2>/dev/null || true
  DISPLAY=$(disp) xdotool "$@"
}

stop() {
  for p in app xvfb; do
    if alive $p; then kill "$(cat "$STATE/$p.pid")" 2>/dev/null || true; fi
    rm -f "$STATE/$p.pid"
  done
  rm -f "$STATE/display" "$STATE/window"
}

smoke() {
  trap stop EXIT
  start >/dev/null
  local img; img=$(shot "$STATE/smoke.png")
  python3 - "$img" <<'PY'
import sys
from PIL import Image
im = Image.open(sys.argv[1]).convert('L').crop((0, 0, 1100, 720))
lo, hi = im.getextrema()
assert hi - lo > 60, f"pencere boş görünüyor (piksel aralığı {lo}-{hi})"
print("çizim tamam")
PY
  grep -E 'panicked|Uncaught|TypeError|ReferenceError' "$STATE/app.log" && die "uygulama günlüğünde hata var: $STATE/app.log"
  echo "smoke testi geçti: $img"
}

case ${1:-} in
  start) start ;;
  shot) shift; shot "$@" ;;
  x) shift; x "$@" ;;
  stop) stop ;;
  smoke) smoke ;;
  *) sed -n '2,11p' "$0"; exit 1 ;;
esac
