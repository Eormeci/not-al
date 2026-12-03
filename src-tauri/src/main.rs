// Not Al — sade not uygulaması. Arka uç: dosya işlemleri ve format okuyucular.
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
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
];
const MAX_ROWS: usize = 5000;

const WELCOME: &str = "# Hoş geldin\n\nYeni notlar varsayılan olarak `.txt` dosyasıdır. Markdown notu için dosya adını `.md` ile bitir.\n\n\
- **Ctrl+N** yeni not, **Ctrl+E** düzenle / önizle, **Ctrl+P** dosya ara, **Ctrl+F** metin ara, **Ctrl+\\\\** kenar çubuğu\n\
- Düzenlerken: **Ctrl+B** kalın, **Ctrl+I** italik, **Ctrl+K** bağlantı, **Ctrl+H** başlık, ya da üstteki çubuk\n\
- Resmi yapıştır (Ctrl+V) ya da sürükle-bırak → `ekler/` klasörüne kaydedilir\n\
- PDF, Word, Excel, CSV, HTML, TXT dosyalarını pencereye sürükle → klasöre kopyalanır ve açılır\n\
- `[[Başka not]]` yazarak notlar arası bağlantı kur\n\
- Seçili dosyada **F2** yeniden adlandır, **Delete** sil (`.cop` klasörüne taşınır)\n";

#[derive(Serialize)]
struct Entry {
    name: String,
    path: String,
    dir: bool,
    children: Vec<Entry>,
}

fn walk(dir: &Path) -> Vec<Entry> {
    walk_n(dir, 0)
}

fn walk_n(dir: &Path, depth: u8) -> Vec<Entry> {
    let mut v = Vec::new();
    if depth > 16 {
        return v; // symlink döngülerine karşı
    }
    let Ok(rd) = fs::read_dir(dir) else { return v };
    for ent in rd.flatten() {
        let name = ent.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        let path = ent.path();
        // fs::metadata symlink'i takip eder; symlink'lenmiş klasörler de görünür
        let Ok(metadata) = fs::metadata(&path) else { continue };
        if metadata.is_dir() {
            v.push(Entry { children: walk_n(&path, depth + 1), name, path: s(&path), dir: true });
        } else if metadata.is_file() {
            let ext = path.extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
            if ext.is_empty() || EXTS.contains(&ext.as_str()) {
                v.push(Entry { name, path: s(&path), dir: false, children: vec![] });
            }
        }
    }
    v.sort_by(|a, b| b.dir.cmp(&a.dir).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    v
}

fn clean(name: &str) -> String {
    name.trim().replace(['/', '\0'], "-")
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
    let p = app.path().home_dir().map_err(e)?.join("Notlar");
    fs::create_dir_all(&p).map_err(e)?;
    if fs::read_dir(&p).map(|mut d| d.next().is_none()).unwrap_or(false) {
        fs::write(p.join("Hoş geldin.md"), WELCOME).ok();
    }
    Ok(s(&p))
}

#[tauri::command]
async fn list_tree(root: String) -> Vec<Entry> {
    walk(Path::new(&root))
}

#[tauri::command]
async fn read_text(path: String) -> R<String> {
    Ok(String::from_utf8_lossy(&fs::read(&path).map_err(e)?).into_owned())
}

#[tauri::command]
async fn write_text(path: String, content: String) -> R<()> {
    fs::write(&path, content).map_err(e)
}

#[tauri::command]
async fn read_bytes(path: String) -> R<Response> {
    Ok(Response::new(fs::read(&path).map_err(e)?))
}

#[tauri::command]
async fn create_note(dir: String, name: String) -> R<String> {
    let mut name = clean(&name);
    if name.is_empty() {
        name = "Adsız".into();
    }
    let has_ext = Path::new(&name)
        .extension()
        .map(|x| EXTS.contains(&x.to_string_lossy().to_lowercase().as_str()))
        .unwrap_or(false);
    if !has_ext {
        name.push_str(".txt");
    }
    let p = unique(Path::new(&dir), &name);
    fs::write(&p, "").map_err(e)?;
    Ok(s(&p))
}

#[tauri::command]
async fn create_dir(dir: String, name: String) -> R<String> {
    let p = unique(Path::new(&dir), &clean(&name));
    fs::create_dir_all(&p).map_err(e)?;
    Ok(s(&p))
}

#[tauri::command]
async fn rename(path: String, name: String) -> R<String> {
    let old = Path::new(&path);
    let new = old.parent().ok_or("geçersiz yol")?.join(clean(&name));
    if new.exists() {
        return Err("Bu adla bir dosya zaten var".into());
    }
    fs::rename(old, &new).map_err(e)?;
    Ok(s(&new))
}

#[tauri::command]
async fn move_entry(root: String, path: String, dir: String) -> R<String> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};

    let source = Path::new(&path);
    let target_dir = Path::new(&dir);
    let root = Path::new(&root);
    // Ağaç sembolik bağlantıları takip eder. Kasa üyeliği görünür yol üzerinden,
    // kendi içine taşıma kontrolü ise gerçek yol üzerinden yapılır.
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
    renameat_with(CWD, source, CWD, &destination, RenameFlags::NOREPLACE).map_err(|err| {
        if err == rustix::io::Errno::EXIST {
            "Hedefte aynı adlı bir öğe var".into()
        } else {
            e(err)
        }
    })?;
    Ok(s(&destination))
}

/// Silmek yerine kasadaki gizli `.cop` klasörüne taşır.
#[tauri::command]
async fn trash(root: String, path: String) -> R<String> {
    let bin = Path::new(&root).join(".cop");
    fs::create_dir_all(&bin).map_err(e)?;
    let name = Path::new(&path).file_name().ok_or("geçersiz yol")?.to_string_lossy().into_owned();
    let to = unique(&bin, &name);
    fs::rename(&path, &to).map_err(e)?;
    Ok(s(&to))
}

/// Çöpe atılanı eski yerine geri koyar (aynı adda dosya varsa "ad 1" olur).
#[tauri::command]
async fn restore(from: String, to: String) -> R<String> {
    let to = Path::new(&to);
    let dir = to.parent().ok_or("geçersiz yol")?;
    fs::create_dir_all(dir).map_err(e)?;
    let name = to.file_name().ok_or("geçersiz yol")?.to_string_lossy().into_owned();
    let dest = unique(dir, &name);
    fs::rename(&from, &dest).map_err(e)?;
    Ok(s(&dest))
}

/// Dışarıdan bir dosyayı `dir` içine kopyalar, yeni tam yolu döner.
#[tauri::command]
async fn import_file(src: String, dir: String) -> R<String> {
    let d = Path::new(&dir);
    fs::create_dir_all(d).map_err(e)?;
    let name = Path::new(&src).file_name().ok_or("geçersiz yol")?.to_string_lossy().into_owned();
    let dst = unique(d, &name);
    fs::copy(&src, &dst).map_err(e)?;
    Ok(s(&dst))
}

/// Yapıştırılan resmi (base64) `dir/ekler/` içine kaydeder.
#[tauri::command]
async fn save_attachment(dir: String, name: String, data: String) -> R<String> {
    let d = Path::new(&dir).join("ekler");
    fs::create_dir_all(&d).map_err(e)?;
    let p = unique(&d, &clean(&name));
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
                let is = !text.trim_start().starts_with('#');
                if is {
                    under = text.trim_end().rsplit('\n').next().unwrap_or("").trim().to_string();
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
}

fn cell(c: &calamine::Data) -> String {
    use calamine::{Data, DataType};
    if matches!(c, Data::DateTime(_) | Data::DateTimeIso(_)) {
        if let Some(dt) = c.as_datetime() {
            let t = dt.format("%H:%M").to_string();
            let d = dt.format("%d.%m.%Y").to_string();
            return if t == "00:00" { d } else { format!("{d} {t}") };
        }
    }
    c.to_string()
}

#[tauri::command]
async fn read_sheet(path: String) -> R<Vec<Sheet>> {
    use calamine::{open_workbook_auto, Reader as _};
    let mut wb = open_workbook_auto(&path).map_err(e)?;
    let mut out = Vec::new();
    for name in wb.sheet_names().to_owned() {
        let Ok(range) = wb.worksheet_range(&name) else { continue };
        let rows = range.rows().take(MAX_ROWS).map(|r| r.iter().map(cell).collect()).collect();
        out.push(Sheet { name, rows, more: range.height().saturating_sub(MAX_ROWS) });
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

fn docx_img(z: &mut ZipArchive<File>, rels: &HashMap<String, String>, id: &str) -> Option<String> {
    let target = rels.get(id)?;
    let p = match target.strip_prefix('/') {
        Some(t) => t.to_string(),
        None => format!("word/{target}"),
    };
    let mut buf = Vec::new();
    z.by_name(&p).ok()?.read_to_end(&mut buf).ok()?;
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

#[derive(Default)]
struct Dx {
    out: String,
    para: String,
    style: String,
    list: bool,
    in_list: bool,
    in_r: bool,
    in_t: bool,
    b: bool,
    i: bool,
    u: bool,
    st: bool,
}

impl Dx {
    fn close_list(&mut self) {
        if self.in_list {
            self.out.push_str("</ul>");
            self.in_list = false;
        }
    }
    fn text(&mut self, t: &str) {
        let mut h = esc(t);
        if self.st { h = format!("<s>{h}</s>"); }
        if self.u { h = format!("<u>{h}</u>"); }
        if self.i { h = format!("<i>{h}</i>"); }
        if self.b { h = format!("<b>{h}</b>"); }
        self.para.push_str(&h);
    }
    fn end_p(&mut self) {
        let c = std::mem::take(&mut self.para);
        if self.list {
            if !self.in_list {
                self.out.push_str("<ul>");
                self.in_list = true;
            }
            self.out.push_str(&format!("<li>{c}</li>"));
            return;
        }
        self.close_list();
        if c.trim().is_empty() {
            return;
        }
        match heading(&self.style) {
            Some(n) => self.out.push_str(&format!("<h{n}>{c}</h{n}>")),
            None => self.out.push_str(&format!("<p>{c}</p>")),
        }
    }
}

fn docx_to_html(path: &str) -> R<String> {
    let mut z = ZipArchive::new(File::open(path).map_err(e)?).map_err(|_| "Geçerli bir .docx değil (eski .doc desteklenmez)".to_string())?;
    let doc = zip_str(&mut z, "word/document.xml")?;
    let rels_xml = zip_str(&mut z, "word/_rels/document.xml.rels").unwrap_or_default();

    let mut rels = HashMap::new();
    let mut rr = Reader::from_str(&rels_xml);
    loop {
        match rr.read_event() {
            Ok(Event::Empty(t)) | Ok(Event::Start(t)) if t.name().as_ref() == b"Relationship" => {
                if let (Some(id), Some(tg)) = (attr(&t, b"Id"), attr(&t, b"Target")) {
                    rels.insert(id, tg);
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }

    let mut x = Dx::default();
    let mut r = Reader::from_str(&doc);
    loop {
        let (t, open) = match r.read_event().map_err(e)? {
            Event::Start(t) => (t, true),
            Event::Empty(t) => (t, false),
            Event::Text(t) if x.in_t => {
                let txt = t.unescape().map_err(e)?;
                x.text(&txt);
                continue;
            }
            Event::End(t) => {
                match t.name().as_ref() {
                    b"w:t" => x.in_t = false,
                    b"w:r" => x.in_r = false,
                    b"w:p" => x.end_p(),
                    b"w:tc" => x.out.push_str("</td>"),
                    b"w:tr" => x.out.push_str("</tr>"),
                    b"w:tbl" => {
                        x.close_list();
                        x.out.push_str("</table>");
                    }
                    _ => {}
                }
                continue;
            }
            Event::Eof => break,
            _ => continue,
        };
        match t.name().as_ref() {
            b"w:p" if open => {
                x.para.clear();
                x.style.clear();
                x.list = false;
            }
            b"w:pStyle" => x.style = attr(&t, b"w:val").unwrap_or_default(),
            b"w:numPr" => x.list = true,
            b"w:r" if open => {
                x.in_r = true;
                (x.b, x.i, x.u, x.st) = (false, false, false, false);
            }
            b"w:b" if x.in_r => x.b = on(&t),
            b"w:i" if x.in_r => x.i = on(&t),
            b"w:u" if x.in_r => x.u = on(&t),
            b"w:strike" if x.in_r => x.st = on(&t),
            b"w:t" if open => x.in_t = true,
            b"w:tab" if x.in_r => x.para.push_str("&emsp;"),
            b"w:br" if x.in_r => x.para.push_str("<br>"),
            b"a:blip" => {
                if let Some(img) = attr(&t, b"r:embed").and_then(|id| docx_img(&mut z, &rels, &id)) {
                    x.para.push_str(&img);
                }
            }
            b"w:tbl" if open => {
                x.close_list();
                x.out.push_str("<table>");
            }
            b"w:tr" if open => x.out.push_str("<tr>"),
            b"w:tc" if open => x.out.push_str("<td>"),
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

#[derive(Serialize)]
struct Hit {
    path: String,
    line: usize,
    text: String,
}

// JS'teki toLocaleLowerCase('tr') ile aynı: I→ı, İ→i; karakter sayısı korunur.
fn fold(c: char) -> char {
    match c {
        'I' => 'ı',
        'İ' => 'i',
        _ => c.to_lowercase().next().unwrap_or(c),
    }
}

#[tauri::command]
async fn search_all(paths: Vec<String>, q: String) -> Vec<Hit> {
    const TEXT: &[&str] = &["md", "markdown", "txt", "csv", "html", "htm", ""];
    const MAX_HITS: usize = 1000;
    const PER_FILE: usize = 50;
    let q: Vec<char> = q.chars().map(fold).collect();
    let mut out = Vec::new();
    if q.is_empty() {
        return out;
    }
    for path in paths {
        let ext = Path::new(&path).extension().map(|x| x.to_string_lossy().to_lowercase()).unwrap_or_default();
        if !TEXT.contains(&ext.as_str()) {
            continue;
        }
        let Ok(bytes) = fs::read(&path) else { continue };
        if bytes.len() > 20_000_000 {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        let mut n = 0;
        for (i, line) in text.lines().enumerate() {
            let chars: Vec<char> = line.chars().collect();
            let low: Vec<char> = chars.iter().map(|&c| fold(c)).collect();
            let Some(at) = low.windows(q.len()).position(|w| w == q.as_slice()) else { continue };
            // eşleşme çevresinden kısa bir parça
            let from = at.saturating_sub(40);
            let to = (at + q.len() + 80).min(chars.len());
            let mut snip: String = chars[from..to].iter().collect();
            snip = snip.trim().to_string();
            if from > 0 {
                snip.insert(0, '…');
            }
            if to < chars.len() {
                snip.push('…');
            }
            out.push(Hit { path: path.clone(), line: i + 1, text: snip });
            n += 1;
            if n >= PER_FILE || out.len() >= MAX_HITS {
                break;
            }
        }
        if out.len() >= MAX_HITS {
            break;
        }
    }
    out
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Watch(std::sync::Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            default_vault, list_tree, read_text, write_text, read_bytes, create_note, create_dir,
            rename, move_entry, trash, import_file, save_attachment, render_md, read_sheet, read_docx,
            search_all, restore, watch_vault
        ])
        .run(tauri::generate_context!())
        .expect("uygulama başlatılamadı");
}
