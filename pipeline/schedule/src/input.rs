//! Reading a committed input file that may be stored brotli-compressed.
//!
//! Large inputs are committed as `<name>.br` (the timetable export, the
//! router baseline; `data/INPUTS.sha256` and docs/PIPELINE.md list them).
//! Callers keep naming the plain file: [`read_bytes`] reads `<path>` when it
//! exists and otherwise decompresses `<path>.br`; a path that itself ends in
//! `.br` is decompressed. The bytes returned are the plain file's, so
//! fingerprints and hashes do not depend on how the file is stored.

use crate::Error;
use std::io::Read;
use std::path::{Path, PathBuf};

/// The file a read of `p` opens: `p`, else `p.br` when only that exists.
pub fn stored_path(p: &Path) -> PathBuf {
    if p.exists() {
        return p.to_path_buf();
    }
    let mut br = p.as_os_str().to_owned();
    br.push(".br");
    let br = PathBuf::from(br);
    if br.exists() {
        br
    } else {
        p.to_path_buf()
    }
}

/// The plain bytes of `p` (module header).
pub fn read_bytes(p: &Path) -> Result<Vec<u8>, Error> {
    let f = stored_path(p);
    let raw = std::fs::read(&f).map_err(|e| Error(format!("read {}: {e}", p.display())))?;
    if f.extension().is_some_and(|x| x == "br") {
        let mut out = Vec::new();
        brotli::Decompressor::new(raw.as_slice(), 1 << 16)
            .read_to_end(&mut out)
            .map_err(|e| Error(format!("brotli {}: {e}", f.display())))?;
        Ok(out)
    } else {
        Ok(raw)
    }
}

/// The plain text of `p` (module header).
pub fn read_text(p: &Path) -> Result<String, Error> {
    String::from_utf8(read_bytes(p)?).map_err(|e| Error(format!("utf-8 {}: {e}", p.display())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn reads_plain_then_br_and_fails_on_neither() {
        let dir = std::env::temp_dir().join(format!("crfm-input-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let plain = dir.join("a.json");
        std::fs::write(&plain, "plain").unwrap();
        assert_eq!(read_text(&plain).unwrap(), "plain");

        let packed = dir.join("b.json");
        let mut w = brotli::CompressorWriter::new(
            std::fs::File::create(dir.join("b.json.br")).unwrap(),
            4096,
            9,
            22,
        );
        w.write_all(b"packed").unwrap();
        drop(w);
        assert_eq!(stored_path(&packed), dir.join("b.json.br"));
        assert_eq!(read_text(&packed).unwrap(), "packed");
        assert_eq!(read_text(&dir.join("b.json.br")).unwrap(), "packed");

        let err = read_text(&dir.join("c.json")).unwrap_err();
        assert!(err.0.contains("c.json"), "{err}");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
