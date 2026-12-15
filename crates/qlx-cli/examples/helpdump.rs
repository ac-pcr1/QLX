fn main() {
    let d = std::env::args().nth(1).unwrap();
    std::fs::write(format!("{d}/r-help.html"), qlx_cli::help::cheat_sheet_html("QLX command line \u{b7} x")).unwrap();
    std::fs::write(format!("{d}/r-help.csv"), qlx_cli::help::catalog_csv()).unwrap();
    std::fs::write(format!("{d}/r-help-take.txt"), qlx_cli::help::help_for("take").unwrap()).unwrap();
    std::fs::write(format!("{d}/r-help-index.txt"), qlx_cli::help::help_for("").unwrap()).unwrap();
}
