#!/usr/bin/env bash
# Gerçek WebKitGTK hücreleri ve GTK dosya sürükleme. Ek bağımlılık: python3-gi, gir1.2-gtk-3.0.
set -euo pipefail
run="$(dirname "$0")/run.sh"
state=$(mktemp -d)
export NOT_AL_UI_DIR="$state" NOT_AL_SCREEN=1400x900
cleanup() {
  if [[ -n ${sender:-} ]]; then kill "$sender" 2>/dev/null || true; fi
  "$run" stop
  rm -rf "$state"
}
trap cleanup EXIT
"$run" start
vault="$state/kasa"
note="$vault/A.md"
printf '| Ürün | Adet |\n| --- | --- |\n|  |  |\n' >"$note"
cp "$note" "$state/original"
sleep 1
"$run" x mousemove 70 179 click 1 sleep .5 mousemove 283 135 click 1 type --delay 60 Armut
"$run" x key ctrl+s
sleep .4
grep -Fx '| Armut |  |' "$note"
"$run" x key ctrl+z ctrl+s
sleep .4
cmp "$note" "$state/original"
"$run" x key ctrl+shift+z Tab 4 ctrl+s
sleep .4
grep -Fx '| Armut | 4 |' "$note"
cp "$note" "$state/edited"

# Dosya yöneticisinin gönderdiği text/uri-list biçimini ayrı bir GTK penceresinden gönder.
mkdir -p "$state/Dış/Alt"
echo metin >"$state/Dış/Alt/not.txt"
echo örnek >"$state/İş #5.md"
env -u WAYLAND_DISPLAY DISPLAY="$(cat "$state/display")" GDK_BACKEND=x11 \
  /usr/bin/python3 - "$state/İş #5.md" "$state/Dış" <<'PY' &
import gi, pathlib, sys
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk, Gdk
window = Gtk.Window()
window.move(1140, 150)
window.set_default_size(200, 200)
button = Gtk.Button(label="Sürükle")
window.add(button)
button.drag_source_set(Gdk.ModifierType.BUTTON1_MASK,
                       [Gtk.TargetEntry.new("text/uri-list", 0, 0)], Gdk.DragAction.COPY)
def send(button, context, data, info, time):
    data.set_uris([pathlib.Path(p).as_uri() for p in sys.argv[1:]])
button.connect("drag-data-get", send)
window.show_all()
Gtk.main()
PY
sender=$!
sleep .6
drag_to() {
  "$run" x mousemove 1240 230 mousedown 1 sleep .2 mousemove 1190 235 sleep .2 \
    mousemove 980 228 sleep .25 mousemove 720 210 sleep .2 mousemove "$1" "$2" sleep .35 mouseup 1
  sleep 1
}
drag_to 100 149
cmp "$state/İş #5.md" "$vault/Klasör/İş #5.md"
cmp "$state/Dış/Alt/not.txt" "$vault/Klasör/Dış/Alt/not.txt"
cmp "$state/edited" "$note"
drag_to 515 450
cmp "$state/İş #5.md" "$vault/ekler/İş #5.md"
grep -Fx '[İş #5.md](<ekler/İş %235.md>)' "$note"
grep -Fx '| Armut | 4 |' "$note"

# Hücreden hücreye sürükleyince tablo bütün olarak seçilir, Delete yalnız onu siler.
printf 'üst\n\n| Ürün | Adet |\n| --- | --- |\n| Elma | 4 |\n| Armut | 5 |\n\nalt\n' >"$vault/B.md"
sleep 1.5
"$run" x mousemove 62 486 click 1 sleep .8 mousemove 290 190 mousedown 1 sleep .1 mousemove 320 195 sleep .1 \
  mousemove 370 200 sleep .1 mousemove 375 225 sleep .1 mousemove 378 228 sleep .2 mouseup 1 sleep .3 key Delete ctrl+s
sleep .6
printf 'üst\n\n\n\nalt\n' | cmp - "$vault/B.md"
echo "Tablo ve sürükle-bırak testi geçti"
