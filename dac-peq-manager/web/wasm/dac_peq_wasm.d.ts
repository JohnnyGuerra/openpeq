/* tslint:disable */
/* eslint-disable */

export function calculate_biquad(filter_type: string, freq: number, gain_db: number, q: number, fs: number): Float64Array;

export function calculate_curve_difference_json(bands_a_json: string, preamp_a: number, bands_b_json: string, preamp_b: number, fs: number, points: number): string;

export function calculate_exact_peak_gain(bands_json: string, fs: number): number;

export function calculate_peak_gain(bands_json: string, fs: number): number;

export function calculate_recommended_preamp(bands_json: string, headroom_db: number, fs: number): number;

export function check_is_conexant_cx31993(vid: number, pid: number, product_name?: string | null): boolean;

export function compute_composite_curve(bands_json: string, preamp_db: number, points: number, fs: number): Float64Array;

export function compute_composite_curve_at_freqs(bands_json: string, preamp_db: number, freqs: Float64Array, fs: number): Float64Array;

export function decimate_bands_json(bands_json: string, target_count: number, refit_gains?: boolean | null, fs?: number | null): string;

export function decimate_preset_bands(preset_json: string, target_count: number, refit_gains?: boolean | null, fs?: number | null): string;

export function encode_factory_reset_report(): Uint8Array;

export function encode_ktmicro_payload(preset_json: string, vid: number, pid: number, slot_id: number, compensate_2x: boolean, commit_nvram: boolean): Array<any>;

export function encode_moondrop_payload(preset_json: string, commit_flash: boolean): Uint8Array;

export function encode_nvram_commit_report(): Uint8Array;

export function encode_walkplay_payload(preset_json: string, slot_id: number, commit_flash: boolean): Array<any>;

export function export_apo_txt(preset_json: string): string;

export function export_equalizer314_txt(preset_json: string): string;

export function export_pipewire_conf(preset_json: string, sink_target?: string | null): string;

export function export_wavelet_txt(preset_json: string): string;

export function fit_measurement_to_target_json(measurement_text: string, target_name: string, target_bands: number, anchor_shelves?: boolean | null, fs?: number | null): string;

export function fit_measurement_with_options_json(measurement_text: string, target_name: string, target_bands: number, options_json?: string | null): string;

export function fit_target_curve_json(freqs: Float64Array, target_db: Float64Array, target_bands: number, options_json?: string | null): string;

export function generate_apo_config(preset_json: string): string;

export function generate_pipewire_config(preset_json: string, sink_target?: string | null): string;

export function optimize_bands_lm_json(bands_json: string, target_count: number, fs?: number | null): string;

export function parse_any_preset_to_json(input_text: string): string;

export function parse_preset_detailed_json(input_text: string): string;

export function set_device_table(json: string): string;

export function wasm_version(): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly calculate_biquad: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly calculate_curve_difference_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly calculate_exact_peak_gain: (a: number, b: number, c: number) => [number, number, number];
    readonly calculate_peak_gain: (a: number, b: number, c: number) => [number, number, number];
    readonly calculate_recommended_preamp: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly check_is_conexant_cx31993: (a: number, b: number, c: number, d: number) => number;
    readonly compute_composite_curve: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly compute_composite_curve_at_freqs: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly decimate_bands_json: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly decimate_preset_bands: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number, number];
    readonly encode_factory_reset_report: () => any;
    readonly encode_ktmicro_payload: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number];
    readonly encode_moondrop_payload: (a: number, b: number, c: number) => [number, number, number];
    readonly encode_nvram_commit_report: () => any;
    readonly encode_walkplay_payload: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly export_apo_txt: (a: number, b: number) => [number, number, number, number];
    readonly export_equalizer314_txt: (a: number, b: number) => [number, number, number, number];
    readonly export_pipewire_conf: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly export_wavelet_txt: (a: number, b: number) => [number, number, number, number];
    readonly fit_measurement_to_target_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => [number, number, number, number];
    readonly fit_measurement_with_options_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly fit_target_curve_json: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly generate_apo_config: (a: number, b: number) => [number, number, number, number];
    readonly generate_pipewire_config: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly optimize_bands_lm_json: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly parse_any_preset_to_json: (a: number, b: number) => [number, number, number, number];
    readonly parse_preset_detailed_json: (a: number, b: number) => [number, number, number, number];
    readonly set_device_table: (a: number, b: number) => [number, number, number, number];
    readonly wasm_version: () => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
