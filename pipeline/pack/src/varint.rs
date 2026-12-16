//! Varint streams, the container of the compact pack files (`crfm-flows-1`,
//! `crfm-nindex-1`, `crfm-nentries-1`, `crfm-ntrains-1`):
//!
//! ```text
//! format name   its bytes (UTF-8), no terminator
//! header        a fixed number of varints (the file's own fields)
//! len[n]        varint: the byte length of each stream
//! stream[n]     the streams, back to back
//! ```
//!
//! Every number is an unsigned LEB128 varint; a signed value is zigzag-coded
//! first (`0, -1, 1, -2, ...` as `0, 1, 2, 3, ...`). Each stream holds one
//! kind of value, so similar values sit together and brotli finds them. A
//! reader refuses a varint longer than 64 bits, a read past a stream's end,
//! stream lengths that do not add up to the file, and bytes left over.

/// Zigzag code of a signed value.
pub const fn zigzag(v: i64) -> u64 {
    #[expect(clippy::cast_sign_loss, reason = "zigzag: the bit pattern is the code")]
    let u = ((v << 1) ^ (v >> 63)) as u64;
    u
}

/// The signed value of a zigzag code.
pub const fn unzigzag(u: u64) -> i64 {
    #[expect(
        clippy::cast_possible_wrap,
        reason = "zigzag: the bit pattern is the code"
    )]
    let v = ((u >> 1) as i64) ^ -((u & 1) as i64);
    v
}

/// Append `v` as an unsigned LEB128 varint.
pub fn put_varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        #[expect(clippy::cast_possible_truncation, reason = "the low 7 bits")]
        out.push((v as u8 & 0x7f) | 0x80);
        v >>= 7;
    }
    #[expect(clippy::cast_possible_truncation, reason = "v < 0x80")]
    out.push(v as u8);
}

/// A cursor over one stream that reports reads past its end.
pub struct Cursor<'a> {
    pub b: &'a [u8],
    pub p: usize,
}

impl<'a> Cursor<'a> {
    pub const fn new(b: &'a [u8]) -> Self {
        Cursor { b, p: 0 }
    }
    /// One unsigned varint.
    pub fn u(&mut self) -> Result<u64, String> {
        let mut v = 0u64;
        for shift in (0..64).step_by(7) {
            let b = *self.b.get(self.p).ok_or("a stream ends early")?;
            self.p += 1;
            v |= u64::from(b & 0x7f) << shift;
            if b & 0x80 == 0 {
                return Ok(v);
            }
        }
        Err("a varint is too long".into())
    }
    /// One unsigned varint as a non-negative i64.
    pub fn i(&mut self) -> Result<i64, String> {
        i64::try_from(self.u()?).map_err(|_| "a value is too large".into())
    }
    /// One zigzag-coded signed varint.
    pub fn z(&mut self) -> Result<i64, String> {
        Ok(unzigzag(self.u()?))
    }
    /// One count or index.
    pub fn n(&mut self) -> Result<usize, String> {
        usize::try_from(self.u()?).map_err(|_| "a count is too large".into())
    }
    /// One count, refused above `max` (a corrupt count must not size memory).
    pub fn count(&mut self, max: usize, what: &str) -> Result<usize, String> {
        let n = self.n()?;
        if n > max {
            return Err(format!("{what} {n} is above its bound {max}"));
        }
        Ok(n)
    }
    /// The bytes left.
    pub const fn left(&self) -> usize {
        self.b.len() - self.p
    }
    /// Whether every byte has been read.
    pub const fn done(&self) -> bool {
        self.p == self.b.len()
    }
}

/// Write a file: the format name, the header varints, the stream lengths and
/// the streams.
pub fn write_streams(format: &str, header: &[u64], streams: &[Vec<u8>]) -> Vec<u8> {
    let mut out = format.as_bytes().to_vec();
    for &h in header {
        put_varint(&mut out, h);
    }
    for s in streams {
        put_varint(&mut out, s.len() as u64);
    }
    for s in streams {
        out.extend_from_slice(s);
    }
    out
}

/// Read a file written by [`write_streams`] with `n_header` header varints
/// and `n_streams` streams: the header and one cursor per stream. Refuses
/// another format name and stream lengths that do not cover the file.
pub fn read_streams<'a>(
    bytes: &'a [u8],
    format: &str,
    n_header: usize,
    n_streams: usize,
) -> Result<(Vec<u64>, Vec<Cursor<'a>>), String> {
    let rest = bytes
        .strip_prefix(format.as_bytes())
        .ok_or_else(|| format!("not a {format} file"))?;
    let mut h = Cursor::new(rest);
    let mut header = Vec::with_capacity(n_header);
    for _ in 0..n_header {
        header.push(h.u()?);
    }
    let mut lens = Vec::with_capacity(n_streams);
    for _ in 0..n_streams {
        lens.push(h.n()?);
    }
    let mut body = &rest[h.p..];
    if lens.iter().try_fold(0usize, |a, &l| a.checked_add(l)) != Some(body.len()) {
        return Err(format!(
            "{format}: stream lengths do not add up to the file"
        ));
    }
    let mut c = Vec::with_capacity(n_streams);
    for l in lens {
        let (s, tail) = body.split_at(l);
        c.push(Cursor::new(s));
        body = tail;
    }
    Ok((header, c))
}

/// Refuse a file whose streams were not all read to their end.
pub fn all_read(format: &str, c: &[Cursor]) -> Result<(), String> {
    match c.iter().position(|s| !s.done()) {
        Some(i) => Err(format!("{format}: stream {i} has bytes left over")),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn varints_and_zigzag_round_trip() {
        for v in [
            0i64,
            1,
            -1,
            63,
            -64,
            64,
            1 << 40,
            -(1 << 40),
            i64::MAX,
            i64::MIN,
        ] {
            let mut b = Vec::new();
            put_varint(&mut b, zigzag(v));
            let mut c = Cursor::new(&b);
            assert_eq!(c.z().unwrap(), v);
            assert!(c.done());
        }
    }

    #[test]
    fn streams_round_trip_and_refuse_bad_files() {
        let s = vec![vec![1, 2], vec![], vec![3]];
        let f = write_streams("x-1", &[7, 300], &s);
        let (h, c) = read_streams(&f, "x-1", 2, 3).unwrap();
        assert_eq!(h, [7, 300]);
        assert_eq!(c[0].b, [1, 2]);
        assert!(read_streams(&f, "y-1", 2, 3).is_err());
        assert!(read_streams(&f[..f.len() - 1], "x-1", 2, 3).is_err());
        let mut longer = f.clone();
        longer.push(0);
        assert!(read_streams(&longer, "x-1", 2, 3).is_err());
        let mut c = Cursor::new(&[0xff, 0xff]);
        assert!(c.u().is_err());
        let mut c = Cursor::new(&[0x80; 11]);
        assert!(c.u().is_err());
        let mut c = Cursor::new(&[5]);
        assert!(c.count(4, "n").is_err());
    }
}
