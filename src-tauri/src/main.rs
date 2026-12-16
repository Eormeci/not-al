// Not Al — sade not uygulaması. Arka uç: dosya işlemleri ve format okuyucular.
mod takvim;

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{ipc::Response, Manager};
use zip::ZipArchive;

type R<T> = Result<T, String>;
fn e<E: std::fmt::Display>(x: E) -> String {
    x.to_string()
}
fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

const EXTS: &[&str] = &[
    "md", "markdown", "txt", "pdf", "docx", "xlsx", "xls", "xlsm", "ods", "csv", "html", "htm",
    "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp",
    "mp4", "m4v", "webm", "mkv", "mov", "avi", "ogv", "wmv", "flv", "mpg", "mpeg", "3gp",
];
const MAX_ROWS: usize = 5000;

const WELCOME: &str = "# Hoş geldin\n\nYeni notlar varsayılan olarak `.txt` dosyasıdır. Markdown notu için dosya adını `.md` ile bitir.\n\n\
- **Ctrl+N** yeni not, **Ctrl+E** düzenle / önizle, **Ctrl+P** dosya ara, **Ctrl+\\\\** kenar çubuğu\n\
- **Ctrl+F** bu notta ara, **Ctrl+H** bul ve değiştir, **Ctrl+Shift+F** tüm notlarda ara, **Ctrl+Shift+P** komutlar\n\
- Düzenlerken: **Ctrl+B** kalın, **Ctrl+I** italik, **Ctrl+K** bağlantı, **Ctrl+Shift+B** başlık; diğer biçimler ve ekranı bölme sağ tık menüsünde\n\
- Resmi yapıştır (Ctrl+V) ya da sürükle-bırak → `ekler/` klasörüne kaydedilir\n\
- Dosya veya klasörü sol taraftaki hedef klasöre sürükleyerek kopyala\n\
- `[[Başka not]]` yazarak notlar arası bağlantı kur\n\
- Seçili dosyada **F2** yeniden adlandır, **Delete** sil (`.cop` klasörüne taşınır, **Ctrl+Z** geri alır)\n";

#[derive(Serialize, Debug)]
struct Entry {
    name: String,
    path: String,
    dir: bool,
    children: Vec<Entry>,
}

fn walk(dir: &Path) -> Vec<Entry> {
    let mut seen = std::collections::HashSet::new();
    if let Ok(c) = fs::canonicalize(dir) {
        seen.insert(c);
    }
    // Kasanın kendi (bağ olmayan) klasörleri: bunlara giden bağlar boş gösterilir,
    // içerik gerçek yerinde görünür (dizin okuma sırası ne olursa olsun).
    let mut real = std::collections::HashSet::new();
    real_dirs(dir, 0, &mut real, &mut 50_000usize);
    let mut budget = 50_000usize;
    walk_n(dir, 0, &mut seen, &real, &mut budget)
}

fn real_dirs(dir: &Path, depth: u8, out: &mut std::collections::HashSet<PathBuf>, budget: &mut usize) {
    if depth > 32 {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    for ent in rd.flatten() {
        if *budget == 0 {
            return;
        }
        if ent.file_name().to_string_lossy().starts_with('.') || !ent.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        *budget -= 1;
        if let Ok(c) = fs::canonicalize(ent.path()) {
            out.insert(c);
        }
        real_dirs(&ent.path(), depth + 1, out, budget);
    }
}

// Sembolik bağlı klasörler de izlenir (kasaya bağlanmış klasörler), ama her gerçek
// klasöre bir kez girilir: üst klasöre bağ döngü yapmaz, aynı klasör iki kez dökülmez.
// `budget` toplam öğe sınırı: `/`'a bağ gibi durumlarda tüm diski taramaz.
fn walk_n(
    dir: &Path,
    depth: u8,
    seen: &mut std::collections::HashSet<PathBuf>,
    real: &std::collections::HashSet<PathBuf>,
    budget: &mut usize,
) -> Vec<Entry> {
    let mut v = Vec::new();
    if depth > 32 {
        return v; // aşırı derin ağaçlara karşı
    }
    let Ok(rd) = fs::read_dir(dir) else { return v };
    for ent in rd.flatten() {
        if *budget == 0 {
            break;
        }
        let name = ent.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = ent.path();
        let Ok(ft) = ent.file_type() else { continue };
        let (is_dir, is_file) = if ft.is_symlink() {
            match fs::metadata(&path) {
                Ok(m) => (m.is_dir(), m.is_file()),
                Err(_) => (false, false), // kırık bağ
            }
        } else {
            (ft.is_dir(), ft.is_file())
        };
        if is_dir {
            *budget -= 1;
            let fresh = fs::canonicalize(&path)
                .map(|c| !(ft.is_symlink() && real.contains(&c)) && seen.insert(c))
                .unwrap_or(false);
            let children = if fresh { walk_n(&path, depth + 1, seen, real, budget) } else { vec![] };
            v.push(Entry { children, name, path: s(&path), dir: true });
        } else if is_file {
            let ext = path.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
            if ext.is_empty() || EXTS.contains(&ext.as_str()) {
                *budget -= 1;
                v.push(Entry { name, path: s(&path), dir: false, children: vec![] });
            }
        }
    }
    v.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    v
}

fn clean(name: &str) -> R<String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("Ad boş olamaz".into());
    }
    if name.starts_with('.') {
        return Err("Ad nokta ile başlayamaz".into());
    }
    Ok(name.replace(['/', '\0'], "-"))
}

// ---------- kodlama / satır sonu kaydı ----------
// read_text dosyanın kodlamasını ve satır sonunu kaydeder, write_text aynı biçimde geri yazar.
// Hiç okunmamış dosyalar (yeni notlar) UTF-8 / LF.

#[derive(Clone, Copy, Default, PartialEq)]
struct FileFmt {
    cp1254: bool,
    crlf: bool,
}

fn formats() -> MutexGuard<'static, HashMap<PathBuf, FileFmt>> {
    static M: LazyLock<Mutex<HashMap<PathBuf, FileFmt>>> = LazyLock::new(Default::default);
    M.lock().unwrap_or_else(|p| p.into_inner())
}

/// Yeniden adlandırma / taşıma sonrası kaydı günceller; klasörse altındaki tüm yollar da taşınır.
fn formats_move(from: &Path, to: &Path) {
    let mut m = formats();
    let keys: Vec<PathBuf> = m.keys().filter(|k| k.starts_with(from)).cloned().collect();
    for k in keys {
        let Some(v) = m.remove(&k) else { continue };
        let rel = k.strip_prefix(from).unwrap_or(Path::new(""));
        let nk = if rel.as_os_str().is_empty() { to.to_path_buf() } else { to.join(rel) };
        m.insert(nk, v);
    }
}

/// UTF-8 değilse Windows-1254 (Türkçe) olarak çözer; ikinci değer: 1254 mü.
fn decode(bytes: Vec<u8>) -> (String, bool) {
    match String::from_utf8(bytes) {
        Ok(t) => (t, false),
        Err(err) => (encoding_rs::WINDOWS_1254.decode_without_bom_handling(err.as_bytes()).0.into_owned(), true),
    }
}

/// Uygulamanın kendi kaydettiği dosyalar: izleyici bunların ad değişikliği olaylarını yok sayar.
fn recent_saves() -> MutexGuard<'static, HashMap<PathBuf, Instant>> {
    static M: LazyLock<Mutex<HashMap<PathBuf, Instant>>> = LazyLock::new(Default::default);
    M.lock().unwrap_or_else(|p| p.into_inner())
}

const TMP_SUFFIX: &str = ".not-al-tmp";

/// Aynı klasörde geçici dosyaya yazar, fsync eder, sonra hedefin üzerine taşır.
/// Disk dolarsa ya da yazma yarıda kalırsa eski dosya bozulmadan kalır.
fn atomic_write(path: &Path, data: &[u8]) -> R<()> {
    // Sembolik bağsa bağın kendisini değil, gösterdiği dosyayı güncelle.
    let old = fs::metadata(path).ok();
    let real = if old.is_some() { fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()) } else { path.to_path_buf() };
    let dir = real.parent().ok_or("geçersiz yol")?;
    let name = real.file_name().ok_or("geçersiz yol")?.to_string_lossy();
    let tmp = dir.join(format!(".{name}{TMP_SUFFIX}"));
    let res = (|| -> std::io::Result<()> {
        let mut f = File::create(&tmp)?;
        f.write_all(data)?;
        if let Some(m) = &old {
            f.set_permissions(m.permissions())?;
        }
        f.sync_all()?;
        drop(f);
        if old.is_some() {
            let mut r = recent_saves();
            r.retain(|_, t| t.elapsed() < Duration::from_secs(10));
            r.insert(real.clone(), Instant::now());
        }
        fs::rename(&tmp, &real)
    })();
    if let Err(err) = res {
        let _ = fs::remove_file(&tmp);
        return Err(e(err));
    }
    if let Ok(d) = File::open(dir) {
        let _ = d.sync_all();
    }
    Ok(())
}

/// Hedef varsa üzerine yazmayan taşıma. RENAME_NOREPLACE desteklemeyen dosya
/// sistemlerinde (NFS, sshfs, ntfs-3g…) varlık kontrolü + düz rename.
fn rename_noreplace(from: &Path, to: &Path, exists_msg: &str) -> R<()> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    use rustix::io::Errno;
    match renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE) {
        Ok(()) => Ok(()),
        Err(Errno::EXIST) => Err(exists_msg.into()),
        Err(Errno::INVAL | Errno::NOSYS | Errno::OPNOTSUPP) => {
            if fs::symlink_metadata(to).is_ok() {
                return Err(exists_msg.into());
            }
            fs::rename(from, to).map_err(e)
        }
        Err(err) => Err(e(err)),
    }
}

fn unique(dir: &Path, name: &str) -> PathBuf {
    let p = dir.join(name);
    if !p.exists() {
        return p;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    let mut n = 1;
    loop {
        let p = dir.join(format!("{stem} {n}{ext}"));
        if !p.exists() {
            return p;
        }
        n += 1;
    }
}

// ---------- dosya / klasör ----------

#[tauri::command]
async fn default_vault(app: tauri::AppHandle) -> R<String> {
    // NOT_AL_VAULT: testler kullanıcının ~/Notlar'ı yerine geçici bir kasayla çalışır.
    let p = match std::env::var_os("NOT_AL_VAULT") {
        Some(v) if !v.is_empty() => PathBuf::from(v),
        _ => app.path().home_dir().map_err(e)?.join("Notlar"),
    };
    fs::create_dir_all(&p).map_err(e)?;
    if fs::read_dir(&p).map(|mut d| d.next().is_none()).unwrap_or(false) {
        fs::write(p.join("Hoş geldin.md"), WELCOME).ok();
    }
    Ok(s(&p))
}

#[tauri::command]
async fn list_tree(root: String) -> R<Vec<Entry>> {
    let p = Path::new(&root);
    match fs::metadata(p) {
        Ok(m) if m.is_dir() => {}
        Ok(_) => return Err(format!("Not klasörü bir klasör değil: {root}")),
        Err(err) => return Err(format!("Not klasörü açılamadı: {root} ({err})")),
    }
    fs::read_dir(p).map_err(|err| format!("Not klasörü okunamadı: {root} ({err})"))?;
    Ok(walk(p))
}

#[tauri::command]
async fn read_text(path: String) -> R<String> {
    let (text, cp1254) = decode(fs::read(&path).map_err(e)?);
    let crlf = text.contains("\r\n") && text.matches('\n').count() == text.matches("\r\n").count();
    let f = FileFmt { cp1254, crlf };
    let mut m = formats();
    if f == FileFmt::default() {
        m.remove(Path::new(&path));
    } else {
        m.insert(PathBuf::from(&path), f);
    }
    Ok(text)
}

#[tauri::command]
async fn write_text(path: String, content: String) -> R<()> {
    let f = formats().get(Path::new(&path)).copied().unwrap_or_default();
    // CSV yolu \r\n'yi kendisi yazar; içinde \r olan içerik olduğu gibi kalır.
    let content = if f.crlf && !content.contains('\r') { content.replace('\n', "\r\n") } else { content };
    let bytes = if f.cp1254 {
        let (b, _, lossy) = encoding_rs::WINDOWS_1254.encode(&content);
        if lossy {
            let mut bad: Vec<char> = Vec::new();
            for c in content.chars() {
                let mut buf = [0u8; 4];
                if !bad.contains(&c) && bad.len() < 8 && encoding_rs::WINDOWS_1254.encode(c.encode_utf8(&mut buf)).2 {
                    bad.push(c);
                }
            }
            let list: String = bad.iter().map(|c| format!(" {c}")).collect();
            return Err(format!("Bu karakterler Windows-1254 kodlamasında yok:{list}; dosya kaydedilmedi"));
        }
        b.into_owned()
    } else {
        content.into_bytes()
    };
    atomic_write(Path::new(&path), &bytes)
}

#[tauri::command]
async fn read_bytes(path: String) -> R<Response> {
    Ok(Response::new(fs::read(&path).map_err(e)?))
}

#[tauri::command]
async fn create_note(dir: String, name: String) -> R<String> {
    let mut name = if name.trim().is_empty() { "Adsız".to_string() } else { clean(&name)? };
    let ext = Path::new(&name).extension().map(|x| x.to_string_lossy().to_lowercase());
    match ext.as_deref() {
        Some("md" | "markdown" | "txt") => {}
        // "rapor.pdf" gibi metin dışı bilinen uzantı → boş PDF değil, "rapor.pdf.md" notu
        Some(x) if EXTS.contains(&x) => name.push_str(".md"),
        // uzantısız ya da "Toplantı 05.12" gibi: varsayılan .txt
        _ => name.push_str(".txt"),
    }
    let p = unique(Path::new(&dir), &name);
    fs::write(&p, "").map_err(e)?;
    Ok(s(&p))
}

#[tauri::command]
async fn create_dir(dir: String, name: String) -> R<String> {
    let p = unique(Path::new(&dir), &clean(&name)?);
    fs::create_dir_all(&p).map_err(e)?;
    Ok(s(&p))
}

#[tauri::command]
async fn rename(path: String, name: String) -> R<String> {
    const EXISTS: &str = "Bu adla bir dosya zaten var";
    let old = Path::new(&path);
    let parent = old.parent().ok_or("geçersiz yol")?;
    let new = parent.join(clean(&name)?);
    if new == old {
        return Ok(path);
    }
    let lower = |p: &Path| p.file_name().map(|n| n.to_string_lossy().to_lowercase());
    if lower(old) == lower(&new) {
        // Yalnız harf büyüklüğü değişiyor: büyük/küçük harf duyarsız dosya sistemlerinde (vfat)
        // hedef "var" görünür; ara bir adla iki adımda yeniden adlandır.
        let tmp = unique(parent, &format!(".{}.not-al-ad", lower(old).unwrap_or_default()));
        rename_noreplace(old, &tmp, EXISTS)?;
        if let Err(err) = rename_noreplace(&tmp, &new, EXISTS) {
            let _ = fs::rename(&tmp, old);
            return Err(err);
        }
    } else {
        rename_noreplace(old, &new, EXISTS)?;
    }
    formats_move(old, &new);
    Ok(s(&new))
}

#[tauri::command]
async fn move_entry(root: String, path: String, dir: String) -> R<String> {
    let source = Path::new(&path);
    let target_dir = Path::new(&dir);
    let root = Path::new(&root);
    // Kasa üyeliği görünür yol üzerinden, kendi içine taşıma kontrolü ise
    // gerçek yol üzerinden yapılır (kasa kökü sembolik bağ olabilir).
    let in_tree = |candidate: &Path| {
        candidate.strip_prefix(root).is_ok_and(|relative| {
            relative.components().all(|part| matches!(part, std::path::Component::Normal(_)))
        })
    };
    if source == root || !in_tree(source) || !in_tree(target_dir) {
        return Err("Öğeler yalnızca not klasörü içinde taşınabilir".into());
    }
    let parent = source.parent().ok_or("Geçersiz kaynak")?;
    let parent_real = fs::canonicalize(parent).map_err(e)?;
    let target_real = fs::canonicalize(target_dir).map_err(e)?;
    if parent_real == target_real {
        return Ok(path);
    }
    if target_real.starts_with(fs::canonicalize(source).map_err(e)?) {
        return Err("Klasör kendi içine taşınamaz".into());
    }
    let name = source.file_name().ok_or("Geçersiz kaynak")?;
    let destination = target_dir.join(name);
    rename_noreplace(source, &destination, "Hedefte aynı adlı bir öğe var")?;
    formats_move(source, &destination);
    Ok(s(&destination))
}

/// Bir dosya / klasörü `dir` içine çoğaltır (kopyasını oluşturur), yeni yolu döner.
#[tauri::command]
async fn copy_entry(root: String, path: String, dir: String) -> R<String> {
    let source = Path::new(&path);
    let target_dir = Path::new(&dir);
    let root = Path::new(&root);
    let in_tree = |candidate: &Path| {
        candidate.strip_prefix(root).is_ok_and(|relative| {
            relative.components().all(|part| matches!(part, std::path::Component::Normal(_)))
        })
    };
    if source == root || !in_tree(source) || !in_tree(target_dir) {
        return Err("Öğeler yalnızca not klasörü içinde kopyalanabilir".into());
    }
    let source_real = fs::canonicalize(source).map_err(e)?;
    let target_real = fs::canonicalize(target_dir).map_err(e)?;
    if target_real.starts_with(&source_real) {
        return Err("Klasör kendi içine kopyalanamaz".into());
    }
    fs::create_dir_all(target_dir).map_err(e)?;
    let name = source.file_name().ok_or("Geçersiz kaynak")?.to_string_lossy().into_owned();
    let destination = unique(target_dir, &name);
    let mut seen = std::collections::HashSet::new();
    copy_tree(source, &destination, &mut seen, false)?;
    Ok(s(&destination))
}

/// Klasörü içindekilerle birlikte kopyalar. Gizli dosyalar (.cop, geçici dosyalar)
/// atlanır; sembolik bağ aynı gerçek klasöre ikinci kez girmez (döngü olmaz).
fn copy_tree(src: &Path, dst: &Path, seen: &mut std::collections::HashSet<PathBuf>, external: bool) -> R<()> {
    let meta = fs::metadata(src).map_err(e)?;
    if meta.is_dir() {
        let real = fs::canonicalize(src).map_err(e)?;
        if !seen.insert(real) {
            return Ok(());
        }
        fs::create_dir_all(dst).map_err(e)?;
        for ent in fs::read_dir(src).map_err(e)? {
            let ent = ent.map_err(e)?;
            // Dış klasördeki bağları izleyip klasörün dışından veri kopyalama.
            if external {
                let ty = ent.file_type().map_err(e)?;
                if !ty.is_dir() && !ty.is_file() {
                    continue;
                }
            }
            let name = ent.file_name();
            if name.to_string_lossy().starts_with('.') {
                continue;
            }
            copy_tree(&ent.path(), &dst.join(&name), seen, external)?;
        }
    } else {
        fs::copy(src, dst).map_err(e)?;
    }
    Ok(())
}

/// Silmek yerine kasadaki gizli `.cop` klasörüne taşır.
#[tauri::command]
async fn trash(root: String, path: String) -> R<String> {
    let bin = Path::new(&root).join(".cop");
    fs::create_dir_all(&bin).map_err(e)?;
    let name = Path::new(&path).file_name().ok_or("geçersiz yol")?.to_string_lossy().into_owned();
    let to = unique(&bin, &name);
    fs::rename(&path, &to).map_err(e)?;
    formats_move(Path::new(&path), &to);
    Ok(s(&to))
}

/// Çöpe atılanı eski yerine geri koyar (aynı adda dosya varsa "ad 1" olur).
#[tauri::command]
async fn restore(from: String, to: String) -> R<String> {
    let to = Path::new(&to);
    let dir = to.parent().ok_or("geçersiz yol")?;
    let name = to.file_name().ok_or("geçersiz yol")?.to_string_lossy().into_owned();
    if fs::symlink_metadata(&from).is_err() {
        return Err(format!("Geri alınamadı: “{name}” çöpte (.cop) bulunamadı"));
    }
    fs::create_dir_all(dir).map_err(|err| format!("Geri alınamadı: {} klasörü oluşturulamadı ({err})", s(dir)))?;
    let dest = unique(dir, &name);
    fs::rename(&from, &dest).map_err(|err| format!("Geri alınamadı: “{name}” ({err})"))?;
    formats_move(Path::new(&from), &dest);
    Ok(s(&dest))
}

/// Klasörler nota eklenmez; dosyalar yalnız düzenleyiciye bırakılınca ek olur.
#[derive(Serialize, Debug)]
struct Imported {
    path: String,
    dir: bool,
}

#[tauri::command]
async fn import_file(src: String, dir: String, attachment: bool) -> R<Imported> {
    tauri::async_runtime::spawn_blocking(move || {
        let source = Path::new(&src);
        let name = source.file_name().ok_or("Geçersiz kaynak")?.to_string_lossy();
        let meta = fs::metadata(source).map_err(e)?;
        if !meta.is_dir() && !meta.is_file() {
            return Err("Yalnız dosya ve klasörler içe aktarılabilir".into());
        }
        let mut target = PathBuf::from(dir);
        if meta.is_dir() {
            if fs::canonicalize(&target).map_err(e)?.starts_with(fs::canonicalize(source).map_err(e)?) {
                return Err("Klasör kendi içine kopyalanamaz".into());
            }
        } else if attachment {
            target.push("ekler");
        }
        fs::create_dir_all(&target).map_err(e)?;

        // İzleyici yarım dosyayı açmasın. Tamamlanan kopyayı üzerine yazmadan taşı.
        let stage = unique(&target, ".not-al-import");
        fs::create_dir(&stage).map_err(e)?;
        let temp = stage.join("item");
        let result = copy_tree(source, &temp, &mut Default::default(), true).and_then(|()| {
            let dest = unique(&target, &name);
            rename_noreplace(&temp, &dest, "Hedefte aynı adlı bir öğe var")?;
            Ok(Imported { path: s(&dest), dir: meta.is_dir() })
        });
        let _ = fs::remove_dir_all(stage);
        result
    }).await.map_err(e)?
}

/// Yapıştırılan resmi (base64) `dir/ekler/` içine kaydeder.
#[tauri::command]
async fn save_attachment(dir: String, name: String, data: String) -> R<String> {
    let d = Path::new(&dir).join("ekler");
    fs::create_dir_all(&d).map_err(e)?;
    let p = unique(&d, &clean(&name)?);
    fs::write(&p, B64.decode(data.as_bytes()).map_err(e)?).map_err(e)?;
    Ok(s(&p))
}

// ---------- Markdown ----------

#[tauri::command]
async fn render_md(src: String) -> String {
    use pulldown_cmark::{html, Options, Parser};
    let mut o = Options::empty();
    o.insert(Options::ENABLE_TABLES);
    o.insert(Options::ENABLE_STRIKETHROUGH);
    o.insert(Options::ENABLE_TASKLISTS);
    o.insert(Options::ENABLE_FOOTNOTES);
    let mut out = String::with_capacity(src.len() * 3 / 2);
    html::push_html(&mut out, no_setext(&src, Parser::new_ext(&src, o).into_offset_iter()));
    out
}

/// ATX başlık mı: 1–6 '#' ardından boşluk/sekme ya da satır sonu ("#etiket" başlık değil).
fn is_atx(text: &str) -> bool {
    let t = text.trim_start_matches(' ');
    let n = t.bytes().take_while(|&b| b == b'#').count();
    (1..=6).contains(&n) && matches!(t.as_bytes().get(n), None | Some(b' ' | b'\t' | b'\n' | b'\r'))
}

// Alt satırı "---" / "===" olan paragraf başlığa dönmesin (editördeki gibi):
// setext başlık paragraf olarak kalır, "---" yatay çizgi olur.
fn no_setext<'a>(
    src: &'a str,
    it: impl Iterator<Item = (pulldown_cmark::Event<'a>, std::ops::Range<usize>)>,
) -> impl Iterator<Item = pulldown_cmark::Event<'a>> {
    use pulldown_cmark::{CowStr, Event, Tag, TagEnd};
    let mut setext: Vec<bool> = Vec::new();
    let mut under = String::new();
    it.flat_map(move |(ev, range)| -> Vec<Event<'a>> {
        match ev {
            Event::Start(Tag::Heading { .. }) => {
                let text = &src[range.clone()];
                let is = !is_atx(text);
                if is {
                    // alt çizgi satırı; alıntı / liste içindeyse baştaki "> " önekleri atılır
                    under = text
                        .trim_end()
                        .rsplit('\n')
                        .next()
                        .unwrap_or("")
                        .trim_start_matches([' ', '\t', '>'])
                        .trim()
                        .to_string();
                }
                setext.push(is);
                if is { vec![Event::Start(Tag::Paragraph)] } else { vec![ev] }
            }
            Event::End(TagEnd::Heading(_)) => {
                if setext.pop() != Some(true) {
                    return vec![ev];
                }
                let u = std::mem::take(&mut under);
                if u.starts_with('-') && u.len() >= 3 {
                    vec![Event::End(TagEnd::Paragraph), Event::Rule]
                } else {
                    vec![Event::SoftBreak, Event::Text(CowStr::from(u)), Event::End(TagEnd::Paragraph)]
                }
            }
            _ => vec![ev],
        }
    })
}

// ---------- kasa izleme: dışarıdan eklenen/silinen dosyalar ----------
struct Watch(std::sync::Mutex<Option<notify::RecommendedWatcher>>);

#[tauri::command]
async fn watch_vault(app: tauri::AppHandle, root: String) -> R<()> {
    use notify::{event::ModifyKind, EventKind, RecursiveMode, Watcher};
    use tauri::Emitter;
    let handle = app.clone();
    let root = fs::canonicalize(root).map_err(e)?;
    let watched_root = root.clone();
    let mut w = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(ev) = res else { return };
        // yalnız ad/yapı değişiklikleri; içerik yazımları (otomatik kayıt) değil
        let relevant = matches!(
            ev.kind,
            EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_)) | EventKind::Any
        );
        // write_text'in atomik kaydı (geçici dosya → hedef) ağaç değişikliği değil
        let own_save = matches!(ev.kind, EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(_))) && {
            let recent = recent_saves();
            ev.paths.iter().all(|p| {
                p.file_name().is_some_and(|n| n.to_string_lossy().ends_with(TMP_SUFFIX))
                    || recent.get(p).is_some_and(|t| t.elapsed() < Duration::from_secs(3))
            })
        };
        if own_save && !ev.need_rescan() {
            return;
        }
        let visible = ev.paths.iter().any(|p| {
            p.strip_prefix(&watched_root).is_ok_and(|relative| {
                !relative.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.'))
            })
        });
        if ev.need_rescan() || (relevant && visible) {
            let _ = handle.emit("vault-changed", ());
        }
    })
    .map_err(e)?;
    w.watch(&root, RecursiveMode::Recursive).map_err(e)?;
    *app.state::<Watch>().0.lock().map_err(e)? = Some(w);
    Ok(())
}

// ---------- Excel / ODS ----------

#[derive(Serialize)]
struct Sheet {
    name: String,
    rows: Vec<Vec<String>>,
    more: usize,
    /// İlk satırın sayfadaki 0 tabanlı satır numarası (veri A1'den başlamayabilir).
    row0: usize,
}

fn cell(c: &calamine::Data) -> String {
    use calamine::{Data, DataType};
    use chrono::Timelike;
    if let Data::DateTime(x) = c {
        if x.is_duration() {
            // [h]:mm(:ss) — 36 saat "36:00" olarak
            let ms = (x.as_f64() * 86_400_000.0).round() as i64;
            let sign = if ms < 0 { "-" } else { "" };
            let secs = (ms.abs() + 500) / 1000;
            let (h, m, sec) = (secs / 3600, secs / 60 % 60, secs % 60);
            return if sec == 0 { format!("{sign}{h}:{m:02}") } else { format!("{sign}{h}:{m:02}:{sec:02}") };
        }
        if (0.0..1.0).contains(&x.as_f64()) {
            // yalnız saat (tarih kısmı 0 → 31.12.1899 göstermeyelim)
            if let Some(dt) = x.as_datetime() {
                let fmt = if dt.second() == 0 { "%H:%M" } else { "%H:%M:%S" };
                return dt.format(fmt).to_string();
            }
        }
    }
    if matches!(c, Data::DateTime(_) | Data::DateTimeIso(_)) {
        if let Some(dt) = c.as_datetime() {
            let t = dt.format("%H:%M").to_string();
            let d = dt.format("%d.%m.%Y").to_string();
            return if t == "00:00" { d } else { format!("{d} {t}") };
        }
    }
    c.to_string()
}

const MAX_COLS: usize = 1000;

/// Hücreleri sırayla okuyup yalnız gösterilecek ilk MAX_ROWS satırı (ve MAX_COLS sütunu)
/// tutar: uzaktaki tek bir hücre yüzünden koca bir aralık belleğe alınmaz.
/// Dönüş: (satırlar, ilk satırın 0 tabanlı numarası, gösterilmeyen satır sayısı).
fn collect_cells(
    mut next: impl FnMut() -> Result<Option<(u32, u32, calamine::Data)>, String>,
) -> Result<(Vec<Vec<String>>, usize, usize), String> {
    let mut rows: Vec<Vec<String>> = Vec::new();
    let (mut row0, mut last) = (None::<u32>, 0u32);
    while let Some((r, c, v)) = next()? {
        let text = cell(&v);
        if text.is_empty() {
            continue;
        }
        let first = *row0.get_or_insert(r);
        if r < first {
            continue; // sıra dışı satır (olağan değil)
        }
        last = last.max(r);
        let (i, k) = ((r - first) as usize, c as usize);
        if i >= MAX_ROWS || k >= MAX_COLS {
            continue;
        }
        if rows.len() <= i {
            rows.resize_with(i + 1, Vec::new);
        }
        let row = &mut rows[i];
        if row.len() <= k {
            row.resize(k + 1, String::new());
        }
        row[k] = text;
    }
    let first = row0.unwrap_or(0);
    let total = if row0.is_some() { (last - first) as usize + 1 } else { 0 };
    Ok((rows, first as usize, total.saturating_sub(MAX_ROWS)))
}

#[tauri::command]
async fn read_sheet(path: String) -> R<Vec<Sheet>> {
    use calamine::{open_workbook_auto, Data, Reader as _, Sheets};
    let mut wb = open_workbook_auto(&path).map_err(e)?;
    let mut out = Vec::new();
    for name in wb.sheet_names().to_owned() {
        // xlsx / xlsb: hücre hücre okunur (bellek gösterilen kısımla sınırlı).
        // xls / ods: kütüphane yalnız tüm aralığı verir (xls zaten 65536×256 ile sınırlı).
        macro_rules! stream {
            ($book:expr) => {
                $book.worksheet_cells_reader(&name).map_err(e).and_then(|mut rd| {
                    collect_cells(|| {
                        rd.next_cell().map_err(e).map(|o| {
                            o.map(|c| {
                                let (r, k) = c.get_position();
                                (r, k, Data::from(c.get_value().clone()))
                            })
                        })
                    })
                })
            };
        }
        let read = match &mut wb {
            Sheets::Xlsx(b) => stream!(b),
            Sheets::Xlsb(b) => stream!(b),
            _ => wb.worksheet_range(&name).map_err(e).and_then(|range| {
                let mut cells = range.used_cells().map(|(r, c, v)| {
                    let (r0, c0) = range.start().unwrap_or((0, 0));
                    (r as u32 + r0, c as u32 + c0, v.clone())
                });
                collect_cells(|| Ok(cells.next()))
            }),
        };
        match read {
            Ok((rows, row0, more)) => out.push(Sheet { name, rows, more, row0 }),
            Err(err) => out.push(Sheet { name, rows: vec![vec![format!("Okunamadı: {err}")]], more: 0, row0: 0 }),
        }
    }
    Ok(out)
}

// ---------- Word (.docx) → HTML ----------

fn attr(t: &BytesStart, key: &[u8]) -> Option<String> {
    t.attributes()
        .flatten()
        .find(|a| a.key.as_ref() == key)
        .map(|a| String::from_utf8_lossy(&a.value).into_owned())
}

fn on(t: &BytesStart) -> bool {
    attr(t, b"w:val").map_or(true, |v| v != "0" && v != "false" && v != "none")
}

fn esc(x: &str) -> String {
    x.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn zip_str(z: &mut ZipArchive<File>, name: &str) -> R<String> {
    let mut out = String::new();
    z.by_name(name).map_err(e)?.read_to_string(&mut out).map_err(e)?;
    Ok(out)
}

/// OPC ilişki dosyası (.rels): (Id, Type, Target, harici mi).
fn parse_rels(xml: &str) -> Vec<(String, String, String, bool)> {
    let mut v = Vec::new();
    let mut rr = Reader::from_str(xml);
    loop {
        match rr.read_event() {
            Ok(Event::Empty(t)) | Ok(Event::Start(t)) if t.name().as_ref() == b"Relationship" => {
                if let (Some(id), Some(tg)) = (attr(&t, b"Id"), attr(&t, b"Target")) {
                    let ty = attr(&t, b"Type").unwrap_or_default();
                    let ext = attr(&t, b"TargetMode").is_some_and(|m| m == "External");
                    v.push((id, ty, tg, ext));
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    v
}

/// Parça içi göreli hedefi zip içindeki yola çevirir ("media/a.png", "../x", "/word/y").
fn part_path(base_dir: &str, target: &str) -> String {
    let (start, rest) = match target.strip_prefix('/') {
        Some(t) => ("", t),
        None => (base_dir, target),
    };
    let mut v: Vec<&str> = start.split('/').filter(|x| !x.is_empty()).collect();
    for seg in rest.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                v.pop();
            }
            x => v.push(x),
        }
    }
    v.join("/")
}

fn docx_img(z: &mut ZipArchive<File>, rels: &HashMap<String, String>, id: &str) -> Option<String> {
    let p = rels.get(id)?;
    let mut buf = Vec::new();
    z.by_name(p).ok()?.read_to_end(&mut buf).ok()?;
    let ext = p.rsplit('.').next().unwrap_or("").to_lowercase();
    let mime = match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "webp" => "image/webp",
        _ => "image/png",
    };
    Some(format!("<img src=\"data:{mime};base64,{}\">", B64.encode(buf)))
}

fn heading(style: &str) -> Option<u8> {
    let st = style.to_lowercase();
    if st == "title" || st == "konuba" || st == "konubaşlığı" {
        return Some(1);
    }
    for p in ["heading", "başlık", "baslik", "balk"] {
        if let Some(rest) = st.strip_prefix(p) {
            if let Ok(n) = rest.trim().parse::<u8>() {
                return Some(n.clamp(1, 6));
            }
        }
    }
    None
}

/// word/numbering.xml: numId → abstractNumId, (abstractNumId, ilvl) → numFmt,
/// ve w:num içindeki düzey geçersiz kılmaları.
#[derive(Default)]
struct Numbering {
    num_abs: HashMap<String, String>,
    abs_fmt: HashMap<(String, u8), String>,
    num_fmt: HashMap<(String, u8), String>,
}

impl Numbering {
    fn parse(xml: &str) -> Self {
        let mut n = Numbering::default();
        let (mut abs, mut num, mut lvl): (Option<String>, Option<String>, Option<u8>) = (None, None, None);
        let mut r = Reader::from_str(xml);
        loop {
            let (t, open) = match r.read_event() {
                Ok(Event::Start(t)) => (t, true),
                Ok(Event::Empty(t)) => (t, false),
                Ok(Event::End(t)) => {
                    match t.name().as_ref() {
                        b"w:abstractNum" => abs = None,
                        b"w:num" => num = None,
                        b"w:lvl" => lvl = None,
                        _ => {}
                    }
                    continue;
                }
                Ok(Event::Eof) | Err(_) => break,
                _ => continue,
            };
            match t.name().as_ref() {
                b"w:abstractNum" if open => abs = attr(&t, b"w:abstractNumId"),
                b"w:num" if open => num = attr(&t, b"w:numId"),
                b"w:lvl" if open => lvl = attr(&t, b"w:ilvl").and_then(|v| v.parse().ok()),
                b"w:abstractNumId" => {
                    if let (Some(nm), Some(v)) = (&num, attr(&t, b"w:val")) {
                        n.num_abs.insert(nm.clone(), v);
                    }
                }
                b"w:numFmt" => {
                    let (Some(l), Some(v)) = (lvl, attr(&t, b"w:val")) else { continue };
                    if let Some(a) = &abs {
                        n.abs_fmt.insert((a.clone(), l), v);
                    } else if let Some(nm) = &num {
                        n.num_fmt.insert((nm.clone(), l), v);
                    }
                }
                _ => {}
            }
        }
        n
    }

    /// Listenin açılış etiketi: madde → <ul>, sayı/harf/Roma → <ol>.
    fn open_tag(&self, num_id: &str, ilvl: u8) -> &'static str {
        let key = (num_id.to_string(), ilvl);
        let fmt = self.num_fmt.get(&key).or_else(|| {
            let a = self.num_abs.get(num_id)?;
            self.abs_fmt.get(&(a.clone(), ilvl))
        });
        match fmt.map(String::as_str) {
            None | Some("bullet" | "none" | "") => "<ul>",
            Some("lowerLetter") => "<ol type=\"a\">",
            Some("upperLetter") => "<ol type=\"A\">",
            Some("lowerRoman") => "<ol type=\"i\">",
            Some("upperRoman") => "<ol type=\"I\">",
            Some(_) => "<ol>",
        }
    }
}

/// Bir paragrafın durumu. Metin kutusundaki iç paragraflar dışındakini bozmasın diye yığında tutulur.
#[derive(Default)]
struct Para {
    html: String,
    style: String,
    num_id: Option<String>,
    ilvl: u8,
    in_r: bool,
    in_t: bool,
    b: bool,
    i: bool,
    u: bool,
    st: bool,
    /// Paragraf içindeki metin kutularının HTML'i; paragraftan sonra yazılır.
    after: String,
}

#[derive(Default)]
struct Dx {
    out: String,
    p: Para,
    /// Açık w:p sayısı; > 1 ise metin kutusu içindeyiz.
    depth: usize,
    outer: Vec<Para>,
    /// Açık listeler (numId, açılış etiketi), düzey sırasıyla.
    lists: Vec<(String, &'static str)>,
    numbering: Numbering,
}

impl Dx {
    /// Tablo etiketleri: metin kutusu içindeyse dış paragrafın arkasına.
    fn emit(&mut self, h: &str) {
        if self.depth > 0 { self.p.after.push_str(h) } else { self.out.push_str(h) }
    }
    fn close_list(&mut self) {
        while let Some((_, open)) = self.lists.pop() {
            self.out.push_str(if open.starts_with("<ol") { "</li></ol>" } else { "</li></ul>" });
        }
    }
    fn close_list_top(&mut self) {
        if self.depth == 0 {
            self.close_list();
        }
    }
    fn text(&mut self, t: &str) {
        let p = &mut self.p;
        let mut h = esc(t);
        if p.st { h = format!("<s>{h}</s>"); }
        if p.u { h = format!("<u>{h}</u>"); }
        if p.i { h = format!("<i>{h}</i>"); }
        if p.b { h = format!("<b>{h}</b>"); }
        p.html.push_str(&h);
    }
    fn start_p(&mut self) {
        if self.depth > 0 {
            self.outer.push(std::mem::take(&mut self.p));
        }
        self.p = Para::default();
        self.depth += 1;
    }
    fn list_item(&mut self, id: String, ilvl: u8) {
        let open = self.numbering.open_tag(&id, ilvl);
        let lvl = ilvl.min(8) as usize + 1;
        while self.lists.len() > lvl {
            let (_, o) = self.lists.pop().unwrap_or_default();
            self.out.push_str(if o.starts_with("<ol") { "</li></ol>" } else { "</li></ul>" });
        }
        if self.lists.len() == lvl {
            let same = self.lists.last().is_some_and(|(i, o)| *i == id && *o == open);
            if same {
                self.out.push_str("</li>");
            } else {
                let (_, o) = self.lists.pop().unwrap_or_default();
                self.out.push_str(if o.starts_with("<ol") { "</li></ol>" } else { "</li></ul>" });
            }
        }
        while self.lists.len() < lvl {
            self.out.push_str(open);
            self.lists.push((id.clone(), open));
        }
        self.out.push_str("<li>");
    }
    fn end_p(&mut self) {
        if self.depth == 0 {
            return;
        }
        self.depth -= 1;
        let p = std::mem::take(&mut self.p);
        let h = heading(&p.style);
        let block = match h {
            _ if p.html.trim().is_empty() => String::new(),
            Some(n) => format!("<h{n}>{}</h{n}>", p.html),
            None => format!("<p>{}</p>", p.html),
        };
        if self.depth > 0 {
            // metin kutusu paragrafı: dış paragraftan sonra yazılmak üzere
            self.p = self.outer.pop().unwrap_or_default();
            self.p.after.push_str(&block);
            self.p.after.push_str(&p.after);
            return;
        }
        // numId=0 liste değil; numaralı başlık başlık olarak kalır
        match p.num_id.filter(|n| n != "0" && h.is_none()) {
            Some(id) => {
                self.list_item(id, p.ilvl);
                self.out.push_str(&p.html);
            }
            None => {
                self.close_list();
                self.out.push_str(&block);
            }
        }
        self.out.push_str(&p.after);
    }
}

fn docx_to_html(path: &str) -> R<String> {
    let mut z = ZipArchive::new(File::open(path).map_err(e)?).map_err(|_| "Geçerli bir .docx değil (eski .doc desteklenmez)".to_string())?;
    // Ana parça _rels/.rels'ten (Word Online "document2.xml" kullanabilir).
    let root_rels = zip_str(&mut z, "_rels/.rels").unwrap_or_default();
    let main = parse_rels(&root_rels)
        .into_iter()
        .find(|(_, ty, _, ext)| !ext && ty.ends_with("/officeDocument"))
        .map(|(_, _, tg, _)| part_path("", &tg))
        .filter(|p| z.by_name(p).is_ok())
        .unwrap_or_else(|| "word/document.xml".into());
    let (base_dir, file) = main.rsplit_once('/').unwrap_or(("", &main));
    let rels_path = if base_dir.is_empty() { format!("_rels/{file}.rels") } else { format!("{base_dir}/_rels/{file}.rels") };
    let doc = zip_str(&mut z, &main)?;
    let rels_list = parse_rels(&zip_str(&mut z, &rels_path).unwrap_or_default());

    let mut rels = HashMap::new();
    let mut numbering_path = part_path(base_dir, "numbering.xml");
    for (id, ty, tg, ext) in rels_list {
        if ext {
            continue;
        }
        let p = part_path(base_dir, &tg);
        if ty.ends_with("/numbering") {
            numbering_path = p.clone();
        }
        rels.insert(id, p);
    }

    let mut x = Dx { numbering: Numbering::parse(&zip_str(&mut z, &numbering_path).unwrap_or_default()), ..Dx::default() };
    // mc:AlternateContent yığını: bu blokta bir seçenek işlendi mi
    let mut alt: Vec<bool> = Vec::new();
    let mut r = Reader::from_str(&doc);
    loop {
        let (t, open) = match r.read_event().map_err(e)? {
            Event::Start(t) => (t, true),
            Event::Empty(t) => (t, false),
            Event::Text(t) if x.p.in_t => {
                let txt = t.unescape().map_err(e)?;
                x.text(&txt);
                continue;
            }
            Event::End(t) => {
                match t.name().as_ref() {
                    b"w:t" => x.p.in_t = false,
                    b"w:r" => x.p.in_r = false,
                    b"w:p" => x.end_p(),
                    b"w:tc" => {
                        x.close_list_top(); // liste hücre dışına taşmasın
                        x.emit("</td>");
                    }
                    b"w:tr" => x.emit("</tr>"),
                    b"w:tbl" => {
                        x.close_list_top();
                        x.emit("</table>");
                    }
                    b"mc:AlternateContent" => {
                        alt.pop();
                    }
                    _ => {}
                }
                continue;
            }
            Event::Eof => break,
            _ => continue,
        };
        match t.name().as_ref() {
            b"mc:AlternateContent" if open => alt.push(false),
            // Word metin kutusunu hem Choice (DrawingML) hem Fallback (VML) olarak yazar:
            // yalnız ilk seçenek işlenir, gerisi atlanır.
            b"mc:Choice" | b"mc:Fallback" if open => {
                if alt.last_mut().is_some_and(|done| std::mem::replace(done, true)) {
                    r.read_to_end(t.name()).map_err(e)?;
                }
            }
            b"w:p" if open => x.start_p(),
            b"w:pStyle" => x.p.style = attr(&t, b"w:val").unwrap_or_default(),
            b"w:numId" => x.p.num_id = attr(&t, b"w:val"),
            b"w:ilvl" => x.p.ilvl = attr(&t, b"w:val").and_then(|v| v.parse().ok()).unwrap_or(0),
            b"w:r" if open => {
                x.p.in_r = true;
                (x.p.b, x.p.i, x.p.u, x.p.st) = (false, false, false, false);
            }
            b"w:b" if x.p.in_r => x.p.b = on(&t),
            b"w:i" if x.p.in_r => x.p.i = on(&t),
            b"w:u" if x.p.in_r => x.p.u = on(&t),
            b"w:strike" if x.p.in_r => x.p.st = on(&t),
            b"w:t" if open => x.p.in_t = true,
            b"w:tab" if x.p.in_r => x.p.html.push_str("&emsp;"),
            b"w:br" if x.p.in_r => x.p.html.push_str("<br>"),
            b"a:blip" => {
                if let Some(img) = attr(&t, b"r:embed").and_then(|id| docx_img(&mut z, &rels, &id)) {
                    x.p.html.push_str(&img);
                }
            }
            b"w:tbl" if open => {
                x.close_list_top();
                x.emit("<table>");
            }
            b"w:tr" if open => x.emit("<tr>"),
            b"w:tc" if open => x.emit("<td>"),
            _ => {}
        }
    }
    x.close_list();
    Ok(x.out)
}

#[tauri::command]
async fn read_docx(path: String) -> R<String> {
    docx_to_html(&path)
}

// ---------- tüm dosyalarda arama (Ctrl+Shift+F) ----------

#[derive(Serialize, Debug)]
struct Hit {
    path: String,
    line: usize,
    text: String,
    /// `text` içindeki eşleşmeler, UTF-16 konumlarıyla (JS dizesi gibi)
    marks: Vec<[usize; 2]>,
    /// satırdaki ilk eşleşmenin kendisi (Ctrl+F'ye bu yazılır)
    m: String,
}

// Büyük/küçük harf ve noktalı/noktasız i farkı yok sayılır: I, ı, İ, i → i
// (JS'teki Ctrl+F ile aynı). Karakter sayısı korunur.
fn fold(c: char) -> char {
    match c {
        'I' | 'ı' | 'İ' | 'i' => 'i',
        _ => c.to_lowercase().next().unwrap_or(c),
    }
}
fn fold_str(x: &str) -> String {
    x.chars().map(fold).collect()
}

// Okunan metin ve katlanmış hali, dosya değişene kadar (boyut + mtime) bellekte.
// Her tuş vuruşunda bütün kasa diskten yeniden okunmaz. Önbelleğin toplam
// boyutu sınırlı: dolunca en uzun süredir kullanılmayan dosyalar atılır.
// Büyük dosyalar hiç önbelleğe girmez, her aramada diskten okunur.
const CACHE_BUDGET: usize = 48 << 20; // metin + katlanmış hali, toplam
const CACHE_MAX_FILE: u64 = 4 << 20;
const SEARCH_MAX_FILE: u64 = 20_000_000;

struct Cached {
    stamp: (std::time::SystemTime, u64),
    text: std::sync::Arc<str>,
    folded: std::sync::Arc<str>,
    used: u64,
}
impl Cached {
    fn bytes(&self) -> usize {
        self.text.len() + self.folded.len()
    }
}
#[derive(Default)]
struct TextCache {
    map: HashMap<String, Cached>,
    bytes: usize,
    tick: u64,
}
impl TextCache {
    fn remove(&mut self, path: &str) {
        if let Some(c) = self.map.remove(path) {
            self.bytes -= c.bytes();
        }
    }
    /// Diskte artık olmayan (silinmiş, taşınmış) dosyaların kayıtlarını atar.
    fn drop_missing(&mut self) {
        let gone: Vec<String> = self.map.keys().filter(|p| !Path::new(p).exists()).cloned().collect();
        for p in gone {
            self.remove(&p);
        }
    }
    fn insert(&mut self, path: &str, c: Cached) {
        self.remove(path);
        let need = c.bytes();
        while self.bytes + need > CACHE_BUDGET {
            let Some(old) = self.map.iter().min_by_key(|(_, c)| c.used).map(|(p, _)| p.clone()) else { break };
            self.remove(&old);
        }
        self.bytes += need;
        self.map.insert(path.to_string(), c);
    }
}
static TEXT_CACHE: LazyLock<Mutex<TextCache>> = LazyLock::new(Default::default);

fn cached_text(path: &str) -> Option<(std::sync::Arc<str>, std::sync::Arc<str>)> {
    let meta = fs::metadata(path).ok()?;
    if meta.len() > SEARCH_MAX_FILE {
        return None;
    }
    let stamp = (meta.modified().ok()?, meta.len());
    {
        let mut cache = TEXT_CACHE.lock().ok()?;
        cache.tick += 1;
        let tick = cache.tick;
        if let Some(c) = cache.map.get_mut(path) {
            if c.stamp == stamp {
                c.used = tick;
                return Some((c.text.clone(), c.folded.clone()));
            }
        }
        cache.remove(path); // eski sürüm ya da yok
    }
    let text: std::sync::Arc<str> = decode(fs::read(path).ok()?).0.into();
    let folded: std::sync::Arc<str> = fold_str(&text).into();
    if meta.len() <= CACHE_MAX_FILE {
        let mut cache = TEXT_CACHE.lock().ok()?;
        let used = cache.tick;
        cache.insert(path, Cached { stamp, text: text.clone(), folded: folded.clone(), used });
    }
    Some((text, folded))
}

/// `terms`: dosyada hepsi geçmeli (VE); satırda herhangi biri işaretlenir.
/// `not`: bunlardan biri geçen dosya elenir. `regex` de verilirse dosya ona da uymalı.
#[tauri::command]
async fn search_all(paths: Vec<String>, terms: Vec<String>, not: Vec<String>, regex: Option<String>) -> R<Vec<Hit>> {
    const TEXT: &[&str] = &["md", "markdown", "txt", "csv", "html", "htm", ""];
    const MAX_HITS: usize = 1000;
    const PER_FILE: usize = 50;
    let terms: Vec<String> = terms.iter().map(|t| fold_str(t)).filter(|t| !t.is_empty()).collect();
    let not: Vec<String> = not.iter().map(|t| fold_str(t)).filter(|t| !t.is_empty()).collect();
    let re = match &regex {
        Some(r) => Some(
            regex::RegexBuilder::new(r)
                .case_insensitive(true)
                .size_limit(1 << 20)
                .build()
                .map_err(|x| format!("Geçersiz düzenli ifade: {x}"))?,
        ),
        None => None,
    };
    let mut out = Vec::new();
    if re.is_none() && terms.is_empty() {
        return Ok(out);
    }
    if let Ok(mut cache) = TEXT_CACHE.lock() {
        cache.drop_missing();
    }
    for path in paths {
        let ext = Path::new(&path).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        if !TEXT.contains(&ext.as_str()) {
            continue;
        }
        let Some((text, folded)) = cached_text(&path) else { continue };
        if not.iter().any(|t| folded.contains(t.as_str())) {
            continue;
        }
        if !terms.iter().all(|t| folded.contains(t.as_str())) || re.as_ref().is_some_and(|re| !re.is_match(&text)) {
            continue;
        }
        let mut n = 0;
        for (i, (line, fline)) in text.lines().zip(folded.lines()).enumerate() {
            // eşleşmeler: karakter konumu (başlangıç, bitiş)
            let mut found: Vec<(usize, usize)> = Vec::new();
            if let Some(re) = &re {
                for m in re.find_iter(line) {
                    if m.start() == m.end() {
                        continue;
                    }
                    let a = line[..m.start()].chars().count();
                    found.push((a, a + m.as_str().chars().count()));
                }
            }
            {
                for t in &terms {
                    let len = t.chars().count();
                    for (b, _) in fline.match_indices(t.as_str()) {
                        let a = fline[..b].chars().count();
                        found.push((a, a + len));
                    }
                }
            }
            if found.is_empty() {
                continue;
            }
            found.sort();
            let chars: Vec<char> = line.chars().collect();
            let (at, at_end) = found[0];
            // eşleşme çevresinden kısa bir parça
            let from = at.saturating_sub(40);
            let to = (at_end + 80).min(chars.len());
            let mut a = from;
            while a < to && chars[a].is_whitespace() {
                a += 1;
            }
            let mut b = to;
            while b > a && chars[b - 1].is_whitespace() {
                b -= 1;
            }
            let lead = usize::from(from > 0);
            let u16 = |x: usize| lead + chars[a..x].iter().map(|c| c.len_utf16()).sum::<usize>();
            let mut marks = Vec::new();
            let mut last = a;
            for &(s0, e0) in &found {
                let (s0, e0) = (s0.clamp(last, b), e0.clamp(a, b));
                if s0 < e0 {
                    marks.push([u16(s0), u16(e0)]);
                    last = e0;
                }
            }
            let mut snip: String = chars[a..b].iter().collect();
            if from > 0 {
                snip.insert(0, '…');
            }
            if to < chars.len() {
                snip.push('…');
            }
            let m = chars[at..at_end].iter().collect();
            out.push(Hit { path: path.clone(), line: i + 1, text: snip, marks, m });
            n += 1;
            if n >= PER_FILE || out.len() >= MAX_HITS {
                break;
            }
        }
        if out.len() >= MAX_HITS {
            break;
        }
    }
    Ok(out)
}

// ---------- video akışı ----------
// WebKitGTK videoyu GStreamer'a verir; GStreamer "asset://" adresini açamaz.
// Videolar bu yüzden yalnız 127.0.0.1'de dinleyen, rastgele anahtarlı küçük
// bir HTTP sunucusundan (Range destekli, büyük dosyalar belleğe alınmaz) gelir.
const VIDEO_EXTS: &[&str] = &[
    "mp4", "m4v", "webm", "mkv", "mov", "avi", "ogv", "wmv", "flv", "mpg", "mpeg", "3gp",
];
static MEDIA: LazyLock<Option<String>> = LazyLock::new(start_media_server);

fn start_media_server() -> Option<String> {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).ok()?;
    let port = listener.local_addr().ok()?.port();
    let mut key = [0u8; 16];
    File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut key)).ok()?;
    let token: String = key.iter().map(|b| format!("{b:02x}")).collect();
    let prefix = format!("/{token}/");
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let prefix = prefix.clone();
            std::thread::spawn(move || {
                let _ = serve_media(stream, &prefix);
            });
        }
    });
    Some(format!("http://127.0.0.1:{port}/{token}"))
}

fn pct_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let h = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(h, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn video_mime(ext: &str) -> &'static str {
    match ext {
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "avi" => "video/x-msvideo",
        "ogv" => "video/ogg",
        "wmv" => "video/x-ms-wmv",
        "flv" => "video/x-flv",
        "mpg" | "mpeg" => "video/mpeg",
        "3gp" => "video/3gpp",
        _ => "application/octet-stream",
    }
}

fn serve_media(mut stream: std::net::TcpStream, prefix: &str) -> std::io::Result<()> {
    use std::io::{BufRead, BufReader, Seek, SeekFrom};
    stream.set_read_timeout(Some(Duration::from_secs(30)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line)? == 0 {
            return Ok(());
        }
        let mut parts = line.split_whitespace();
        let (method, target) = (parts.next().unwrap_or(""), parts.next().unwrap_or(""));
        let mut range: Option<String> = None;
        loop {
            let mut h = String::new();
            if reader.read_line(&mut h)? == 0 || h.trim().is_empty() {
                break;
            }
            if let Some((k, v)) = h.split_once(':') {
                if k.trim().eq_ignore_ascii_case("range") {
                    range = Some(v.trim().to_string());
                }
            }
        }
        let fail = |s: &mut std::net::TcpStream, code: &str| {
            write!(s, "HTTP/1.1 {code}\r\nContent-Length: 0\r\nConnection: keep-alive\r\n\r\n")
        };
        let path = target
            .split('?')
            .next()
            .and_then(|t| t.strip_prefix(prefix))
            .and_then(pct_decode)
            .map(|p| PathBuf::from(format!("/{p}")));
        let path = match path {
            Some(p) if method == "GET" || method == "HEAD" => p,
            _ => {
                fail(&mut stream, "404 Not Found")?;
                continue;
            }
        };
        let ext = path.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        let file = if VIDEO_EXTS.contains(&ext.as_str()) { File::open(&path).ok() } else { None };
        let Some(mut file) = file else {
            fail(&mut stream, "404 Not Found")?;
            continue;
        };
        let len = file.metadata()?.len();
        // "bytes=a-b", "bytes=a-", "bytes=-n"
        let span = range.as_deref().and_then(|r| r.strip_prefix("bytes=")).and_then(|r| {
            let (a, b) = r.split(',').next()?.split_once('-')?;
            let (a, b) = (a.trim(), b.trim());
            if a.is_empty() {
                let n: u64 = b.parse().ok()?;
                Some((len.saturating_sub(n), len.checked_sub(1)?))
            } else {
                let a: u64 = a.parse().ok()?;
                let b = if b.is_empty() { len.checked_sub(1)? } else { b.parse::<u64>().ok()?.min(len.checked_sub(1)?) };
                (a <= b).then_some((a, b))
            }
        });
        if range.is_some() && span.is_none() {
            write!(stream, "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{len}\r\nContent-Length: 0\r\n\r\n")?;
            continue;
        }
        let (start, count) = match span {
            Some((a, b)) => (a, b - a + 1),
            None => (0, len),
        };
        let mut head = match span {
            Some((a, b)) => format!("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {a}-{b}/{len}\r\n"),
            None => "HTTP/1.1 200 OK\r\n".to_string(),
        };
        head += &format!(
            "Content-Type: {}\r\nContent-Length: {count}\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: keep-alive\r\n\r\n",
            video_mime(&ext)
        );
        stream.write_all(head.as_bytes())?;
        if method == "GET" {
            file.seek(SeekFrom::Start(start))?;
            std::io::copy(&mut file.take(count), &mut stream)?;
        }
        stream.flush()?;
    }
}

#[tauri::command]
async fn media_base() -> R<String> {
    MEDIA.clone().ok_or_else(|| "video sunucusu başlatılamadı".into())
}

fn main() {
    // Zamanlayıcı kipi: arayüz yüklenmeden bakar ve çıkar.
    let mut args = std::env::args_os().skip(1);
    if args.next().is_some_and(|a| a == "--hatirlat") {
        if let Some(dir) = args.next() {
            takvim::run(Path::new(&dir));
        }
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Watch(std::sync::Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            default_vault, list_tree, read_text, write_text, read_bytes, create_note, create_dir,
            rename, move_entry, copy_entry, trash, import_file, save_attachment, render_md, read_sheet,
            read_docx, search_all, restore, watch_vault, media_base, takvim::calendar_setup
        ])
        .run(tauri::generate_context!())
        .expect("uygulama başlatılamadı");
}

#[cfg(test)]
mod tests;
