// Takvim uyarıları. Planlar kasadaki Takvim.md'de satır satır durur:
//   - 2026-12-17 14:30 Toplantı      - 2026-12-18 Fatura öde  (saatsiz: gün boyu)
//
// systemd kullanıcı zamanlayıcısı 5 dakikada bir `not-al --hatirlat <klasör>` çalıştırır:
// pencere açmaz, bir kez bakar, en fazla bir bildirim gönderir ve çıkar. Döngü, bekleme
// ya da yeniden deneme yoktur; gönderilen uyarı durum dosyasına yazılır, tekrar gelmez.
use super::{atomic_write, decode, e, R};
use chrono::{NaiveDate, NaiveDateTime, NaiveTime, TimeDelta, Timelike};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use tauri::Manager;

pub const FILE: &str = "Takvim.md";
const VAULT: &str = "takvim-kasa"; // uygulama yazar: hangi klasörün takvimi izleniyor
const STATE: &str = "takvim-durum.json"; // yalnız --hatirlat yazar
const UNIT: &str = "not-al-hatirlat";
const STEP: i64 = 5; // zamanlayıcı aralığı (dk)
const EARLY: i64 = 10; // ön uyarı (dk)
const ALL_DAY: (u32, u32) = (9, 0); // saatsiz planların uyarı saati

#[derive(Debug, PartialEq)]
pub struct Plan {
    pub at: NaiveDateTime,
    pub all_day: bool,
    pub text: String,
}

/// ui/lib.js `parsePlans` ile aynı kurallar.
pub fn parse(text: &str) -> Vec<Plan> {
    text.lines().filter_map(parse_line).collect()
}

fn parse_line(line: &str) -> Option<Plan> {
    let rest = line.trim().strip_prefix("- ")?.trim_start();
    let (day, rest) = rest.split_once(char::is_whitespace)?;
    if day.len() != 10 {
        return None;
    }
    let day = NaiveDate::parse_from_str(day, "%Y-%m-%d").ok()?;
    let rest = rest.trim();
    let time = rest.split_once(char::is_whitespace).and_then(|(t, text)| {
        let b = t.as_bytes();
        let shape = b.len() == 5 && b[2] == b':' && [0, 1, 3, 4].iter().all(|&i| b[i].is_ascii_digit());
        let time = shape.then(|| NaiveTime::from_hms_opt(t[..2].parse().ok()?, t[3..].parse().ok()?, 0))??;
        Some((time, text.trim()))
    });
    let (at, all_day, text) = match time {
        Some((t, text)) => (day.and_time(t), false, text),
        None => (day.and_hms_opt(ALL_DAY.0, ALL_DAY.1, 0)?, true, rest),
    };
    (!text.is_empty()).then(|| Plan { at, all_day, text: text.into() })
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
struct State {
    last: Option<NaiveDateTime>,
    sent: Vec<String>, // "2026-12-17T14:30|p|metin" (p: ön uyarı, v: vaktinde)
}

const KEY_TIME: &str = "%Y-%m-%dT%H:%M";

/// Şimdi verilecek uyarılar: (anahtar, bildirim satırı).
fn due(plans: &[Plan], st: &State, now: NaiveDateTime) -> Vec<(String, String)> {
    let first = now - TimeDelta::minutes(STEP);
    // Bilgisayar kapalıyken kaçanlar da gösterilir, ama en çok bir gün geriye.
    let last = st.last.unwrap_or(first).min(now).max(now - TimeDelta::days(1));
    let mut out: Vec<(String, String)> = Vec::new();
    let mut sorted: Vec<&Plan> = plans.iter().collect();
    sorted.sort_by_key(|p| p.at);
    for p in sorted {
        let left = (p.at - now).num_minutes();
        let kind = if (STEP..=EARLY).contains(&left) && !p.all_day {
            'p'
        } else if left < STEP && (left >= 0 || p.at > last) {
            'v'
        } else {
            continue;
        };
        let key = format!("{}|{kind}|{}", p.at.format(KEY_TIME), p.text);
        if st.sent.contains(&key) || out.iter().any(|(k, _)| *k == key) {
            continue;
        }
        let when = match left {
            _ if p.all_day && p.at.date() == now.date() => "Bugün".into(),
            _ if p.all_day => format!("Kaçan plan, {}", p.at.format("%d.%m")),
            1.. => format!("{left} dk sonra, {}", p.at.format("%H:%M")),
            0 => format!("Şimdi, {}", p.at.format("%H:%M")),
            _ if p.at.date() == now.date() => format!("Vakti geçti, {}", p.at.format("%H:%M")),
            _ => format!("Vakti geçti, {}", p.at.format("%d.%m %H:%M")),
        };
        out.push((key, format!("{when}: {}", p.text)));
    }
    out
}

fn save(path: &Path, st: &State) -> R<()> {
    atomic_write(path, &serde_json::to_vec(st).map_err(e)?)
}

/// Tek kontrol. `send(başlık, gövde)` en fazla bir kez çağrılır.
pub fn check(dir: &Path, now: NaiveDateTime, send: impl FnOnce(&str, &str) -> R<()>) -> R<()> {
    let now = now.with_second(0).and_then(|t| t.with_nanosecond(0)).unwrap_or(now);
    let Ok(vault) = fs::read_to_string(dir.join(VAULT)) else { return Ok(()) };
    // Takvim yoksa ya da disk bağlı değilse yapılacak bir şey yok.
    let Ok(bytes) = fs::read(Path::new(&vault).join(FILE)) else { return Ok(()) };
    let path = dir.join(STATE);
    let old: State = fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
    let alerts = due(&parse(&decode(bytes).0), &old, now);

    let keep = (now - TimeDelta::days(2)).format(KEY_TIME).to_string();
    let mut next = State { last: Some(now), sent: old.sent.clone() };
    next.sent.retain(|k| *k > keep);
    next.sent.extend(alerts.iter().map(|(k, _)| k.clone()));
    // Önce kaydet, sonra gönder: kayıt olmazsa bildirim de yok, böylece tekrar edemez.
    save(&path, &next)?;
    if alerts.is_empty() {
        return Ok(());
    }
    const SHOWN: usize = 5;
    let mut lines: Vec<String> = alerts.iter().take(SHOWN).map(|(_, l)| l.clone()).collect();
    if alerts.len() > SHOWN {
        lines.push(format!("… ve {} plan daha", alerts.len() - SHOWN));
    }
    let sent = if lines.len() == 1 { send(&lines[0], "") } else { send(&format!("{} plan", alerts.len()), &lines.join("\n")) };
    if sent.is_err() {
        // Oturum henüz açılmamış olabilir: bir sonraki çalışmada yeniden denensin.
        save(&path, &State { last: Some(old.last.unwrap_or(now - TimeDelta::minutes(STEP))), sent: old.sent })?;
    }
    sent
}

fn notify(title: &str, body: &str) -> R<()> {
    let body = body.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let ok = Command::new("notify-send")
        .args(["-a", "Not Al", "-i", "not-al", "--", title, &body])
        .stdin(Stdio::null())
        .status()
        .map_err(|err| format!("notify-send: {err}"))?
        .success();
    if ok { Ok(()) } else { Err("bildirim gönderilemedi".into()) }
}

/// `not-al --hatirlat <klasör>`
pub fn run(dir: &Path) {
    if let Err(err) = check(dir, chrono::Local::now().naive_local(), notify) {
        eprintln!("not-al hatırlatma: {err}");
    }
}

/// systemd'de tırnaklı bir değişken: \ " % $ kaçırılır.
fn quote(p: &str) -> String {
    let p = p.replace('\\', "\\\\").replace('"', "\\\"").replace('%', "%%").replace('$', "$$");
    format!("\"{p}\"")
}

pub fn units(exe: &str, dir: &str) -> (String, String) {
    let service = format!(
        "[Unit]\nDescription=Not Al takvim uyarıları\nConditionPathExists={}\n\n\
         [Service]\nType=oneshot\nExecStart={} --hatirlat {}\nTimeoutStartSec=20\nNice=10\n",
        exe.replace('%', "%%"),
        quote(exe),
        quote(dir)
    );
    let timer = format!(
        "[Unit]\nDescription=Not Al takvim uyarıları ({STEP} dakikada bir)\n\n\
         [Timer]\nOnCalendar=*:0/{STEP}\nAccuracySec=10s\n\n[Install]\nWantedBy=timers.target\n"
    );
    (service, timer)
}

fn systemctl(args: &[&str]) -> R<()> {
    let out = Command::new("systemctl").arg("--user").args(args).output().map_err(|err| format!("systemctl: {err}"))?;
    if out.status.success() { Ok(()) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
}

/// Kasanın takvimini izlemeye alır ve zamanlayıcıyı kurar. Her açılışta çağrılabilir:
/// birimler zaten aynıysa hiçbir süreç başlatmaz (elle kapatılan zamanlayıcı da kapalı kalır).
#[tauri::command]
pub async fn calendar_setup(app: tauri::AppHandle, root: String) -> R<()> {
    if !Path::new(&root).join(FILE).is_file() {
        return Ok(());
    }
    let dir = app.path().app_data_dir().map_err(e)?;
    fs::create_dir_all(&dir).map_err(e)?;
    let vault = dir.join(VAULT);
    if fs::read_to_string(&vault).ok().as_deref() != Some(&root) {
        atomic_write(&vault, root.as_bytes())?;
    }
    // Testler ve geliştirme sürümü kullanıcının systemd'sine dokunmaz.
    if cfg!(debug_assertions) || std::env::var_os("NOT_AL_VAULT").is_some() {
        return Ok(());
    }
    let exe = match std::env::var_os("APPIMAGE") {
        Some(p) => PathBuf::from(p),
        None => std::env::current_exe().map_err(e)?,
    };
    // Uygulama açıkken güncellendiyse yol "… (deleted)" olur.
    let exe = exe.to_string_lossy().trim_end_matches(" (deleted)").to_string();
    let (service, timer) = units(&exe, &dir.to_string_lossy());
    let unit_dir = app.path().config_dir().map_err(e)?.join("systemd/user");
    let files = [(unit_dir.join(format!("{UNIT}.service")), service), (unit_dir.join(format!("{UNIT}.timer")), timer)];
    if files.iter().all(|(p, t)| fs::read_to_string(p).ok().as_ref() == Some(t)) {
        return Ok(());
    }
    let install = || -> R<()> {
        fs::create_dir_all(&unit_dir).map_err(e)?;
        for (p, t) in &files {
            atomic_write(p, t.as_bytes())?;
        }
        let name = format!("{UNIT}.timer");
        systemctl(&["daemon-reload"])?;
        systemctl(&["enable", &name])?;
        systemctl(&["restart", &name])
    };
    install().inspect_err(|_| {
        // yarım kalmasın: sonraki açılışta yeniden denensin
        for (p, _) in &files {
            let _ = fs::remove_file(p);
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Box_(PathBuf);
    impl Box_ {
        fn new(name: &str, plans: &str) -> Self {
            let p = std::env::temp_dir().join(format!("not-al-takvim-{}-{name}", std::process::id()));
            let _ = fs::remove_dir_all(&p);
            fs::create_dir_all(&p).unwrap();
            fs::write(p.join(VAULT), p.to_str().unwrap()).unwrap();
            let b = Box_(p);
            b.plans(plans);
            b
        }
        fn plans(&self, t: &str) {
            fs::write(self.0.join(FILE), t).unwrap();
        }
        fn tick(&self, now: &str) -> Vec<String> {
            let got = RefCell::new(vec![]);
            check(&self.0, at(now), |t, b| {
                got.borrow_mut().push(if b.is_empty() { t.to_string() } else { format!("{t}\n{b}") });
                Ok(())
            })
            .unwrap();
            got.into_inner()
        }
    }
    impl Drop for Box_ {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn at(s: &str) -> NaiveDateTime {
        NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S")
            .or_else(|_| NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M"))
            .unwrap()
    }

    #[test]
    fn parses_plan_lines_only() {
        let p = parse("# Takvim\n\n- 2026-12-17 14:30 Toplantı\r\n- 2026-12-18 Fatura öde\n- 2026-02-30 yok\n- 2026-12-17 25:00 x\n- 2026-12-17\n- 2026-12-17 14:30\nmetin\n- ığğüş çöğ\n");
        let got: Vec<_> = p.iter().map(|p| (p.at.to_string(), p.all_day, p.text.as_str())).collect();
        assert_eq!(
            got,
            [
                ("2026-12-17 14:30:00".to_string(), false, "Toplantı"),
                ("2026-12-18 09:00:00".to_string(), true, "Fatura öde"),
                ("2026-12-17 09:00:00".to_string(), true, "25:00 x"),
                ("2026-12-17 09:00:00".to_string(), true, "14:30"),
            ]
        );
    }

    #[test]
    fn every_minute_gets_exactly_two_alerts() {
        // Plan hangi dakikada olursa olsun: bir ön uyarı, bir vakit uyarısı, asla tekrar.
        for m in 0..60 {
            let b = Box_::new(&format!("dk{m}"), &format!("- 2026-12-17 14:{m:02} Toplantı\n"));
            let mut got = vec![];
            for t in (0..36).map(|i| at("2026-12-17 13:00:07") + TimeDelta::minutes(i * 5)) {
                for a in b.tick(&t.format("%Y-%m-%d %H:%M:%S").to_string()) {
                    got.push(((at(&format!("2026-12-17 14:{m:02}")) - t.with_second(0).unwrap()).num_minutes(), a));
                }
            }
            assert_eq!(got.len(), 2, "14:{m:02}: {got:?}");
            assert!((5..=10).contains(&got[0].0) && (0..5).contains(&got[1].0), "{got:?}");
        }
    }

    #[test]
    fn wording_and_grouping() {
        let b = Box_::new("metin", "- 2026-12-17 14:30 A\n- 2026-12-17 14:20 B\n- 2026-12-17 14:30 A\n");
        assert_eq!(b.tick("2026-12-17 14:20"), ["2 plan\nŞimdi, 14:20: B\n10 dk sonra, 14:30: A"]);
        assert!(b.tick("2026-12-17 14:20").is_empty());
        assert_eq!(b.tick("2026-12-17 14:30"), ["Şimdi, 14:30: A"]);
        let many: String = (0..50).map(|i| format!("- 2026-12-18 10:00 P{i}\n")).collect();
        b.plans(&many);
        let got = b.tick("2026-12-18 10:00");
        assert_eq!(got.len(), 1);
        assert!(got[0].ends_with("… ve 45 plan daha"));
    }

    #[test]
    fn missed_while_off_is_shown_once_but_old_plans_are_not() {
        let b = Box_::new("kacan", "- 2026-12-17 12:00 Kaçan\n- 2026-12-10 12:00 Eski\n- 2026-12-18 Fatura\n");
        assert!(b.tick("2026-12-17 10:00").is_empty());
        assert_eq!(b.tick("2026-12-17 18:00"), ["Vakti geçti, 12:00: Kaçan"]);
        assert!(b.tick("2026-12-17 18:05").is_empty());
        // geçmişe sonradan eklenen plan uyarı vermez
        b.plans("- 2026-12-17 09:00 Kayıt\n- 2026-12-18 Fatura\n");
        assert!(b.tick("2026-12-17 18:10").is_empty());
        assert_eq!(b.tick("2026-12-18 11:00"), ["Bugün: Fatura"]);
        // bir aydır kapalı: yalnız son bir gün
        b.plans("- 2027-01-05 12:00 Çok eski\n- 2027-01-18 12:00 Dün\n");
        assert_eq!(b.tick("2027-01-19 10:00"), ["Vakti geçti, 18.01 12:00: Dün"]);
    }

    #[test]
    fn clock_back_and_broken_state_do_not_repeat_or_crash() {
        let b = Box_::new("saat", "- 2026-12-17 14:30 A\n");
        assert_eq!(b.tick("2026-12-17 14:30").len(), 1);
        assert!(b.tick("2026-12-17 14:28").is_empty());
        assert!(b.tick("2026-12-17 14:30").is_empty());
        fs::write(b.0.join(STATE), "{bozuk").unwrap();
        assert!(b.tick("2026-12-17 16:00").is_empty());
        fs::remove_file(b.0.join(FILE)).unwrap();
        assert!(b.tick("2026-12-17 16:05").is_empty());
    }

    #[test]
    fn failed_notification_is_retried_next_tick_only_once_per_run() {
        let b = Box_::new("hata", "- 2026-12-17 14:30 A\n");
        let n = std::cell::Cell::new(0);
        let fail = |t: &str| check(&b.0, at(t), |_, _| { n.set(n.get() + 1); Err("yok".into()) });
        assert!(fail("2026-12-17 14:30").is_err());
        assert!(fail("2026-12-17 14:35").is_err());
        assert_eq!(n.get(), 2);
        assert_eq!(b.tick("2026-12-17 14:40"), ["Vakti geçti, 14:30: A"]);
        assert!(b.tick("2026-12-17 14:45").is_empty());
    }

    #[test]
    fn no_notification_when_state_cannot_be_saved() {
        let b = Box_::new("salt", "- 2026-12-17 14:30 A\n");
        fs::create_dir(b.0.join(STATE)).unwrap(); // durum dosyası yazılamaz
        assert!(check(&b.0, at("2026-12-17 14:30"), |_, _| panic!("gönderilmemeli")).is_err());
    }

    #[test]
    fn unit_files_escape_paths() {
        let (s, t) = units("/opt/a b/not-al", "/home/x/%h $y");
        assert!(s.contains("ExecStart=\"/opt/a b/not-al\" --hatirlat \"/home/x/%%h $$y\"\n"));
        assert!(s.contains("Type=oneshot") && !s.contains("Restart"));
        assert!(t.contains("OnCalendar=*:0/5\n"));
    }
}
