#!/usr/bin/env bash
# Takvim paneli (gerçek WebKitGTK, gizli ekran) + --hatirlat (sahte notify-send; gerçek bildirim çıkmaz).
set -euo pipefail
run="$(dirname "$0")/run.sh"
root=$(cd "$(dirname "$0")/../.." && pwd)
bin=${NOT_AL_BIN:-$root/src-tauri/target/debug/not-al}
state=$(mktemp -d)
export NOT_AL_UI_DIR="$state" NOT_AL_SCREEN=1400x900
shots=${SHOTS:-$state}
trap '"$run" stop; rm -rf "$state"' EXIT
fail() { "$run" shot "$shots/hata.png" >/dev/null; echo "HATA: $*" >&2; cat "$f" >&2 || true; exit 1; }
f="$state/kasa/Takvim.md"
has() { grep -qFx -- "$1" "$f" || fail "satır yok: $1"; }
"$run" start
today=$(date +%F)
soon=$(date -d '+8 min' '+%F %H:%M')

"$run" x mousemove 60 62 click 1; sleep .5
"$run" x type --delay 40 "${soon#* } Toplanti"; "$run" x key Return; sleep .8
"$run" x type --delay 40 "Fatura"; "$run" x key Return; sleep .8
has "- $today Fatura"; has "- ${soon% *} ${soon#* } Toplanti"
"$run" x type --delay 40 "25:00 x"; "$run" x key Return; sleep .4
[[ $(grep -c '^- ' "$f") == 2 ]] || fail "geçersiz saat eklendi"
"$run" x key Escape; sleep .3
# ilk satır (Fatura): tıkla → düzenle; ızgaradaki ilk güne taşı
"$run" x mousemove 90 395 click 1; sleep .4
"$run" x key End; "$run" x type --delay 40 " ode"
"$run" x mousemove 23 152 click 1; sleep .3
"$run" x key Return; sleep .8
first=$(date -d "$(date +%Y-%m-01) -$(( $(date -d "$(date +%Y-%m-01)" +%u) - 1 )) days" +%F)
has "- $first Fatura ode"
! grep -qFx -- "- $today Fatura" "$f" || fail "düzenlenen plan çoğaldı"
"$run" shot "$shots/takvim.png"
# sil (×) ve geri al
"$run" x mousemove 220 395; sleep .2; "$run" x click 1; sleep .8
! grep -q Fatura "$f" || fail "silinmedi"
"$run" x mousemove 60 423 click 1; sleep .8
has "- $first Fatura ode"
# Takvim.md düzenleyicide açıkken ekle: hem editörde hem dosyada, Ctrl+Z ile geri alınır
"$run" x key ctrl+shift+t; sleep .4
"$run" x mousemove 85 214 click 1; sleep .8
"$run" x key ctrl+shift+t; sleep .5
"$run" x type --delay 40 "Acikken"; "$run" x key Return; sleep 1
has "- $today Acikken"
"$run" shot "$shots/acik.png"
"$run" x mousemove 700 600 click 1 key ctrl+z; sleep 1
! grep -q Acikken "$f" || fail "Ctrl+Z geri almadı"
# ana hat düğmesi notun sağ üstünde
"$run" x mousemove 1076 19 click 1; sleep .5
"$run" shot "$shots/anahat.png"
"$run" x key ctrl+shift+t; sleep .4
"$run" x key Escape; sleep .2; "$run" x key Escape; sleep .4
"$run" shot "$shots/kapali.png"
grep -E 'panicked|TypeError|ReferenceError' "$state/app.log" && fail "günlükte hata"

# hatırlatma: aynı veri klasörüyle iki kez çalıştır, tek bildirim gelsin
data=$(dirname "$(find "$state/profile/data" -name takvim-kasa)")
[[ ! -e $state/profile/config/systemd ]] || fail "test systemd birimi kurdu"
mkdir "$state/bin"
printf '#!/bin/sh\necho "$*" >>"%s/bildirim"\n' "$state" >"$state/bin/notify-send"; chmod +x "$state/bin/notify-send"
for _ in 1 2 3; do PATH="$state/bin:$PATH" timeout 10 "$bin" --hatirlat "$data"; done
[[ $(grep -c 'dk sonra, .*: Toplanti' "$state/bildirim") == 1 ]] || fail "bildirim: $(cat "$state/bildirim")"
echo "takvim testi geçti: $(cat "$state/bildirim")"
