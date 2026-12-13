fn main() {
    #[cfg(windows)]
    {
        println!("cargo:rerun-if-changed=assets/folio.ico");
        winresource::WindowsResource::new()
            .set_icon("assets/folio.ico")
            .set("ProductName", "Folio")
            .set("FileDescription", "Folio")
            .compile()
            .expect("could not embed the icon");
    }
}
