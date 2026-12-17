//! The compact track-geometry format: the shared file's polylines
//! (`sections`, `in_sections`, the grey `network`) as three range-coded
//! streams, about half the brotli size of the polyline strings.
//! Every point comes back exactly (the pack's 1e4 integers); the stream
//! layout, model by model, is in `docs/PACK_FORMAT.md` "Compact geometry".
//! The client's decoder is `web/src/lib/pack/geomCodec.ts`; both are held
//! together by the round-trip tests on the committed pack.
//!
//! Integer arithmetic only (no floats anywhere), so the bytes are the same on
//! every platform and the browser's doubles reproduce every step exactly: all
//! intermediate values stay below 2^53 (coordinates are bounded by
//! [`MAX_COORD`], magnitudes by [`MAX_MAG`]).
//!
//! Pieces, each small:
//! - a binary range coder (LZMA's: 11-bit probabilities, adaptation shift 4,
//!   carry propagation through a cache byte) with raw bits for the low bits
//!   of large numbers;
//! - integers as a 5-bit length bucket (a bit tree chosen by a context), the
//!   two bits under the leading one adaptive, the rest raw, then a sign;
//! - points as steps: the axis that moved most in the previous step first,
//!   the other as a residual from the previous step's slope;
//! - shared endpoints as references to known nodes: their rank among the
//!   known nodes near the previous point, nearest first, or by recency;
//! - inbound sections that repeat an outbound one as a reference to it;
//! - the network as walks over arcs (runs between junctions), each arc coded
//!   once and then named by its place among the arcs at the current node.
//!
//! [`encode`] works on any subset of lines (a starter city's sections, say):
//! the streams carry their own counts.
//!
//! Two files, both safetensors containers of `U8` tensors:
//! - the shared file (`atlas-v2-shared.safetensors`, [`encode_shared`]):
//!   `json`, the shared JSON without the geometry strings (`network` holds its
//!   line count, `network_extent` what it covers: [`split_network`]), and the
//!   streams `sec` and `in`;
//! - the network file (`atlas-v2-network.safetensors`, [`encode_network`]):
//!   the grey backdrop as the `net` stream, and its `json`. On its own, so a
//!   starter file does not carry a second copy and the map draws before it.

use crfm_core::polyline::{decode_ints, encode_ints};
use serde_json::{json, Map, Value};
use std::collections::HashMap;

/// `__metadata__.format` of the shared file: this layout and codec. (Layout 1
/// carried the network as a third stream.)
pub const FORMAT: &str = "crfm-geom-2";

/// `__metadata__.format` of the network file.
pub const NET_FORMAT: &str = "crfm-net-1";

/// Every coordinate (1e4 units; longitude, latitude) is below this in
/// magnitude, so a step is below 2^24 and a slope product below 2^49.
pub const MAX_COORD: i64 = 1 << 23;
/// Every coded magnitude is below this (length bucket at most 25).
pub const MAX_MAG: i64 = 1 << 25;
const MAX_BUCKET: u32 = 25;
/// A slope prediction is clamped to a step's range.
const MAX_STEP: i64 = 1 << 24;

/// A point: `[x, y]` = `[longitude, latitude]` in 1e4 units.
pub type Pt = [i32; 2];
/// A polyline.
pub type Line = Vec<Pt>;

/// What the codec reads or writes: the three polyline lists of the shared file.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Geometry {
    pub sections: Vec<Line>,
    pub in_sections: Vec<Line>,
    pub network: Vec<Line>,
}

/// The three streams.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Streams {
    pub sec: Vec<u8>,
    pub inb: Vec<u8>,
    pub net: Vec<u8>,
}

type Res<T> = Result<T, String>;

fn bad<T>(what: &str) -> Res<T> {
    Err(format!("{FORMAT}: {what}"))
}

/* ---------------- range coder ---------------- */

const TOP: u32 = 1 << 24;
const PROB_INIT: u16 = 1024; // one half of 2048
const MOVE_BITS: u32 = 4;

fn probs(n: usize) -> Vec<u16> {
    vec![PROB_INIT; n]
}

struct Enc {
    low: u64,
    range: u32,
    cache: u8,
    pending: u64,
    out: Vec<u8>,
}

impl Enc {
    fn new() -> Self {
        Enc {
            low: 0,
            range: 0xFFFF_FFFF,
            cache: 0,
            pending: 1,
            out: Vec::new(),
        }
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "the carry is bit 32 of `low` and the cache byte bits 24..32: both fit in u8"
    )]
    fn shift_low(&mut self) {
        if self.low < 0xFF00_0000 || self.low >= 1 << 32 {
            let carry = (self.low >> 32) as u8;
            let mut t = self.cache;
            loop {
                self.out.push(t.wrapping_add(carry));
                t = 0xFF;
                self.pending -= 1;
                if self.pending == 0 {
                    break;
                }
            }
            self.cache = ((self.low >> 24) & 0xFF) as u8;
        }
        self.pending += 1;
        self.low = (self.low & 0x00FF_FFFF) << 8;
    }

    fn norm(&mut self) {
        while self.range < TOP {
            self.range <<= 8;
            self.shift_low();
        }
    }

    fn bit(&mut self, p: &mut u16, b: bool) {
        let bound = (self.range >> 11) * u32::from(*p);
        if b {
            self.low += u64::from(bound);
            self.range -= bound;
            *p -= *p >> MOVE_BITS;
        } else {
            self.range = bound;
            *p += (2048 - *p) >> MOVE_BITS;
        }
        self.norm();
    }

    /// The low `n` bits of `v`, at most 8 per coder step, high chunk first.
    fn raw(&mut self, v: u32, mut n: u32) {
        while n > 0 {
            let c = n.min(8);
            n -= c;
            let part = (v >> n) & ((1 << c) - 1);
            self.range >>= c;
            self.low += u64::from(part) * u64::from(self.range);
            self.norm();
        }
    }

    fn finish(mut self) -> Vec<u8> {
        for _ in 0..5 {
            self.shift_low();
        }
        self.out
    }
}

struct Dec<'a> {
    b: &'a [u8],
    p: usize,
    range: u32,
    code: u32,
}

impl<'a> Dec<'a> {
    fn new(b: &'a [u8]) -> Res<Self> {
        if b.len() < 5 || b[0] != 0 {
            return bad("a stream starts with a zero byte and is at least 5 bytes");
        }
        let code = u32::from_be_bytes([b[1], b[2], b[3], b[4]]);
        Ok(Dec {
            b,
            p: 5,
            range: 0xFFFF_FFFF,
            code,
        })
    }

    fn norm(&mut self) -> Res<()> {
        while self.range < TOP {
            let Some(&x) = self.b.get(self.p) else {
                return bad("stream ends early");
            };
            self.p += 1;
            self.range <<= 8;
            self.code = (self.code << 8) | u32::from(x);
        }
        Ok(())
    }

    fn bit(&mut self, p: &mut u16) -> Res<bool> {
        let bound = (self.range >> 11) * u32::from(*p);
        let b = if self.code < bound {
            self.range = bound;
            *p += (2048 - *p) >> MOVE_BITS;
            false
        } else {
            self.code -= bound;
            self.range -= bound;
            *p -= *p >> MOVE_BITS;
            true
        };
        self.norm()?;
        Ok(b)
    }

    fn raw(&mut self, mut n: u32) -> Res<u32> {
        let mut v = 0;
        while n > 0 {
            let c = n.min(8);
            n -= c;
            self.range >>= c;
            let part = self.code / self.range;
            if part >= 1 << c {
                return bad("raw bits out of range");
            }
            self.code -= part * self.range;
            v = (v << c) | part;
            self.norm()?;
        }
        Ok(v)
    }

    /// A stream is read to its last byte, no further.
    fn finish(&self) -> Res<()> {
        if self.p == self.b.len() {
            Ok(())
        } else {
            bad("trailing bytes after the stream")
        }
    }
}

/* ---------------- integers ---------------- */

fn bitlen(a: u64) -> u32 {
    64 - a.leading_zeros()
}

/// An adaptive integer model: `nctx` bucket trees, one set of mantissa
/// probabilities, `nsign` sign contexts.
struct Ints {
    tree: Vec<u16>,
    man: Vec<u16>,
    sign: Vec<u16>,
}

impl Ints {
    fn new(nctx: usize, nsign: usize) -> Self {
        Ints {
            tree: probs(nctx * 32),
            man: probs(32 * 4),
            sign: probs(nsign.max(1)),
        }
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "a < MAX_MAG = 2^25, so its bit length and low bits fit in u32"
    )]
    fn enc_u(&mut self, e: &mut Enc, a: u64, ctx: usize) -> Res<()> {
        if a >= MAX_MAG as u64 {
            return bad("value too large");
        }
        let b = bitlen(a);
        let mut m = 1usize;
        for k in (0..5).rev() {
            let x = (b >> k) & 1;
            e.bit(&mut self.tree[ctx * 32 + m], x == 1);
            m = m * 2 + x as usize;
        }
        if b >= 2 {
            let nb = b - 1;
            let na = nb.min(2);
            let mut mi = 1usize;
            for k in (nb - na..nb).rev() {
                let x = (a >> k) & 1;
                e.bit(&mut self.man[b as usize * 4 + mi], x == 1);
                mi = mi * 2 + x as usize;
            }
            if nb > na {
                let n = nb - na;
                e.raw((a & ((1 << n) - 1)) as u32, n);
            }
        }
        Ok(())
    }

    fn enc_i(&mut self, e: &mut Enc, v: i64, ctx: usize, sctx: usize) -> Res<()> {
        self.enc_u(e, v.unsigned_abs(), ctx)?;
        if v != 0 {
            e.bit(&mut self.sign[sctx], v < 0);
        }
        Ok(())
    }

    fn dec_u(&mut self, d: &mut Dec, ctx: usize) -> Res<u64> {
        let mut m = 1usize;
        for _ in 0..5 {
            m = m * 2 + usize::from(d.bit(&mut self.tree[ctx * 32 + m])?);
        }
        let b = m - 32;
        if b == 0 {
            return Ok(0);
        }
        if b > MAX_BUCKET as usize {
            return bad("value too large");
        }
        let mut a = 1u64;
        if b >= 2 {
            let nb = b - 1;
            let na = nb.min(2);
            let mut mi = 1usize;
            for _ in 0..na {
                let x = d.bit(&mut self.man[b * 4 + mi])?;
                mi = mi * 2 + usize::from(x);
                a = a * 2 + u64::from(x);
            }
            if nb > na {
                #[expect(
                    clippy::cast_possible_truncation,
                    reason = "nb - na <= 23: the bucket is at most 25"
                )]
                let n = (nb - na) as u32;
                a = (a << n) | u64::from(d.raw(n)?);
            }
        }
        Ok(a)
    }

    #[expect(clippy::cast_possible_wrap, reason = "dec_u returns less than 2^25")]
    fn dec_i(&mut self, d: &mut Dec, ctx: usize, sctx: usize) -> Res<i64> {
        let a = self.dec_u(d, ctx)? as i64;
        Ok(if a != 0 && d.bit(&mut self.sign[sctx])? {
            -a
        } else {
            a
        })
    }
}

/// A count or index as a coded value.
fn idx(v: u64) -> Res<usize> {
    usize::try_from(v).or_else(|_| bad("index too large"))
}

/* ---------------- steps ---------------- */

/// Context of a step component: its bit length, capped at 15.
fn cx(v: i64) -> usize {
    (bitlen(v.unsigned_abs()) as usize).min(15)
}

/// Sign class: 0 zero, 1 positive, 2 negative.
fn sg(v: i64) -> usize {
    match v.signum() {
        1 => 1,
        -1 => 2,
        _ => 0,
    }
}

/// `n / d` rounded half up (JavaScript `Math.round(n / d)`), `d != 0`.
fn round_div(n: i64, d: i64) -> i64 {
    let (n, d) = if d < 0 { (-n, -d) } else { (n, d) };
    (2 * n + d).div_euclid(2 * d)
}

/// The steps between points: the main axis (the one that moved most in the
/// previous step) first, the other as a residual from the previous slope.
struct Steps {
    a: Ints,
    b: Ints,
}

impl Steps {
    fn new() -> Self {
        Steps {
            a: Ints::new(256, 9),
            b: Ints::new(256, 27),
        }
    }

    /// (main, other, previous main, previous other, swapped)
    fn axes(prev: [i64; 2]) -> (i64, i64, bool) {
        let sw = prev[1].abs() > prev[0].abs();
        if sw {
            (prev[1], prev[0], true)
        } else {
            (prev[0], prev[1], false)
        }
    }

    fn predict(a: i64, pa: i64, pb: i64) -> i64 {
        if pa == 0 {
            0
        } else {
            round_div(a * pb, pa).clamp(-MAX_STEP, MAX_STEP)
        }
    }

    fn enc(&mut self, e: &mut Enc, d: [i64; 2], prev: [i64; 2]) -> Res<()> {
        let (pa, pb, sw) = Self::axes(prev);
        let (a, b) = if sw { (d[1], d[0]) } else { (d[0], d[1]) };
        self.a
            .enc_i(e, a, cx(pa) * 16 + cx(pb), sg(pa) * 3 + sg(pb))?;
        let pr = Self::predict(a, pa, pb);
        self.b.enc_i(
            e,
            b - pr,
            cx(a) * 16 + cx(pb),
            sg(pb) * 9 + sg(a) * 3 + sg(pa),
        )
    }

    fn dec(&mut self, d: &mut Dec, prev: [i64; 2]) -> Res<[i64; 2]> {
        let (pa, pb, sw) = Self::axes(prev);
        let a = self.a.dec_i(d, cx(pa) * 16 + cx(pb), sg(pa) * 3 + sg(pb))?;
        let pr = Self::predict(a, pa, pb);
        let b = self
            .b
            .dec_i(d, cx(a) * 16 + cx(pb), sg(pb) * 9 + sg(a) * 3 + sg(pa))?
            + pr;
        Ok(if sw { [b, a] } else { [a, b] })
    }
}

/* ---------------- known nodes ---------------- */

/// The line ends seen so far, in order of first sight, on a grid of
/// `2^shift` cells for the "nearest first" order.
struct Nodes {
    shift: u32,
    x: Vec<i64>,
    y: Vec<i64>,
    cells: HashMap<(i64, i64), Vec<usize>>,
    at: HashMap<(i64, i64), usize>,
}

/// References look this many cells around the previous point.
const RING: i64 = 4;

impl Nodes {
    fn new(shift: u32) -> Self {
        Nodes {
            shift,
            x: Vec::new(),
            y: Vec::new(),
            cells: HashMap::new(),
            at: HashMap::new(),
        }
    }

    fn len(&self) -> usize {
        self.x.len()
    }

    fn add(&mut self, p: [i64; 2]) -> usize {
        let i = self.x.len();
        self.x.push(p[0]);
        self.y.push(p[1]);
        self.cells
            .entry((p[0] >> self.shift, p[1] >> self.shift))
            .or_default()
            .push(i);
        self.at.insert((p[0], p[1]), i);
        i
    }

    fn find(&self, p: [i64; 2]) -> Option<usize> {
        self.at.get(&(p[0], p[1])).copied()
    }

    fn pt(&self, i: usize) -> [i64; 2] {
        [self.x[i], self.y[i]]
    }

    /// The known nodes within `RING` cells' width of `p` (squared distance at
    /// most `(RING << shift)^2`), nearest first, ties by index.
    fn disk(&self, p: [i64; 2]) -> Vec<usize> {
        let (cx, cy) = (p[0] >> self.shift, p[1] >> self.shift);
        let lim = (RING << self.shift) * (RING << self.shift);
        let mut found: Vec<(i64, usize)> = Vec::new();
        for i in cx - RING..=cx + RING {
            for j in cy - RING..=cy + RING {
                for &n in self.cells.get(&(i, j)).map_or(&[][..], Vec::as_slice) {
                    let (dx, dy) = (self.x[n] - p[0], self.y[n] - p[1]);
                    let d = dx * dx + dy * dy;
                    if d <= lim {
                        found.push((d, n));
                    }
                }
            }
        }
        found.sort_unstable();
        found.into_iter().map(|(_, n)| n).collect()
    }
}

/// The reference models: 0 = a new node, 1 = by recency (then `esc`), r >= 2
/// = the (r - 2)-th node of the disk around the previous point.
struct Refs {
    r: Ints,
    esc: Ints,
}

impl Refs {
    fn new() -> Self {
        Refs {
            r: Ints::new(4, 0),
            esc: Ints::new(1, 0),
        }
    }

    fn put_new(&mut self, e: &mut Enc, ctx: usize) -> Res<()> {
        self.r.enc_u(e, 0, ctx)
    }

    fn put(&mut self, e: &mut Enc, n: &Nodes, ctx: usize, from: [i64; 2], t: usize) -> Res<()> {
        match n.disk(from).iter().position(|&k| k == t) {
            Some(k) => self.r.enc_u(e, k as u64 + 2, ctx),
            None => {
                self.r.enc_u(e, 1, ctx)?;
                self.esc.enc_u(e, (n.len() - 1 - t) as u64, 0)
            }
        }
    }

    /// `None` for a new node, else the known node.
    fn get(&mut self, d: &mut Dec, n: &Nodes, ctx: usize, from: [i64; 2]) -> Res<Option<usize>> {
        match idx(self.r.dec_u(d, ctx)?)? {
            0 => Ok(None),
            1 => {
                let back = idx(self.esc.dec_u(d, 0)?)?;
                if back >= n.len() {
                    return bad("node reference past the first node");
                }
                Ok(Some(n.len() - 1 - back))
            }
            r => match n.disk(from).get(r - 2) {
                Some(&k) => Ok(Some(k)),
                None => bad("node reference outside its disk"),
            },
        }
    }
}

fn check_pt(p: [i64; 2]) -> Res<[i64; 2]> {
    if p[0].abs() < MAX_COORD && p[1].abs() < MAX_COORD {
        Ok(p)
    } else {
        bad("coordinate out of range")
    }
}

fn sub(a: [i64; 2], b: [i64; 2]) -> [i64; 2] {
    [a[0] - b[0], a[1] - b[1]]
}

fn add(a: [i64; 2], b: [i64; 2]) -> [i64; 2] {
    [a[0] + b[0], a[1] + b[1]]
}

fn wide(p: Pt) -> [i64; 2] {
    [i64::from(p[0]), i64::from(p[1])]
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "every decoded point passed check_pt, so it fits in i32"
)]
fn narrow(p: [i64; 2]) -> Pt {
    [p[0] as i32, p[1] as i32]
}

/* ---------------- lines: sections and new inbound lines ---------------- */

/// The state the sections and the inbound sections share (nodes, models and
/// the last point), so an inbound line can reference an outbound end.
struct LineCoder {
    nodes: Nodes,
    m: Ints,
    refs: Refs,
    st: Ints,
    steps: Steps,
    last: [i64; 2],
    prev_m: u64,
}

impl LineCoder {
    fn new() -> Self {
        LineCoder {
            nodes: Nodes::new(9),
            m: Ints::new(16, 0),
            refs: Refs::new(),
            st: Ints::new(2, 2),
            steps: Steps::new(),
            last: [0, 0],
            prev_m: 0,
        }
    }

    fn m_ctx(&self) -> usize {
        cx(i64::try_from(self.prev_m).unwrap_or(i64::MAX).min(MAX_MAG))
    }

    fn enc(&mut self, e: &mut Enc, line: &[Pt]) -> Res<()> {
        let p: Vec<[i64; 2]> = line
            .iter()
            .map(|&q| check_pt(wide(q)))
            .collect::<Res<_>>()?;
        let m = p.len();
        self.m.enc_u(e, m as u64, self.m_ctx())?;
        self.prev_m = m as u64;
        if m == 0 {
            return Ok(());
        }
        match self.nodes.find(p[0]) {
            Some(i) => self.refs.put(e, &self.nodes, 0, self.last, i)?,
            None => {
                self.refs.put_new(e, 0)?;
                let d = sub(p[0], self.last);
                self.st.enc_i(e, d[0], 0, 0)?;
                self.st.enc_i(e, d[1], 1, 1)?;
                self.nodes.add(p[0]);
            }
        }
        let mut prev = [0, 0];
        for j in 1..m.saturating_sub(1) {
            let d = sub(p[j], p[j - 1]);
            self.steps.enc(e, d, prev)?;
            prev = d;
        }
        if m > 1 {
            let ctx = if m == 2 { 1 } else { 2 };
            match self.nodes.find(p[m - 1]) {
                Some(i) => self.refs.put(e, &self.nodes, ctx, p[m - 2], i)?,
                None => {
                    self.refs.put_new(e, ctx)?;
                    self.steps.enc(e, sub(p[m - 1], p[m - 2]), prev)?;
                    self.nodes.add(p[m - 1]);
                }
            }
        }
        self.last = p[m - 1];
        Ok(())
    }

    fn dec(&mut self, d: &mut Dec) -> Res<Line> {
        let m = idx(self.m.dec_u(d, self.m_ctx())?)?;
        self.prev_m = m as u64;
        let mut out = Vec::new();
        if m == 0 {
            return Ok(out);
        }
        let mut cur = match self.refs.get(d, &self.nodes, 0, self.last)? {
            Some(i) => self.nodes.pt(i),
            None => {
                let dx = self.st.dec_i(d, 0, 0)?;
                let dy = self.st.dec_i(d, 1, 1)?;
                let p = check_pt(add(self.last, [dx, dy]))?;
                self.nodes.add(p);
                p
            }
        };
        out.push(narrow(cur));
        let mut prev = [0, 0];
        for _ in 1..m.saturating_sub(1) {
            prev = self.steps.dec(d, prev)?;
            cur = check_pt(add(cur, prev))?;
            out.push(narrow(cur));
        }
        if m > 1 {
            let ctx = if m == 2 { 1 } else { 2 };
            cur = match self.refs.get(d, &self.nodes, ctx, cur)? {
                Some(i) => self.nodes.pt(i),
                None => {
                    let step = self.steps.dec(d, prev)?;
                    let p = check_pt(add(cur, step))?;
                    self.nodes.add(p);
                    p
                }
            };
            out.push(narrow(cur));
        }
        self.last = cur;
        Ok(out)
    }
}

/// Inbound sections: a step through the outbound list to an identical
/// polyline, or a new line on the shared line state.
struct Inbound {
    kind: Vec<u16>,
    delta: Ints,
    prev: i64,
    prev_d: i64,
}

impl Inbound {
    fn new() -> Self {
        Inbound {
            kind: probs(1),
            delta: Ints::new(3, 3),
            prev: -1,
            prev_d: 0,
        }
    }
}

/* ---------------- network: walks over arcs ---------------- */

/// The network's models and graph: nodes (junctions and ends), arcs, and per
/// node the arcs that touch it as `(arc, reversed, other end)`, in order.
struct Net {
    nodes: Nodes,
    arcs: Vec<Vec<[i64; 2]>>,
    inc: Vec<Vec<(usize, bool, usize)>>,
    k: Ints,
    new_arc: Vec<u16>,
    choice: Ints,
    refs: Refs,
    st: Ints,
    m: Ints,
    steps: Steps,
    last: [i64; 2],
}

impl Net {
    fn new() -> Self {
        Net {
            nodes: Nodes::new(7),
            arcs: Vec::new(),
            inc: Vec::new(),
            k: Ints::new(1, 0),
            new_arc: probs(32),
            choice: Ints::new(16, 0),
            refs: Refs::new(),
            st: Ints::new(2, 2),
            m: Ints::new(1, 0),
            steps: Steps::new(),
            last: [0, 0],
        }
    }

    fn add_node(&mut self, p: [i64; 2]) -> usize {
        self.inc.push(Vec::new());
        self.nodes.add(p)
    }

    fn link(&mut self, arc: Vec<[i64; 2]>, from: usize, to: usize) {
        let id = self.arcs.len();
        self.arcs.push(arc);
        self.inc[from].push((id, false, to));
        self.inc[to].push((id, true, from));
    }

    /// Context of the "is this a new arc" bit and of the choice among `nc` arcs.
    fn nc(&self, at: usize) -> usize {
        self.inc[at].len().min(15)
    }
}

/// The points at which the network's lines split into arcs: every line end,
/// and every point with other than two distinct neighbours.
#[expect(
    clippy::iter_over_hash_type,
    reason = "builds a set of junction points; only membership is read, so the order cannot matter"
)]
fn junctions(lines: &[Vec<[i64; 2]>]) -> std::collections::HashSet<[i64; 2]> {
    let mut adj: HashMap<[i64; 2], std::collections::HashSet<[i64; 2]>> = HashMap::new();
    let mut out = std::collections::HashSet::new();
    for p in lines {
        if let (Some(&a), Some(&b)) = (p.first(), p.last()) {
            out.insert(a);
            out.insert(b);
        }
        for w in p.windows(2) {
            adj.entry(w[0]).or_default().insert(w[1]);
            adj.entry(w[1]).or_default().insert(w[0]);
        }
    }
    for (p, n) in &adj {
        if n.len() != 2 {
            out.insert(*p);
        }
    }
    out
}

/// The greatest common divisor of every coordinate (1 when there are none or
/// all are zero). The network's points lie on a 1e3 grid, so it is 10 today.
/// Below `MAX_COORD`: it divides a nonzero coordinate.
fn grid_div(lines: &[Line]) -> i64 {
    fn gcd(a: i64, b: i64) -> i64 {
        if b == 0 {
            a
        } else {
            gcd(b, a % b)
        }
    }
    let g = lines
        .iter()
        .flatten()
        .flat_map(|p| [i64::from(p[0]).abs(), i64::from(p[1]).abs()])
        .fold(0, gcd);
    g.max(1)
}

/* ---------------- streams ---------------- */

fn enc_sections(e: &mut Enc, lc: &mut LineCoder, lines: &[Line]) -> Res<()> {
    Ints::new(1, 0).enc_u(e, lines.len() as u64, 0)?;
    lines.iter().try_for_each(|l| lc.enc(e, l))
}

fn dec_sections(d: &mut Dec, lc: &mut LineCoder) -> Res<Vec<Line>> {
    let n = idx(Ints::new(1, 0).dec_u(d, 0)?)?;
    (0..n).map(|_| lc.dec(d)).collect()
}

#[expect(
    clippy::cast_possible_wrap,
    reason = "section indices are far below 2^63"
)]
fn enc_inbound(e: &mut Enc, lc: &mut LineCoder, sec: &[Line], ins: &[Line]) -> Res<()> {
    let mut first: HashMap<&[Pt], usize> = HashMap::new();
    for (i, l) in sec.iter().enumerate() {
        first.entry(l.as_slice()).or_insert(i);
    }
    Ints::new(1, 0).enc_u(e, ins.len() as u64, 0)?;
    let mut s = Inbound::new();
    for l in ins {
        match first.get(l.as_slice()) {
            Some(&j) => {
                e.bit(&mut s.kind[0], false);
                let d = j as i64 - s.prev;
                s.delta.enc_i(e, d, sg(s.prev_d), sg(s.prev_d))?;
                s.prev_d = d;
                s.prev = j as i64;
            }
            None => {
                e.bit(&mut s.kind[0], true);
                lc.enc(e, l)?;
            }
        }
    }
    Ok(())
}

fn dec_inbound(d: &mut Dec, lc: &mut LineCoder, sec: &[Line]) -> Res<Vec<Line>> {
    let n = idx(Ints::new(1, 0).dec_u(d, 0)?)?;
    let mut s = Inbound::new();
    let mut out = Vec::new();
    for _ in 0..n {
        if d.bit(&mut s.kind[0])? {
            out.push(lc.dec(d)?);
            continue;
        }
        let k = s.delta.dec_i(d, sg(s.prev_d), sg(s.prev_d))?;
        s.prev_d = k;
        s.prev += k;
        match usize::try_from(s.prev).ok().and_then(|j| sec.get(j)) {
            Some(l) => out.push(l.clone()),
            None => return bad("inbound reference outside the sections"),
        }
    }
    Ok(out)
}

#[expect(clippy::cast_sign_loss, reason = "the divisor is positive (grid_div)")]
fn enc_network(e: &mut Enc, lines: &[Line]) -> Res<()> {
    let div = grid_div(lines);
    let mut head = Ints::new(2, 0);
    head.enc_u(e, div as u64, 0)?;
    head.enc_u(e, lines.len() as u64, 1)?;
    let lines: Vec<Vec<[i64; 2]>> = lines
        .iter()
        .map(|l| {
            l.iter()
                .map(|&p| check_pt(wide(p)).map(|q| [q[0] / div, q[1] / div]))
                .collect()
        })
        .collect::<Res<_>>()?;
    let is_j = junctions(&lines);
    let mut t = Net::new();
    let mut arc_id: HashMap<Vec<[i64; 2]>, usize> = HashMap::new();
    for p in &lines {
        if p.is_empty() {
            t.k.enc_u(e, 0, 0)?;
            continue;
        }
        // the line's arcs: runs from one junction to the next
        let mut seq: Vec<Vec<[i64; 2]>> = Vec::new();
        let mut cur = vec![p[0]];
        for j in 1..p.len() {
            cur.push(p[j]);
            if j == p.len() - 1 || is_j.contains(&p[j]) {
                seq.push(std::mem::replace(&mut cur, vec![p[j]]));
            }
        }
        t.k.enc_u(e, seq.len() as u64 + 1, 0)?;
        let mut at = match t.nodes.find(p[0]) {
            Some(i) => {
                t.refs.put(e, &t.nodes, 0, t.last, i)?;
                i
            }
            None => {
                t.refs.put_new(e, 0)?;
                let d = sub(p[0], t.last);
                t.st.enc_i(e, d[0], 0, 0)?;
                t.st.enc_i(e, d[1], 1, 1)?;
                t.add_node(p[0])
            }
        };
        for (s, a) in seq.into_iter().enumerate() {
            let rev: Vec<[i64; 2]> = a.iter().rev().copied().collect();
            let known = match arc_id.get(&a) {
                Some(&id) => Some((id, false)),
                None => arc_id.get(&rev).map(|&id| (id, true)),
            };
            let nf_ctx = t.nc(at) * 2 + usize::from(s > 0);
            match known {
                Some((id, dir)) => {
                    e.bit(&mut t.new_arc[nf_ctx], false);
                    let ci = t.inc[at]
                        .iter()
                        .position(|c| c.0 == id && c.1 == dir)
                        .ok_or_else(|| format!("{FORMAT}: arc not at its node"))?;
                    let ctx = t.nc(at);
                    t.choice.enc_u(e, ci as u64, ctx)?;
                    at = t.inc[at][ci].2;
                }
                None => {
                    e.bit(&mut t.new_arc[nf_ctx], true);
                    let mi = a.len() - 2;
                    t.m.enc_u(e, mi as u64, 0)?;
                    let mut prev = [0, 0];
                    for j in 1..=mi {
                        let d = sub(a[j], a[j - 1]);
                        t.steps.enc(e, d, prev)?;
                        prev = d;
                    }
                    let (end, q) = (a[a.len() - 1], a[a.len() - 2]);
                    let ctx = if mi == 0 { 1 } else { 2 };
                    let en = match t.nodes.find(end) {
                        Some(i) => {
                            t.refs.put(e, &t.nodes, ctx, q, i)?;
                            i
                        }
                        None => {
                            t.refs.put_new(e, ctx)?;
                            t.steps.enc(e, sub(end, q), prev)?;
                            t.add_node(end)
                        }
                    };
                    arc_id.insert(a.clone(), t.arcs.len());
                    t.link(a, at, en);
                    at = en;
                }
            }
        }
        t.last = t.nodes.pt(at);
    }
    Ok(())
}

fn dec_network(d: &mut Dec) -> Res<Vec<Line>> {
    let mut head = Ints::new(2, 0);
    #[expect(clippy::cast_possible_wrap, reason = "dec_u returns less than 2^25")]
    let div = head.dec_u(d, 0)? as i64;
    if !(1..MAX_COORD).contains(&div) {
        return bad("network grid divisor out of range");
    }
    let n = idx(head.dec_u(d, 1)?)?;
    let mut t = Net::new();
    let mut out = Vec::new();
    for _ in 0..n {
        let k = idx(t.k.dec_u(d, 0)?)?;
        if k == 0 {
            out.push(Vec::new());
            continue;
        }
        let mut at = match t.refs.get(d, &t.nodes, 0, t.last)? {
            Some(i) => i,
            None => {
                let dx = t.st.dec_i(d, 0, 0)?;
                let dy = t.st.dec_i(d, 1, 1)?;
                let p = check_pt(add(t.last, [dx, dy]))?;
                t.add_node(p)
            }
        };
        let mut p = vec![t.nodes.pt(at)];
        for s in 0..k - 1 {
            let nf_ctx = t.nc(at) * 2 + usize::from(s > 0);
            if d.bit(&mut t.new_arc[nf_ctx])? {
                let mi = idx(t.m.dec_u(d, 0)?)?;
                let mut cur = t.nodes.pt(at);
                let mut arc = vec![cur];
                let mut prev = [0, 0];
                for _ in 0..mi {
                    prev = t.steps.dec(d, prev)?;
                    cur = check_pt(add(cur, prev))?;
                    arc.push(cur);
                }
                let ctx = if mi == 0 { 1 } else { 2 };
                let en = match t.refs.get(d, &t.nodes, ctx, cur)? {
                    Some(i) => i,
                    None => {
                        let step = t.steps.dec(d, prev)?;
                        let q = check_pt(add(cur, step))?;
                        t.add_node(q)
                    }
                };
                arc.push(t.nodes.pt(en));
                p.extend_from_slice(&arc[1..]);
                t.link(arc, at, en);
                at = en;
            } else {
                let ctx = t.nc(at);
                let ci = idx(t.choice.dec_u(d, ctx)?)?;
                let Some(&(id, rev, en)) = t.inc[at].get(ci) else {
                    return bad("arc choice past the node's arcs");
                };
                let arc = &t.arcs[id];
                if rev {
                    p.extend(arc.iter().rev().skip(1));
                } else {
                    p.extend(arc.iter().skip(1));
                }
                at = en;
            }
        }
        t.last = t.nodes.pt(at);
        out.push(
            p.into_iter()
                .map(|q| check_pt([q[0] * div, q[1] * div]).map(narrow))
                .collect::<Res<_>>()?,
        );
    }
    Ok(out)
}

/// Encode the three polyline lists (any subset works: each stream carries its
/// own count). Fails on a coordinate outside [`MAX_COORD`].
pub fn encode(g: &Geometry) -> Res<Streams> {
    let mut lc = LineCoder::new();
    let mut e = Enc::new();
    enc_sections(&mut e, &mut lc, &g.sections)?;
    let sec = e.finish();
    let mut e = Enc::new();
    enc_inbound(&mut e, &mut lc, &g.sections, &g.in_sections)?;
    let inb = e.finish();
    let mut e = Enc::new();
    enc_network(&mut e, &g.network)?;
    let net = e.finish();
    Ok(Streams { sec, inb, net })
}

/// Decode the streams. Malformed bytes give an `Err`, never a panic.
pub fn decode(s: &Streams) -> Res<Geometry> {
    let (sections, in_sections) = decode_sections(&s.sec, &s.inb)?;
    let mut d = Dec::new(&s.net)?;
    let network = dec_network(&mut d)?;
    d.finish()?;
    Ok(Geometry {
        sections,
        in_sections,
        network,
    })
}

/// The outbound and inbound sections (they share one model state).
fn decode_sections(sec: &[u8], inb: &[u8]) -> Res<(Vec<Line>, Vec<Line>)> {
    let mut lc = LineCoder::new();
    let mut d = Dec::new(sec)?;
    let sections = dec_sections(&mut d, &mut lc)?;
    d.finish()?;
    let mut d = Dec::new(inb)?;
    let in_sections = dec_inbound(&mut d, &mut lc, &sections)?;
    d.finish()?;
    Ok((sections, in_sections))
}

/* ---------------- the shared file ---------------- */

/// A pack polyline string (1e4, latitude first) as `[lon, lat]` points.
fn from_polyline(s: &str) -> Res<Line> {
    if s.bytes().any(|b| !(63..=126).contains(&b)) {
        return bad("not polyline text");
    }
    decode_ints(s)
        .into_iter()
        .map(
            |[lat, lon]| match (i32::try_from(lon), i32::try_from(lat)) {
                (Ok(x), Ok(y)) => Ok([x, y]),
                _ => bad("coordinate out of range"),
            },
        )
        .collect()
}

/// `[lon, lat]` points as a pack polyline string.
pub fn to_polyline(l: &[Pt]) -> String {
    let ints: Vec<[i64; 2]> = l
        .iter()
        .map(|p| [i64::from(p[1]), i64::from(p[0])])
        .collect();
    encode_ints(&ints)
}

fn strings<'a>(v: &'a Value, what: &str) -> Res<Vec<&'a str>> {
    v.as_array()
        .ok_or_else(|| format!("{FORMAT}: no {what}"))?
        .iter()
        .map(|x| {
            x.as_str()
                .ok_or_else(|| format!("{FORMAT}: {what} is not a string"))
        })
        .collect()
}

/// `[lon0, lat0, lon1, lat1]` (1e4 units) of the points of `lines`; `None`
/// without a point.
fn extent(lines: &[Line]) -> Option<[i32; 4]> {
    lines.iter().flatten().fold(None, |e, &[x, y]| {
        let [x0, y0, x1, y1] = e.unwrap_or([x, y, x, y]);
        Some([x0.min(x), y0.min(y), x1.max(x), y1.max(y)])
    })
}

/// The shared JSON value as the shared file holds it: `network` is its line
/// count, and `network_extent` (`[lon0, lat0, lon1, lat1]`, 1e4 units, null
/// when there is no point) says what it covers, because the map's fitted
/// extent counts it before the network file ([`encode_network`]) has landed.
/// [`join_network`] undoes it.
pub fn split_network(shared: &Value) -> Res<Value> {
    let lines = network_lines(shared)?;
    let mut v = shared.clone();
    let obj = v
        .as_object_mut()
        .ok_or_else(|| format!("{FORMAT}: shared is not an object"))?;
    obj.insert("network".into(), json!(lines.len()));
    obj.insert("network_extent".into(), json!(extent(&lines)));
    Ok(v)
}

/// The full shared JSON value from [`split_network`]'s and the network file.
pub fn join_network(split: &Value, network_file: &[u8]) -> Res<Value> {
    let n = decode_network(network_file)?;
    let mut v = split.clone();
    let obj = v
        .as_object_mut()
        .ok_or_else(|| format!("{FORMAT}: shared is not an object"))?;
    let list = n["network"].clone();
    if obj.get("network").and_then(Value::as_u64) != list.as_array().map(|l| l.len() as u64)
        || n["fmt"] != split["fmt"]
        || n["ferry"] != split["ferry"]["network"]
    {
        return bad("the network file is not this shared file's");
    }
    obj.insert("network".into(), list);
    obj.shift_remove("network_extent");
    Ok(v)
}

fn network_lines(shared: &Value) -> Res<Vec<Line>> {
    strings(&shared["network"], "network")?
        .into_iter()
        .map(from_polyline)
        .collect()
}

/// Encode a shared JSON value's backdrop network into the network file
/// (`atlas-v2-network.safetensors`): the lines as the `net` stream and, in
/// `json`, `fmt` and the network's ferry rows (`ferry.network`), so the file
/// can be drawn on its own. Fails unless it decodes back exactly.
pub fn encode_network(shared: &Value) -> Res<Vec<u8>> {
    let mut e = Enc::new();
    enc_network(&mut e, &network_lines(shared)?)?;
    let net = e.finish();
    let json_bytes =
        serde_json::to_vec(&json!({ "fmt": shared["fmt"], "ferry": shared["ferry"]["network"] }))
            .map_err(|e| e.to_string())?;
    let out = write_container(
        json!({ "format": NET_FORMAT, "pack": "network", "fmt": shared["fmt"].to_string(), "doc": "docs/PACK_FORMAT.md" }),
        &[("json", &json_bytes), ("net", &net)],
    )?;
    if decode_network(&out)?["network"] != shared["network"] {
        return bad("the network file does not decode back to its JSON");
    }
    Ok(out)
}

/// `{"fmt", "ferry", "network"}` of a network file, the lines as polyline strings.
pub fn decode_network(bytes: &[u8]) -> Res<Value> {
    let (_, t) = read_container(bytes, NET_FORMAT)?;
    let get = |k: &str| {
        t.get(k)
            .copied()
            .ok_or_else(|| format!("{NET_FORMAT}: no {k} tensor"))
    };
    let mut v: Value =
        serde_json::from_slice(get("json")?).map_err(|e| format!("{NET_FORMAT}: json: {e}"))?;
    let mut d = Dec::new(get("net")?)?;
    let lines = dec_network(&mut d)?;
    d.finish()?;
    v.as_object_mut()
        .ok_or_else(|| format!("{NET_FORMAT}: json is not an object"))?
        .insert(
            "network".into(),
            lines.iter().map(|l| to_polyline(l)).collect(),
        );
    Ok(v)
}

/// Encode a [`split_network`] value into the shared file: the JSON without
/// `sections[].g` and `in_sections[].g`, plus the two streams. Fails unless
/// the file decodes back to the same JSON text ([`decode_shared`]).
pub fn encode_shared(split: &Value) -> Res<Vec<u8>> {
    if split["network"].as_u64().is_none() {
        return bad("the shared file takes the network's count (split_network)");
    }
    let mut rest = split.clone();
    let mut g = Geometry::default();
    for (key, dst) in [
        ("sections", &mut g.sections),
        ("in_sections", &mut g.in_sections),
    ] {
        let list = rest[key]
            .as_array_mut()
            .ok_or_else(|| format!("{FORMAT}: no {key}"))?;
        for s in list {
            let obj = s
                .as_object_mut()
                .ok_or_else(|| format!("{FORMAT}: a {key} entry is not an object"))?;
            let gs = obj
                .shift_remove("g")
                .and_then(|v| v.as_str().map(String::from))
                .ok_or_else(|| format!("{FORMAT}: a {key} entry has no g"))?;
            dst.push(from_polyline(&gs)?);
        }
    }
    let s = encode(&g)?;
    let json_bytes = serde_json::to_vec(&rest).map_err(|e| e.to_string())?;
    let fmt = split["fmt"].to_string();
    let out = write_container(
        json!({ "format": FORMAT, "pack": "shared", "fmt": fmt, "doc": "docs/PACK_FORMAT.md" }),
        &[("json", &json_bytes), ("sec", &s.sec), ("in", &s.inb)],
    )?;
    let back = decode_shared(&out)?;
    let (a, b) = (
        serde_json::to_string(&back).map_err(|e| e.to_string())?,
        serde_json::to_string(split).map_err(|e| e.to_string())?,
    );
    if a != b {
        return bad("the shared file does not decode back to its JSON");
    }
    Ok(out)
}

/// A safetensors file of `U8` tensors, in the given order, with `meta` as
/// its `__metadata__` (the shared file's container; the starter files use it
/// too, `crate::starter`).
pub fn write_container(meta: Value, tensors: &[(&str, &[u8])]) -> Res<Vec<u8>> {
    let mut header = Map::new();
    header.insert("__metadata__".into(), meta);
    let mut body = Vec::new();
    for (name, bytes) in tensors {
        let begin = body.len();
        body.extend_from_slice(bytes);
        header.insert(
            (*name).into(),
            json!({ "dtype": "U8", "shape": [bytes.len()], "data_offsets": [begin, body.len()] }),
        );
    }
    let mut h = serde_json::to_vec(&Value::Object(header)).map_err(|e| e.to_string())?;
    while !(8 + h.len()).is_multiple_of(8) {
        h.push(b' ');
    }
    let mut out = Vec::with_capacity(8 + h.len() + body.len());
    out.extend((h.len() as u64).to_le_bytes());
    out.extend(&h);
    out.extend(body);
    Ok(out)
}

/// The named `U8` tensors and the metadata of a [`write_container`] file
/// whose `__metadata__.format` is `format`.
pub fn read_container<'a>(
    bytes: &'a [u8],
    format: &str,
) -> Res<(Value, HashMap<String, &'a [u8]>)> {
    let hl = bytes
        .get(..8)
        .map(|b| u64::from_le_bytes(b.try_into().unwrap_or([0; 8])))
        .ok_or_else(|| format!("{format}: too short"))?;
    let hl = usize::try_from(hl).or_else(|_| bad("header too long"))?;
    let end = hl
        .checked_add(8)
        .ok_or_else(|| format!("{format}: header too long"))?;
    let header: Value = serde_json::from_slice(
        bytes
            .get(8..end)
            .ok_or_else(|| format!("{format}: truncated header"))?,
    )
    .map_err(|e| format!("{format}: header: {e}"))?;
    let obj = header
        .as_object()
        .ok_or_else(|| format!("{format}: header is not an object"))?;
    let mut tensors = HashMap::new();
    for (name, t) in obj {
        if name == "__metadata__" {
            continue;
        }
        if t["dtype"] != "U8" {
            return bad("tensor is not U8");
        }
        let o = |i: usize| {
            t["data_offsets"][i]
                .as_u64()
                .and_then(|v| usize::try_from(v).ok())
                .and_then(|v| v.checked_add(end))
        };
        let (Some(b), Some(e)) = (o(0), o(1)) else {
            return bad("bad data_offsets");
        };
        let data = bytes
            .get(b..e)
            .ok_or_else(|| format!("{format}: truncated tensor"))?;
        tensors.insert(name.clone(), data);
    }
    let md = obj.get("__metadata__").cloned().unwrap_or(Value::Null);
    if md["format"] != format {
        return Err(format!("not a {format} file"));
    }
    Ok((md, tensors))
}

/// The [`split_network`] value a shared file was encoded from (each section's `g`
/// first among its keys, as `atlaspack` writes them).
pub fn decode_shared(bytes: &[u8]) -> Res<Value> {
    let (_, t) = read_container(bytes, FORMAT)?;
    let get = |k: &str| {
        t.get(k)
            .copied()
            .ok_or_else(|| format!("{FORMAT}: no {k} tensor"))
    };
    let mut v: Value =
        serde_json::from_slice(get("json")?).map_err(|e| format!("{FORMAT}: json: {e}"))?;
    let (sections, in_sections) = decode_sections(get("sec")?, get("in")?)?;
    for (key, lines) in [("sections", &sections), ("in_sections", &in_sections)] {
        let list = v[key]
            .as_array_mut()
            .ok_or_else(|| format!("{FORMAT}: no {key}"))?;
        if list.len() != lines.len() {
            return bad("geometry count differs from the JSON");
        }
        for (s, l) in list.iter_mut().zip(lines) {
            let obj = s
                .as_object_mut()
                .ok_or_else(|| format!("{FORMAT}: a {key} entry is not an object"))?;
            obj.shift_insert(0, "g".into(), Value::String(to_polyline(l)));
        }
    }
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round_trip(g: &Geometry) -> Streams {
        let s = encode(g).unwrap();
        assert_eq!(&decode(&s).unwrap(), g);
        s
    }

    fn geom(sections: Vec<Line>, in_sections: Vec<Line>, network: Vec<Line>) -> Geometry {
        Geometry {
            sections,
            in_sections,
            network,
        }
    }

    #[test]
    fn empty_lists() {
        round_trip(&Geometry::default());
    }

    #[test]
    fn edge_case_lines() {
        let a = vec![
            [1_130_000, 230_000],
            [1_130_010, 230_005],
            [1_130_030, 230_010],
        ];
        let lines = vec![
            vec![],                                           // empty line
            vec![[1_130_000, 230_000]],                       // single point, a known node
            vec![[1_130_000, 230_000], [1_130_000, 230_000]], // duplicate points
            a.clone(),
            vec![
                [1_130_030, 230_010],
                [1_130_030, 230_010],
                [1_130_030, 230_011],
            ],
            vec![[-1_799_999, -899_999], [1_799_999, 899_999], [0, 0]], // large jumps
            vec![[0, 0], [0, 0]],
            a.iter().rev().copied().collect(), // reversed
            vec![
                [1_100_000, 200_000],
                [1_100_001, 200_000],
                [1_100_000, 200_000],
            ], // closed
            vec![],
        ];
        let ins = vec![
            a,
            vec![],
            vec![[5, 5]],
            lines[5].clone(),
            vec![[1_130_000, 230_000], [1_140_000, 240_000]],
        ];
        round_trip(&geom(lines.clone(), ins, lines));
    }

    #[test]
    fn ferry_like_network_and_grid_divisors() {
        // A strait crossing: one long straight water step between two shore
        // junctions shared by several lines, on a /10 grid.
        let shore_n = [1_101_700, 202_500];
        let shore_s = [1_101_800, 200_300];
        let net = vec![
            vec![[1_101_000, 210_000], [1_101_500, 205_000], shore_n],
            vec![shore_n, shore_s],
            vec![shore_s, [1_102_000, 199_000], [1_103_000, 195_000]],
            vec![[1_103_000, 195_000], [1_102_000, 199_000], shore_s, shore_n],
            vec![[1_101_000, 210_000], [1_101_500, 205_000], shore_n, shore_s],
        ];
        let s = round_trip(&geom(net.clone(), vec![], net.clone()));
        // every coordinate divides by 100: the grid divisor
        let mut d = Dec::new(&s.net).unwrap();
        assert_eq!(Ints::new(2, 0).dec_u(&mut d, 0).unwrap(), 100);
        // odd coordinates: divisor 1
        let mut odd = net;
        odd[0][0] = [1_101_001, 210_000];
        round_trip(&geom(vec![], vec![], odd));
        // one point: the divisor is the gcd of its two coordinates
        round_trip(&geom(vec![], vec![], vec![vec![[1_130_000, 230_000]]]));
        round_trip(&geom(vec![], vec![], vec![vec![[0, 0]], vec![]]));
    }

    #[test]
    fn subsets_decode_on_their_own() {
        let lines: Vec<Line> = (0..50)
            .map(|i| {
                (0..i % 7)
                    .map(|j| [1_000_000 + i * 37 + j * 11, 300_000 - j * 13])
                    .collect()
            })
            .collect();
        round_trip(&geom(
            lines[10..20].to_vec(),
            lines[12..14].to_vec(),
            vec![],
        ));
    }

    /// Random lines anywhere in the coordinate range, with repeats, shared
    /// ends and reversed copies: the extremes of every step and slope.
    #[test]
    fn random_extremes_round_trip() {
        let mut seed = 0x1234_5678_u64;
        let mut rnd = |n: i64| {
            seed = seed
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            #[expect(clippy::cast_possible_wrap, reason = "test noise")]
            let v = (seed >> 33) as i64;
            v % n
        };
        let lim = MAX_COORD - 1;
        let mut lines: Vec<Line> = Vec::new();
        for i in 0..300 {
            let m = rnd(9);
            let mut l: Line = Vec::new();
            for _ in 0..m {
                let p = match rnd(4) {
                    0 => [lim, -lim],
                    1 => [-lim, lim],
                    2 if !l.is_empty() => wide(l[l.len() - 1]),
                    _ => [rnd(2 * lim + 1) - lim, rnd(2 * lim + 1) - lim],
                };
                #[expect(clippy::cast_possible_truncation, reason = "within MAX_COORD")]
                l.push([p[0] as i32, p[1] as i32]);
            }
            if i % 5 == 0 && !lines.is_empty() {
                let k = usize::try_from(rnd(i64::try_from(lines.len()).unwrap())).unwrap();
                l = lines[k].iter().rev().copied().collect();
            }
            lines.push(l);
        }
        round_trip(&geom(lines.clone(), lines[100..].to_vec(), lines));
    }

    #[test]
    fn round_div_is_math_round() {
        for (n, d, r) in [
            (5, 2, 3),
            (-5, 2, -2),
            (5, -2, -2),
            (-5, -2, 3),
            (7, 3, 2),
            (-7, 3, -2),
            (0, 5, 0),
        ] {
            assert_eq!(round_div(n, d), r, "{n}/{d}");
        }
    }

    #[test]
    fn refuses_out_of_range_coordinates() {
        let far = vec![vec![[1 << 23, 0]]];
        assert!(encode(&geom(far.clone(), vec![], vec![])).is_err());
        assert!(encode(&geom(vec![], vec![], far)).is_err());
    }

    #[test]
    fn malformed_streams_fail_cleanly() {
        let a: Vec<Line> = (0..40)
            .map(|i| {
                (0..5)
                    .map(|j| [1_000_000 + i * 900 + j * 31, 300_000 + j * 17])
                    .collect()
            })
            .collect();
        let g = geom(a.clone(), a[..10].to_vec(), a);
        let s = encode(&g).unwrap();
        let bad_ones = [
            Streams {
                sec: vec![],
                ..s.clone()
            },
            Streams {
                sec: vec![1, 0, 0, 0, 0],
                ..s.clone()
            },
            Streams {
                sec: s.sec[..s.sec.len() - 1].to_vec(),
                ..s.clone()
            },
            Streams {
                sec: [s.sec.clone(), vec![0]].concat(),
                ..s.clone()
            },
            Streams {
                net: s.net[..s.net.len() / 2].to_vec(),
                ..s.clone()
            },
            Streams {
                inb: vec![0, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF],
                ..s.clone()
            },
        ];
        for b in &bad_ones {
            assert!(decode(b).is_err());
        }
        // every single-byte corruption either fails or decodes to something
        // (never panics)
        for which in 0..3 {
            let base = [&s.sec, &s.inb, &s.net][which].clone();
            for i in 0..base.len() {
                for x in [0x00, 0x5A, 0xFF] {
                    let mut c = base.clone();
                    c[i] ^= x | 1;
                    let mut t = s.clone();
                    *[&mut t.sec, &mut t.inb, &mut t.net][which] = c;
                    let _ = decode(&t);
                }
            }
        }
        let mut seed = 0x9E37_79B9_u32;
        for n in 0..200 {
            let junk: Vec<u8> = (0..(n % 64) + 5)
                .map(|k| {
                    seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
                    if k == 0 {
                        0
                    } else {
                        (seed >> 24) as u8
                    }
                })
                .collect();
            let t = Streams {
                sec: junk.clone(),
                inb: junk.clone(),
                net: junk,
            };
            let _ = decode(&t);
        }
    }

    #[test]
    fn shared_file_rejects_other_bytes() {
        assert!(decode_shared(b"{\"fmt\":6}").is_err());
        assert!(decode_shared(&[0; 16]).is_err());
    }

    /// The committed shared JSON: the file it encodes to decodes back to the
    /// same JSON text, and the committed shared file is exactly that file.
    #[test]
    fn committed_pack_round_trips() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../web/public/assets");
        if !crate::pack::exists(&dir, "atlas-v2-shared.json") {
            return;
        }
        let shared = crate::pack::read_json(&dir, "atlas-v2-shared.json");
        let file = encode_shared(&split_network(&shared).unwrap()).unwrap();
        let net = encode_network(&shared).unwrap();
        let back = join_network(&decode_shared(&file).unwrap(), &net).unwrap();
        assert_eq!(
            serde_json::to_string(&back).unwrap(),
            serde_json::to_string(&shared).unwrap()
        );
        if crate::pack::exists(&dir, "atlas-v2-shared.safetensors") {
            assert_eq!(
                crate::pack::read_bytes(&dir, "atlas-v2-shared.safetensors"),
                file
            );
        }
        if crate::pack::exists(&dir, "atlas-v2-network.safetensors") {
            assert_eq!(
                crate::pack::read_bytes(&dir, "atlas-v2-network.safetensors"),
                net
            );
        }
        let (_, t) = read_container(&file, FORMAT).unwrap();
        for k in ["json", "sec", "in"] {
            eprintln!("{k}: {} bytes", t[k].len());
        }
        eprintln!("network file: {} bytes", net.len());
    }

    #[test]
    fn reference_reader_accepts_the_file() {
        let shared = json!({
            "fmt": 6, "sections": [{"g": to_polyline(&[[1_130_000, 230_000], [1_130_010, 230_020]]), "h": 1}],
            "in_sections": [{"g": ""}], "ferry": {"network": [[0, 1]]},
            "network": [to_polyline(&[[1_130_000, 230_000], [1_120_000, 240_000]]), ""],
        });
        let split = split_network(&shared).unwrap();
        assert_eq!(split["network"], json!(2));
        assert_eq!(
            split["network_extent"],
            json!([1_120_000, 230_000, 1_130_000, 240_000])
        );
        let net = encode_network(&shared).unwrap();
        let st = safetensors::SafeTensors::deserialize(&net)
            .expect("safetensors crate rejects the network file");
        assert_eq!(st.names().len(), 2);
        assert_eq!(join_network(&split, &net).unwrap(), shared);
        // another pack's network file does not join
        let mut other = shared.clone();
        other["network"] = json!([]);
        assert!(join_network(&split, &encode_network(&other).unwrap()).is_err());
        assert_eq!(
            split_network(&other).unwrap()["network_extent"],
            json!(null)
        );
        assert!(encode_shared(&shared).is_err());
        let b = encode_shared(&split).unwrap();
        let st =
            safetensors::SafeTensors::deserialize(&b).expect("safetensors crate rejects the file");
        assert_eq!(st.names().len(), 3);
        let (_, md) = safetensors::SafeTensors::read_metadata(&b).unwrap();
        assert_eq!(md.metadata().as_ref().unwrap()["format"], FORMAT);
        assert_eq!(decode_shared(&b).unwrap(), split);
    }
}
