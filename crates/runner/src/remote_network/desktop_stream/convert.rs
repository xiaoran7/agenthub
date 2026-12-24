//! CPU fallback for scaling BGRA and converting it to BT.709 studio-range NV12.

/// `source` and `target` are `(width, height)`; `target` must be even.
pub(super) fn bgra_to_nv12(
    bgra: &[u8],
    stride: usize,
    source: (u32, u32),
    target: (u32, u32),
    out: &mut Vec<u8>,
) {
    let (width, height) = (target.0 as usize, target.1 as usize);
    out.clear();
    out.resize(width * height * 3 / 2, 0);
    let (luma, chroma) = out.split_at_mut(width * height);
    let bands = std::thread::available_parallelism()
        .map_or(1, |n| n.get().min(4))
        .min(height / 2);
    let rows_per_band = (height / 2).div_ceil(bands) * 2;
    std::thread::scope(|scope| {
        for (band, (luma, chroma)) in luma
            .chunks_mut(rows_per_band * width)
            .zip(chroma.chunks_mut(rows_per_band / 2 * width))
            .enumerate()
        {
            let first_row = band * rows_per_band;
            scope.spawn(move || {
                let mut rows = [vec![[0u8; 3]; width], vec![[0u8; 3]; width]];
                for (pair, (luma, chroma)) in luma
                    .chunks_mut(2 * width)
                    .zip(chroma.chunks_mut(width))
                    .enumerate()
                {
                    for (n, row) in rows.iter_mut().enumerate() {
                        let y = first_row + pair * 2 + n;
                        scale_row(bgra, stride, source, target, y, row);
                        for (out, [b, g, r]) in luma[n * width..][..width].iter_mut().zip(&*row) {
                            let (b, g, r) = (i32::from(*b), i32::from(*g), i32::from(*r));
                            *out = (16 + ((47 * r + 157 * g + 16 * b + 128) >> 8)) as u8;
                        }
                    }
                    for (x, uv) in chroma.as_chunks_mut::<2>().0.iter_mut().enumerate() {
                        let mut sum = [0i32; 3];
                        for pixel in rows.iter().flat_map(|row| &row[x * 2..x * 2 + 2]) {
                            for (total, value) in sum.iter_mut().zip(pixel) {
                                *total += i32::from(*value);
                            }
                        }
                        let [b, g, r] = sum;
                        uv[0] = (128 + ((-26 * r - 86 * g + 112 * b + 512) >> 10)) as u8;
                        uv[1] = (128 + ((112 * r - 102 * g - 10 * b + 512) >> 10)) as u8;
                    }
                }
            });
        }
    });
}

/// Box filter when shrinking, so thin strokes in text survive.
fn scale_row(
    bgra: &[u8],
    stride: usize,
    source: (u32, u32),
    target: (u32, u32),
    y: usize,
    out: &mut [[u8; 3]],
) {
    let (sw, sh) = (source.0 as usize, source.1 as usize);
    let (tw, th) = (target.0 as usize, target.1 as usize);
    if sw == tw && sh == th {
        for (pixel, out) in bgra[y * stride..].as_chunks::<4>().0.iter().zip(out) {
            *out = [pixel[0], pixel[1], pixel[2]];
        }
        return;
    }
    let span = |i: usize, source: usize, target: usize| {
        let start = i * source / target;
        start..((i + 1) * source).div_ceil(target).clamp(start + 1, source)
    };
    let rows = span(y, sh, th);
    for (x, out) in out.iter_mut().enumerate() {
        let columns = span(x, sw, tw);
        let count = (rows.len() * columns.len()) as u32;
        let mut sum = [0u32; 3];
        for row in rows.clone() {
            let line = &bgra[row * stride..];
            for pixel in line[columns.start * 4..columns.end * 4].as_chunks::<4>().0 {
                for (total, value) in sum.iter_mut().zip(pixel) {
                    *total += u32::from(*value);
                }
            }
        }
        *out = sum.map(|total| ((total + count / 2) / count) as u8);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(b: u8, g: u8, r: u8, width: u32, height: u32) -> Vec<u8> {
        [b, g, r, 255].repeat((width * height) as usize)
    }

    #[test]
    fn converts_reference_colours_to_bt709_studio_range() {
        for (bgr, yuv) in [
            ([0, 0, 0], [16, 128, 128]),
            ([255, 255, 255], [235, 128, 128]),
            ([0, 0, 255], [63, 102, 240]),
            ([255, 0, 0], [32, 240, 118]),
        ] {
            let bgra = solid(bgr[0], bgr[1], bgr[2], 8, 8);
            let mut out = Vec::new();
            bgra_to_nv12(&bgra, 32, (8, 8), (4, 4), &mut out);
            assert_eq!(out.len(), 24);
            for (actual, expected) in [(out[0], yuv[0]), (out[16], yuv[1]), (out[17], yuv[2])] {
                assert!(
                    actual.abs_diff(expected) <= 2,
                    "{bgr:?}: {actual} vs {expected}"
                );
            }
        }
    }

    #[test]
    fn shrinking_keeps_thin_lines_visible() {
        let mut bgra = solid(255, 255, 255, 1920, 8);
        for row in 0..8 {
            bgra[(row * 1920 + 101) * 4..][..3].fill(0);
        }
        let mut out = Vec::new();
        bgra_to_nv12(&bgra, 1920 * 4, (1920, 8), (640, 2), &mut out);
        assert!(out[33] < 180, "line luma {}", out[33]);
        assert!(out[40] > 230);
    }
}
