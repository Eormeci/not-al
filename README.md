# Not Al

Linux için sade, Obsidian tarzı bir not uygulaması. Arka uç **Rust** ile yazıldı ([Tauri 2](https://tauri.app)); arayüz framework'süz düz JavaScript, düzenleyici CodeMirror 6.

![Not Al ekran görüntüsü](docs/ekran.png)

## İndir

**[En son sürümü indir (.deb)](https://github.com/Eormeci/not-al/releases/latest)**

```bash
sudo apt install ./not-al_*_amd64.deb
```

Ubuntu / Debian (amd64) için. Kurulumdan sonra uygulama menüsünde "Not Al" olarak görünür.

## Özellikler

- **Canlı önizlemeli Markdown:** sözdizimi yalnızca imlecin olduğu satırda görünür; başlıklar, listeler, görev kutucukları, resimler ve `[[wiki]]` bağlantıları yazarken biçimlenir. Kod bloklarında `bash`, `python`, `java`, `js`/`ts`, `json`, `html`/`css`, `sql`, `c`/`cpp`, `rust` ve `yaml` renklendirilir; imleç bloktan çıkınca ``` çitleri gizlenir.
- **Biçimlendirme menüsü:** metne sağ tık ile kalın, italik, üstü çizili, sarı / yeşil / kırmızı vurgu (`==vurgu==`, `=={g}vurgu==`, `=={r}vurgu==`), kod, liste, tablo ve pano işlemleri. Seçim yokken sağ tıklanan kelime otomatik seçilir.
- **Otomatik kayıt:** `.md` ve `.txt` dosyaları doğrudan düzenleyicide açılır, kaydetmeye gerek yok.
- **Okuma görünümü:** `Ctrl+E` ile salt okunur önizleme.
- **Birçok biçimi açar:** PDF, DOCX, XLSX / XLS / ODS, CSV, HTML, resimler ve videolar (MP4, WebM, MKV, MOV…). CSV ve tablolarda sütun genişliği başlık kenarından sürüklenerek ayarlanır.
- **Markdown tabloları** doğrudan hücreye tıklayarak düzenlenir. `Tab` yan hücreye, `Enter` alt satıra geçer. `Shift` ile ters yönde ilerle. Satır ve sütun eklemek veya silmek için sağ tıkla. Tabloyu silmek için fareyle üzerinden sürükleyip seç, `Delete`'e bas.
- **Sürükle bırak** ile dosya veya klasörleri sol taraftaki hedef klasöre kopyala. Aynı ad varsa kopyaya numara eklenir. Klasörlerin içindeki gizli öğeler ve sembolik bağlar atlanır. Markdown düzenleyicisine bıraktığın dosyalar `ekler/` içine kaydedilir ve imlecin olduğu yere bağlantıları eklenir.
- **Bölünmüş görünüm:** paneli yan yana, alt alta ya da 2×2 (dört panel) olarak aç; her panelin kendi sekmeleri vardır. Aradaki çizgiyi sürükleyerek boyutları ayarla, çift tıklayarak eşitle. Sekme çubuğuna sağ tık → **Düzen**.
- **Arama:** `Ctrl+P` ile dosya, `Ctrl+F` ile not içinde arama (PDF dahil).
- **Bul ve değiştir:** `Ctrl+H` ile notta tek tek ya da hepsini değiştir (tek `Ctrl+Z` ile geri alınır).
- **Tüm dosyalarda arama:** `Ctrl+Shift+F`. Birden çok kelime (hepsi aynı dosyada), `"tam ifade"`, `-hariç`, `yol:klasör` ve `/düzenli ifade/` desteklenir; ⇄ ile bulunan her yerde değiştirilebilir.
- **Ana hat:** `Ctrl+Shift+O` ile notun başlıkları kenar çubuğunda; tıklayınca başlığa gider.
- **Takvim:** `Ctrl+Shift+T` ile kenar çubuğunda. Günü seç, `14:30 Toplantı` yaz, `Enter`. Plandan 10 dakika önce ve vaktinde masaüstü bildirimi gelir; uygulama kapalıyken de çalışır (5 dakikada bir bakan bir systemd kullanıcı zamanlayıcısı). Planlar kasadaki `Takvim.md` dosyasında düz metin olarak durur. Uyarıları kapatmak için: `systemctl --user disable --now not-al-hatirlat.timer`.
- **Başlık katlama:** başlığın solundaki ▾ ile bölümü katla; sağ tık → *Başlıkları katla / aç*.
- **Komut paleti:** `Ctrl+Shift+P` ile tüm komutlar ve kısayolları.
- **Yakınlaştırma:** `Ctrl+tekerlek`.
- **Çöp kutusu:** silinen dosyalar kasa içindeki `.cop/` klasörüne taşınır.

Notlar varsayılan olarak `~/Notlar` klasöründe düz dosyalar olarak durur; istediğin klasörü kasa olarak seçebilirsin.

## Kaynaktan derleme

Temiz bir makinede tek komutla bağımlılıkları, Rust'ı kurup derlemek ve yüklemek için:

```bash
./kur.sh
```

Elle:

```bash
npm install
npm run editor                      # CodeMirror paketini yeniden üretir (editor/main.js değişince)
npx tauri build --bundles deb       # src-tauri/target/release/bundle/deb/ altına .deb üretir
npm run dev                         # geliştirme modu
```

Gerekenler: Rust (stable), Node.js, ve Tauri'nin Linux bağımlılıkları (`libwebkit2gtk-4.1-dev` vb.).

## Yapı

| Klasör | İçerik |
| --- | --- |
| `src-tauri/src/main.rs` | Rust arka uç: dosya sistemi, DOCX / tablo dönüştürme, Markdown işleme |
| `ui/` | Arayüz (`app.js`, `style.css`, `index.html`) |
| `editor/main.js` | CodeMirror 6 düzenleyici ve canlı önizleme; `ui/vendor/editor.js` olarak paketlenir |
| `ui/vendor/` | Paketlenmiş üçüncü parti kod (pdf.js, CodeMirror) |
