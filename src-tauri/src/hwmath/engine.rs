//! Handwriting to maths, natively: the TexTeller 3 recogniser (int8 ONNX) run
//! with ONNX Runtime. The web front end renders the strokes into the model's
//! 448 x 448 input and turns the returned token ids into LaTeX; this module
//! only runs the network.
//!
//! - `greedy`: the single most likely reading, as fast as possible (live
//!   guesses while writing).
//! - `beam`: the `k` most likely readings, best first (the final reading,
//!   offered as alternatives). The `k` beams run as one batch; the
//!   cross-attention cache (the large part) is computed once and reused as is.

use std::path::Path;

use ort::session::{builder::GraphOptimizationLevel, Session, SessionInputValue};
use ort::value::{DynValue, Tensor};

pub const SIZE: usize = 448;
const BOS: i64 = 0;
const EOS: i64 = 2;
const HEADS: usize = 16;
const HEAD_DIM: usize = 64;
const MAX_TOKENS: usize = 256;

pub struct Engine {
    encoder: Session,
    decoder: Session,
    /// past_key_values.* input names, in order
    past: Vec<String>,
    /// present.* output names, in the same order as `past`
    present: Vec<String>,
    pub threads: usize,
}

type R<T> = Result<T, String>;
fn e<E: std::fmt::Display>(err: E) -> String {
    err.to_string()
}

impl Engine {
    pub fn load(dir: &Path) -> R<Engine> {
        // Tablets and phones mix fast and slow cores: four threads keep the work on the fast ones.
        let max = if cfg!(target_os = "android") { 4 } else { 8 };
        let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, max);
        let session = |file: &str| -> R<Session> {
            Session::builder()
                .map_err(e)?
                .with_optimization_level(GraphOptimizationLevel::Level3)
                .map_err(e)?
                .with_intra_threads(threads)
                .map_err(e)?
                .commit_from_file(dir.join(file))
                .map_err(e)
        };
        let encoder = session("encoder_model_int8.onnx")?;
        let decoder = session("decoder_model_merged_int8.onnx")?;
        let past: Vec<String> = decoder.inputs().iter().map(|i| i.name().to_string()).filter(|n| n.starts_with("past_key_values")).collect();
        let present: Vec<String> = past.iter().map(|n| n.replacen("past_key_values", "present", 1)).collect();
        Ok(Engine { encoder, decoder, past, present, threads })
    }

    /// Image (1 x 1 x 448 x 448, already normalised) -> encoder hidden states, repeated `batch` times.
    fn encode(&mut self, pixels: Vec<f32>, batch: usize) -> R<(Vec<usize>, Vec<f32>)> {
        if pixels.len() != SIZE * SIZE {
            return Err(format!("expected {} pixels, got {}", SIZE * SIZE, pixels.len()));
        }
        let input = Tensor::from_array(([1usize, 1, SIZE, SIZE], pixels)).map_err(e)?;
        let out = self.encoder.run(ort::inputs!["pixel_values" => input]).map_err(e)?;
        let (shape, data) = out["last_hidden_state"].try_extract_tensor::<f32>().map_err(e)?;
        let dims: Vec<usize> = shape.iter().map(|&d| d as usize).collect();
        let mut repeated = Vec::with_capacity(data.len() * batch);
        for _ in 0..batch {
            repeated.extend_from_slice(data);
        }
        Ok((vec![batch, dims[1], dims[2]], repeated))
    }

    /// One decoder step for a batch of last tokens. Returns logits [batch x vocab]; updates `cache`.
    /// The cross-attention ("encoder") entries are computed on the first step only and then
    /// reused as they are; the self-attention ("decoder") entries grow by one position per step.
    fn step(&mut self, tokens: &[i64], hidden: &DynValue, use_cache: bool, cache: &mut [DynValue]) -> R<(Vec<f32>, usize)> {
        let batch = tokens.len();
        let fresh = {
            let mut inputs: Vec<(String, SessionInputValue)> = Vec::with_capacity(3 + cache.len());
            inputs.push(("input_ids".into(), Tensor::from_array(([batch, 1usize], tokens.to_vec())).map_err(e)?.into_dyn().into()));
            inputs.push(("encoder_hidden_states".into(), hidden.view().into()));
            inputs.push(("use_cache_branch".into(), Tensor::from_array(([1usize], vec![use_cache])).map_err(e)?.into_dyn().into()));
            for (name, value) in self.past.iter().zip(cache.iter()) {
                inputs.push((name.clone(), value.view().into()));
            }
            let mut out = self.decoder.run(inputs).map_err(e)?;
            let (shape, logits) = out["logits"].try_extract_tensor::<f32>().map_err(e)?;
            let vocab = *shape.last().unwrap() as usize;
            let seq = shape[1] as usize;
            // Last position of each batch row
            let mut last = Vec::with_capacity(batch * vocab);
            for b in 0..batch {
                let start = (b * seq + seq - 1) * vocab;
                last.extend_from_slice(&logits[start..start + vocab]);
            }
            let mut fresh: Vec<Option<DynValue>> = Vec::with_capacity(self.present.len());
            for name in &self.present {
                fresh.push(if use_cache && name.contains(".encoder.") { None } else { Some(out.remove(name.as_str()).ok_or_else(|| format!("missing decoder output {name}"))?) });
            }
            (last, vocab, fresh)
        };
        let (last, vocab, fresh) = fresh;
        for (slot, value) in cache.iter_mut().zip(fresh) {
            if let Some(v) = value {
                *slot = v;
            }
        }
        Ok((last, vocab))
    }

    fn empty_cache(&self, batch: usize) -> R<Vec<DynValue>> {
        self.past
            .iter()
            .map(|_| Tensor::from_array(([batch, HEADS, 0usize, HEAD_DIM], Vec::<f32>::new())).map(|t| t.into_dyn()).map_err(e))
            .collect()
    }

    /// The single most likely token sequence.
    pub fn greedy(&mut self, pixels: Vec<f32>) -> R<Vec<i64>> {
        let (hshape, hdata) = self.encode(pixels, 1)?;
        let hidden = Tensor::from_array((hshape, hdata)).map_err(e)?.into_dyn();
        let mut cache = self.empty_cache(1)?;
        let mut last = BOS;
        let mut out = Vec::new();
        for step in 0..MAX_TOKENS {
            let (logits, vocab) = self.step(&[last], &hidden, step > 0, &mut cache)?;
            let best = argmax(&logits[..vocab]);
            if best == EOS {
                break;
            }
            out.push(best);
            last = best;
        }
        Ok(out)
    }

    /// The `k` most likely token sequences, best first (length-normalised log probability).
    pub fn beam(&mut self, pixels: Vec<f32>, k: usize) -> R<Vec<(Vec<i64>, f32)>> {
        let k = k.max(1);
        let (hshape, hdata) = self.encode(pixels, k)?;
        let hidden = Tensor::from_array((hshape, hdata)).map_err(e)?.into_dyn();

        // Step 0: every beam starts from BOS; take the k best first tokens from row 0.
        let mut cache = self.empty_cache(k)?;
        let (logits, vocab) = self.step(&vec![BOS; k], &hidden, false, &mut cache)?;
        let lp0 = log_softmax(&logits[..vocab]);
        let mut beams: Vec<(Vec<i64>, f32)> = top_k(&lp0, k).into_iter().map(|(t, s)| (vec![t], s)).collect();
        let mut finished: Vec<(Vec<i64>, f32)> = Vec::new();
        // A first token of EOS means "nothing": drop it.
        beams.retain(|(t, _)| t[0] != EOS);
        while beams.len() < k {
            beams.push(beams[0].clone());
        }
        // Cache rows already line up with beams (all rows were BOS).

        for _ in 1..MAX_TOKENS {
            let last: Vec<i64> = beams.iter().map(|(t, _)| *t.last().unwrap()).collect();
            let (logits, vocab) = self.step(&last, &hidden, true, &mut cache)?;
            // Candidates: each beam's k best continuations.
            let mut cands: Vec<(usize, i64, f32)> = Vec::with_capacity(k * k);
            for (b, (_, score)) in beams.iter().enumerate() {
                let lp = log_softmax(&logits[b * vocab..(b + 1) * vocab]);
                for (t, s) in top_k(&lp, k) {
                    cands.push((b, t, score + s));
                }
            }
            cands.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap());
            let mut next_beams: Vec<(Vec<i64>, f32)> = Vec::with_capacity(k);
            let mut origin: Vec<usize> = Vec::with_capacity(k);
            for (b, t, s) in cands {
                if t == EOS {
                    let seq = beams[b].0.clone();
                    if !finished.iter().any(|(f, _)| *f == seq) {
                        finished.push((seq.clone(), s / norm(seq.len() + 1)));
                    }
                } else if next_beams.len() < k {
                    let mut seq = beams[b].0.clone();
                    seq.push(t);
                    next_beams.push((seq, s));
                    origin.push(b);
                }
                if next_beams.len() == k && finished.len() >= k {
                    break;
                }
            }
            // Done when k readings are finished and no live beam can beat the worst of them.
            if finished.len() >= k {
                finished.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
                finished.truncate(k);
                let worst = finished.last().unwrap().1;
                let best_alive = next_beams.iter().map(|(t, s)| s / norm(t.len() + 1)).fold(f32::MIN, f32::max);
                if best_alive <= worst {
                    break;
                }
            }
            if next_beams.is_empty() {
                break;
            }
            while next_beams.len() < k {
                next_beams.push(next_beams[0].clone());
                origin.push(origin[0]);
            }
            // Reorder the self-attention cache rows to follow their beams.
            if origin.iter().enumerate().any(|(i, &o)| i != o) {
                cache = self.reorder(cache, &origin)?;
            }
            beams = next_beams;
        }
        for (t, s) in beams {
            if !finished.iter().any(|(f, _)| *f == t) {
                let n = t.len() + 1;
                finished.push((t, s / norm(n)));
            }
        }
        finished.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
        finished.truncate(k);
        Ok(finished)
    }

    /// Gather cache rows (batch axis) by beam origin. Cross-attention rows are identical
    /// across beams, so only the self-attention ("decoder") entries need moving.
    fn reorder(&self, cache: Vec<DynValue>, origin: &[usize]) -> R<Vec<DynValue>> {
        cache
            .into_iter()
            .zip(&self.present)
            .map(|(value, name)| {
                if name.contains(".encoder.") {
                    return Ok(value);
                }
                let (shape, data) = value.try_extract_tensor::<f32>().map_err(e)?;
                let dims: Vec<usize> = shape.iter().map(|&d| d as usize).collect();
                let row = data.len() / dims[0];
                let mut out = Vec::with_capacity(data.len());
                for &o in origin {
                    out.extend_from_slice(&data[o * row..(o + 1) * row]);
                }
                Tensor::from_array((dims, out)).map(|t| t.into_dyn()).map_err(e)
            })
            .collect()
    }
}

/// Length normalisation for comparing readings of different lengths.
fn norm(len: usize) -> f32 {
    (len as f32).powf(0.7)
}

fn argmax(xs: &[f32]) -> i64 {
    let mut best = 0;
    for i in 1..xs.len() {
        if xs[i] > xs[best] {
            best = i;
        }
    }
    best as i64
}

fn log_softmax(xs: &[f32]) -> Vec<f32> {
    let max = xs.iter().cloned().fold(f32::MIN, f32::max);
    let sum: f32 = xs.iter().map(|x| (x - max).exp()).sum();
    let lse = max + sum.ln();
    xs.iter().map(|x| x - lse).collect()
}

fn top_k(xs: &[f32], k: usize) -> Vec<(i64, f32)> {
    let mut idx: Vec<(i64, f32)> = Vec::with_capacity(k + 1);
    for (i, &v) in xs.iter().enumerate() {
        if idx.len() < k || v > idx[idx.len() - 1].1 {
            idx.push((i as i64, v));
            idx.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap());
            idx.truncate(k);
        }
    }
    idx
}

