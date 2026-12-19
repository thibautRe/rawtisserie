//! An entropy coder (rANS, as in Fabian Giesen's `ryg_rans`): small integers coded in as
//! few bits as their frequencies allow, a value of probability `p` in about `−log₂ p`
//! bits, with a frequency table per context.
//!
//! A context is chosen per value from the values before it (which a decoder has decoded
//! by then), so the tables can follow what's around: [`encode`] and [`decode`] take the
//! same function. Values below [`ESCAPE`] are coded directly; larger ones code
//! [`ESCAPE`] and follow in a side stream. Tables are counted over the values given
//! (two passes): each stream carries its own.
//!
//! A stream: the number of escaped values, each context's table (its alphabet's length,
//! then each frequency, as varints), the coded bytes' length and bytes, then the escaped
//! values (varints). Decoding checks everything it reads, so a damaged or forged stream
//! is an error, never a panic: the server decodes what browsers upload.

use crate::{Error, Result};

/// Frequencies sum to `1 << PROB_BITS`.
const PROB_BITS: u32 = 14;
const PROB: u32 = 1 << PROB_BITS;
/// Lower bound of the state between values.
const RANS_L: u32 = 1 << 23;
/// The symbol standing for a value of this or more, which follows in the side stream.
pub const ESCAPE: u32 = 255;
const SYMBOLS: usize = ESCAPE as usize + 1;

struct Table {
    freq: [u32; SYMBOLS],
    start: [u32; SYMBOLS + 1],
}

impl Table {
    fn from_freq(freq: [u32; SYMBOLS]) -> Table {
        let mut start = [0u32; SYMBOLS + 1];
        for s in 0..SYMBOLS {
            start[s + 1] = start[s] + freq[s];
        }
        Table { freq, start }
    }

    /// Frequencies summing to `PROB` from counts, every symbol seen keeping at least 1.
    fn from_counts(counts: &[u64; SYMBOLS]) -> Table {
        let total: u64 = counts.iter().sum();
        let mut freq = [0u32; SYMBOLS];
        if total > 0 {
            for s in 0..SYMBOLS {
                if let Some(share) = (counts[s] * PROB as u64).checked_div(total)
                    && counts[s] > 0
                {
                    freq[s] = (share as u32).max(1);
                }
            }
            // The rounding's difference taken off (or put onto) the largest: with 256
            // symbols at most and a minimum of 1 each, it can't go below 1.
            let sum: i64 = freq.iter().map(|&f| f as i64).sum();
            let big = (0..SYMBOLS).max_by_key(|&s| freq[s]).unwrap_or(0);
            freq[big] = (freq[big] as i64 + PROB as i64 - sum) as u32;
        }
        Table::from_freq(freq)
    }

    fn used(&self) -> bool {
        self.start[SYMBOLS] > 0
    }
}

/// `values` coded, each in the table of context `context(symbols, i)`, which may read
/// only `symbols[..i]` (the values, those escaped as [`ESCAPE`]: the decoder knows them
/// only at the end) and must be below `contexts`.
pub fn encode(values: &[u32], contexts: usize, context: impl Fn(&[u32], usize) -> usize) -> Vec<u8> {
    let n = values.len();
    let symbols: Vec<u32> = values.iter().map(|&v| v.min(ESCAPE)).collect();
    let ctx: Vec<usize> = (0..n).map(|i| context(&symbols, i)).collect();
    let symbol = |v: u32| v.min(ESCAPE) as usize;
    let mut counts = vec![[0u64; SYMBOLS]; contexts];
    for (i, &v) in values.iter().enumerate() {
        counts[ctx[i]][symbol(v)] += 1;
    }
    let tables: Vec<Table> = counts.iter().map(Table::from_counts).collect();

    // Backwards, as rANS decodes in the reverse order it encodes; the bytes reversed after.
    let mut coded = Vec::with_capacity(n / 2);
    let mut x = RANS_L;
    for i in (0..n).rev() {
        let t = &tables[ctx[i]];
        let s = symbol(values[i]);
        let f = t.freq[s];
        let x_max = ((RANS_L >> PROB_BITS) << 8) * f;
        while x >= x_max {
            coded.push(x as u8);
            x >>= 8;
        }
        x = ((x / f) << PROB_BITS) + (x % f) + t.start[s];
    }
    coded.extend_from_slice(&x.to_le_bytes());
    coded.reverse();

    let escaped: Vec<u32> = values.iter().copied().filter(|&v| v >= ESCAPE).collect();
    let mut out = Vec::with_capacity(coded.len() + 64 * contexts + escaped.len() * 2);
    varint(&mut out, escaped.len() as u32);
    for t in &tables {
        let len = if t.used() { (0..SYMBOLS).rev().find(|&s| t.freq[s] > 0).map_or(0, |s| s + 1) } else { 0 };
        varint(&mut out, len as u32);
        for &f in &t.freq[..len] {
            varint(&mut out, f);
        }
    }
    varint(&mut out, coded.len() as u32);
    out.extend_from_slice(&coded);
    for v in escaped {
        varint(&mut out, v);
    }
    out
}

/// `n` values from [`encode`]'s bytes, with the same contexts.
pub fn decode(bytes: &[u8], n: usize, contexts: usize, context: impl Fn(&[u32], usize) -> usize) -> Result<Vec<u32>> {
    let bad = |why: &str| Error::Decode(format!("entropy-coded stream: {why}"));
    let mut r = Reader { bytes, pos: 0 };
    let escapes = r.varint()? as usize;
    if escapes > n {
        return Err(bad("more escapes than values"));
    }
    let mut tables = Vec::with_capacity(contexts);
    let mut slots: Vec<Vec<u8>> = Vec::with_capacity(contexts);
    for _ in 0..contexts {
        let len = r.varint()? as usize;
        if len > SYMBOLS {
            return Err(bad("table too long"));
        }
        let mut freq = [0u32; SYMBOLS];
        for f in &mut freq[..len] {
            *f = r.varint()?;
            if *f > PROB {
                return Err(bad("frequency too large"));
            }
        }
        let t = Table::from_freq(freq);
        if t.used() && t.start[SYMBOLS] != PROB {
            return Err(bad("frequencies don't sum up"));
        }
        let mut slot = Vec::new();
        if t.used() {
            slot = vec![0u8; PROB as usize];
            for s in 0..SYMBOLS {
                slot[t.start[s] as usize..t.start[s + 1] as usize].fill(s as u8);
            }
        }
        tables.push(t);
        slots.push(slot);
    }
    let len = r.varint()? as usize;
    let coded = r.take(len)?;
    if coded.len() < 4 {
        return Err(bad("truncated"));
    }
    let mut pos = 4;
    let mut x = u32::from_be_bytes([coded[0], coded[1], coded[2], coded[3]]);
    let mut values = vec![0u32; n];
    let mut escaped = Vec::with_capacity(escapes);
    for i in 0..n {
        let c = context(&values, i);
        let (Some(t), Some(slot)) = (tables.get(c), slots.get(c)) else { return Err(bad("no such context")) };
        if !t.used() {
            return Err(bad("an empty table"));
        }
        let at = x & (PROB - 1);
        let s = slot[at as usize] as usize;
        x = t.freq[s] * (x >> PROB_BITS) + at - t.start[s];
        while x < RANS_L {
            let Some(&b) = coded.get(pos) else { return Err(bad("truncated")) };
            x = (x << 8) | b as u32;
            pos += 1;
        }
        values[i] = s as u32;
        if s as u32 == ESCAPE {
            escaped.push(i);
        }
    }
    // The encoder started from `RANS_L`: ending anywhere else means a damaged stream.
    if x != RANS_L || pos != coded.len() || escaped.len() != escapes {
        return Err(bad("doesn't end where it should"));
    }
    for i in escaped {
        let v = r.varint()?;
        if v < ESCAPE {
            return Err(bad("an escaped value too small"));
        }
        values[i] = v;
    }
    if r.pos != bytes.len() {
        return Err(bad("trailing bytes"));
    }
    Ok(values)
}

fn varint(out: &mut Vec<u8>, mut v: u32) {
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn varint(&mut self) -> Result<u32> {
        let mut v = 0u32;
        for shift in (0..35).step_by(7) {
            let Some(&b) = self.bytes.get(self.pos) else { break };
            self.pos += 1;
            v |= ((b & 0x7f) as u32).checked_shl(shift).unwrap_or(0);
            if b & 0x80 == 0 {
                return Ok(v);
            }
        }
        Err(Error::Decode("entropy-coded stream: bad varint".into()))
    }

    fn take(&mut self, len: usize) -> Result<&'a [u8]> {
        let end = self.pos.checked_add(len).filter(|&e| e <= self.bytes.len());
        let Some(end) = end else { return Err(Error::Decode("entropy-coded stream: truncated".into())) };
        let out = &self.bytes[self.pos..end];
        self.pos = end;
        Ok(out)
    }
}

/// A value's zigzag code: 0, −1, 1, −2… as 0, 1, 2, 3…
pub fn zigzag(d: i32) -> u32 {
    ((d << 1) ^ (d >> 31)) as u32
}

pub fn unzigzag(z: u32) -> i32 {
    (z >> 1) as i32 ^ -((z & 1) as i32)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Values from a small, skewed distribution, with now and then a large one.
    fn sample(n: usize, seed: u64) -> Vec<u32> {
        let mut s = seed;
        (0..n)
            .map(|_| {
                s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                let r = (s >> 33) as u32;
                if r.is_multiple_of(97) { 255 + r % 5000 } else { (r % 16).min(r % 7) }
            })
            .collect()
    }

    fn by_previous(v: &[u32], i: usize) -> usize {
        if i == 0 { 0 } else { (v[i - 1].min(3)) as usize }
    }

    #[test]
    fn round_trips() {
        for n in [0, 1, 2, 1000, 100_000] {
            let values = sample(n, n as u64);
            let bytes = encode(&values, 4, by_previous);
            assert_eq!(decode(&bytes, n, 4, by_previous).unwrap(), values, "{n} values");
        }
    }

    #[test]
    fn codes_near_the_entropy() {
        let values = sample(100_000, 7);
        let bytes = encode(&values, 1, |_, _| 0);
        // Order-0 entropy of the symbols, plus the escapes' varints.
        let mut counts = [0f64; SYMBOLS];
        for &v in &values {
            counts[v.min(ESCAPE) as usize] += 1.0;
        }
        let n = values.len() as f64;
        let bits: f64 = counts.iter().filter(|&&c| c > 0.0).map(|&c| -c * (c / n).log2()).sum();
        let escapes = values.iter().filter(|&&v| v >= ESCAPE).count() * 2;
        let bound = bits / 8.0 + escapes as f64;
        assert!((bytes.len() as f64) < bound * 1.01 + 100.0, "{} bytes for a bound of {bound:.0}", bytes.len());
    }

    #[test]
    fn damage_is_an_error_not_a_panic() {
        let values = sample(20_000, 3);
        let bytes = encode(&values, 4, by_previous);
        for cut in [0, 1, 10, bytes.len() / 2, bytes.len() - 1] {
            assert!(decode(&bytes[..cut], values.len(), 4, by_previous).is_err(), "cut at {cut}");
        }
        let mut s = 1u64;
        for _ in 0..200 {
            let mut damaged = bytes.clone();
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1);
            let at = (s >> 33) as usize % damaged.len();
            damaged[at] ^= 1 << ((s >> 20) % 8);
            // Either an error, or (rarely: a flip the checks can't see) values back.
            if let Ok(v) = decode(&damaged, values.len(), 4, by_previous) {
                assert_eq!(v.len(), values.len());
            }
        }
        assert!(decode(&bytes, values.len() + 1, 4, by_previous).is_err());
        assert!(decode(&bytes, values.len(), 3, |v, i| by_previous(v, i).min(2)).is_err());
    }

    #[test]
    fn zigzag_round_trips() {
        for d in [0, -1, 1, -2, 2, 1000, -1000, i32::MAX, i32::MIN] {
            assert_eq!(unzigzag(zigzag(d)), d);
        }
        assert_eq!([0, -1, 1, -2].map(zigzag), [0, 1, 2, 3]);
    }
}
