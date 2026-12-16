// Arka uç testleri: `cd src-tauri && cargo test`. Pencere açmaz, ekrana dokunmaz;
// her test kendi geçici klasöründe çalışır (kullanıcının ~/Notlar'ına dokunulmaz).
use super::*;
use std::io::{BufRead, BufReader};
use std::os::unix::fs::{symlink, PermissionsExt};
use tauri::async_runtime::block_on;

/// Test bitince silinen geçici klasör.
struct Tmp(PathBuf);
impl Tmp {
    fn new() -> Self {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let p = std::env::temp_dir().join(format!("not-al-test-{}-{n}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        Tmp(p)
    }
    fn p(&self, rel: &str) -> PathBuf {
        self.0.join(rel)
    }
    fn s(&self, rel: &str) -> String {
        s(&self.p(rel))
    }
    fn root(&self) -> String {
        s(&self.0)
    }
    fn write(&self, rel: &str, data: impl AsRef<[u8]>) -> String {
        let p = self.p(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, data).unwrap();
        s(&p)
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn names(v: &[Entry]) -> Vec<&str> {
    v.iter().map(|e| e.name.as_str()).collect()
}

// ---------- küçük yardımcılar ----------

#[test]
fn clean_names() {
    assert_eq!(clean("  a/b\0c  ").unwrap(), "a-b-c");
    assert!(clean("   ").is_err());
    assert!(clean(".gizli").is_err());
}

#[test]
fn unique_adds_number_before_extension() {
    let t = Tmp::new();
    assert_eq!(unique(&t.0, "a.md"), t.p("a.md"));
    t.write("a.md", "");
    t.write("a 1.md", "");
    assert_eq!(unique(&t.0, "a.md"), t.p("a 2.md"));
    t.write("klasör", "");
    assert_eq!(unique(&t.0, "klasör"), t.p("klasör 1"));
    t.write(".gizli", "");
    assert_eq!(unique(&t.0, ".gizli"), t.p(".gizli 1"));
}

#[test]
fn decode_falls_back_to_windows_1254() {
    assert_eq!(decode("ğüşiöç".as_bytes().to_vec()), ("ğüşiöç".into(), false));
    // "Iğdır" Windows-1254: I=0x49 ğ=0xF0 d=0x64 ı=0xFD r=0x72
    assert_eq!(decode(vec![0x49, 0xF0, 0x64, 0xFD, 0x72]), ("Iğdır".into(), true));
}

#[test]
fn fold_turkish_i() {
    assert_eq!(fold_str("IıİiĞÜ"), "iiiiğü");
    assert_eq!(fold_str("İSTANBUL").chars().count(), 8);
}

#[test]
fn part_paths() {
    assert_eq!(part_path("word", "media/a.png"), "word/media/a.png");
    assert_eq!(part_path("word", "../customXml/x.xml"), "customXml/x.xml");
    assert_eq!(part_path("word", "/word/numbering.xml"), "word/numbering.xml");
    assert_eq!(part_path("", "word/document.xml"), "word/document.xml");
}

#[test]
fn docx_heading_styles() {
    assert_eq!(heading("Heading1"), Some(1));
    assert_eq!(heading("Başlık 2"), Some(2));
    assert_eq!(heading("heading9"), Some(6));
    assert_eq!(heading("Title"), Some(1));
    assert_eq!(heading("Normal"), None);
}

#[test]
fn pct_decode_paths() {
    assert_eq!(pct_decode("home/a%20b/%C3%A7.mp4").as_deref(), Some("home/a b/ç.mp4"));
    assert_eq!(pct_decode("bozuk%2"), None);
    assert_eq!(pct_decode("%FF"), None);
}

// ---------- metin okuma / yazma ----------

#[test]
fn utf8_lf_roundtrip() {
    let t = Tmp::new();
    let p = t.write("a.md", "bir\niki\n");
    assert_eq!(block_on(read_text(p.clone())).unwrap(), "bir\niki\n");
    block_on(write_text(p.clone(), "üç\ndört\n".into())).unwrap();
    assert_eq!(fs::read(&p).unwrap(), "üç\ndört\n".as_bytes());
}

#[test]
fn crlf_and_1254_are_written_back() {
    let t = Tmp::new();
    // Windows-1254 + CRLF: "Ağaç\r\nIşık\r\n"
    let p = t.write("eski.txt", [0x41, 0xF0, 0x61, 0xE7, 0x0D, 0x0A, 0x49, 0xFE, 0xFD, 0x6B, 0x0D, 0x0A]);
    assert_eq!(block_on(read_text(p.clone())).unwrap(), "Ağaç\r\nIşık\r\n");
    block_on(write_text(p.clone(), "Ağaç\nIşık\nŞimdi\n".into())).unwrap();
    assert_eq!(
        fs::read(&p).unwrap(),
        [0x41, 0xF0, 0x61, 0xE7, 0x0D, 0x0A, 0x49, 0xFE, 0xFD, 0x6B, 0x0D, 0x0A, 0xDE, 0x69, 0x6D, 0x64, 0x69, 0x0D, 0x0A]
    );
}

#[test]
fn chars_missing_from_1254_refuse_to_save() {
    let t = Tmp::new();
    let p = t.write("eski.txt", [0x41, 0xF0]);
    block_on(read_text(p.clone())).unwrap();
    let err = block_on(write_text(p.clone(), "Ağ 😀 €".into())).unwrap_err();
    assert!(err.contains('😀'), "{err}");
    assert_eq!(fs::read(&p).unwrap(), [0x41, 0xF0], "dosya değişmemeli");
}

#[test]
fn mixed_line_endings_stay_lf() {
    let t = Tmp::new();
    let p = t.write("karışık.txt", "a\r\nb\nc\n");
    block_on(read_text(p.clone())).unwrap();
    block_on(write_text(p.clone(), "x\ny\n".into())).unwrap();
    assert_eq!(fs::read_to_string(&p).unwrap(), "x\ny\n");
}

#[test]
fn atomic_write_keeps_permissions_and_follows_symlink() {
    let t = Tmp::new();
    let real = t.write("gerçek.md", "eski");
    fs::set_permissions(&real, fs::Permissions::from_mode(0o600)).unwrap();
    symlink(&real, t.p("bağ.md")).unwrap();
    block_on(write_text(t.s("bağ.md"), "yeni".into())).unwrap();
    assert!(fs::symlink_metadata(t.p("bağ.md")).unwrap().file_type().is_symlink(), "bağ korunmalı");
    assert_eq!(fs::read_to_string(&real).unwrap(), "yeni");
    assert_eq!(fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o600);
    let leftovers: Vec<_> = fs::read_dir(&t.0).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(TMP_SUFFIX)).collect();
    assert!(leftovers.is_empty(), "geçici dosya kalmamalı");
}

#[test]
fn rename_keeps_format_registry() {
    let t = Tmp::new();
    let p = t.write("a.txt", "x\r\ny\r\n");
    block_on(read_text(p.clone())).unwrap();
    let np = block_on(rename(p, "b.txt".into())).unwrap();
    block_on(write_text(np.clone(), "1\n2\n".into())).unwrap();
    assert_eq!(fs::read_to_string(&np).unwrap(), "1\r\n2\r\n");
}

// ---------- dosya ağacı ----------

#[test]
fn list_tree_filters_sorts_and_follows_symlinks_once() {
    let t = Tmp::new();
    t.write("b.md", "");
    t.write("A.txt", "");
    t.write("README", "");
    t.write("arşiv.zip", "");
    t.write(".gizli.md", "");
    t.write(".cop/silinen.md", "");
    t.write("Klasör/iç.md", "");
    t.write("dış/derin.md", "");
    symlink(t.p("dış"), t.p("Bağ")).unwrap();
    symlink(&t.0, t.p("Klasör/döngü")).unwrap();
    symlink(t.p("yok"), t.p("kırık.md")).unwrap();

    let tree = block_on(list_tree(t.root())).unwrap();
    // klasörler önce, sonra dosyalar; büyük/küçük harf duyarsız
    assert_eq!(names(&tree), ["Bağ", "dış", "Klasör", "A.txt", "b.md", "README"]);
    let bag = &tree[0];
    let dis = &tree[1];
    // aynı gerçek klasör iki kez dökülmez: kasa içindeki klasöre giden bağ boş,
    // içerik gerçek yerinde (dizin okuma sırası ne olursa olsun)
    assert!(bag.children.is_empty());
    assert_eq!(names(&dis.children), ["derin.md"]);
    // köke geri dönen bağ sonsuz döngü yapmaz
    let klasor = &tree[2];
    assert_eq!(names(&klasor.children), ["döngü", "iç.md"]);
    assert!(klasor.children[0].children.is_empty());
}

#[test]
fn list_tree_follows_links_outside_the_vault() {
    let dis = Tmp::new();
    dis.write("Blog/yazı.md", "");
    let t = Tmp::new();
    symlink(dis.p("Blog"), t.p("Blog Yazıları")).unwrap();
    symlink(dis.p("Blog"), t.p("İkinci bağ")).unwrap();
    let tree = block_on(list_tree(t.root())).unwrap();
    let full: Vec<usize> = tree.iter().map(|e| e.children.len()).collect();
    assert_eq!(full.iter().sum::<usize>(), 1, "dış klasör bir kez dökülür: {full:?}");
}

#[test]
fn list_tree_errors_on_missing_root() {
    let t = Tmp::new();
    assert!(block_on(list_tree(t.s("yok"))).unwrap_err().contains("açılamadı"));
    t.write("dosya.md", "");
    assert!(block_on(list_tree(t.s("dosya.md"))).unwrap_err().contains("klasör değil"));
}

#[test]
fn create_note_extensions() {
    let t = Tmp::new();
    let r = t.root();
    let mk = |n: &str| block_on(create_note(r.clone(), n.into())).unwrap();
    assert!(mk("").ends_with("/Adsız.txt"));
    assert!(mk("Toplantı 05.12").ends_with("/Toplantı 05.12.txt"));
    assert!(mk("not.md").ends_with("/not.md"));
    assert!(mk("not.md").ends_with("/not 1.md"));
    assert!(mk("rapor.pdf").ends_with("/rapor.pdf.md"));
    assert!(mk("a/b").ends_with("/a-b.txt"));
    assert!(block_on(create_note(r, ".gizli".into())).is_err());
}

#[test]
fn rename_rules() {
    let t = Tmp::new();
    let a = t.write("a.md", "a");
    t.write("b.md", "b");
    assert_eq!(block_on(rename(a.clone(), "b.md".into())).unwrap_err(), "Bu adla bir dosya zaten var");
    assert_eq!(fs::read_to_string(t.p("b.md")).unwrap(), "b", "üzerine yazılmamalı");
    // yalnız harf büyüklüğü değişimi
    let up = block_on(rename(a, "A.md".into())).unwrap();
    assert!(up.ends_with("/A.md"));
    assert_eq!(fs::read_to_string(&up).unwrap(), "a");
    assert!(!t.p("a.md").exists());
    assert_eq!(block_on(rename(up.clone(), "A.md".into())).unwrap(), up);
}

#[test]
fn move_entry_rules() {
    let t = Tmp::new();
    let r = t.root();
    let f = t.write("not.md", "x");
    t.write("K/alt/iç.md", "");
    fs::create_dir_all(t.p("Hedef")).unwrap();
    let mv = |p: String, d: String| block_on(move_entry(r.clone(), p, d));

    assert!(mv(f.clone(), "/tmp".into()).is_err(), "kasa dışına taşınmaz");
    assert!(mv(t.s("K/../not.md"), t.s("Hedef")).is_err(), ".. ile kaçılamaz");
    assert_eq!(mv(t.s("K"), t.s("K/alt")).unwrap_err(), "Klasör kendi içine taşınamaz");
    assert_eq!(mv(f.clone(), r.clone()).unwrap(), f, "aynı klasöre taşıma değişiklik yapmaz");
    let moved = mv(f, t.s("Hedef")).unwrap();
    assert_eq!(moved, t.s("Hedef/not.md"));
    let g = t.write("not.md", "yeni");
    assert_eq!(mv(g, t.s("Hedef")).unwrap_err(), "Hedefte aynı adlı bir öğe var");
    assert_eq!(fs::read_to_string(t.p("Hedef/not.md")).unwrap(), "x");
}

#[test]
fn copy_entry_copies_tree_without_hidden_files() {
    let t = Tmp::new();
    let r = t.root();
    t.write("K/a.md", "a");
    t.write("K/.gizli", "g");
    t.write("K/alt/b.md", "b");
    let out = block_on(copy_entry(r.clone(), t.s("K"), r.clone())).unwrap();
    assert_eq!(out, t.s("K 1"));
    assert_eq!(fs::read_to_string(t.p("K 1/alt/b.md")).unwrap(), "b");
    assert!(!t.p("K 1/.gizli").exists());
    assert!(block_on(copy_entry(r.clone(), t.s("K"), t.s("K/alt"))).is_err());
    let f = block_on(copy_entry(r.clone(), t.s("K/a.md"), t.s("K"))).unwrap();
    assert_eq!(f, t.s("K/a 1.md"));
}

#[test]
fn trash_and_restore() {
    let t = Tmp::new();
    let r = t.root();
    let p = t.write("Not.md", "içerik");
    let in_bin = block_on(trash(r.clone(), p.clone())).unwrap();
    assert_eq!(in_bin, t.s(".cop/Not.md"));
    assert!(!t.p("Not.md").exists());
    // aynı adla ikinci dosya çöpte "Not 1.md" olur
    let p2 = t.write("Not.md", "ikinci");
    assert_eq!(block_on(trash(r.clone(), p2)).unwrap(), t.s(".cop/Not 1.md"));
    // geri alırken yerinde dosya varsa üzerine yazılmaz
    t.write("Not.md", "yeni");
    let back = block_on(restore(in_bin, p.clone())).unwrap();
    assert_eq!(back, t.s("Not 1.md"));
    assert_eq!(fs::read_to_string(&back).unwrap(), "içerik");
    assert!(block_on(restore(t.s(".cop/yok.md"), p)).unwrap_err().contains("bulunamadı"));
}

#[test]
fn import_and_attachments_go_to_the_right_place() {
    let t = Tmp::new();
    let src = t.write("dış/rapor.pdf", "%PDF");
    let n = t.s("notlar");
    assert_eq!(block_on(import_file(src.clone(), n.clone(), false)).unwrap().path, t.s("notlar/rapor.pdf"));
    assert_eq!(block_on(import_file(src.clone(), n.clone(), false)).unwrap().path, t.s("notlar/rapor 1.pdf"));
    let attachment = block_on(import_file(src, n.clone(), true)).unwrap();
    assert_eq!(attachment.path, t.s("notlar/ekler/rapor.pdf"));
    assert!(!attachment.dir);
    let img = block_on(save_attachment(n, "resim.png".into(), B64.encode([1u8, 2, 3]))).unwrap();
    assert_eq!(img, t.s("notlar/ekler/resim.png"));
    assert_eq!(fs::read(img).unwrap(), [1, 2, 3]);
}

// ---------- Markdown ----------

#[test]
fn render_md_features() {
    let h = block_on(render_md("# Başlık\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] bitti\n\n~~sil~~\n".into()));
    assert!(h.contains("<h1>Başlık</h1>"), "{h}");
    assert!(h.contains("<table>"), "{h}");
    assert!(h.contains("checkbox"), "{h}");
    assert!(h.contains("<del>sil</del>"), "{h}");
}

#[test]
fn render_md_has_no_setext_headings() {
    let h = block_on(render_md("Paragraf\n---\n".into()));
    assert_eq!(h, "<p>Paragraf</p>\n<hr />\n");
    let h = block_on(render_md("Paragraf\n===\n".into()));
    assert!(!h.contains("<h1"), "{h}");
    assert!(h.contains("Paragraf") && h.contains("==="), "{h}");
    let h = block_on(render_md("> alıntı\n> ---\n".into()));
    assert!(!h.contains("<h2"), "{h}");
    assert!(h.contains("<hr />"), "{h}");
    // #etiket başlık değil, "# " başlık
    assert!(is_atx("# a") && is_atx("###") && !is_atx("#etiket") && !is_atx("####### yedi"));
}

// ---------- Word ----------

fn make_docx(t: &Tmp, files: &[(&str, &[u8])]) -> String {
    use zip::write::SimpleFileOptions;
    let p = t.p("belge.docx");
    let mut z = zip::ZipWriter::new(File::create(&p).unwrap());
    for (name, data) in files {
        z.start_file(*name, SimpleFileOptions::default()).unwrap();
        z.write_all(data).unwrap();
    }
    z.finish().unwrap();
    s(&p)
}

const W: &str = r#"xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006""#;

#[test]
fn docx_to_html_basics() {
    let t = Tmp::new();
    let doc = format!(
        r#"<w:document {W}><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Başlık &amp; alt</w:t></w:r></w:p>
<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>kalın</w:t></w:r><w:r><w:rPr><w:i/><w:b w:val="0"/></w:rPr><w:t xml:space="preserve"> italik</w:t></w:r><w:r><w:t>&lt;x&gt;</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>bir</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>iki</w:t></w:r></w:p>
<w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="2"/></w:numPr></w:pPr><w:r><w:t>madde</w:t></w:r></w:p>
<w:p><w:r><w:t>son</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>hücre</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><w:drawing><a:blip r:embed="rId9"/></w:drawing></w:r></w:p>
<w:p><w:r><mc:AlternateContent><mc:Choice><w:p><w:r><w:t>kutu</w:t></w:r></w:p></mc:Choice><mc:Fallback><w:p><w:r><w:t>kutu</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent><w:t>dış</w:t></w:r></w:p>
</w:body></w:document>"#
    );
    let numbering = format!(
        r#"<w:numbering {W}>
<w:abstractNum w:abstractNumId="5"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>
<w:abstractNum w:abstractNumId="6"><w:lvl w:ilvl="1"><w:numFmt w:val="lowerRoman"/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="5"/></w:num>
<w:num w:numId="2"><w:abstractNumId w:val="6"/></w:num>
</w:numbering>"#
    );
    let rels = r#"<Relationships><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/r.png"/></Relationships>"#;
    let root_rels = r#"<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
    let p = make_docx(&t, &[
        ("_rels/.rels", root_rels.as_bytes()),
        ("word/document.xml", doc.as_bytes()),
        ("word/_rels/document.xml.rels", rels.as_bytes()),
        ("word/numbering.xml", numbering.as_bytes()),
        ("word/media/r.png", &[0x89, b'P', b'N', b'G']),
    ]);
    let h = block_on(read_docx(p)).unwrap();
    assert!(h.starts_with("<h1>Başlık &amp; alt</h1>"), "{h}");
    assert!(h.contains("<p><b>kalın</b><i> italik</i>&lt;x&gt;</p>"), "{h}");
    assert!(h.contains("<ol><li>bir</li><li>iki<ol type=\"i\"><li>madde</li></ol></li></ol><p>son</p>"), "{h}");
    assert!(h.contains("<table><tr><td><p>hücre</p></td></tr></table>"), "{h}");
    assert!(h.contains(&format!("<img src=\"data:image/png;base64,{}\">", B64.encode([0x89, b'P', b'N', b'G']))), "{h}");
    // metin kutusu bir kez, dış paragraftan sonra
    assert_eq!(h.matches("kutu").count(), 1, "{h}");
    assert!(h.ends_with("<p>dış</p><p>kutu</p>"), "{h}");
}

#[test]
fn docx_rejects_non_zip() {
    let t = Tmp::new();
    let p = t.write("eski.docx", "bu bir doc değil");
    assert!(block_on(read_docx(p)).unwrap_err().contains(".doc desteklenmez"));
}

// ---------- tablolar ----------

#[test]
fn collect_cells_offsets_and_caps() {
    use calamine::Data;
    let mut cells = vec![
        (3u32, 1u32, Data::String("b".into())),
        (3, 0, Data::Float(1.5)),
        (4, 2, Data::Empty),
        (5, 2, Data::Int(7)),
    ]
    .into_iter();
    let (rows, row0, more) = collect_cells(|| Ok(cells.next())).unwrap();
    assert_eq!(row0, 3);
    assert_eq!(more, 0);
    assert_eq!(rows, vec![vec!["1.5".to_string(), "b".into()], vec![], vec!["".into(), "".into(), "7".into()]]);

    let mut i = 0u32;
    let (rows, _, more) = collect_cells(|| {
        i += 1;
        Ok((i <= MAX_ROWS as u32 + 10).then(|| (i, 0, Data::Int(i as i64))))
    })
    .unwrap();
    assert_eq!(rows.len(), MAX_ROWS);
    assert_eq!(more, 10);
}

// ---------- tüm notlarda arama ----------

fn search(paths: &[String], terms: &[&str], not: &[&str], re: Option<&str>) -> R<Vec<Hit>> {
    let v = |x: &[&str]| x.iter().map(|s| s.to_string()).collect();
    block_on(search_all(paths.to_vec(), v(terms), v(not), re.map(Into::into)))
}

#[test]
fn search_terms_are_anded_per_file_and_case_folded() {
    let t = Tmp::new();
    let a = t.write("a.md", "IĞDIR ve elma\nikinci satır armut\n");
    let b = t.write("b.txt", "yalnız elma\n");
    let c = t.write("c.pdf", "elma armut");
    let paths = vec![a.clone(), b.clone(), c];
    let hits = search(&paths, &["elma", "armut"], &[], None).unwrap();
    assert_eq!(hits.iter().map(|h| (h.path.as_str(), h.line)).collect::<Vec<_>>(), [(a.as_str(), 1), (a.as_str(), 2)]);
    let hits = search(&paths, &["ığdır"], &[], None).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].m, "IĞDIR");
    assert_eq!(hits[0].marks, [[0, 5]]);
    assert_eq!(search(&paths, &["elma"], &["armut"], None).unwrap().iter().map(|h| &h.path).collect::<Vec<_>>(), [&b]);
    assert!(search(&paths, &[], &[], None).unwrap().is_empty());
}

#[test]
fn search_marks_are_utf16_offsets() {
    let t = Tmp::new();
    let p = t.write("emoji.md", "😀😀 şey bul\n");
    let hits = search(&[p], &["bul"], &[], None).unwrap();
    // 😀 JS'te 2 birim: "😀😀 şey " = 4 + 5 = 9
    assert_eq!(hits[0].marks, [[9, 12]]);
}

#[test]
fn search_regex_and_errors() {
    let t = Tmp::new();
    let p = t.write("r.md", "sipariş 1234\nsipariş yok\n");
    let hits = search(&[p.clone()], &[], &[], Some(r"\d{4}")).unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].m, "1234");
    assert!(search(&[p], &[], &[], Some("(")).unwrap_err().contains("Geçersiz"));
}

#[test]
fn search_sees_changes_after_cache() {
    let t = Tmp::new();
    let p = t.write("d.md", "eski\n");
    assert_eq!(search(&[p.clone()], &["eski"], &[], None).unwrap().len(), 1);
    fs::write(&p, "yepyeni içerik\n").unwrap(); // boyut değişti → önbellek geçersiz
    assert!(search(&[p.clone()], &["eski"], &[], None).unwrap().is_empty());
    assert_eq!(search(&[p], &["yepyeni"], &[], None).unwrap().len(), 1);
}

#[test]
fn search_snippet_is_trimmed_around_match() {
    let t = Tmp::new();
    let line = format!("{}HEDEF{}", "a".repeat(100), "b".repeat(200));
    let p = t.write("uzun.md", &line);
    let h = &search(&[p], &["hedef"], &[], None).unwrap()[0];
    assert!(h.text.starts_with('…') && h.text.ends_with('…'));
    let [s0, e0] = h.marks[0];
    let u: Vec<u16> = h.text.encode_utf16().collect();
    assert_eq!(String::from_utf16(&u[s0..e0]).unwrap(), "HEDEF");
}

// ---------- video sunucusu ----------

fn http(addr: std::net::SocketAddr, req: &str) -> (String, Vec<u8>) {
    let mut c = std::net::TcpStream::connect(addr).unwrap();
    c.write_all(req.as_bytes()).unwrap();
    let mut r = BufReader::new(c);
    let mut head = String::new();
    let mut len = 0usize;
    loop {
        let mut l = String::new();
        r.read_line(&mut l).unwrap();
        if let Some(v) = l.to_ascii_lowercase().strip_prefix("content-length:") {
            len = v.trim().parse().unwrap();
        }
        head.push_str(&l);
        if l == "\r\n" {
            break;
        }
    }
    let mut body = vec![0; len];
    if !req.starts_with("HEAD") {
        r.read_exact(&mut body).unwrap();
    }
    (head, body)
}

#[test]
fn media_server_ranges_and_refusals() {
    let t = Tmp::new();
    let video = t.write("klip 1.mp4", b"0123456789");
    t.write("gizli.md", "sır");
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    std::thread::spawn(move || {
        for st in listener.incoming().flatten() {
            std::thread::spawn(move || serve_media(st, "/anahtar/"));
        }
    });
    let path = video.trim_start_matches('/').replace(' ', "%20");
    let get = |extra: &str, target: &str| http(addr, &format!("GET {target} HTTP/1.1\r\nHost: x\r\n{extra}\r\n"));

    let (h, b) = get("", &format!("/anahtar/{path}"));
    assert!(h.starts_with("HTTP/1.1 200"), "{h}");
    assert!(h.contains("Content-Type: video/mp4"), "{h}");
    assert_eq!(b, b"0123456789");

    let (h, b) = get("Range: bytes=2-4\r\n", &format!("/anahtar/{path}"));
    assert!(h.starts_with("HTTP/1.1 206") && h.contains("Content-Range: bytes 2-4/10"), "{h}");
    assert_eq!(b, b"234");
    assert_eq!(get("Range: bytes=7-\r\n", &format!("/anahtar/{path}")).1, b"789");
    assert_eq!(get("Range: bytes=-3\r\n", &format!("/anahtar/{path}")).1, b"789");
    assert!(get("Range: bytes=20-30\r\n", &format!("/anahtar/{path}")).0.starts_with("HTTP/1.1 416"));

    // yanlış anahtar, video olmayan dosya, olmayan dosya
    assert!(get("", &format!("/baska/{path}")).0.starts_with("HTTP/1.1 404"));
    let md = t.s("gizli.md").trim_start_matches('/').to_string();
    assert!(get("", &format!("/anahtar/{md}")).0.starts_with("HTTP/1.1 404"));
    assert!(get("", "/anahtar/yok/yok.mp4").0.starts_with("HTTP/1.1 404"));
    let (h, b) = http(addr, &format!("HEAD /anahtar/{path} HTTP/1.1\r\n\r\n"));
    assert!(h.contains("Content-Length: 10") && b.iter().all(|&x| x == 0));
}

#[test]
fn import_folder_preserves_files_skips_links_and_never_merges() {
    let t = Tmp::new();
    t.write("dış/Alt/İş.md", "yeni");
    t.write("dış/.cop/a.txt", "çöp");
    t.write("notlar/dış/Alt/İş.md", "eski");
    symlink(t.p("notlar"), t.p("dış/bağ")).unwrap();
    let folder = block_on(import_file(t.s("dış"), t.s("notlar"), true)).unwrap();
    assert!(folder.dir);
    assert_eq!(folder.path, t.s("notlar/dış 1"));
    assert_eq!(fs::read_to_string(t.p("notlar/dış 1/Alt/İş.md")).unwrap(), "yeni");
    assert_eq!(fs::read_to_string(t.p("notlar/dış/Alt/İş.md")).unwrap(), "eski");
    assert!(t.p("dış/Alt/İş.md").exists());
    assert!(!t.p("notlar/dış 1/bağ").exists());
    assert!(!t.p("notlar/dış 1/.cop").exists());
    assert!(!t.p("notlar/.not-al-import").exists());
    assert!(block_on(import_file(t.s("dış"), t.s("dış/Alt"), false)).is_err());
    assert!(block_on(import_file(t.s("dış"), t.s("dış"), true)).is_err());
}
