use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use colored::*;
use std::ffi::CString;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

use dac_peq_core::models::PeqPreset;
use dac_peq_core::*;



static EMBEDDED_PRESETS: &[(&str, &str)] = &[
    ("bmasterx6", include_str!("../../../presets/bmasterx6.json")),
    ("blessing3", include_str!("../../../presets/blessing3.json")),
    ("cadenza", include_str!("../../../presets/cadenza.json")),
    ("chu2", include_str!("../../../presets/chu2.json")),
    ("ew300_gold", include_str!("../../../presets/ew300_gold.json")),
    ("ew300_silver", include_str!("../../../presets/ew300_silver.json")),
    ("flat", include_str!("../../../presets/flat.json")),
    ("hd600", include_str!("../../../presets/hd600.json")),
    ("hexa", include_str!("../../../presets/hexa.json")),
    ("supermix4", include_str!("../../../presets/supermix4.json")),
    ("test_export", include_str!("../../../presets/test_export.json")),
    ("waner", include_str!("../../../presets/waner.json")),
    ("zero_red", include_str!("../../../presets/zero_red.json")),
    ("zero2", include_str!("../../../presets/zero2.json")),
    // Slug Aliases
    ("7hz-zero2", include_str!("../../../presets/zero2.json")),
    ("ew300-gold", include_str!("../../../presets/ew300_gold.json")),
    ("ew300-silver", include_str!("../../../presets/ew300_silver.json")),
    ("kiwi-ears-cadenza", include_str!("../../../presets/cadenza.json")),
    ("moondrop-blessing3", include_str!("../../../presets/blessing3.json")),
    ("moondrop-chu2", include_str!("../../../presets/chu2.json")),
    ("sennheiser-hd600", include_str!("../../../presets/hd600.json")),
    ("simgot-supermix4", include_str!("../../../presets/supermix4.json")),
    ("tangzu-waner", include_str!("../../../presets/waner.json")),
    ("truthear-hexa", include_str!("../../../presets/hexa.json")),
    ("truthear-zero-red", include_str!("../../../presets/zero_red.json")),
    // Targets
    ("bk_5128_df", include_str!("../../../presets/targets/bk_5128_df.json")),
    ("targets/bk_5128_df", include_str!("../../../presets/targets/bk_5128_df.json")),
    ("harman_in_ear_2019v2", include_str!("../../../presets/targets/harman_in_ear_2019v2.json")),
    ("targets/harman_in_ear_2019v2", include_str!("../../../presets/targets/harman_in_ear_2019v2.json")),
    ("ief_neutral", include_str!("../../../presets/targets/ief_neutral.json")),
    ("targets/ief_neutral", include_str!("../../../presets/targets/ief_neutral.json")),
    ("iso_loudness", include_str!("../../../presets/targets/iso_loudness.json")),
    ("targets/iso_loudness", include_str!("../../../presets/targets/iso_loudness.json")),
    ("jm_1", include_str!("../../../presets/targets/jm_1.json")),
    ("targets/jm_1", include_str!("../../../presets/targets/jm_1.json")),
    ("oratory_usound", include_str!("../../../presets/targets/oratory_usound.json")),
    ("targets/oratory_usound", include_str!("../../../presets/targets/oratory_usound.json")),
];

#[derive(Parser)]
#[command(name = "dac-peq")]
#[command(about = "Unified Parametric Equalizer Manager & Hardware NVRAM Flasher for USB DACs", long_about = None)]
#[command(version)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Scan and display connected USB DACs
    #[command(alias = "status")]
    Scan,

    /// Render terminal ASCII frequency response curve
    Plot {
        /// Preset name, JSON file path, or target curve
        preset: String,
    },

    /// Apply PEQ preset to live DSP RAM (instant listening, volatile)
    Apply {
        /// Preset name or path to JSON file
        preset: String,

        /// Hardware slot ID (1-4, default 3). Slot 3 targets the standard customizable user slot (USER1) on JA11/KT02H20 devices (other slots hold read-only factory presets)
        #[arg(short, long, default_value_t = 3)]
        slot: u8,

        /// Target USB Vendor ID in hex (e.g. 0x31B2)
        #[arg(long)]
        vid: Option<String>,

        /// Target USB Product ID in hex (e.g. 0x0111)
        #[arg(long)]
        pid: Option<String>,

        /// Simulate writes in dry-run mode without accessing hardware
        #[arg(long, alias = "mock")]
        dry_run: bool,
    },

    /// Save PEQ preset to persistent NVRAM (persists across unplugs)
    Flash {
        /// Preset name or path to JSON file
        preset: String,

        /// Hardware slot ID (1-4, default 3). Slot 3 targets the standard customizable user slot (USER1) on JA11/KT02H20 devices (other slots hold read-only factory presets)
        #[arg(short, long, default_value_t = 3)]
        slot: u8,

        /// Skip interactive confirmation
        #[arg(short, long)]
        yes: bool,

        /// Target USB Vendor ID in hex (e.g. 0x31B2)
        #[arg(long)]
        vid: Option<String>,

        /// Target USB Product ID in hex (e.g. 0x0111)
        #[arg(long)]
        pid: Option<String>,

        /// Simulate flash in dry-run mode without accessing hardware
        #[arg(long, alias = "mock")]
        dry_run: bool,
    },

    /// Factory reset DAC registers to stock defaults (0x43 CLEAR)
    Reset {
        /// Skip interactive confirmation
        #[arg(short, long)]
        yes: bool,

        /// Target USB Vendor ID in hex (e.g. 0x31B2)
        #[arg(long)]
        vid: Option<String>,

        /// Target USB Product ID in hex (e.g. 0x0111)
        #[arg(long)]
        pid: Option<String>,

        /// Simulate reset in dry-run mode without accessing hardware
        #[arg(long, alias = "mock")]
        dry_run: bool,
    },

    /// Export preset to PipeWire filter-chain configuration
    ExportPipewire {
        /// Preset name or path to JSON file
        preset: String,

        /// Output file path (default: stdout or ~/.config/pipewire/pipewire.conf.d/)
        #[arg(short, long)]
        output: Option<PathBuf>,
    },

    /// Export preset to EqualizerAPO and Wavelet formats
    ExportApo {
        /// Preset name or path to JSON file
        preset: String,

        /// Output directory path
        #[arg(short, long)]
        output_dir: Option<PathBuf>,
    },

    /// Print recommended Linux udev rules for driverless access
    Udev,
}

fn resolve_preset(preset_str: &str) -> Result<PeqPreset> {
    let p = Path::new(preset_str);
    if p.is_file() {
        let content = fs::read_to_string(p)
            .with_context(|| format!("Failed to read preset file at {}", p.display()))?;
        let preset: PeqPreset = serde_json::from_str(&content)
            .with_context(|| format!("Invalid JSON preset at {}", p.display()))?;
        return Ok(preset);
    }

    // Check presets directory relative to executable or current dir
    for base in &[
        PathBuf::from("presets"),
        PathBuf::from("dac-peq-manager/presets"),
        PathBuf::from("../presets"),
    ] {
        let candidate = base.join(format!("{preset_str}.json"));
        if candidate.is_file() {
            let content = fs::read_to_string(&candidate)?;
            let preset: PeqPreset = serde_json::from_str(&content)?;
            return Ok(preset);
        }
        let target_candidate = base.join("targets").join(format!("{preset_str}.json"));
        if target_candidate.is_file() {
            let content = fs::read_to_string(&target_candidate)?;
            let preset: PeqPreset = serde_json::from_str(&content)?;
            return Ok(preset);
        }
    }

    // Embedded fallback
    let clean = preset_str
        .trim_end_matches(".json")
        .to_lowercase();
    for (name, json_data) in EMBEDDED_PRESETS {
        if *name == clean || *name == clean.trim_start_matches("targets/") || format!("targets/{name}") == clean {
            let preset: PeqPreset = serde_json::from_str(json_data)
                .with_context(|| format!("Failed to parse embedded preset '{name}'"))?;
            return Ok(preset);
        }
    }

    anyhow::bail!("Preset '{}' not found as a file or in bundled presets directory.", preset_str);
}

fn parse_hex_u16(s: &str) -> Result<u16> {
    let clean = s.trim_start_matches("0x").trim_start_matches("0X");
    u16::from_str_radix(clean, 16).with_context(|| format!("Invalid hex ID: {s}"))
}

fn write_hid_report(dev: &hidapi::HidDevice, rpt_bytes: &[u8]) -> Result<()> {
    let mut buf = [0u8; 65];
    buf[0] = 0x00;
    let copy_len = rpt_bytes.len().min(64);
    buf[1..1 + copy_len].copy_from_slice(&rpt_bytes[..copy_len]);
    dev.write(&buf)
        .with_context(|| "Failed to write 65-byte HID report to USB DAC")?;
    thread::sleep(Duration::from_millis(35));
    Ok(())
}

fn write_walkplay_report(dev: &hidapi::HidDevice, pkt: &[u8]) -> Result<()> {
    let mut buf = [0u8; 65];
    buf[0] = 0x4B;
    let copy_len = pkt.len().min(64);
    buf[1..1 + copy_len].copy_from_slice(&pkt[..copy_len]);
    dev.write(&buf)
        .with_context(|| "Failed to write WalkPlay HID report to USB DAC")?;
    thread::sleep(Duration::from_millis(35));
    Ok(())
}

fn walkplay_slot_and_shelf_rule(vid: u16, pid: u16, prod: Option<&str>) -> (u8, bool) {
    if let Ok(table) = safety::table() {
        if let Some(entry) = safety::match_device(table, vid, pid, prod) {
            let slot = if entry.quirks.iter().any(|q| q == "walkplay_scheme15") {
                1
            } else {
                101
            };
            let no_high_shelf = entry.quirks.iter().any(|q| q == "noHighShelf" || q == "walkplay_scheme11");
            return (slot, no_high_shelf);
        }
    }
    (101, false)
}

fn coerce_walkplay_filter_type(ft: models::FilterType, no_high_shelf: bool) -> models::FilterType {
    if no_high_shelf && ft == models::FilterType::HighShelf {
        models::FilterType::Peaking
    } else {
        ft
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DeviceArch {
    KtMicro { clock_divisor_2x: bool },
    WalkPlay { max_bands: usize },
    Moondrop,
}

#[derive(Debug, Clone)]
struct SupportedDevice {
    path: CString,
    vid: u16,
    pid: u16,
    prod: String,
    arch: DeviceArch,
}

fn resolve_device_arch(
    vid: u16,
    pid: u16,
    prod: Option<&str>,
    release_number: u16,
) -> Option<DeviceArch> {
    let table = safety::table().ok()?;
    let entry = safety::match_device(table, vid, pid, prod)?;
    match entry.architecture.as_str() {
        "moondrop_dsp" => Some(DeviceArch::Moondrop),
        "walkplay_dsp" => {
            let max_bands = entry.hardware_bands.unwrap_or_else(|| {
                if vid == 0x3302 && matches!(pid, 0x4307 | 0x431D | 0x43CC) {
                    10
                } else {
                    8
                }
            });
            Some(DeviceArch::WalkPlay { max_bands })
        }
        "ktmicro_dsp" | "ktmicro_31b2_oem" => {
            let is_ja11 = vid == 0x2972 && pid == 0x0102;
            let clock_divisor_2x = if is_ja11 && release_number >= 0x0180 {
                false
            } else {
                release_number <= 0x0100
            };
            Some(DeviceArch::KtMicro { clock_divisor_2x })
        }
        _ => None,
    }
}

fn find_supported_device(
    api: &hidapi::HidApi,
    vid_filter: Option<u16>,
    pid_filter: Option<u16>,
) -> Result<Option<SupportedDevice>> {
    for dev in api.device_list() {
        let vid = dev.vendor_id();
        let pid = dev.product_id();
        let prod = dev.product_string().unwrap_or("Unknown Audio Device").to_string();

        if let Some(target_v) = vid_filter {
            if vid != target_v {
                continue;
            }
        }
        if let Some(target_p) = pid_filter {
            if pid != target_p {
                continue;
            }
        }

        // Safety check: Conexant CX31993 must never be targeted for hardware flashing
        if is_conexant_cx31993(vid, pid, Some(&prod)) {
            if vid_filter.is_some() || pid_filter.is_some() {
                anyhow::bail!(
                    "Target device [{:04X}:{:04X}] {} is Conexant CX31993 (Fixed Mask ROM). Hardware flashing is permanently blocked to prevent bricking!",
                    vid, pid, prod
                );
            }
            continue;
        }

        if let Some(arch) = resolve_device_arch(vid, pid, Some(&prod), dev.release_number()) {
            return Ok(Some(SupportedDevice {
                path: dev.path().to_owned(),
                vid,
                pid,
                prod,
                arch,
            }));
        }
    }

    Ok(None)
}

#[allow(dead_code)]
fn find_ktmicro_device(
    api: &hidapi::HidApi,
    vid_filter: Option<u16>,
    pid_filter: Option<u16>,
) -> Result<Option<(CString, u16, u16, String, bool)>> {
    match find_supported_device(api, vid_filter, pid_filter)? {
        Some(info) => match info.arch {
            DeviceArch::KtMicro { clock_divisor_2x } => {
                Ok(Some((info.path, info.vid, info.pid, info.prod, clock_divisor_2x)))
            }
            _ => Ok(None),
        },
        None => Ok(None),
    }
}

fn render_ascii_plot(p: &PeqPreset) {
    println!("{}\n", format!("Preset: {}", p.name).bold().cyan());
    if let Some(desc) = &p.description {
        println!("  Description: {}\n", desc.dimmed());
    }

    let points = 60;
    let freqs = generate_log_frequencies(20.0, 20000.0, points);
    let curve = compute_composite_response(&p.bands, p.preamp, &freqs, 48000.0);

    let max_gain = curve.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let min_gain = curve.iter().copied().fold(f64::INFINITY, f64::min);

    let rows = 15;
    let cols = 60;

    let mut top_db = (max_gain.max(3.0) / 3.0).ceil() * 3.0;
    let mut bot_db = (min_gain.min(-3.0) / 3.0).floor() * 3.0;
    if top_db - bot_db < 6.0 {
        top_db = 6.0;
        bot_db = -6.0;
    }
    let span = top_db - bot_db;

    let mut grid = vec![vec![' '; cols]; rows];

    // Reference 0.0 dB line '-'
    let zero_row = ((top_db - 0.0) / span * (rows - 1) as f64).round() as i32;
    if zero_row >= 0 && zero_row < rows as i32 {
        for c in 0..cols {
            grid[zero_row as usize][c] = '-';
        }
    }

    // Plot response curve '*'
    for c in 0..cols {
        let val = curve[c];
        let r = ((top_db - val) / span * (rows - 1) as f64).round() as i32;
        if r >= 0 && r < rows as i32 {
            grid[r as usize][c] = '*';
        }
    }

    // Render ASCII graph
    for r in 0..rows {
        let row_db = top_db - (r as f64 * span / (rows - 1) as f64);
        let row_str: String = grid[r].iter().collect();
        println!("{:>+5.1} dB |{}", row_db, row_str);
    }

    println!("       +{:-<60}+", "");
    println!("        20Hz        100Hz        1kHz         10kHz    20kHz\n");

    let rec_preamp = calculate_recommended_preamp(&p.bands, 0.5, 48000.0);
    println!(
        "  Peak Gain: {:+.2} dB | Min Gain: {:+.2} dB | Preamp: {:+.2} dB | Auto-Preamp Rec: {:+.2} dB",
        max_gain, min_gain, p.preamp, rec_preamp
    );

    println!("\n  Bands ({}):", p.bands.len());
    for (i, b) in p.bands.iter().enumerate() {
        println!(
            "    [{}] {:<9} {:>7.1} Hz  {:>+6.2} dB  Q={:<5.2}",
            i + 1,
            b.filter_type.as_str(),
            b.freq,
            b.gain,
            b.q
        );
    }
}

fn main() -> Result<()> {
    let cli = Cli::parse();

    match cli.command {
        Commands::Scan => {
            println!("{}", "Scanning USB devices for supported Audio DACs...".bold().cyan());
            let api = match hidapi::HidApi::new() {
                Ok(api) => api,
                Err(e) => {
                    eprintln!("{}: {}", "[ERROR]".bold().red(), e);
                    std::process::exit(1);
                }
            };

            let table = safety::table()?;
            let mut found = 0;
            for dev in api.device_list() {
                let vid = dev.vendor_id();
                let pid = dev.product_id();
                let prod = dev.product_string().unwrap_or("Unknown Audio Device");
                // Identity comes from the shared table, never from the VID alone: an
                // unknown PID under a known VID is not assumed to be the same chipset.
                let entry = safety::match_device(table, vid, pid, Some(prod));
                if entry.is_none() && !table.devices.iter().any(|d| d.vid == vid) {
                    continue;
                }
                let badge = match entry {
                    None => "[UNSUPPORTED - not in the device table, writes refused]".red(),
                    Some(d) if safety::BLOCKED_ARCHITECTURES.contains(&d.architecture.as_str()) =>
                        "[HOST-DSP ONLY - Fixed Mask ROM]".yellow(),
                    Some(d) => format!("[HARDWARE FLASHABLE ({})]", d.chipset).green(),
                };
                if entry.is_some() {
                    found += 1;
                }
                let name = entry.map(|d| d.name.as_str()).unwrap_or(prod);
                println!(
                    "  • [{:04X}:{:04X}] {} (rev: 0x{:04X}) — {}",
                    vid, pid, name.bold(), dev.release_number(), badge
                );
            }

            if found == 0 {
                println!("{}", "  No supported USB DACs currently detected. Connect device and retry.".dimmed());
            } else {
                println!("\n{} {} supported DAC(s) found.", "[OK]".bold().green(), found);
            }
        }

        Commands::Plot { preset } => {
            let p = resolve_preset(&preset)?;
            render_ascii_plot(&p);
        }

        Commands::Apply { preset, slot, vid, pid, dry_run } => {
            let target_vid = vid.as_deref().map(parse_hex_u16).transpose()?;
            let target_pid = pid.as_deref().map(parse_hex_u16).transpose()?;

            let mut p = resolve_preset(&preset)?;

            if dry_run {
                let v = target_vid.unwrap_or(0x31B2);
                let p_id = target_pid.unwrap_or(0x0111);
                assert_safe_for_hardware_flash(v, p_id, None)?;

                let arch = resolve_device_arch(v, p_id, None, 0x0100).ok_or_else(|| {
                    anyhow::anyhow!(
                        "Device [{:04X}:{:04X}] has no hardware-flashable DSP protocol.",
                        v,
                        p_id
                    )
                })?;

                match arch {
                    DeviceArch::Moondrop => {
                        if p.bands.len() != 9 {
                            println!(
                                "{} Preset has {} bands; adjusting to 9 hardware bands...",
                                "[INFO]".bold().blue(),
                                p.bands.len()
                            );
                            p.bands = decimate_bands(&p.bands, 9, true, 48000.0);
                        }
                        println!("{}", format!("[APPLY] Loading preset '{}' into Moondrop FreeDSP live RAM...", p.name).bold().cyan());
                        let report = encode_moondrop_report(&p.bands, p.preamp, false)?;
                        println!("  Generated 64-byte Moondrop report: {:02X?}", &report[..]);
                        println!("{} Simulated live DSP write (Dry-run mode active).", "[DRY-RUN OK]".bold().green());
                        return Ok(());
                    }
                    DeviceArch::WalkPlay { max_bands } => {
                        if p.bands.len() != max_bands {
                            println!(
                                "{} Preset has {} bands; adjusting to {} hardware bands...",
                                "[INFO]".bold().blue(),
                                p.bands.len(),
                                max_bands
                            );
                            p.bands = decimate_bands(&p.bands, max_bands, true, 48000.0);
                        }
                        let (wp_slot, no_high_shelf) = walkplay_slot_and_shelf_rule(v, p_id, None);
                        println!("{}", format!("[APPLY] Loading preset '{}' into WalkPlay DSP RAM (Slot {})...", p.name, wp_slot).bold().cyan());
                        for (i, b) in p.bands.iter().enumerate() {
                            let eff_gain = if b.enabled { b.gain } else { 0.0 };
                            let tx_type = coerce_walkplay_filter_type(b.filter_type, no_high_shelf);
                            let pkt = dac_peq_core::codec::walkplay::encode_walkplay_filter_packet(
                                i as u8,
                                b.freq,
                                eff_gain,
                                b.q,
                                tx_type,
                                wp_slot,
                            )?;
                            println!("    Band #{}: {:02X?}", i + 1, pkt);
                        }
                        let gain_pkt = encode_walkplay_global_gain(p.preamp);
                        println!("    Global Gain: {:02X?}", gain_pkt);
                        let temp_pkt = get_walkplay_temp_write_packet();
                        println!("    Temp Write: {:02X?}", temp_pkt);
                        println!("{} Simulated live DSP write (Dry-run mode active).", "[DRY-RUN OK]".bold().green());
                        return Ok(());
                    }
                    DeviceArch::KtMicro { clock_divisor_2x } => {
                        if p.bands.len() > 5 {
                            println!(
                                "{} Preset has {} bands; decimating to 5 hardware bands...",
                                "[INFO]".bold().blue(),
                                p.bands.len()
                            );
                            p.bands = decimate_bands(&p.bands, 5, true, 48000.0);
                        }
                        println!("{}", format!("[APPLY] Loading preset '{}' into live DSP RAM (Slot {})...", p.name, slot).bold().cyan());
                        let reports = encode_ram_preset_payload(&p, v, p_id, slot, clock_divisor_2x)?;
                        println!("  Generated {} low-level RAM reports.", reports.len());
                        for (i, r) in reports.iter().enumerate() {
                            let b = r.as_bytes();
                            println!("    Report #{}: {:02X?}", i + 1, b);
                        }
                        println!("{} Simulated live DSP write (Dry-run mode active).", "[DRY-RUN OK]".bold().green());
                        return Ok(());
                    }
                }
            }

            let api = hidapi::HidApi::new().context("Failed to initialize HIDAPI")?;
            let matched = find_supported_device(&api, target_vid, target_pid)?;
            let dev_info = match matched {
                Some(info) => info,
                None => {
                    anyhow::bail!("No compatible KTMicro, WalkPlay, or Moondrop USB DAC found. Connect a device or use --dry-run.");
                }
            };

            assert_safe_for_hardware_flash(dev_info.vid, dev_info.pid, Some(&dev_info.prod))?;

            match dev_info.arch {
                DeviceArch::Moondrop => {
                    if p.bands.len() != 9 {
                        println!(
                            "{} Preset has {} bands; adjusting to 9 hardware bands...",
                            "[INFO]".bold().blue(),
                            p.bands.len()
                        );
                        p.bands = decimate_bands(&p.bands, 9, true, 48000.0);
                    }
                    println!("{}", format!("[APPLY] Loading preset '{}' into Moondrop FreeDSP live RAM...", p.name).bold().cyan());
                    println!(
                        "  Connecting to [{:04X}:{:04X}] {} (Moondrop 9-Band DSP)...",
                        dev_info.vid, dev_info.pid, dev_info.prod.bold()
                    );

                    let device = api.open_path(&dev_info.path).with_context(|| {
                        format!("Failed to open USB device [{:04X}:{:04X}]. Ensure udev rules are installed.", dev_info.vid, dev_info.pid)
                    })?;

                    let report = encode_moondrop_report(&p.bands, p.preamp, false)?;
                    write_hid_report(&device, &report)?;

                    println!("{} Moondrop FreeDSP PEQ active in live DSP RAM.", "[OK]".bold().green());
                }
                DeviceArch::WalkPlay { max_bands } => {
                    if p.bands.len() != max_bands {
                        println!(
                            "{} Preset has {} bands; adjusting to {} hardware bands...",
                            "[INFO]".bold().blue(),
                            p.bands.len(),
                            max_bands
                        );
                        p.bands = decimate_bands(&p.bands, max_bands, true, 48000.0);
                    }
                    let (wp_slot, no_high_shelf) = walkplay_slot_and_shelf_rule(dev_info.vid, dev_info.pid, Some(&dev_info.prod));
                    println!("{}", format!("[APPLY] Loading preset '{}' into WalkPlay DSP RAM (Slot {})...", p.name, wp_slot).bold().cyan());
                    println!(
                        "  Connecting to [{:04X}:{:04X}] {} (WalkPlay {}-Band DSP)...",
                        dev_info.vid, dev_info.pid, dev_info.prod.bold(), max_bands
                    );

                    let device = api.open_path(&dev_info.path).with_context(|| {
                        format!("Failed to open USB device [{:04X}:{:04X}]. Ensure udev rules are installed.", dev_info.vid, dev_info.pid)
                    })?;

                    for (i, b) in p.bands.iter().enumerate() {
                        let eff_gain = if b.enabled { b.gain } else { 0.0 };
                        let tx_type = coerce_walkplay_filter_type(b.filter_type, no_high_shelf);
                        let pkt = dac_peq_core::codec::walkplay::encode_walkplay_filter_packet(
                            i as u8,
                            b.freq,
                            eff_gain,
                            b.q,
                            tx_type,
                            wp_slot,
                        )?;
                        write_walkplay_report(&device, &pkt)?;
                    }
                    let gain_pkt = encode_walkplay_global_gain(p.preamp);
                    write_walkplay_report(&device, &gain_pkt)?;
                    thread::sleep(Duration::from_millis(50));
                    let temp_pkt = get_walkplay_temp_write_packet();
                    write_walkplay_report(&device, &temp_pkt)?;

                    println!("{} WalkPlay PEQ active in live DSP RAM.", "[OK]".bold().green());
                }
                DeviceArch::KtMicro { clock_divisor_2x } => {
                    if p.bands.len() > 5 {
                        println!(
                            "{} Preset has {} bands; decimating to 5 hardware bands...",
                            "[INFO]".bold().blue(),
                            p.bands.len()
                        );
                        p.bands = decimate_bands(&p.bands, 5, true, 48000.0);
                    }

                    println!("{}", format!("[APPLY] Loading preset '{}' into live DSP RAM (Slot {})...", p.name, slot).bold().cyan());
                    println!(
                        "  Connecting to [{:04X}:{:04X}] {} (2X clock compensation: {})...",
                        dev_info.vid, dev_info.pid, dev_info.prod.bold(), clock_divisor_2x
                    );

                    let device = api.open_path(&dev_info.path).with_context(|| {
                        format!("Failed to open USB device [{:04X}:{:04X}]. Ensure udev rules are installed.", dev_info.vid, dev_info.pid)
                    })?;

                    let reports = encode_ram_preset_payload(&p, dev_info.vid, dev_info.pid, slot, clock_divisor_2x)?;
                    for r in &reports {
                        write_hid_report(&device, r.as_bytes())?;
                    }

                    println!("{} PEQ active in live DSP RAM.", "[OK]".bold().green());
                }
            }
        }

        Commands::Flash { preset, slot, yes, vid, pid, dry_run } => {
            let target_vid = vid.as_deref().map(parse_hex_u16).transpose()?;
            let target_pid = pid.as_deref().map(parse_hex_u16).transpose()?;

            let mut p = resolve_preset(&preset)?;

            if dry_run {
                let v = target_vid.unwrap_or(0x31B2);
                let p_id = target_pid.unwrap_or(0x0111);
                assert_safe_for_hardware_flash(v, p_id, None)?;

                let arch = resolve_device_arch(v, p_id, None, 0x0100).ok_or_else(|| {
                    anyhow::anyhow!(
                        "Device [{:04X}:{:04X}] has no hardware-flashable DSP protocol.",
                        v,
                        p_id
                    )
                })?;

                match arch {
                    DeviceArch::Moondrop => {
                        if p.bands.len() != 9 {
                            println!(
                                "{} Preset has {} bands; adjusting to 9 hardware bands...",
                                "[INFO]".bold().blue(),
                                p.bands.len()
                            );
                            p.bands = decimate_bands(&p.bands, 9, true, 48000.0);
                        }
                        println!("{}", format!("[FLASH] Saving preset '{}' to persistent Moondrop FreeDSP NVRAM...", p.name).bold().cyan());
                        let report = encode_moondrop_report(&p.bands, p.preamp, true)?;
                        println!("  Generated 64-byte Moondrop flash report (0x21 COMMIT): {:02X?}", &report[..]);
                        println!("{} Verified safety guard & simulated hardware commit (Dry-run mode active).", "[DRY-RUN OK]".bold().green());
                        return Ok(());
                    }
                    DeviceArch::WalkPlay { max_bands } => {
                        if p.bands.len() != max_bands {
                            println!(
                                "{} Preset has {} bands; adjusting to {} hardware bands...",
                                "[INFO]".bold().blue(),
                                p.bands.len(),
                                max_bands
                            );
                            p.bands = decimate_bands(&p.bands, max_bands, true, 48000.0);
                        }
                        let (wp_slot, no_high_shelf) = walkplay_slot_and_shelf_rule(v, p_id, None);
                        println!("{}", format!("[FLASH] Saving preset '{}' to persistent WalkPlay NVRAM (Slot {})...", p.name, wp_slot).bold().cyan());
                        for (i, b) in p.bands.iter().enumerate() {
                            let eff_gain = if b.enabled { b.gain } else { 0.0 };
                            let tx_type = coerce_walkplay_filter_type(b.filter_type, no_high_shelf);
                            let pkt = dac_peq_core::codec::walkplay::encode_walkplay_filter_packet(
                                i as u8,
                                b.freq,
                                eff_gain,
                                b.q,
                                tx_type,
                                wp_slot,
                            )?;
                            println!("    Band #{}: {:02X?}", i + 1, pkt);
                        }
                        let gain_pkt = encode_walkplay_global_gain(p.preamp);
                        println!("    Global Gain: {:02X?}", gain_pkt);
                        for (i, c) in get_walkplay_commit_sequence().iter().enumerate() {
                            println!("    Commit step #{}: {:02X?}", i + 1, c);
                        }
                        println!("{} Verified safety guard & simulated hardware commit (Dry-run mode active).", "[DRY-RUN OK]".bold().green());
                        return Ok(());
                    }
                    DeviceArch::KtMicro { clock_divisor_2x } => {
                        if p.bands.len() > 5 {
                            println!(
                                "{} Preset has {} bands; decimating to 5 hardware bands...",
                                "[INFO]".bold().blue(),
                                p.bands.len()
                            );
                            p.bands = decimate_bands(&p.bands, 5, true, 48000.0);
                        }
                        println!("{}", format!("[FLASH] Saving preset '{}' to persistent NVRAM (Slot {})...", p.name, slot).bold().cyan());
                        let reports = encode_preset_payload(&p, v, p_id, slot, clock_divisor_2x, true)?;
                        println!("  Generated {} low-level HID reports (including 0x53 COMMIT).", reports.len());
                        for (i, r) in reports.iter().enumerate() {
                            let b = r.as_bytes();
                            println!("    Report #{}: {:02X?}", i + 1, b);
                        }
                        println!("{} Verified safety guard & simulated hardware commit (Dry-run mode active).", "[DRY-RUN OK]".bold().green());
                        return Ok(());
                    }
                }
            }

            let api = hidapi::HidApi::new().context("Failed to initialize HIDAPI")?;
            let matched = find_supported_device(&api, target_vid, target_pid)?;
            let dev_info = match matched {
                Some(info) => info,
                None => {
                    anyhow::bail!("No compatible KTMicro, WalkPlay, or Moondrop USB DAC found. Connect a device or use --dry-run.");
                }
            };

            assert_safe_for_hardware_flash(dev_info.vid, dev_info.pid, Some(&dev_info.prod))?;

            if !yes {
                eprintln!("{}", "⚠️  NVRAM Flash commits permanently to hardware flash memory (~10k-100k cycles).".yellow());
                eprint!("Commit preset '{}' to hardware flash on [{:04X}:{:04X}] {}? [y/N]: ", p.name, dev_info.vid, dev_info.pid, dev_info.prod);
                std::io::stderr().flush()?;
                let mut input = String::new();
                std::io::stdin().read_line(&mut input)?;
                if !input.trim().eq_ignore_ascii_case("y") {
                    println!("Aborted.");
                    return Ok(());
                }
            }

            match dev_info.arch {
                DeviceArch::Moondrop => {
                    if p.bands.len() != 9 {
                        println!(
                            "{} Preset has {} bands; adjusting to 9 hardware bands...",
                            "[INFO]".bold().blue(),
                            p.bands.len()
                        );
                        p.bands = decimate_bands(&p.bands, 9, true, 48000.0);
                    }
                    println!("{}", format!("[FLASH] Saving preset '{}' to persistent Moondrop FreeDSP NVRAM...", p.name).bold().cyan());
                    println!(
                        "  Connecting to [{:04X}:{:04X}] {} (Moondrop 9-Band DSP)...",
                        dev_info.vid, dev_info.pid, dev_info.prod.bold()
                    );

                    let device = api.open_path(&dev_info.path).with_context(|| {
                        format!("Failed to open USB device [{:04X}:{:04X}]. Ensure udev rules are installed.", dev_info.vid, dev_info.pid)
                    })?;

                    let report = encode_moondrop_report(&p.bands, p.preamp, true)?;
                    write_hid_report(&device, &report)?;

                    thread::sleep(Duration::from_millis(500));

                    println!("{} PEQ curve successfully saved to Moondrop FreeDSP NVRAM!", "[OK]".bold().green());
                }
                DeviceArch::WalkPlay { max_bands } => {
                    if p.bands.len() != max_bands {
                        println!(
                            "{} Preset has {} bands; adjusting to {} hardware bands...",
                            "[INFO]".bold().blue(),
                            p.bands.len(),
                            max_bands
                        );
                        p.bands = decimate_bands(&p.bands, max_bands, true, 48000.0);
                    }
                    let (wp_slot, no_high_shelf) = walkplay_slot_and_shelf_rule(dev_info.vid, dev_info.pid, Some(&dev_info.prod));
                    println!("{}", format!("[FLASH] Saving preset '{}' to persistent WalkPlay NVRAM (Slot {})...", p.name, wp_slot).bold().cyan());
                    println!(
                        "  Connecting to [{:04X}:{:04X}] {} (WalkPlay {}-Band DSP)...",
                        dev_info.vid, dev_info.pid, dev_info.prod.bold(), max_bands
                    );

                    let device = api.open_path(&dev_info.path).with_context(|| {
                        format!("Failed to open USB device [{:04X}:{:04X}]. Ensure udev rules are installed.", dev_info.vid, dev_info.pid)
                    })?;

                    for (i, b) in p.bands.iter().enumerate() {
                        let eff_gain = if b.enabled { b.gain } else { 0.0 };
                        let tx_type = coerce_walkplay_filter_type(b.filter_type, no_high_shelf);
                        let pkt = dac_peq_core::codec::walkplay::encode_walkplay_filter_packet(
                            i as u8,
                            b.freq,
                            eff_gain,
                            b.q,
                            tx_type,
                            wp_slot,
                        )?;
                        write_walkplay_report(&device, &pkt)?;
                    }
                    let gain_pkt = encode_walkplay_global_gain(p.preamp);
                    write_walkplay_report(&device, &gain_pkt)?;
                    thread::sleep(Duration::from_millis(50));
                    for (i, c) in get_walkplay_commit_sequence().iter().enumerate() {
                        write_walkplay_report(&device, c)?;
                        if i == 0 {
                            thread::sleep(Duration::from_millis(15));
                        }
                    }

                    println!("{} PEQ curve successfully saved to WalkPlay NVRAM!", "[OK]".bold().green());
                }
                DeviceArch::KtMicro { clock_divisor_2x } => {
                    if p.bands.len() > 5 {
                        println!(
                            "{} Preset has {} bands; decimating to 5 hardware bands...",
                            "[INFO]".bold().blue(),
                            p.bands.len()
                        );
                        p.bands = decimate_bands(&p.bands, 5, true, 48000.0);
                    }

                    println!("{}", format!("[FLASH] Saving preset '{}' to persistent NVRAM (Slot {})...", p.name, slot).bold().cyan());
                    println!(
                        "  Connecting to [{:04X}:{:04X}] {} (2X clock compensation: {})...",
                        dev_info.vid, dev_info.pid, dev_info.prod.bold(), clock_divisor_2x
                    );

                    let device = api.open_path(&dev_info.path).with_context(|| {
                        format!("Failed to open USB device [{:04X}:{:04X}]. Ensure udev rules are installed.", dev_info.vid, dev_info.pid)
                    })?;

                    let reports = encode_preset_payload(&p, dev_info.vid, dev_info.pid, slot, clock_divisor_2x, true)?;
                    for r in &reports {
                        write_hid_report(&device, r.as_bytes())?;
                    }

                    // Consume commit response if returned by MCU before soft reboot
                    let mut ack = [0u8; 64];
                    let _ = device.read_timeout(&mut ack, 300);

                    println!("{} PEQ curve successfully saved to persistent NVRAM! MCU soft-rebooting...", "[OK]".bold().green());
                }
            }
        }

        Commands::Reset { yes, vid, pid, dry_run } => {
            let target_vid = vid.as_deref().map(parse_hex_u16).transpose()?;
            let target_pid = pid.as_deref().map(parse_hex_u16).transpose()?;

            if dry_run {
                let rpt = encode_factory_reset();
                println!("{}", "[RESET] Generating factory reset command (0x43 CLEAR)...".bold().cyan());
                println!("  Report: {:02X?}", rpt.as_bytes());
                println!("{} Factory reset simulated successfully (0x43 CLEAR executed in dry-run).", "[DRY-RUN OK]".bold().green());
                return Ok(());
            }

            let api = hidapi::HidApi::new().context("Failed to initialize HIDAPI")?;
            let matched = find_supported_device(&api, target_vid, target_pid)?;
            let dev_info = match matched {
                Some(info) => {
                    if matches!(info.arch, DeviceArch::WalkPlay { .. }) {
                        anyhow::bail!(
                            "Factory reset (0x43 CLEAR) is specific to KTMicro KT02H20 hardware. WalkPlay devices [{:04X}:{:04X}] {} do not support 0x43 CLEAR (apply a flat preset instead).",
                            info.vid, info.pid, info.prod
                        );
                    }
                    if matches!(info.arch, DeviceArch::Moondrop) {
                        anyhow::bail!(
                            "Factory reset (0x43 CLEAR) is specific to KTMicro KT02H20 hardware. Moondrop FreeDSP [{:04X}:{:04X}] {} does not support 0x43 CLEAR (apply a flat preset instead).",
                            info.vid, info.pid, info.prod
                        );
                    }
                    info
                }
                None => {
                    anyhow::bail!("No compatible KTMicro USB DAC found. Connect a device or use --dry-run.");
                }
            };

            assert_safe_for_hardware_flash(dev_info.vid, dev_info.pid, Some(&dev_info.prod))?;

            if !yes {
                eprint!("Send 0x43 CLEAR to restore stock factory defaults on [{:04X}:{:04X}] {}? [y/N]: ", dev_info.vid, dev_info.pid, dev_info.prod);
                std::io::stderr().flush()?;
                let mut input = String::new();
                std::io::stdin().read_line(&mut input)?;
                if !input.trim().eq_ignore_ascii_case("y") {
                    println!("Aborted.");
                    return Ok(());
                }
            }

            println!(
                "  Connecting to [{:04X}:{:04X}] {}...",
                dev_info.vid, dev_info.pid, dev_info.prod.bold()
            );

            let device = api.open_path(&dev_info.path).with_context(|| {
                format!("Failed to open USB device [{:04X}:{:04X}]. Ensure udev rules are installed.", dev_info.vid, dev_info.pid)
            })?;

            let rpt = encode_factory_reset();
            write_hid_report(&device, rpt.as_bytes())?;

            let mut ack = [0u8; 64];
            let _ = device.read_timeout(&mut ack, 300);

            println!("{} Factory reset command sent (0x43 CLEAR). Rebooting MCU...", "[OK]".bold().green());
        }

        Commands::ExportPipewire { preset, output } => {
            let p = resolve_preset(&preset)?;
            let conf = format_pipewire_filter_chain(&p, DEFAULT_CX31993_SINK)?;
            if let Some(out_p) = output {
                if let Some(parent) = out_p.parent() {
                    fs::create_dir_all(parent)?;
                }
                fs::write(&out_p, conf)?;
                println!("{} PipeWire filter-chain saved to {}", "[OK]".bold().green(), out_p.display());
            } else {
                println!("{conf}");
            }
        }

        Commands::ExportApo { preset, output_dir } => {
            let p = resolve_preset(&preset)?;
            let apo = format_equalizer_apo(&p);
            let wav = format_wavelet_graphiceq(&p);

            let dir = output_dir.unwrap_or_else(|| PathBuf::from("exports"));
            fs::create_dir_all(&dir)?;

            let slug = p.name.replace([' ', '-'], "_").to_lowercase();
            let apo_file = dir.join(format!("{slug}_apo.txt"));
            let wav_file = dir.join(format!("{slug}_wavelet.txt"));

            fs::write(&apo_file, apo)?;
            fs::write(&wav_file, wav)?;

            println!("{} Saved EqualizerAPO config to {}", "[OK]".bold().green(), apo_file.display());
            println!("{} Saved Wavelet GraphicEQ config to {}", "[OK]".bold().green(), wav_file.display());
        }

        Commands::Udev => {
            println!(r#"# /etc/udev/rules.d/70-dac-peq.rules
# udev rules for dac-peq-manager
# Grants unprivileged user access to supported USB-C DAC dongles and DSP cables for WebHID and CLI.
#
# Installation:
#   sudo cp udev/70-dac-peq.rules /etc/udev/rules.d/
#   sudo udevadm control --reload-rules && sudo udevadm trigger

# KTMicro / Kiwi Ears (Allegro Mini, Allegro Pro, S-Link) / Moondrop (FreeDSP, May) / BASN BmasterX
SUBSYSTEM=="usb", ATTRS{{idVendor}}=="31b2", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{{idVendor}}=="31b2", MODE="0666", TAG+="uaccess"

# WalkPlay / CrinEar (Protocol Micro, Protocol Max) / Tanchjim (SPACE Pro 0x4307, STARGATE II) / Kiwi Ears AD1 (0x20E3) / TTGK
SUBSYSTEM=="usb", ATTRS{{idVendor}}=="3302", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{{idVendor}}=="3302", MODE="0666", TAG+="uaccess"

# FiiO / JadeAudio (JA11, LS-TC2, KA15)
SUBSYSTEM=="usb", ATTRS{{idVendor}}=="2972", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{{idVendor}}=="2972", MODE="0666", TAG+="uaccess"

# WalkPlay Realtek OEM
SUBSYSTEM=="usb", ATTRS{{idVendor}}=="0bda", ATTRS{{idProduct}}=="0023", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{{idVendor}}=="0bda", ATTRS{{idProduct}}=="0023", MODE="0666", TAG+="uaccess"

# Celest / Kinera (Wyvern Abyss DSP)
SUBSYSTEM=="usb", ATTRS{{idVendor}}=="262a", TAG+="uaccess"
KERNEL=="hidraw*", SUBSYSTEM=="hidraw", ATTRS{{idVendor}}=="262a", MODE="0666", TAG+="uaccess"
"#);
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_device_arch_table_driven() {
        assert_eq!(
            resolve_device_arch(0x3302, 0x20E3, Some("AD1"), 0x0001),
            Some(DeviceArch::KtMicro { clock_divisor_2x: true })
        );
        assert_eq!(
            resolve_device_arch(0x3302, 0x2017, None, 0x0100),
            Some(DeviceArch::KtMicro { clock_divisor_2x: true })
        );
        assert_eq!(
            resolve_device_arch(0x3302, 0xC20F, None, 0x0100),
            Some(DeviceArch::WalkPlay { max_bands: 8 })
        );
        assert_eq!(
            resolve_device_arch(0x3302, 0x43CC, None, 0x0100),
            Some(DeviceArch::WalkPlay { max_bands: 10 })
        );
        assert_eq!(
            resolve_device_arch(0x31B2, 0x0112, None, 0x0100),
            Some(DeviceArch::Moondrop)
        );
        assert_eq!(
            resolve_device_arch(0x3302, 0x3365, None, 0x0100),
            None
        );
    }
}
