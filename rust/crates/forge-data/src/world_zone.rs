//! World point -> the zone (`uiMapID`) it stands in, from the navigation data (`addon/Polestar_Nav`)
//! and the client's `AreaTable` (and `WMOAreaTable` when present).
//!
//! Each `Nav<continent>.lua` carries:
//! - `zone[k + 1]`: the terrain chunk's `uiMapID` (`MCNK.areaid`, 16 x 16 chunks per ADT tile,
//!   ~33.33 yd per chunk),
//! - `areaNames[wmoId]` + `packed.area[k + 1]` in the part files: each cell's `WMOAreaTable` row ID
//!   (128 x 128 base cells per ADT tile, ~4.17 yd per cell).
//!
//! A WMO can sit in a different zone from the terrain chunk beneath it (e.g. Jintha'Alor's southern
//! rim in The Hinterlands sits on an ADT chunk tagged Arathi Highlands), so a cell's WMO area is
//! checked first and the terrain chunk's `zone` second.
//!
//! Underground cities whose `uiMapID` appears only in WMO areas and never in ADT terrain (Ironforge,
//! Undercity) share `(wx, wy)` with the zone above them; without `z`, 2D lookup cannot tell the
//! surface above from the city below, so [`WorldZones::zone_among`] returns `None` when such a map
//! is among the candidates unless the cell's own WMO names that city.

use std::cell::RefCell;
use std::io::Read;
use std::path::Path;

use flate2::read::ZlibDecoder;
use rustc_hash::{FxHashMap, FxHashSet};

use crate::jsv::{col_num, col_str, Row};
use crate::maps::Maps;

const TILE: f64 = 1600.0 / 3.0;

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn b64_val(b: u8) -> Option<u32> {
	match b {
		b'A'..=b'Z' => Some((b - b'A') as u32),
		b'a'..=b'z' => Some((b - b'a' + 26) as u32),
		b'0'..=b'9' => Some((b - b'0' + 52) as u32),
		b'+' => Some(62),
		b'/' => Some(63),
		_ => None,
	}
}

/// Decodes a 2-symbol base64 run-length `zone` string (256 chunks per cluster).
fn decode_zone(s: &str) -> Vec<u16> {
	let b = s.as_bytes();
	let mut out = Vec::with_capacity(256);
	let mut i = 0;
	let mut last = 0u16;
	while i < b.len() {
		let Some(a) = b64_val(b[i]) else { break };
		if a >= 48 {
			let n = (a - 47) as usize;
			out.resize(out.len() + n, last);
			i += 1;
		} else if i + 1 < b.len() {
			let Some(c) = b64_val(b[i + 1]) else { break };
			last = (a * 64 + c) as u16;
			out.push(last);
			i += 2;
		} else {
			break;
		}
	}
	out
}

/// Decodes a 3-symbol base64 run-length `area` string up to `limit` base cells.
fn decode_area(s: &[u8], limit: usize) -> Vec<u32> {
	let mut out = Vec::with_capacity(limit);
	let mut i = 0;
	let mut last = 0u32;
	while i < s.len() && out.len() < limit {
		let Some(a) = b64_val(s[i]) else { break };
		if a >= 48 {
			let n = ((a - 47) as usize).min(limit - out.len());
			out.resize(out.len() + n, last);
			i += 1;
		} else if i + 2 < s.len() {
			let (Some(b1), Some(b2)) = (b64_val(s[i + 1]), b64_val(s[i + 2])) else { break };
			last = (a * 64 + b1) * 64 + b2;
			out.push(last);
			i += 3;
		} else {
			break;
		}
	}
	out
}

/// Unescapes a Lua 5.1 double-quoted string literal's body (`blocks = "zlib"` uses `\NNN` decimal
/// escapes for NUL, LF, CR, Ctrl-Z, `"` and `\`).
fn unescape_lua_bytes(src: &[u8]) -> Vec<u8> {
	let mut out = Vec::with_capacity(src.len());
	let mut i = 0;
	while i < src.len() {
		if src[i] == b'\\' && i + 1 < src.len() {
			let next = src[i + 1];
			if next.is_ascii_digit() {
				let mut val: u16 = 0;
				let mut j = i + 1;
				while j < src.len() && j < i + 4 && src[j].is_ascii_digit() {
					val = val * 10 + (src[j] - b'0') as u16;
					j += 1;
				}
				out.push(val as u8);
				i = j;
				continue;
			}
			out.push(match next {
				b'n' => b'\n',
				b'r' => b'\r',
				b't' => b'\t',
				other => other,
			});
			i += 2;
		} else {
			out.push(src[i]);
			i += 1;
		}
	}
	out
}

/// Base64 decoder for legacy `packed.area` blocks when `blocks = "zlib"` is absent.
fn unbase64(src: &[u8]) -> Option<Vec<u8>> {
	let trimmed = match src.iter().rposition(|&c| c != b'=') {
		Some(end) => &src[..=end],
		None => return Some(Vec::new()),
	};
	let mut out = Vec::with_capacity(trimmed.len() * 3 / 4);
	for ch in trimmed.chunks(4) {
		let mut n = 0u32;
		for (i, &c) in ch.iter().enumerate() {
			let v = B64.iter().position(|&x| x == c)? as u32;
			n |= v << (18 - 6 * i);
		}
		out.push((n >> 16) as u8);
		if ch.len() > 2 {
			out.push((n >> 8) as u8);
		}
		if ch.len() > 3 {
			out.push(n as u8);
		}
	}
	Some(out)
}

/// Extracts every double-quoted string literal body from a Lua `{ "...", "..." }` block list.
fn extract_lua_strings(src: &[u8]) -> Vec<&[u8]> {
	let mut out = Vec::new();
	let mut i = 0;
	while i < src.len() {
		if src[i] == b'"' {
			i += 1;
			let start = i;
			while i < src.len() {
				if src[i] == b'\\' && i + 1 < src.len() {
					i += 2;
				} else if src[i] == b'"' {
					out.push(&src[start..i]);
					i += 1;
					break;
				} else {
					i += 1;
				}
			}
		} else {
			i += 1;
		}
	}
	out
}

fn parse_i32_field(line: &str, name: &str) -> Option<i32> {
	let rest = line.trim().strip_prefix(name)?.trim_start().strip_prefix('=')?.trim();
	rest.trim_end_matches(',').trim().parse().ok()
}

fn parse_str_field(line: &str, name: &str) -> Option<String> {
	let rest = line.trim().strip_prefix(name)?.trim_start().strip_prefix('=')?.trim();
	let rest = rest.trim_end_matches(',').trim();
	let inner = rest.strip_prefix('"')?.strip_suffix('"')?;
	Some(String::from_utf8_lossy(&unescape_lua_bytes(inner.as_bytes())).into_owned())
}

fn parse_bracket_str(line: &str) -> Option<(u32, String)> {
	let t = line.trim();
	let rest = t.strip_prefix('[')?;
	let rb = rest.find(']')?;
	let key: u32 = rest[..rb].parse().ok()?;
	let after = rest[rb + 1..].trim_start().strip_prefix('=')?.trim();
	let after = after.trim_end_matches(',').trim();
	let inner = after.strip_prefix('"')?.strip_suffix('"')?;
	Some((key, String::from_utf8_lossy(&unescape_lua_bytes(inner.as_bytes())).into_owned()))
}

struct ContinentZones {
	cx0: i32,
	cy0: i32,
	nx: i32,
	ny: i32,
	cells: i32,
	/// 1-based cluster key -> decoded 256-chunk terrain `uiMapID`s.
	zone: FxHashMap<u32, Vec<u16>>,
	/// 1-based cluster key -> compressed zlib blocks of `packed.area`.
	packed_area: FxHashMap<u32, Vec<Vec<u8>>>,
	/// Lazily inflated + decoded base-layer (`cells * cells`) WMOAreaTable IDs per cluster.
	area_cache: RefCell<FxHashMap<u32, Vec<u32>>>,
	/// WMOAreaTable ID -> candidate `uiMapID`s on this continent.
	wmo_to_maps: FxHashMap<u32, Vec<i64>>,
	/// `uiMapID`s that appear only in WMO areas and never in ADT terrain chunks (underground cities).
	wmo_only_zones: FxHashSet<i64>,
}

impl ContinentZones {
	fn cluster_and_cell(&self, wx: f64, wy: f64) -> Option<(u32, usize, usize)> {
		if self.cells <= 0 || self.nx <= 0 || self.ny <= 0 {
			return None;
		}
		let x0 = (self.cx0 as f64) * TILE;
		let y0 = (self.cy0 as f64) * TILE;
		let cs = TILE / (self.cells as f64);
		let gx = ((wx - x0) / cs).floor() as i64;
		let gy = ((wy - y0) / cs).floor() as i64;
		let max_x = (self.nx as i64) * (self.cells as i64);
		let max_y = (self.ny as i64) * (self.cells as i64);
		if gx < 0 || gy < 0 || gx >= max_x || gy >= max_y {
			return None;
		}
		let cells = self.cells as i64;
		let cx = (gx / cells) as u32;
		let cy = (gy / cells) as u32;
		let lx = (gx % cells) as usize;
		let ly = (gy % cells) as usize;
		let key = cx * (self.ny as u32) + cy + 1;
		let lc = lx * (self.cells as usize) + ly;
		let q = (lx * 16 / (self.cells as usize)) * 16 + (ly * 16 / (self.cells as usize));
		Some((key, lc, q))
	}

	fn area_at(&self, key: u32, lc: usize) -> u32 {
		if let Some(arr) = self.area_cache.borrow().get(&key) {
			return arr.get(lc).copied().unwrap_or(0);
		}
		let Some(blocks) = self.packed_area.get(&key) else {
			return 0;
		};
		let mut raw = Vec::new();
		for blk in blocks {
			let mut dec = ZlibDecoder::new(blk.as_slice());
			if dec.read_to_end(&mut raw).is_err() {
				raw.clear();
				break;
			}
		}
		let limit = (self.cells as usize) * (self.cells as usize);
		let arr = decode_area(&raw, limit);
		let val = arr.get(lc).copied().unwrap_or(0);
		self.area_cache.borrow_mut().insert(key, arr);
		val
	}

	fn terrain_zone_at(&self, key: u32, q: usize) -> i64 {
		self.zone.get(&key).and_then(|z| z.get(q)).copied().unwrap_or(0) as i64
	}
}

/// World-coordinate -> `uiMapID` lookup across the continents packed in `addon/Polestar_Nav`.
#[derive(Default)]
pub struct WorldZones {
	continents: FxHashMap<i64, ContinentZones>,
}

impl WorldZones {
	/// Loads the nav zone and WMO-area tables from `<root>/addon/Polestar_Nav`. Returns an empty
	/// lookup when the folder is absent (synthetic fixture builds).
	pub fn load(root: &Path, maps: &Maps, fmaps: Option<&Maps>, area_rows: &[Row], wmo_rows: Option<&[Row]>) -> WorldZones {
		let nav_dir = root.join("addon").join("Polestar_Nav").join("Nav");
		let Ok(entries) = std::fs::read_dir(&nav_dir) else {
			return WorldZones::default();
		};
		let resolve = |aid: f64| -> Option<i64> { fmaps.and_then(|m| m.resolve_area(aid)).or_else(|| maps.resolve_area(aid)) };

		// Optional exact WMOAreaTable.ID -> AreaTableID -> uiMapID.
		let mut exact_wmo: FxHashMap<u32, i64> = FxHashMap::default();
		if let Some(rows) = wmo_rows {
			for r in rows {
				let id = col_num(r, "ID");
				let aid = col_num(r, "AreaTableID");
				if id.is_finite() && id > 0.0 && aid.is_finite() && aid > 0.0 {
					if let Some(m) = resolve(aid) {
						exact_wmo.insert(id as u32, m);
					}
				}
			}
		}

		// Fallback: (ContinentID, AreaName_lang) -> deduplicated uiMapIDs via AreaTable.
		let mut name_to_maps: FxHashMap<(i64, String), Vec<i64>> = FxHashMap::default();
		for r in area_rows {
			let c = col_num(r, "ContinentID");
			let id = col_num(r, "ID");
			let name = col_str(r, "AreaName_lang");
			if !c.is_finite() || !id.is_finite() || name.is_empty() {
				continue;
			}
			let Some(m) = resolve(id) else { continue };
			let entry = name_to_maps.entry((c as i64, name.to_string())).or_default();
			if !entry.contains(&m) {
				entry.push(m);
			}
		}

		let mut continents = FxHashMap::default();
		for ent in entries.flatten() {
			let fname = ent.file_name().to_string_lossy().to_string();
			let Some(mid) = fname.strip_prefix("Nav").and_then(|s| s.strip_suffix(".lua")) else {
				continue;
			};
			if mid.is_empty() || !mid.bytes().all(|b| b.is_ascii_digit()) {
				continue;
			}
			let Ok(continent) = mid.parse::<i64>() else { continue };
			let Ok(text) = std::fs::read_to_string(ent.path()) else { continue };
			let Some(cz) = parse_continent(root, &nav_dir, continent, &text, &exact_wmo, &name_to_maps) else {
				continue;
			};
			continents.insert(continent, cz);
		}
		WorldZones { continents }
	}

	/// Whether any continent's zone grid is loaded.
	pub fn is_empty(&self) -> bool {
		self.continents.is_empty()
	}

	/// The zone `uiMapID` the point `(continent, wx, wy)` stands in (WMO area first, then terrain
	/// chunk), without candidate filtering.
	pub fn zone_at(&self, continent: i64, wx: f64, wy: f64) -> Option<i64> {
		self.zone_among(continent, wx, wy, &[])
	}

	/// The zone `uiMapID` from `candidates` (or any zone when `candidates` is empty) that
	/// `(continent, wx, wy)` stands in.
	///
	/// Checks the cell's WMO area first, then the terrain chunk's `zone`. When `candidates` includes
	/// a WMO-only underground city (Ironforge, Undercity), returns `None` unless the cell's own WMO
	/// names that city so 2D terrain cannot override an underground city without `z`.
	pub fn zone_among(&self, continent: i64, wx: f64, wy: f64, candidates: &[i64]) -> Option<i64> {
		let cz = self.continents.get(&continent)?;
		let (key, lc, q) = cz.cluster_and_cell(wx, wy)?;
		let has_underground = !candidates.is_empty() && candidates.iter().any(|m| cz.wmo_only_zones.contains(m));

		let wmo_id = cz.area_at(key, lc);
		if wmo_id > 0 {
			if let Some(ms) = cz.wmo_to_maps.get(&wmo_id) {
				let mut matched = ms.iter().copied().filter(|m| candidates.is_empty() || candidates.contains(m));
				if let Some(first) = matched.next() {
					if matched.next().is_none() {
						if has_underground && !cz.wmo_only_zones.contains(&first) {
							return None;
						}
						return Some(first);
					}
				}
			}
		}

		let tz = cz.terrain_zone_at(key, q);
		if tz > 0 && (candidates.is_empty() || candidates.contains(&tz)) {
			if has_underground {
				return None;
			}
			return Some(tz);
		}
		None
	}
}

fn parse_continent(root: &Path, nav_dir: &Path, continent: i64, text: &str, exact_wmo: &FxHashMap<u32, i64>, name_to_maps: &FxHashMap<(i64, String), Vec<i64>>) -> Option<ContinentZones> {
	let (mut cx0, mut cy0, mut nx, mut ny, mut cells) = (None, None, None, None, None);
	let mut part: Option<String> = None;
	let mut blocks_zlib = false;
	let mut zone: FxHashMap<u32, Vec<u16>> = FxHashMap::default();
	let mut terrain_zones: FxHashSet<i64> = FxHashSet::default();
	let mut area_names: FxHashMap<u32, String> = FxHashMap::default();

	#[derive(PartialEq, Eq)]
	enum Sec {
		None,
		Zone,
		AreaNames,
	}
	let mut sec = Sec::None;

	for line in text.lines() {
		let t = line.trim();
		match sec {
			Sec::Zone => {
				if t == "}," || t == "}" {
					sec = Sec::None;
				} else if let Some((k, rle)) = parse_bracket_str(line) {
					let dec = decode_zone(&rle);
					for &z in &dec {
						if z > 0 {
							terrain_zones.insert(z as i64);
						}
					}
					zone.insert(k, dec);
				}
			}
			Sec::AreaNames => {
				if t == "}," || t == "}" {
					sec = Sec::None;
				} else if let Some((id, name)) = parse_bracket_str(line) {
					area_names.insert(id, name);
				}
			}
			Sec::None => {
				if t == "zone = {" {
					sec = Sec::Zone;
				} else if t == "areaNames = {" {
					sec = Sec::AreaNames;
				} else if cx0.is_none() && t.starts_with("cx0") {
					cx0 = parse_i32_field(line, "cx0");
				} else if cy0.is_none() && t.starts_with("cy0") {
					cy0 = parse_i32_field(line, "cy0");
				} else if nx.is_none() && t.starts_with("nx") {
					nx = parse_i32_field(line, "nx");
				} else if ny.is_none() && t.starts_with("ny") {
					ny = parse_i32_field(line, "ny");
				} else if cells.is_none() && t.starts_with("cells") {
					cells = parse_i32_field(line, "cells");
				} else if part.is_none() && t.starts_with("part") {
					part = parse_str_field(line, "part");
				} else if !blocks_zlib && t.starts_with("blocks") {
					blocks_zlib = parse_str_field(line, "blocks").as_deref() == Some("zlib");
				}
			}
		}
	}

	let (cx0, cy0, nx, ny, cells) = (cx0?, cy0?, nx?, ny?, cells?);

	let mut wmo_to_maps: FxHashMap<u32, Vec<i64>> = FxHashMap::default();
	let mut wmo_only_zones: FxHashSet<i64> = FxHashSet::default();
	for (wmo_id, name) in area_names {
		let ms = if let Some(&m) = exact_wmo.get(&wmo_id) {
			vec![m]
		} else if let Some(ms) = name_to_maps.get(&(continent, name)) {
			ms.clone()
		} else {
			continue;
		};
		for &m in &ms {
			if !terrain_zones.contains(&m) {
				wmo_only_zones.insert(m);
			}
		}
		wmo_to_maps.insert(wmo_id, ms);
	}

	// Scan part files (`Nav<continent>_*.lua`) for `data.packed.area[key] = { ... }`.
	let mut packed_area: FxHashMap<u32, Vec<Vec<u8>>> = FxHashMap::default();
	let part_dir = match &part {
		Some(p) => root.join("addon").join(p),
		None => nav_dir.to_path_buf(),
	};
	let prefix = format!("Nav{continent}_");
	if let Ok(part_entries) = std::fs::read_dir(&part_dir) {
		for pe in part_entries.flatten() {
			let pname = pe.file_name().to_string_lossy().to_string();
			if !pname.starts_with(&prefix) || !pname.ends_with(".lua") {
				continue;
			}
			let Ok(bytes) = std::fs::read(pe.path()) else { continue };
			for line in bytes.split(|&b| b == b'\n') {
				let Some(rest) = line.strip_prefix(b"data.packed.area[") else { continue };
				let Some(rb) = rest.iter().position(|&b| b == b']') else { continue };
				let Ok(key_s) = std::str::from_utf8(&rest[..rb]) else { continue };
				let Ok(key) = key_s.parse::<u32>() else { continue };
				let Some(lb) = rest[rb + 1..].iter().position(|&b| b == b'{') else { continue };
				let body = &rest[rb + 1 + lb + 1..];
				let mut blocks = Vec::new();
				for raw_lit in extract_lua_strings(body) {
					let blk = if blocks_zlib {
						unescape_lua_bytes(raw_lit)
					} else {
						match unbase64(raw_lit) {
							Some(b) => b,
							None => continue,
						}
					};
					blocks.push(blk);
				}
				if !blocks.is_empty() {
					packed_area.insert(key, blocks);
				}
			}
		}
	}

	Some(ContinentZones { cx0, cy0, nx, ny, cells, zone, packed_area, area_cache: RefCell::new(FxHashMap::default()), wmo_to_maps, wmo_only_zones })
}

/// Optional `WMOAreaTable.csv` alongside cached/saved client tables when available (not required:
/// offline public packs omit it and fall back to `areaNames` + `AreaTable`).
pub fn load_optional_wmo_area_table(sources: &Path, build: &str, saved: bool) -> Option<Vec<Row>> {
	let path = if saved { crate::tables::saved_root(sources).join(build).join("WMOAreaTable.csv") } else { sources.join("wago").join(build).join("WMOAreaTable.csv") };
	let text = std::fs::read_to_string(path).ok()?;
	crate::tables::parse_csv(&text).ok()
}

#[cfg(test)]
mod tests {
	use super::*;
	use flate2::write::ZlibEncoder;
	use flate2::Compression;
	use std::io::Write;

	fn b64_enc2(v: u16) -> [u8; 2] {
		[B64[(v / 64) as usize], B64[(v % 64) as usize]]
	}

	fn b64_enc3(v: u32) -> [u8; 3] {
		[B64[((v / 4096) % 64) as usize], B64[((v / 64) % 64) as usize], B64[(v % 64) as usize]]
	}

	fn zlib_block(data: &[u8]) -> Vec<u8> {
		let mut enc = ZlibEncoder::new(Vec::new(), Compression::default());
		enc.write_all(data).unwrap();
		enc.finish().unwrap()
	}

	#[test]
	fn decode_zone_and_area_rle_round_trip() {
		// 1417 repeated 3 times, then 1425 once: a=48 repeats previous once, a=49 twice.
		let mut s = String::new();
		s.push_str(std::str::from_utf8(&b64_enc2(1417)).unwrap());
		s.push(B64[49] as char); // +2 = 3 total
		s.push_str(std::str::from_utf8(&b64_enc2(1425)).unwrap());
		assert_eq!(decode_zone(&s), vec![1417, 1417, 1417, 1425]);

		let mut a = Vec::new();
		a.extend_from_slice(&b64_enc3(0));
		a.push(B64[48]); // +1 = 2 zeros
		a.extend_from_slice(&b64_enc3(29422));
		assert_eq!(decode_area(&a, 10), vec![0, 0, 29422]);
	}

	#[test]
	fn wmo_area_overrides_terrain_chunk_and_underground_city_is_guarded() {
		// 1 cluster at cx0=0, cy0=0, nx=1, ny=1, cells=16: terrain chunk is 1417 (Arathi),
		// base cell (1, 1) has WMO 29422 -> 1425 (Hinterlands), base cell (2, 2) has WMO 0,
		// and WMO 99999 -> 1455 (Ironforge, absent from terrain -> wmo_only).
		let mut zone_chunks = vec![1417u16; 256];
		zone_chunks[0] = 1417;
		let mut area_rle = Vec::new();
		for idx in 0..256usize {
			let id = if idx == 17 {
				29422
			} else if idx == 51 {
				99999
			} else {
				0
			};
			area_rle.extend_from_slice(&b64_enc3(id));
		}
		let mut zone = FxHashMap::default();
		zone.insert(1, zone_chunks);
		let mut packed_area = FxHashMap::default();
		packed_area.insert(1, vec![zlib_block(&area_rle)]);
		let mut wmo_to_maps = FxHashMap::default();
		wmo_to_maps.insert(29422, vec![1425]);
		wmo_to_maps.insert(99999, vec![1455]);
		let mut wmo_only_zones = FxHashSet::default();
		wmo_only_zones.insert(1455);

		let cz = ContinentZones { cx0: 0, cy0: 0, nx: 1, ny: 1, cells: 16, zone, packed_area, area_cache: RefCell::new(FxHashMap::default()), wmo_to_maps, wmo_only_zones };
		let mut continents = FxHashMap::default();
		continents.insert(0, cz);
		let wz = WorldZones { continents };

		let cs = TILE / 16.0;
		// Cell (1, 1): WMO 29422 -> 1425 overrides terrain 1417.
		assert_eq!(wz.zone_among(0, 1.5 * cs, 1.5 * cs, &[1417, 1425]), Some(1425));
		// Cell (2, 2): no WMO -> terrain 1417.
		assert_eq!(wz.zone_among(0, 2.5 * cs, 2.5 * cs, &[1417, 1425]), Some(1417));
		// Cell (2, 2) with underground city 1455 among candidates: terrain cannot override 1455.
		assert_eq!(wz.zone_among(0, 2.5 * cs, 2.5 * cs, &[1417, 1455]), None);
		// Cell (3, 3): WMO directly names underground city 1455 -> returns 1455.
		assert_eq!(wz.zone_among(0, 3.5 * cs, 3.5 * cs, &[1417, 1455]), Some(1455));
	}
}
