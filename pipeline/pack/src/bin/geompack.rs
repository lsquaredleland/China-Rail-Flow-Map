// geompack: write the shared file the client loads,
// atlas-v2-shared.safetensors(.br) (compact geometry, `crfm-geom-1`), from a
// pack's atlas-v2-shared.json(.br). The encoding is a pure function of that
// JSON, so this gives exactly the bytes `atlaspack` writes in a full
// rebuild, without one. Usage: geompack <pack_dir> --out-dir <dir>
use anyhow::{Context, Result};
use clap::Parser;
use crfm_pack::{geomcodec, pack};
use std::path::PathBuf;

/// Encode a pack's shared JSON into atlas-v2-shared.safetensors (and its .br).
#[derive(Parser)]
#[command(name = "geompack")]
struct Args {
    /// The pack directory holding atlas-v2-shared.json(.br).
    pack_dir: PathBuf,
    /// Where to write atlas-v2-shared.safetensors and .safetensors.br.
    #[arg(long, value_name = "DIR")]
    out_dir: PathBuf,
    /// Brotli quality for the `.br` file (0 to 11), as atlaspack.
    #[arg(long, default_value_t = 11)]
    quality: u32,
}

fn main() -> Result<()> {
    let args = Args::parse();
    let name = "atlas-v2-shared.json";
    anyhow::ensure!(
        pack::exists(&args.pack_dir, name),
        "no {name}(.br) in {}",
        args.pack_dir.display()
    );
    let shared = pack::read_json(&args.pack_dir, name);
    let bytes = geomcodec::encode_shared(&shared).map_err(anyhow::Error::msg)?;
    std::fs::create_dir_all(&args.out_dir)
        .with_context(|| format!("creating {}", args.out_dir.display()))?;
    let out = args.out_dir.join("atlas-v2-shared.safetensors");
    let (raw, br) = pack::write_with_br(&out, &bytes, args.quality)?;
    println!(
        "{}: raw {raw} bytes, brotli {br} (decodes back to its JSON exactly)",
        out.display()
    );
    Ok(())
}
